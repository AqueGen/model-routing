#!/usr/bin/env node
// Local stand-in for `claude plugin eval`, which is early access and gated for
// this account. It reads the SAME case layout the real harness reads
// (evals/<case>/prompt.md + graders/*.md), runs each case with and without the
// plugin, and scores the regex graders. When the gate opens, delete this file
// and run `claude plugin eval model-routing --ablation with-without` instead.
//
// Only the subset of the format this suite actually uses is supported: regex
// graders over `trace` and `last_message`, and `command` graders that run a shell
// command in the finished workspace (optionally after copying in a `hidden` path
// from the case directory). Anything else is reported as skipped rather than
// silently scored.

import { execFileSync, execSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const EVALS_DIR = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(EVALS_DIR, "..");
const FIXTURES_DIR = join(EVALS_DIR, "fixtures");

// Frontmatter this runner reads: name, tags, fixture, agent, runs,
// timeout_seconds, tools, append_system_prompt. `max_turns` is part of the real
// harness's format and is carried in the case files, but the `claude` CLI has no
// flag for it - only `timeout_seconds` actually bounds a run here.
const args = parseArgs(process.argv.slice(2));
// A case tagged `unfinished` has a reason not to be trusted written down beside
// it, so it does not get to burn real tokens just for sitting in the directory.
// Naming it with --case opts back in.
const cases = discoverCases().filter((c) =>
  args.case ? c.name.includes(args.case) : !toList(c.frontmatter.tags)?.includes("unfinished"),
);
if (cases.length === 0) {
  console.error("No eval cases found.");
  process.exit(1);
}

const arms = args.arm === "both" ? ["with", "without"] : [args.arm];
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const resultsDir = join(EVALS_DIR, "results", stamp);
mkdirSync(resultsDir, { recursive: true });

const pluginRoot = args.pluginRoot ? resolve(args.pluginRoot) : PLUGIN_ROOT;
const report = { model: args.modelGiven ? args.model : null, effort: args.effort, runs: args.runs, arms, pluginRoot, cases: [] };

for (const kase of cases) {
  const runs = args.runs ?? kase.frontmatter.runs ?? 3;
  const timeoutMs = (kase.frontmatter.timeout_seconds ?? 300) * 1000;
  const armResults = {};

  for (const arm of arms) {
    // A case that runs AS a bundled agent has nothing to say without the plugin
    // that defines the agent - the baseline arm would dispatch a name that does
    // not exist and bill for the failure.
    if (arm === "without" && kase.frontmatter.agent) {
      console.log(`${kase.name}: skipping the without arm - agent "${kase.frontmatter.agent}" only exists with the plugin`);
      continue;
    }
    armResults[arm] = [];
    for (let i = 0; i < runs; i++) {
      process.stderr.write(`${kase.name} [${arm}] run ${i + 1}/${runs} ... `);
      const run = await runOnce(kase, arm, timeoutMs);
      writeFileSync(join(resultsDir, `${kase.name}.${arm}.${i + 1}.jsonl`), run.trace, "utf-8");
      if (run.exitCode !== 0) {
        writeFileSync(join(resultsDir, `${kase.name}.${arm}.${i + 1}.stderr.txt`), run.stderr, "utf-8");
        process.stderr.write(`exit ${run.exitCode}: ${run.stderr.trim().split("\n").pop() ?? ""}\n`);
      }
      // A run that died is not a run that scored zero - it is a run with no
      // result. Grading its truncated trace would let an empty transcript pass
      // every `not_contains` grader, and averaging its missing cost as absent
      // rather than as failure would flatter the arm it belongs to.
      const scores =
        run.exitCode === 0
          ? kase.graders.map((g) => ({ grader: g.name, ...grade(g, run) }))
          : kase.graders.map((g) => ({ grader: g.name, pass: false, notRun: true }));
      armResults[arm].push({
        exitCode: run.exitCode,
        costUsd: run.costUsd,
        durationMs: run.durationMs,
        turns: run.turns,
        modelUsage: run.modelUsage,
        scores,
      });
      const passed = scores.filter((s) => s.pass).length;
      process.stderr.write(`${passed}/${scores.length}\n`);
    }
  }

  if (Object.keys(armResults).length === 0) continue;
  report.cases.push({ name: kase.name, model: sessionModelFor(kase.frontmatter.agent) ?? `${kase.frontmatter.agent} pin`, arms: armResults });
  printCase(kase, armResults);
}

writeFileSync(join(resultsDir, "aggregate.json"), JSON.stringify(report, null, 2), "utf-8");
console.log(`\nTraces and aggregate.json: ${resultsDir}`);

// --- running -------------------------------------------------------------

// The real harness gets its workspace from case.yaml `context.scaffold_script`,
// which needs a run to verify. Until then a case names its fixture directory
// under evals/fixtures; a fixture too large to commit ships as `<name>.gen.mjs`
// next to it and is regenerated before every run.
function fixtureFor(kase) {
  const name = args.fixture ?? kase.frontmatter.fixture ?? "mini-app";
  const dir = join(FIXTURES_DIR, name);
  const generator = join(FIXTURES_DIR, `${name}.gen.mjs`);

  if (!isFile(generator)) {
    if (isDir(dir)) return dir;
    throw new Error(`No fixture "${name}" and no ${name}.gen.mjs to build one`);
  }

  // Always regenerate: a generator may read inputs (a diff, another fixture
  // tree) whose edits no mtime check sees, and a stale copy silently grades
  // runs against the old content.
  execFileSync(process.execPath, [generator], { stdio: "inherit" });
  if (!isDir(dir)) throw new Error(`${name}.gen.mjs ran but produced no ${dir}`);
  return dir;
}

// One turn measures the cost of delegating and none of the return: the context
// a subagent kept out of the main session only pays off when a later turn would
// have re-read it. A case with follow-ups runs them in the same session so that
// re-reading actually happens.
async function runOnce(kase, arm, timeoutMs) {
  const workspace = mkdtempSync(join(tmpdir(), "model-routing-eval-"));
  cpSync(fixtureFor(kase), workspace, { recursive: true });

  const turns = [];
  for (const [index, prompt] of [kase.prompt, ...kase.followups].entries()) {
    turns.push(
      await runTurn(
        prompt,
        arm,
        workspace,
        timeoutMs,
        index > 0,
        kase.frontmatter.append_system_prompt,
        toList(kase.frontmatter.tools),
        kase.frontmatter.agent,
        toList(kase.frontmatter.allowed_tools),
      ),
    );
  }

  const commandResults = turns.every((t) => t.exitCode === 0) ? runCommandGraders(kase, workspace) : {};

  try {
    rmSync(workspace, { recursive: true, force: true });
  } catch {
    // A file left open by the child is not worth failing a run over.
  }

  return {
    trace: turns.map((t) => t.trace).join("\n"),
    stderr: turns.map((t) => t.stderr).join("\n"),
    // A killed child closes with code null, and `null ?? 0` would report a
    // timed-out run as clean - its truncated trace graded, its null cost quietly
    // dropped from the mean. Anything that is not a clean 0 counts as a failure.
    exitCode: turns.find((t) => t.exitCode !== 0) ? (turns.find((t) => t.exitCode !== 0).exitCode ?? 1) : 0,
    lastMessage: turns.map((t) => t.lastMessage).join("\n\n"),
    // Graded per turn as well as joined: an ordered regex run over the
    // concatenation can assemble a passing match out of pieces of several
    // answers, which is a pass the run did not earn.
    turnMessages: turns.map((t) => t.lastMessage),
    commandResults,
    costUsd: sum(turns.map((t) => t.costUsd)),
    durationMs: sum(turns.map((t) => t.durationMs)),
    turns: sum(turns.map((t) => t.turns)),
    modelUsage: mergeModelUsage(turns.map((t) => t.modelUsage)),
  };
}

// Command graders run after the last turn, inside the workspace the model left
// behind. A `hidden` path is copied in only now, so the model never sees tests
// it could read or special-case during the run.
function runCommandGraders(kase, workspace) {
  const results = {};
  for (const grader of kase.graders.filter((g) => g.type === "command")) {
    if (grader.hidden) {
      const from = join(kase.dir, grader.hidden);
      if (!existsSync(from)) throw new Error(`${kase.name}/${grader.name}: hidden path not found: ${from}`);
      cpSync(from, join(workspace, grader.hidden), { recursive: true });
    }
    let output = "";
    let status = 0;
    try {
      output = execSync(grader.command, { cwd: workspace, timeout: 120_000, encoding: "utf-8", stdio: "pipe" });
    } catch (e) {
      status = e.status ?? 1;
      output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    }
    results[grader.name] = { pass: grader.pattern ? new RegExp(grader.pattern, grader.flags ?? "").test(output) : status === 0 };
  }
  return results;
}

function sessionModelFor(agent) {
  if (args.modelGiven) return args.model;
  return agent ? null : args.model;
}

function effortFor(agent) {
  if (args.effort || !agent) return args.effort;
  const text = readFileSync(join(pluginRoot, "agents", `${agent.split(":").pop()}.md`), "utf-8");
  return text.match(/^effort:\s*(\S+)/m)?.[1] ?? null;
}

function toList(value) {
  if (value == null) return null;
  return Array.isArray(value) ? value : [value];
}

// A missing per-turn value (a dead turn's result object was absent) means the
// total is unknown, not zero - so any null/undefined input makes the whole
// sum null instead of silently treating the gap as free.
function sum(values) {
  if (values.some((v) => v == null)) return null;
  return values.reduce((a, b) => a + b, 0);
}

function mergeModelUsage(all) {
  const merged = {};
  for (const usage of all) {
    for (const [model, u] of Object.entries(usage ?? {})) {
      const acc = (merged[model] ??= { costUSD: 0, inputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, outputTokens: 0 });
      for (const key of Object.keys(acc)) acc[key] += u[key] ?? 0;
    }
  }
  return merged;
}

async function runTurn(prompt, arm, workspace, timeoutMs, isFollowup, appendSystemPrompt, tools, agent, allowedTools) {
  const argv = [
    "-p",
    prompt,
    ...(isFollowup ? ["--continue"] : []),
    // Whether a session chooses to delegate is a coin the model flips - observed
    // 3/3, 3/3, 2/3, 2/3 and 0/3 across otherwise identical batches. A case that
    // means to measure the price of a tier cannot also be measuring that coin,
    // so it takes the decision away here and leaves the user prompt untouched.
    ...(appendSystemPrompt ? ["--append-system-prompt", appendSystemPrompt] : []),
    // "Do not read the files yourself" cannot be enforced through the tool set.
    // Denying Read/Grep/Glob moves the reading into Bash; denying the shells too
    // leaves ToolSearch to reload a deferred Read; and an allowlist finally
    // stops the main session by ALSO starving every subagent it dispatches, so
    // the answers come back empty and the run measures nothing. Kept only for
    // cases that want a deliberately tool-less session.
    ...(tools ? ["--tools", ...tools] : []),
    // Runs the session AS a bundled agent, on that agent's own pin. This is how
    // a tier gets tested on its own merits: ask scout the question directly and
    // grade what comes back, instead of asking a main session to delegate and
    // then arguing about whether it really did.
    ...(agent ? ["--agent", agent] : []),
    "--output-format",
    "stream-json",
    "--verbose",
    "--strict-mcp-config",
    // Drop the user's own settings so the baseline arm is genuinely
    // plugin-free: enabledPlugins lives in ~/.claude/settings.json, and
    // model-routing is enabled there on this machine.
    "--setting-sources",
    "",
    "--permission-mode",
    "dontAsk",
    ...(allowedTools ? ["--allowedTools", ...allowedTools] : []),
    // `--model` outranks an agent's frontmatter pin, so a case that runs AS an
    // agent must not be handed the default or it silently measures the wrong
    // tier. Pass one only when the caller asked for it by name.
    ...(sessionModelFor(agent) ? ["--model", sessionModelFor(agent)] : []),
    // `--agent` applies the agent's model pin but not its effort pin (checked on
    // Claude Code 2.1.354), so without this every arm runs at the model default.
    ...(effortFor(agent) ? ["--effort", effortFor(agent)] : []),
  ];
  if (arm === "with") argv.push("--plugin-dir", pluginRoot);

  // These variables override the tier or the effort of a run, which is
  // the thing several of these cases exist to measure. Whatever the operator has
  // set for their own work must not reach the experiment.
  const env = { ...process.env };
  delete env.CLAUDE_CODE_SUBAGENT_MODEL;
  delete env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE;
  delete env.CLAUDE_CODE_EFFORT_LEVEL;
  delete env.CLAUDE_CODE_SUBAGENT_EFFORT;

  // No `shell: true` - it concatenates argv, which mangles the prompt.
  const child = spawn(process.platform === "win32" ? "claude.exe" : "claude", argv, { cwd: workspace, env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));

  const timer = setTimeout(() => child.kill(), timeoutMs);
  const exitCode = await new Promise((res) => child.on("close", res));
  clearTimeout(timer);

  const result = extractResult(stdout);
  return {
    trace: stdout,
    stderr,
    exitCode,
    lastMessage: typeof result?.result === "string" ? result.result : "",
    costUsd: result?.total_cost_usd ?? null,
    durationMs: result?.duration_ms ?? null,
    turns: result?.num_turns ?? null,
    modelUsage: result?.modelUsage ?? {},
  };
}

function extractResult(stdout) {
  for (const line of stdout.split("\n").reverse()) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed.type === "result") return parsed;
    } catch {
      // Non-JSON noise on stdout is not a result line.
    }
  }
  return null;
}

// --- grading -------------------------------------------------------------

function grade(grader, run) {
  if (grader.type === "command") return run.commandResults[grader.name] ?? { pass: false };
  if (grader.type !== "regex") return { pass: false, skipped: `unsupported grader type: ${grader.type}` };
  const pattern = new RegExp(grader.pattern, grader.flags ?? "");
  const wanted = grader.match ?? "contains";

  // `last_message` is graded turn by turn: one turn has to satisfy the pattern
  // on its own. Matching the joined text instead would let a multi-part regex
  // straddle two answers and pass on neither.
  if (grader.target === "last_message") {
    const messages = run.turnMessages ?? [run.lastMessage];
    return wanted === "not_contains"
      ? { pass: messages.every((m) => !pattern.test(m)) }
      : { pass: messages.some((m) => pattern.test(m)) };
  }

  const hit = pattern.test(run.trace);
  return { pass: wanted === "not_contains" ? !hit : hit };
}

function printCase(kase, armResults) {
  console.log(`\n${kase.name}`);
  for (const grader of kase.graders) {
    const cells = Object.entries(armResults).map(([arm, runs]) => {
      const passed = runs.filter((r) => r.scores.find((s) => s.grader === grader.name)?.pass).length;
      return `${arm} ${passed}/${runs.length}`;
    });
    const rates = Object.values(armResults).map(
      (runs) => runs.filter((r) => r.scores.find((s) => s.grader === grader.name)?.pass).length / runs.length,
    );
    const delta = rates.length === 2 ? ` | delta ${(rates[0] - rates[1]).toFixed(2)}` : "";
    console.log(`  ${grader.name}: ${cells.join(" | ")}${delta}`);
  }
  // A behavioural delta is only half the answer. Routing a question out of the
  // main session buys context back and pays for it in dollars and latency, so
  // print the price next to the score rather than letting the score stand alone.
  const price = Object.entries(armResults).map(([arm, runs]) => {
    const priced = runs.filter((r) => typeof r.costUsd === "number");
    if (priced.length === 0) {
      return `${arm}: no priced runs (0/${runs.length}) - every run of this arm ended without a result`;
    }
    const cost = mean(runs.map((r) => r.costUsd));
    const seconds = mean(runs.map((r) => r.durationMs)) / 1000;
    // Say how many runs are behind the mean. A run that died has no cost to
    // contribute, and a mean over two runs that looks like a mean over three is
    // the kind of quiet thing that gets published.
    const basis = priced.length === runs.length ? "" : ` (${priced.length}/${runs.length} runs)`;
    return `${arm} $${cost.toFixed(3)} / ${seconds.toFixed(0)}s${basis}`;
  });
  console.log(`  cost per run: ${price.join(" | ")}`);

  // The total hides the thing the plugin is actually for. Whether work left the
  // expensive tier only shows in the per-model split: a total that went up while
  // the top-tier line held flat is the plugin working, not the plugin costing.
  for (const [arm, runs] of Object.entries(armResults)) {
    // Same population as the cost line above: a run with no total cost may
    // still carry partial per-model usage, and dividing that by every run
    // prints a per-model mean the total does not agree with.
    const priced = runs.filter((r) => typeof r.costUsd === "number");
    const perModel = new Map();
    for (const run of priced) {
      for (const [model, usage] of Object.entries(run.modelUsage ?? {})) {
        const acc = perModel.get(model) ?? { cost: 0, read: 0, n: 0 };
        acc.cost += usage.costUSD ?? 0;
        acc.read += (usage.cacheReadInputTokens ?? 0) + (usage.inputTokens ?? 0);
        acc.n = priced.length;
        perModel.set(model, acc);
      }
    }
    const parts = [...perModel.entries()]
      .sort((a, b) => b[1].cost - a[1].cost)
      .map(([model, a]) => `${model} $${(a.cost / a.n).toFixed(3)} / ${Math.round(a.read / a.n / 1000)}k in`);
    console.log(`  ${arm} by model: ${parts.join(" | ")}`);
  }
}

function mean(values) {
  const usable = values.filter((v) => typeof v === "number");
  if (usable.length === 0) return NaN;
  return usable.reduce((a, b) => a + b, 0) / usable.length;
}

// --- case discovery ------------------------------------------------------

function discoverCases() {
  return readdirSync(EVALS_DIR)
    .filter((entry) => {
      const path = join(EVALS_DIR, entry);
      if (!isDir(path)) return false;
      return isFile(join(path, "prompt.md"));
    })
    .map((entry) => loadCase(join(EVALS_DIR, entry)));
}

function loadCase(dir) {
  const { frontmatter, body } = splitFrontmatter(readFileSync(join(dir, "prompt.md"), "utf-8"));
  const gradersDir = join(dir, "graders");
  const graders = isDir(gradersDir)
    ? readdirSync(gradersDir)
        .filter((f) => f.endsWith(".md"))
        .map((f) => ({
          name: f.replace(/\.md$/, ""),
          ...splitFrontmatter(readFileSync(join(gradersDir, f), "utf-8")).frontmatter,
        }))
    : [];
  // followup-1.md, followup-2.md ... are further turns of the same session.
  const followups = readdirSync(dir)
    .filter((f) => /^followup-\d+\.md$/.test(f))
    .sort()
    .map((f) => splitFrontmatter(readFileSync(join(dir, f), "utf-8")).body.trim());

  return {
    name: frontmatter.name ?? dir.split(/[\\/]/).pop(),
    dir,
    frontmatter,
    prompt: body.trim(),
    followups,
    graders,
  };
}

// Enough YAML for this format: scalars, quoted scalars, and inline lists. A
// real parser would be a dependency for four keys.
function splitFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { frontmatter: {}, body: text };
  const frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    frontmatter[kv[1]] = parseScalar(kv[2]);
  }
  return { frontmatter, body: text.slice(match[0].length) };
}

function parseScalar(raw) {
  const value = raw.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    return value
      .slice(1, -1)
      .split(",")
      .map((v) => parseScalar(v))
      .filter((v) => v !== "");
  }
  if (/^'.*'$/.test(value) || /^".*"$/.test(value)) return value.slice(1, -1);
  if (/^-?\d+$/.test(value)) return Number(value);
  return value;
}

function parseArgs(argv) {
  const out = { runs: null, model: "sonnet", modelGiven: false, arm: "both", case: null, fixture: null, pluginRoot: null, effort: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--runs") out.runs = Number(argv[++i]);
    else if (argv[i] === "--model") {
      out.model = argv[++i];
      out.modelGiven = true;
    }
    else if (argv[i] === "--effort") out.effort = argv[++i];
    else if (argv[i] === "--arm") out.arm = argv[++i];
    else if (argv[i] === "--case") out.case = argv[++i];
    else if (argv[i] === "--fixture") out.fixture = argv[++i];
    else if (argv[i] === "--plugin-root") out.pluginRoot = argv[++i];
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  return out;
}

function isDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
