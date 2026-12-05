// Smoke tests for dispatch-counter.mjs. Run: node --test hooks/
// Tests drive the CLI end-to-end with CLAUDE_CONFIG_DIR pointed at a temp
// dir, so no exports or refactors of the script are needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "dispatch-counter.mjs");
const LIB_DIR = join(dirname(fileURLToPath(import.meta.url)), "lib");
const PRICES_FILE = join(LIB_DIR, "prices.mjs");
const TIERS_FILE = join(LIB_DIR, "tiers.mjs");

function run(args, configDir, stdin, extraEnv, cwd) {
  return execFileSync(process.execPath, [SCRIPT, ...args].filter(Boolean), {
    // The subagent env vars are blanked so a developer's own overrides cannot leak into the tests.
    env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_PLUGIN_DATA: join(configDir, "plugin-data"), CLAUDE_CODE_SUBAGENT_MODEL: "", CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "", ...(extraEnv ?? {}) },
    cwd: cwd ?? configDir,
    input: stdin ?? "",
    encoding: "utf-8",
  });
}

function freshConfigDir() {
  return mkdtempSync(join(tmpdir(), "mr-test-"));
}

function writeLog(configDir, entries) {
  const dir = join(configDir, "plugin-data");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "dispatches.jsonl"), entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

test("report with no log explains itself instead of printing nothing", () => {
  const cfg = freshConfigDir();
  try {
    const out = run(["report"], cfg);
    assert.match(out, /No dispatches logged/);
    assert.match(out, /PostToolUse hook/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("stats with no log prints a no-data marker", () => {
  const cfg = freshConfigDir();
  try {
    assert.equal(run(["stats"], cfg), "routed-down: no data (7d)");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report groups by tier and never ranks unknown models", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // sonnet from an opus session: routed down.
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-4-8" },
    // opus from an opus session: at tier, not down.
    { ts: now, agent: "model-routing:implementer", model: "opus", session: "claude-opus-4-8" },
    // future model family: tier unknown - must NOT count as routed down.
    { ts: now, agent: "general-purpose", model: "zephyr-1", session: "claude-opus-4-8" },
  ]);
  try {
    const out = run(["report"], cfg);
    // Unknown-tier entries are excluded from the denominator - one exotic
    // model must not drag the routed-down share down.
    assert.match(out, /1 of 2 comparable dispatches \(50%\) ran on a lower tier/);
    assert.match(out, /1 not tier-comparable excluded/);
    // Unknown-model rows land in their own section - honest unknown,
    // not silently counted as routed down or at-tier.
    assert.match(out, /Not tier-comparable[\s\S]*general-purpose \(model=zephyr-1\)/);
    assert.match(out, /Ran at the session tier[\s\S]*implementer \(model=opus\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("bare pinned agents classify by their frontmatter pin", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // implementer pins sonnet: a bare dispatch from an opus session ran
    // sonnet, so it is routed down even without an explicit model param.
    { ts: now, agent: "model-routing:implementer", model: null, session: "claude-opus-4-8" },
    // reviewer pins opus: bare on an opus session stays at the session tier.
    { ts: now, agent: "model-routing:reviewer", model: null, session: "claude-opus-4-8" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /1 of 2 dispatches \(50%\) ran on a lower tier/);
    assert.match(out, /Ran cheaper[\s\S]*implementer \(pin=sonnet\)/);
    assert.match(out, /Ran at the session tier[\s\S]*reviewer \(pin=opus\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a user agent with model: inherit runs the session model even with the env model set", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  mkdirSync(join(cfg, "agents"));
  writeFileSync(join(cfg, "agents", "my-helper.md"), "---\nname: my-helper\nmodel: inherit\n---\nbody\n");
  writeLog(cfg, [{ ts: now, agent: "my-helper", model: null, session: "claude-opus-5", env: "sonnet" }]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Ran at the session tier[\s\S]*\n\s+1  my-helper\n/);
    assert.doesNotMatch(out, /env=sonnet/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("--days and --ago window the report", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  writeLog(cfg, [
    { ts: now - 3 * DAY, agent: "model-routing:scout", model: "sonnet", session: "claude-opus-4-8" },
    { ts: now - 1000, agent: "model-routing:scout", model: "sonnet", session: "claude-opus-4-8" },
  ]);
  try {
    assert.match(run(["report", "--days", "1"], cfg), /1 of 1 dispatches/);
    // Window [now-4d, now-2d) catches only the 3-day-old entry.
    const past = run(["report", "--days", "2", "--ago", "2"], cfg);
    assert.match(past, /1 of 1 dispatches/);
    assert.match(past, /2d ending 2d ago/);
    // Bad values fall back to the 7d default instead of erroring.
    assert.match(run(["report", "--days", "banana"], cfg), /2 of 2 dispatches/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("hook mode appends an Agent dispatch entry and ignores other tools", () => {
  const cfg = freshConfigDir();
  const event = (tool) => JSON.stringify({ tool_name: tool, tool_input: { subagent_type: "model-routing:scout" } });
  try {
    run([], cfg, event("Agent"));
    run([], cfg, event("Bash")); // must be ignored
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n");
    assert.equal(log.length, 1);
    assert.equal(JSON.parse(log[0]).agent, "model-routing:scout");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens with no transcripts explains where it looked", () => {
  const cfg = freshConfigDir();
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /No subagent transcripts found/);
    assert.match(out, /CLAUDE_CONFIG_DIR/);
    assert.match(out, /\(7d\)/);
    // The empty message reports the actual window, not a hardcoded "7 days".
    assert.match(run(["tokens", "--days", "2", "--ago", "3"], cfg), /\(2d ending 3d ago\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("AGENT_PINS mirrors agents/*.md frontmatter", () => {
  // The exact drift class 0.7.1 fixes: a pin changed in frontmatter but not
  // in the stats table. Bidirectional deepEqual catches a stale pin, a new
  // agent missing from the table, and an orphaned table entry alike - and it
  // model column.
  const agentsDir = join(dirname(SCRIPT), "..", "agents");
  const fromFrontmatter = Object.fromEntries(
    readdirSync(agentsDir).filter((f) => f.endsWith(".md")).map((f) => {
      const fm = readFileSync(join(agentsDir, f), "utf-8").match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
      return [`model-routing:${f.replace(/\.md$/, "")}`, fm.match(/^model:\s*(\S+)/m)?.[1] ?? null];
    }));
  const table = readFileSync(SCRIPT, "utf-8").match(/const AGENT_PINS = \{([\s\S]*?)^\};/m)[1];
  const pinned = Object.fromEntries([...table.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(pinned, fromFrontmatter);
});

test("agent frontmatter stays plain-YAML-safe in unquoted values", () => {
  // The 0.10.0 near-miss: an unquoted description containing ": " fails
  // YAML parsing and silently unregisters the agent; " #" starts a comment.
  const agentsDir = join(dirname(SCRIPT), "..", "agents");
  for (const f of readdirSync(agentsDir).filter((x) => x.endsWith(".md"))) {
    const fm = readFileSync(join(agentsDir, f), "utf-8").match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
    for (const line of fm.split(/\r?\n/)) {
      const m = line.match(/^([\w-]+):\s+(.*)$/);
      if (!m || /^["']/.test(m[2])) continue;
      assert.ok(!m[2].includes(": "), `${f} ${m[1]}: unquoted ": " breaks YAML plain scalars`);
      assert.ok(!m[2].includes(" #"), `${f} ${m[1]}: unquoted " #" starts a YAML comment`);
    }
  }
});

test("hook mode accepts Task, samples the session model, defaults the agent", () => {
  const cfg = freshConfigDir();
  const sess = join(cfg, "fake-session.jsonl");
  const bedrock = join(cfg, "bedrock-session.jsonl");
  writeFileSync(sess, '{"model":"claude-opus-4-8"}\n');
  writeFileSync(bedrock, '{"model":"us.anthropic.claude-opus-4-8-v1"}\n');
  try {
    run([], cfg, JSON.stringify({ tool_name: "Task", tool_input: { subagent_type: "model-routing:scout" }, transcript_path: sess }));
    run([], cfg, JSON.stringify({ tool_name: "Agent" })); // no tool_input at all
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "x" }, transcript_path: bedrock }));
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.length, 3);
    assert.equal(log[0].agent, "model-routing:scout");
    assert.equal(log[0].session, "claude-opus-4-8");
    assert.equal(log[1].agent, "general-purpose");
    // Vendor prefix (Bedrock/Vertex) is accepted, capture starts at claude-.
    assert.equal(log[2].session, "claude-opus-4-8-v1");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("hook prunes entries past 30d retention and keeps fresh ones", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  writeLog(cfg, [
    { ts: now - 31 * DAY, agent: "old" },
    { ts: now - 1000, agent: "recent" },
  ]);
  const event = JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "new" } });
  try {
    run([], cfg, event);
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.length, 2); // 31d-old pruned; recent + newly appended survive
    assert.ok(log.every((e) => e.ts >= now - 30 * DAY));
    run([], cfg, event); // fresh head: append only, nothing rewritten away
    assert.equal(readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").length, 3);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("stats one-liner: today count, and --ago suppressing 'today'", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  writeLog(cfg, [
    { ts: now - 2 * DAY, agent: "model-routing:scout", session: "claude-opus-4-8" },
    { ts: now, agent: "model-routing:scout", session: "claude-opus-4-8" },
  ]);
  try {
    assert.equal(run(["stats"], cfg), "routed-down: 1 today · 2 7d");
    const past = run(["stats", "--days", "7", "--ago", "1"], cfg);
    assert.equal(past, "routed-down: 1 7d ending 1d ago");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("by-session rows shorten model ids and bucket unrecorded sessions", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-4-8-20260115" },
    { ts: now, agent: "general-purpose", model: "sonnet", session: null },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /opus-4-8: 1 of 1 routed down \(100%\)/); // date suffix stripped
    assert.match(out, /\(session not recorded\): 1 of 1 routed down/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report sections agree with the headline for at-tier pinned dispatches", () => {
  const cfg = freshConfigDir();
  // Bare implementer from a SONNET session: pin=sonnet equals the session
  // tier - the row must sit with the headline (0%), not under "Ran cheaper".
  writeLog(cfg, [{ ts: Date.now(), agent: "model-routing:implementer", session: "claude-sonnet-5" }]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /0 of 1 dispatches \(0%\)/);
    assert.match(out, /Ran at the session tier[\s\S]*implementer \(pin=sonnet\)/);
    assert.ok(!out.includes("Ran cheaper"));
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("mixed rows are annotated instead of silently picking a side", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "model-routing:implementer", session: "claude-opus-4-8" },  // down
    { ts: now, agent: "model-routing:implementer", session: "claude-sonnet-5" },  // at tier
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /1 of 2 dispatches \(50%\)/);
    assert.match(out, /implementer \(pin=sonnet\) \[1 of 2 down\]/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("legacy entries without a session fall back to the tier heuristic", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "model-routing:scout" },                          // pin=sonnet -> down
    { ts: now, agent: "general-purpose" },                              // nothing known -> not down
    { ts: now, agent: "general-purpose", model: "claude-haiku-4-5" },   // dashed id -> down
  ]);
  try {
    assert.match(run(["report"], cfg), /2 of 3 dispatches \(67%\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("uncapped pins surface in the above-tier section, not as at-tier work", () => {
  const cfg = freshConfigDir();
  // Bare reviewer (pin=opus) from a SONNET session: the pin is above the
  // session and nobody passed model=sonnet - the ceilings rule was missed.
  writeLog(cfg, [{ ts: Date.now(), agent: "model-routing:reviewer", session: "claude-sonnet-5" }]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /0 of 1 dispatches \(0%\)/);
    assert.match(out, /1 ran ABOVE the session tier/);
    assert.match(out, /Ran ABOVE the session tier[\s\S]*reviewer \(pin=opus\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("hook records the LAST model in the transcript, not the first", () => {
  const cfg = freshConfigDir();
  const sess = join(cfg, "switched-session.jsonl");
  // opusplan shape: planning on opus, execution switched to sonnet - the
  // dispatch must be judged against sonnet, the model in effect NOW.
  writeFileSync(sess, '{"model":"claude-opus-4-8"}\n{"model":"claude-sonnet-5"}\n');
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "x" }, transcript_path: sess }));
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].session, "claude-sonnet-5");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens attributes usage per line-model and windows by line timestamp", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5"}\n');
  const now = new Date().toISOString();
  const stale = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  // One transcript, three usage lines: sonnet now, opus now (mid-run
  // fallback), sonnet 31 days ago (resumed old transcript - fresh mtime,
  // stale line). The stale line must not leak into the 7d window.
  writeFileSync(join(dir, "agent-a.jsonl"), [
    JSON.stringify({ timestamp: now, message: { model: "claude-sonnet-5", usage: { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
    JSON.stringify({ timestamp: now, message: { model: "claude-opus-4-8", usage: { input_tokens: 2000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
    JSON.stringify({ timestamp: stale, message: { model: "claude-sonnet-5", usage: { input_tokens: 999999, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }),
  ].join("\n") + "\n");
  try {
    const out = run(["tokens"], cfg);
    // Both models get their own row (no last-model-wins), stale volume absent.
    assert.match(out, /sonnet-5 [\s\S#]* 1k /);
    assert.match(out, /opus-4-8 [\s\S#]* 2k /);
    assert.ok(!out.includes("1000k") && !out.includes("1.0M"));
    // Both tiers sit below the fable session: 3000 of 3000 routed down.
    assert.match(out, /fable-5: [\s\S]*100% below session tier/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("unknown SESSION family is excluded, not guessed by the heuristic", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [
    // Future session family: the sonnet pin is known but the pair is not
    // comparable - must be excluded, not counted routed-down via heuristic.
    { ts: Date.now(), agent: "model-routing:scout", session: "claude-zephyr-9" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /0 of 0 comparable dispatches \(0%\)/);
    assert.match(out, /1 not tier-comparable excluded/);
    assert.match(out, /Not tier-comparable[\s\S]*scout \(pin=sonnet\)/);
    // The by-session row must not disagree with the headline: the zephyr
    // entry is excluded from its denominator too, and flagged.
    assert.match(out, /zephyr-9: 0 of 0 routed down \(0%\) - 1 not comparable/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens excludes volume whose session tier is unknown", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-zephyr-9"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-haiku-4-5", 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /1 agents not tier-comparable/);
    assert.match(out, /\(0%\) processed on a lower tier/);
    // Session row: no fake "0% below session tier" over incomparable volume.
    assert.match(out, /zephyr-9: [\s\S]* - not tier-comparable/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("--ago windows see timestamped lines inside resumed transcripts", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-4-8"}\n');
  const DAY = 24 * 60 * 60 * 1000;
  const old = new Date(Date.now() - 10 * DAY).toISOString();
  // The file is written NOW (fresh mtime), but its line belongs to the
  // window 7-14 days back - a resumed transcript must not vanish from
  // historical windows just because it was touched today.
  writeFileSync(join(dir, "agent-a.jsonl"),
    JSON.stringify({ timestamp: old, message: { model: "claude-sonnet-5", usage: { input_tokens: 1234, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) + "\n");
  try {
    const out = run(["tokens", "--days", "7", "--ago", "7"], cfg);
    assert.match(out, /sonnet-5/);
    assert.match(out, /1 agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("CLAUDE_CODE_SUBAGENT_MODEL override is recorded and is a default below the pin", () => {
  const cfg = freshConfigDir();
  const event = JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } });
  try {
    run([], cfg, event, { CLAUDE_CODE_SUBAGENT_MODEL: "sonnet" });
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].env, "sonnet");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
  // Since 2.1.251 the pin outranks the variable: from an opus session this
  // reviewer dispatch ran opus, not the env sonnet - at tier, not routed down.
  const cfg2 = freshConfigDir();
  writeLog(cfg2, [{ ts: Date.now(), agent: "model-routing:reviewer", model: null, env: "sonnet", session: "claude-opus-4-8" }]);
  try {
    const out = run(["report"], cfg2);
    assert.match(out, /0 of 1 dispatches \(0%\)/);
    assert.match(out, /reviewer \(pin=opus\)/);
    assert.ok(!out.includes("env=sonnet"));
  } finally { rmSync(cfg2, { recursive: true, force: true }); }
});

test("CLAUDE_CODE_SUBAGENT_MODEL=inherit is the same as unset", () => {
  const cfg = freshConfigDir();
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } }), { CLAUDE_CODE_SUBAGENT_MODEL: "inherit" });
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].env, undefined);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("CLAUDE_CODE_SUBAGENT_MODEL_FORCE is recorded on its own and overrules the pin", () => {
  const cfg = freshConfigDir();
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } }), { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" });
    const log = readFileSync(join(cfg, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].envForce, true);
    assert.equal(log[0].env, undefined);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
  // Forced with no env model: the reviewer ran the SESSION model, opus. At
  // tier, and not flagged below its opus pin - the remedy is one variable.
  const cfg2 = freshConfigDir();
  writeLog(cfg2, [{ ts: Date.now(), agent: "model-routing:reviewer", envForce: true, session: "claude-opus-4-8" }]);
  try {
    const out = run(["report"], cfg2);
    assert.match(out, /0 of 1 dispatches \(0%\)/);
    assert.match(out, /reviewer \(forced=session\)/);
    assert.doesNotMatch(out, /BELOW their agent's own pin|Ran BELOW the agent's pin/);
  } finally { rmSync(cfg2, { recursive: true, force: true }); }
  // Forced to haiku under an opus pin: the one case the exemption exists for.
  // Without `if (e.envForce) return false` this row lands in the below-pin
  // section; with it, the remedy is the variable and the row says so.
  const cfg3 = freshConfigDir();
  writeLog(cfg3, [{ ts: Date.now(), agent: "model-routing:reviewer", env: "haiku", envForce: true, session: "claude-opus-4-8" }]);
  try {
    const out = run(["report"], cfg3);
    assert.match(out, /Ran cheaper[\s\S]*reviewer \(forced=haiku\)/);
    assert.doesNotMatch(out, /BELOW their agent's own pin|Ran BELOW the agent's pin/);
  } finally { rmSync(cfg3, { recursive: true, force: true }); }
  // Parsed with the harness's allow-list: only 1/true/yes/on turn it on, so
  // "0" is off and so is any other word.
  for (const off of ["0", "no"]) {
    const cfg3 = freshConfigDir();
    try {
      run([], cfg3, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } }), { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: off });
      const log = readFileSync(join(cfg3, "plugin-data", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(log[0].envForce, undefined);
      assert.equal(log[0].env, undefined);
    } finally { rmSync(cfg3, { recursive: true, force: true }); }
  }
});

test("--session scopes the report to matching session models", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "model-routing:scout", session: "claude-fable-5" },
    { ts: now, agent: "model-routing:scout", session: "claude-opus-4-8" },
    { ts: now, agent: "model-routing:scout" }, // no session - excluded by filter
  ]);
  try {
    const out = run(["report", "--session", "fable"], cfg);
    assert.match(out, /1 of 1 dispatches \(100%\)/);
    assert.match(out, /7d, fable sessions/);
    assert.ok(!out.includes("opus-4-8"));
    // Unfiltered still sees all three.
    assert.match(run(["report"], cfg), /of 3 dispatches/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

const usageLine = (model, input, cacheRead = 0) =>
  JSON.stringify({ message: { model, usage: { input_tokens: input, output_tokens: 10, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 } } });

test("tokens happy path: volume rows, session breakdown, unknown-model note", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-4-8"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-haiku-4-5", 1000, 500) + "\n"); // routed down
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-opus-4-8", 2000) + "\n");       // at tier
  writeFileSync(join(dir, "agent-c.jsonl"), usageLine("zephyr-9", 700) + "\n");               // unknown tier
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /haiku-4-5/);
    assert.match(out, /processed on a lower tier than their session/);
    assert.match(out, /By session model:[\s\S]*opus-4-8: [\s\S]*below session tier/);
    assert.match(out, /1 agents not tier-comparable/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens reports main-session volume as the denominator", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // The main transcript carries real usage here, not just a model marker.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-fable-5", 9000) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Main sessions \(not routable\): 9k across 1 sessions/);
    // 1000 subagent of 10000 total: the routed-down headline covers a tenth of
    // what was actually spent, which is the whole point of printing this.
    assert.match(out, /Subagents are 10% of the 10k total/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("--session prints the unfiltered share next to the scoped one", () => {
  const cfg = freshConfigDir();
  const fableDir = join(cfg, "projects", "proj", "sess-fable", "subagents");
  const opusDir = join(cfg, "projects", "proj", "sess-opus", "subagents");
  mkdirSync(fableDir, { recursive: true });
  mkdirSync(opusDir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-fable.jsonl"), '{"model":"claude-fable-5"}\n');
  writeFileSync(join(cfg, "projects", "proj", "sess-opus.jsonl"), '{"model":"claude-opus-4-8"}\n');
  writeFileSync(join(fableDir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n"); // routed down
  writeFileSync(join(opusDir, "agent-b.jsonl"), usageLine("claude-opus-4-8", 3000) + "\n");  // at tier
  try {
    const out = run(["tokens", "--session", "fable"], cfg);
    assert.match(out, /100%\) processed on a lower tier/);
    // The flattering slice never appears alone: 1000 of 4000 unfiltered.
    assert.match(out, /Across ALL sessions, unfiltered: 25% of 4k comparable tokens/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a non-agent .jsonl under subagents/ counts as neither population", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-fable-5", 5000) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  // Under subagents/ but not agent-*: must not be mistaken for a main session,
  // or a stray sidecar would inflate the denominator it is measured against.
  writeFileSync(join(dir, "scratch.jsonl"), usageLine("claude-opus-5", 999999) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Main sessions \(not routable\): 5k across 1 sessions/);
    assert.doesNotMatch(out, /opus-5/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a sidecar .jsonl beside subagents/ is not counted as a main session", () => {
  const cfg = freshConfigDir();
  const sess = join(cfg, "projects", "proj", "sess-1");
  mkdirSync(join(sess, "subagents"), { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-fable-5", 5000) + "\n");
  writeFileSync(join(sess, "subagents", "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  // Sibling of subagents/, inside the session dir - a journal or scratch file.
  // Only the transcript one level up is a session; anything deeper is not.
  writeFileSync(join(sess, "journal.jsonl"), usageLine("claude-opus-5", 999999) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Main sessions \(not routable\): 5k across 1 sessions/);
    assert.doesNotMatch(out, /opus-5/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("--session scopes the main-session denominator too", () => {
  const cfg = freshConfigDir();
  const fableDir = join(cfg, "projects", "proj", "sess-fable", "subagents");
  const opusDir = join(cfg, "projects", "proj", "sess-opus", "subagents");
  mkdirSync(fableDir, { recursive: true });
  mkdirSync(opusDir, { recursive: true });
  // Both main transcripts carry usage, so the filter - not an empty read - is
  // what decides which one reaches the denominator.
  writeFileSync(join(cfg, "projects", "proj", "sess-fable.jsonl"), usageLine("claude-fable-5", 4000) + "\n");
  writeFileSync(join(cfg, "projects", "proj", "sess-opus.jsonl"), usageLine("claude-opus-4-8", 8000) + "\n");
  writeFileSync(join(fableDir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  writeFileSync(join(opusDir, "agent-b.jsonl"), usageLine("claude-opus-4-8", 3000) + "\n");
  try {
    const out = run(["tokens", "--session", "fable"], cfg);
    // Only the fable session's 4k, never the opus session's 8k.
    assert.match(out, /Main sessions \(not routable\): 4k across 1 sessions/);
    assert.match(out, /Subagents are 20% of the 5k total/);
    assert.doesNotMatch(out, /opus-4-8\s+8k/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens reaches Workflow-spawned agents nested under subagents/workflows/", () => {
  const cfg = freshConfigDir();
  const wfDir = join(cfg, "projects", "proj", "sess-1", "subagents", "workflows", "wf_abc123");
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-4-8"}\n');
  writeFileSync(join(wfDir, "agent-1.jsonl"), usageLine("claude-sonnet-5", 3000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    // The workflow agent is found (deep walk) AND attributed to its parent
    // session (opus), so its sonnet volume counts as routed down.
    assert.match(out, /sonnet-5/);
    assert.match(out, /opus-4-8: [\s\S]*100% below session tier/);
    // --session filter drops the whole session's agents.
    assert.match(run(["tokens", "--session", "fable"], cfg), /No subagent transcripts found[\s\S]*fable sessions/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

// One assistant API response is written as one JSONL line PER CONTENT BLOCK,
// every line repeating the same usage with only output_tokens climbing to its
// final value on the last line. Counting lines instead of responses is what
// multiplied real volume 2-3x, so these two pin the dedup.
const blockLine = (id, model, usage, ts) =>
  JSON.stringify({ timestamp: new Date(ts).toISOString(), message: { id, model, usage } });

test("one API response written as several content-block lines is counted once", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const u = (out) => ({ input_tokens: 10, output_tokens: out, cache_read_input_tokens: 39094, cache_creation_input_tokens: 0 });
  // The output snapshots are far apart on purpose: the report rounds to 0.1M,
  // so only a wide spread makes "final value, not the sum" visible in the row.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-4-8"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), [999e3, 999e3, 1e6]
    .map((out) => blockLine("msg_x", "claude-sonnet-5", u(out), now)).join("\n") + "\n");
  try {
    const out = run(["tokens"], cfg);
    // 10 + 39094 counted once (39k), not three times (117k), and the output
    // column shows the final snapshot (1.0M), not the sum of the three (3.0M).
    assert.match(out, /sonnet-5[^\n]*\s39k \(100%\)\s+1 agents, out 1\.0M/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("lines of one message straddling the window boundary count once, in the window of the last line", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  const HOUR = 3600e3, DAY = 24 * HOUR;
  const histEnd = Date.now() - 7 * DAY; // end of the --days 7 --ago 7 window
  const u = { input_tokens: 5000, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-4-8"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"),
    blockLine("msg_y", "claude-sonnet-5", u, histEnd - HOUR) + "\n" +
    blockLine("msg_y", "claude-sonnet-5", u, histEnd + HOUR) + "\n");
  try {
    // Dedup runs before the window filter, so the response belongs to the
    // window holding its LAST line - counted there once, and nowhere else.
    assert.match(run(["tokens", "--days", "7", "--ago", "7"], cfg), /No subagent transcripts found/);
    assert.match(run(["tokens"], cfg), /sonnet-5[^\n]*\s5k \(100%\)\s+1 agents, out 10/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});


test("tokens falls back to the transcript tail when the head names no model", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // A head larger than the 256KB read window that names no model: the first
  // assistant message lands past it, exactly as in real multi-MB sessions,
  // which used to drop the whole session out of the routed-down math.
  const pad = JSON.stringify({ type: "user", filler: "x".repeat(300000) });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), pad + "\n" + usageLine("claude-opus-5", 5000) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /opus-5: 1k across 1 agents - 100% below session tier/);
    assert.doesNotMatch(out, /session unknown/);
    // The footer must name the fallback ladder that got there: no sidecar, no
    // usable timestamp, so the transcript head - and here its tail.
    assert.match(out, /or its tail, when the head names no model at all/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

// Cost fixtures carry every token type, because the whole point is that they
// price differently: a flat volume multiply would be wrong by a large factor
// when cache reads dominate, which they do in real transcripts.
const costLine = (model, { input = 0, out = 0, cacheRead = 0, cw5 = 0, cw1h = 0 }) =>
  JSON.stringify({
    message: {
      model,
      usage: {
        input_tokens: input,
        output_tokens: out,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cw5 + cw1h,
        ...(cw5 || cw1h ? { cache_creation: { ephemeral_5m_input_tokens: cw5, ephemeral_1h_input_tokens: cw1h } } : {}),
      },
    },
  });

test("cost prices every token type at its own documented rate", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  // Counts are deliberately DISTINCT per type. With an equal count everywhere
  // the total is invariant under any permutation of the caching multipliers, so
  // swapping 0.1 and 1.25 would still print the expected figure - a green test
  // that identifies nothing. At 1M/2M/4M/8M each rate is separably pinned.
  // Haiku 4.5, $1/MTok input and $5/MTok output:
  //   1M base           x1      = $1.00
  //   2M cache read     x0.1    = $0.20
  //   4M 5m write       x1.25   = $5.00
  //   8M 1h write       x2      = $16.00
  //   1M output         @$5     = $5.00   -> $27.20
  writeFileSync(join(dir, "agent-a.jsonl"),
    costLine("claude-haiku-4-5", { input: 1e6, cacheRead: 2e6, cw5: 4e6, cw1h: 8e6, out: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$27\.20/);
    // The same counts on Opus 5 ($5/$25) come to $136.00 - what the
    // counterfactual has to show for the difference to mean anything.
    assert.match(out, /had every subagent inherited its session model\s+\$136\.00/);
    assert.match(out, /difference\s+\$108\.80/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("fable-5.1 cache reads price at 0.025x, sonnet-5 stays at $2/$10", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  // Fable 5.1 cache read: 1M x 0.025 x $10/MTok = $0.25 (vs $1.00 at the 0.1x
  // every other model gets). Sonnet 5: 1M base input x $2/MTok = $2.00, the
  // permanent rate - the scheduled 2026-09-01 increase to $3/$15 was called off.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-fable-5-1", { cacheRead: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-sonnet-5", { input: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$2\.25/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("opus-5.5 prices at $4/$20 with cache reads at 0.05x, not the opus-5 row", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-fable-5-1", 1) + "\n");
  // 1M input $4 + 1M cache read $0.20 + 1M 5m write $5 + 1M 1h write $8 + 1M output $20 = $37.20
  writeFileSync(join(dir, "agent-a.jsonl"),
    costLine("claude-opus-5-5", { input: 1e6, cacheRead: 1e6, cw5: 1e6, cw1h: 1e6, out: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$37\.20/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("fable-5.2 prices at $8/$40 with cache reads at 0.025x, not the fable-5 row", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5-5", 1) + "\n");
  // 1M input $8 + 1M cache read $0.20 + 1M 5m write $10 + 1M 1h write $16 + 1M output $40 = $74.20,
  // plus Mythos 5.2's 1M cache read $0.20 = $74.40.
  writeFileSync(join(dir, "agent-a.jsonl"),
    costLine("claude-fable-5-2", { input: 1e6, cacheRead: 1e6, cw5: 1e6, cw1h: 1e6, out: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-mythos-5-2", { cacheRead: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$74\.40/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a dated fable-5 id is not mistaken for fable-5.2", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5-5", 1) + "\n");
  // fable-5 row: 1M cache read x 0.1 x $10 = $1.00 each (the 5.2 row would give $0.20).
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-fable-5-20260415", { cacheRead: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-mythos-5-20260415", { cacheRead: 1e6 }) + "\n");
  try {
    assert.match(run(["tokens"], cfg), /as it ran\s+\$2\.00/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

// Haiku 5.5 bills each request on the $0.10/$0.50 card up to 100K prompt tokens
// and on $0.50/$2.50 above. 100 identical lines with no message.id are 100
// requests, which lifts per-request cents to a figure the report prints exactly.
const haiku55Requests = (n, usage) => Array(n).fill(costLine("claude-haiku-5-5", usage)).join("\n") + "\n";
const tokensForHaiku55 = (body) => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), body);
  try { return run(["tokens"], cfg); } finally { rmSync(cfg, { recursive: true, force: true }); }
};

test("haiku-5.5 prices each request of a loop on its own card by prompt length", () => {
  // 100 x 60K in + 20K out on the base card: $0.006 + $0.010 = $1.60
  // 100 x 150K in + 20K out on the long card: $0.075 + $0.050 = $12.50
  const out = tokensForHaiku55(
    haiku55Requests(100, { input: 60000, out: 20000 }) + haiku55Requests(100, { input: 150000, out: 20000 }));
  assert.match(out, /as it ran\s+\$14\.10/);
  // Opus 5 has no long card: 21M in x $5 + 4M out x $25 = $205.00, the totals
  // untouched by the split.
  assert.match(out, /had every subagent inherited its session model\s+\$205\.00/);
});

test("haiku-5.5 at exactly 100K prompt tokens stays on the base card", () => {
  // 100 x 100K in at $0.10/MTok = $1.00 (the long card would be $5.00).
  assert.match(tokensForHaiku55(haiku55Requests(100, { input: 100000 })), /as it ran\s+\$1\.00/);
});

test("haiku-5.5 cache reads and writes count toward the 100K threshold", () => {
  // 10K input alone is under the threshold; with 100K cache reads and 8K 5m
  // writes the prompt is 118K, so all three bill on the long card:
  // 10K x $0.50 + 100K x $0.05 + 8K x $0.625 = $0.015 per request, $1.50 for 100.
  // On the base card it would be $0.30.
  assert.match(tokensForHaiku55(haiku55Requests(100, { input: 10000, cacheRead: 100000, cw5: 8000 })), /as it ran\s+\$1\.50/);
});

test("a cache-write bucket this code has never heard of is still charged", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-haiku-4-5", 1) + "\n");
  // A breakdown that does not add up to the flat total, as a new TTL bucket
  // upstream would produce. Taking only the known buckets would drop 2M tokens
  // out of both volume and cost; the remainder goes to the cheapest rate.
  // 1M 5m at 1.25x = $1.25, 1M 1h at 2x = $2.00, 2M remainder at 1.25x = $2.50.
  writeFileSync(join(dir, "agent-a.jsonl"), JSON.stringify({
    message: {
      model: "claude-haiku-4-5",
      usage: {
        input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0,
        cache_creation_input_tokens: 4e6,
        cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 1e6, ephemeral_24h_input_tokens: 2e6 },
      },
    },
  }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$5\.75/);
    // And the tokens are not missing from the volume either.
    assert.match(out, /haiku-4-5\s+#+\s+4\.0M/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a difference that goes negative reads as a negative amount", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // Deliberate above-tier work: a fable subagent from an opus session, which the
  // README describes doing on purpose. The counterfactual is then CHEAPER than
  // what ran, and "$-x" would be a formatting bug on a documented case.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-fable-5", { input: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$10\.00/);
    assert.match(out, /difference\s+-\$5\.00/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("unpriced subagents still get their main-session cost and their declaration", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // Priced main session, entirely unpriced subagents: gating the section on the
  // subagent figure alone would drop both the main-session row and the promise
  // that unpriced volume is always declared rather than counted as free.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), costLine("claude-opus-5", { input: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-zephyr-1", { input: 3e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /main sessions, same rates \(not routable\)\s+\$5\.00/);
    assert.match(out, /3\.0M tokens ran on a model absent from the price table/);
    // No subagent volume could be priced, so the three subagent rows stay out.
    assert.doesNotMatch(out, /as it ran/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

// Every model-keyed table must agree with TIER_PATTERNS about which models
// exist. They stay separate tables on purpose - tier is a property of the
// family, effort support and price are properties of the version - so this is
// the coupling that replaces merging them. Returns the families it parsed so a
// caller can make further assertions about the same rows.
function assertRankable(tableName, minFamilies, tableFile = SCRIPT) {
  const src = readFileSync(SCRIPT, "utf-8");
  const rows = readFileSync(tableFile, "utf-8").match(new RegExp(`const ${tableName} = \\[([\\s\\S]*?)^\\];`, "m"))[1];
  const families = [...rows.matchAll(/\[\/([^/]+)\//g)].flatMap((m) => m[1].split("|"));
  assert.ok(families.length >= minFamilies, `expected the documented ${tableName} list, parsed ${families.length}`);
  const tiers = readFileSync(TIERS_FILE, "utf-8").match(/const TIER_PATTERNS = \[([\s\S]*?)\]\r?\n/)[1];
  for (const family of families) {
    const ranked = [...tiers.matchAll(/\/([^/]+)\//g)]
      .some((m) => m[1].split("|").some((p) => new RegExp(p).test(`claude-${family}`)));
    assert.ok(ranked, `${family} is in ${tableName} but has no tier in TIER_PATTERNS`);
  }
  return { src, rows };
}

test("every model in the price table is rankable by the tier table", () => {
  // A model that can be priced but not ranked would be counted in the cost
  // figures while sitting outside the routed-down math.
  assertRankable("PRICES", 8, PRICES_FILE);
});

test("a cache write with no TTL breakdown is charged at the cheaper rate", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-haiku-4-5", 1) + "\n");
  // Only the flat cache_creation_input_tokens, as older lines carry: 1M at the
  // 5-minute rate is $1.25, not the $2.00 the 1-hour rate would guess.
  writeFileSync(join(dir, "agent-a.jsonl"), JSON.stringify({
    message: { model: "claude-haiku-4-5", usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 1e6 } },
  }) + "\n");
  try {
    assert.match(run(["tokens"], cfg), /as it ran\s+\$1\.25/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("volume on a model absent from the price table is excluded, not zeroed", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-haiku-4-5", { input: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-zephyr-1", { input: 5e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    // Only the priced agent reaches the figure, and the rest is declared.
    assert.match(out, /as it ran\s+\$1\.00/);
    assert.match(out, /5\.0M tokens ran on a model absent from the price table/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a window with nothing priceable says so instead of showing figures", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), costLine("claude-zephyr-1", { input: 1e6 }) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-zephyr-1", { input: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    // Silence would read as "routing cost nothing". The declaration is the
    // answer; a dollar row would be a fabrication.
    assert.match(out, /2\.0M tokens ran on a model absent from the price table/);
    assert.doesNotMatch(out, /\$\d/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("the price table is stamped with the date it was transcribed", () => {
  // The figure is only as good as the stamp beside it, so the stamp has to be
  // in the output rather than a comment somebody has to go and find.
  const asof = readFileSync(PRICES_FILE, "utf-8").match(/const PRICES_ASOF = "(\d{4}-\d{2}-\d{2})"/)[1];
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-haiku-4-5", { input: 1e6 }) + "\n");
  try {
    assert.match(run(["tokens"], cfg), new RegExp(`rates as of ${asof}`));
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("the not-comparable note names the unreadable-session cause, not just the tier table", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // No parent sess-1.jsonl at all: the session model cannot be read, which
  // extending TIER_PATTERNS would never have fixed.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /no model could be read from the parent session transcript/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a mixed row counts out of the judged entries, not the raw total", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  // One row key - same agent, same model= suffix - dispatched from three
  // sessions on different tiers, which is the only way a row can be mixed.
  writeLog(cfg, [
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-5" },   // down
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-sonnet-5" }, // at
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-zephyr-9" }, // unknown
  ]);
  try {
    const out = run(["report"], cfg);
    // The headline excluded the unknown entry, so the row must too: "1 of 3"
    // described a population nothing else on screen agreed with.
    assert.match(out, /\[1 of 2 down\]/);
    assert.doesNotMatch(out, /\[1 of 3 down\]/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("one transcript is one agent even when its volume splits across models", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  // One agent, two models in its own transcript - a mid-run fallback. Counting
  // inside the per-model loop reported this as 2 agents, more agents than
  // transcripts on disk.
  writeFileSync(
    join(dir, "agent-a.jsonl"),
    usageLine("claude-sonnet-5", 1000) + "\n" + usageLine("claude-haiku-4-5", 1000) + "\n"
  );
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /opus-5: [\d.]+k across 1 agents/);
    assert.doesNotMatch(out, /across 2 agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an unpriceable SESSION model is declared as such, not as an unpriced agent model", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // Session on a model with no price row; the agent's own model is priced.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-zephyr-9", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-sonnet-5", { input: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /ran on a priced model but under a session model that could not be priced/);
    // The old wording was simply false for this volume: sonnet-5 is in the table.
    assert.doesNotMatch(out, /1\.0M tokens ran on a model absent from the price table/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

const manifestVersion = () =>
  JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ".claude-plugin", "plugin.json"), "utf-8")
  ).version;

test("both reports stamp the plugin version from the manifest", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", model: "sonnet", session: "claude-opus-5" }]);
  // Read the version rather than hardcoding it: this asserts the WIRING - that
  // the script resolves the manifest next to itself - and cannot go stale at the
  // next release the way a literal would.
  const stamp = "model-routing " + manifestVersion();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-opus-5", 1) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  try {
    assert.ok(run(["report"], cfg).split("\n")[0].endsWith(stamp), "report header must end with the version stamp");
    assert.ok(run(["tokens"], cfg).split("\n")[0].endsWith(stamp + ":"), "tokens header must end with the version stamp");
    // The three empty-data paths matter most: they are what people screenshot
    // when something looks wrong, and "which version wrote this" is the first
    // question those reports have to answer.
    assert.ok(run(["report", "--days", "1", "--ago", "9000"], cfg).includes(stamp), "empty report must carry it");
    const noTranscripts = run(["tokens"], freshConfigDir());
    assert.ok(noTranscripts.includes(stamp), "the no-transcripts message must carry it too");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an unreadable manifest costs the stamp, not the report", () => {
  // The script copied away from its manifest: the version cannot be resolved,
  // and the report must still print - not crash, and not say "undefined".
  const dir = mkdtempSync(join(tmpdir(), "mr-noman-"));
  const script = join(dir, "dispatch-counter.mjs");
  writeFileSync(script, readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dispatch-counter.mjs")));
  mkdirSync(join(dir, "lib"));
  for (const f of readdirSync(LIB_DIR).filter((f) => !f.endsWith(".test.mjs"))) writeFileSync(join(dir, "lib", f), readFileSync(join(LIB_DIR, f)));
  const cfg = freshConfigDir();
  writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", model: "sonnet", session: "claude-opus-5" }]);
  try {
    const out = execFileSync(process.execPath, [script, "report"], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_PLUGIN_DATA: join(cfg, "plugin-data"), CLAUDE_CODE_SUBAGENT_MODEL: "" },
      cwd: cfg,
      encoding: "utf-8",
    });
    assert.match(out, /^Model routing report - 7d\n/);
    assert.doesNotMatch(out, /undefined|null/);
  } finally {
    rmSync(cfg, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- By-agent attribution (agent-<id>.meta.json sidecars) -------------------

const metaFor = (dir, id, agentType, model) =>
  writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType, ...(model ? { model } : {}), spawnDepth: 1 }));

test("tokens attributes volume to the agent type that ran it", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 3000) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "sonnet");
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-haiku-4-5", 1000) + "\n");
  metaFor(dir, "b", "model-routing:test-runner");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /By agent - which role processed the volume:/);
    assert.match(out, /model-routing:implementer\s+1 agent on sonnet-5/);
    assert.match(out, /model-routing:test-runner\s+1 agent on haiku-4-5/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("sonnet-5.5 prices at $2/$10 with cache reads at 0.05x, not the sonnet-5 row", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), usageLine("claude-fable-5-1", 1) + "\n");
  // 1M input $2 + 1M cache read $0.10 + 1M 5m write $2.50 + 1M 1h write $4 + 1M output $10 = $18.60
  writeFileSync(join(dir, "agent-a.jsonl"),
    costLine("claude-sonnet-5-5", { input: 1e6, cacheRead: 1e6, cw5: 1e6, cw1h: 1e6, out: 1e6 }) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$18\.60/);
    assert.match(out, /sonnet-5-5/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("the by-agent section still prints when every sidecar is missing", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    // Total sidecar failure is the case this section most needs to announce:
    // it means the undocumented file moved. Printing nothing would look
    // identical to a build that never had the feature.
    assert.match(out, /By agent - which role processed the volume:/);
    assert.match(out, /2 transcripts had no readable agent-<id>\.meta\.json sidecar/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a transcript with no sidecar keeps its volume and is declared", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  metaFor(dir, "a", "model-routing:scout", "sonnet");
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n"); // no sidecar
  writeFileSync(join(dir, "agent-c.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  writeFileSync(join(dir, "agent-c.meta.json"), "{ not json");
  try {
    const out = run(["tokens"], cfg);
    // Both unattributed transcripts stay in every total: 3k, three agents.
    assert.match(out, /sonnet-5\s+#+\s+3k \(100%\)  3 agents/);
    assert.match(out, /2 transcripts had no readable agent-<id>\.meta\.json sidecar/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an oversized sidecar is skipped, not read", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  // Valid JSON naming a real agent type, but padded past the size cap: a
  // sidecar is a few hundred bytes, and reading a huge one can exhaust memory
  // before any catch preserves the report.
  writeFileSync(join(dir, "agent-a.meta.json"), JSON.stringify({ agentType: "model-routing:scout", pad: "x".repeat(70000) }));
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /1 transcript had no readable agent-<id>\.meta\.json sidecar/);
    assert.doesNotMatch(out, /model-routing:scout/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

// --- Dispatch-time attribution (sidecar toolUseId -> assistant message) -----

const assistantLine = (model, ts, content, input = 0) =>
  JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: { model, content, usage: { input_tokens: input, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  });
const agentUsageLine = (model, ts, input) =>
  JSON.stringify({ type: "assistant", timestamp: ts, message: { model, usage: { input_tokens: input, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

test("an agent is attributed to the model that dispatched it, not the session head", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // The session STARTED on opus and switched to fable before dispatching, the
  // exact shape that used to send half a real 7d sample to the wrong model.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-opus-5", iso(3600e3), [{ type: "text", text: "x" }], 5000) + "\n"
    + assistantLine("claude-fable-5-1", iso(1800e3), [{ type: "tool_use", id: "toolu_1", name: "Agent", input: {} }], 100) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  writeFileSync(join(dir, "agent-a.meta.json"), JSON.stringify({ agentType: "model-routing:scout", toolUseId: "toolu_1", spawnDepth: 1 }));
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /fable-5-1: 1k across 1 agents/);
    assert.doesNotMatch(out, /opus-5: \S+ across \d+ agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a nested agent is attributed through its parent agent's transcript", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-fable-5-1", iso(3600e3), [{ type: "tool_use", id: "toolu_1", name: "Agent", input: {} }], 100) + "\n");
  // The dispatching tool_use for a spawnDepth-2 agent lives in the DISPATCHING
  // AGENT's transcript, so the session index alone can never resolve it.
  writeFileSync(join(dir, "agent-a.jsonl"),
    assistantLine("claude-sonnet-5", iso(1800e3), [{ type: "tool_use", id: "toolu_2", name: "Agent", input: {} }], 1000) + "\n");
  writeFileSync(join(dir, "agent-a.meta.json"), JSON.stringify({ agentType: "model-routing:scout", toolUseId: "toolu_1", spawnDepth: 1 }));
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-haiku-4-5", 2000) + "\n");
  writeFileSync(join(dir, "agent-b.meta.json"), JSON.stringify({ agentType: "model-routing:test-runner", toolUseId: "toolu_2", parentAgentId: "a", spawnDepth: 2 }));
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /sonnet-5: 2k across 1 agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("without a sidecar match, the model in effect at the agent's first timestamp wins", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // opus first, fable later, and the agent starts between them: the switch
  // happened AFTER this dispatch, so the tail model must not claim it.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-opus-5", iso(3600e3), [{ type: "text", text: "x" }], 100) + "\n"
    + assistantLine("claude-fable-5-1", iso(600e3), [{ type: "text", text: "y" }], 100) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), agentUsageLine("claude-sonnet-5", iso(1800e3), 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /opus-5: 1k across 1 agents/);
    assert.doesNotMatch(out, /fable-5-1: \S+ across \d+ agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a first line longer than 8 KB still yields the launch timestamp", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // Head says fable, the timeline at launch says opus: a launch timestamp lost
  // in a long first line would fall through to the head and name fable.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-fable-5-1", iso(3600e3), [{ type: "text", text: "x" }], 100) + "\n"
    + assistantLine("claude-opus-5", iso(2400e3), [{ type: "text", text: "y" }], 100) + "\n");
  // A 20 KB prompt BEFORE the timestamp, the shape a real first line has.
  const first = JSON.stringify({ type: "user", message: { role: "user", content: "p".repeat(20000) }, timestamp: iso(1800e3) });
  writeFileSync(join(dir, "agent-a.jsonl"), first + "\n" + agentUsageLine("claude-sonnet-5", iso(1790e3), 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /opus-5: 1k across 1 agents/);
    assert.doesNotMatch(out, /fable-5-1: \S+ across \d+ agents/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a synthetic assistant line never becomes the session model", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // "<synthetic>" is a harness placeholder, not a model the session ran on, and
  // it is the LAST line before the launch - exactly where the timeline fallback
  // would otherwise pick it up.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-opus-5", iso(3600e3), [{ type: "text", text: "x" }], 100) + "\n"
    + assistantLine("<synthetic>", iso(1800e3), [{ type: "text", text: "y" }], 100) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), agentUsageLine("claude-sonnet-5", iso(900e3), 1000) + "\n");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /opus-5: 1k across 1 agents/);
    assert.doesNotMatch(out, /<synthetic>/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("--session scopes the main-session denominator per line model", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  // One transcript, two models: attributing agents at dispatch time means the
  // filter can no longer take or drop a whole switched session at once.
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"),
    assistantLine("claude-fable-5-1", iso(3600e3), [{ type: "tool_use", id: "toolu_1", name: "Agent", input: {} }], 4000) + "\n"
    + usageLine("claude-opus-5", 8000) + "\n");
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 1000) + "\n");
  writeFileSync(join(dir, "agent-a.meta.json"), JSON.stringify({ agentType: "model-routing:scout", toolUseId: "toolu_1", spawnDepth: 1 }));
  try {
    const out = run(["tokens", "--session", "fable"], cfg);
    assert.match(out, /Main sessions \(not routable\): 4k across 1 sessions/);
    assert.doesNotMatch(out, /opus-5\s+8k/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

function hook({ session = "claude-opus-5-5", agent = "general-purpose", model, id = "toolu_1", spawn, old, env, config, spawnAgent } = {}) {
  const cfg = freshConfigDir();
  const data = join(cfg, "plugin-data");
  mkdirSync(join(data, "spawns"), { recursive: true });
  const transcript = join(cfg, "session.jsonl");
  writeFileSync(transcript, JSON.stringify({ model: session }) + "\n");
  if (config) writeFileSync(join(data, "config.json"), JSON.stringify(config));
  if (spawn) writeFileSync(join(data, "spawns", "toolu_1.json"), JSON.stringify({ model: spawn, ts: Date.now(), ...(spawnAgent ? { agent: spawnAgent } : {}) }));
  for (const [name, ts] of Object.entries(old ?? {})) writeFileSync(join(data, "spawns", name), JSON.stringify({ model: "x", ts }));
  const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: id, tool_input: { subagent_type: agent, ...(model ? { model } : {}) }, transcript_path: transcript, cwd: cfg }), env);
  const log = readFileSync(join(data, "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
  return { cfg, data, out, log };
}

test("hook logs into the plugin data dir and creates nothing under the config dir", () => {
  const r = hook();
  try {
    assert.equal(r.log.length, 1);
    assert.deepEqual(readdirSync(r.cfg).filter((n) => n === "model-routing"), []);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("hook without CLAUDE_PLUGIN_DATA logs nothing", () => {
  const cfg = freshConfigDir();
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: {} }), { CLAUDE_PLUGIN_DATA: "" });
    assert.deepEqual(readdirSync(cfg), []);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a spawn record for the event's tool_use_id sets ran and is consumed; no advice when the default already lowered the model", () => {
  const r = hook({ spawn: "claude-sonnet-5-5" });
  try {
    assert.equal(r.log[0].ran, "claude-sonnet-5-5");
    assert.equal(r.out, "");
    assert.deepEqual(readdirSync(join(r.data, "spawns")), []);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("with a spawn record at the session tier the 0.20.1 warning shows", () => {
  const r = hook({ spawn: "claude-opus-5-5" });
  try { assert.match(r.out, /a bare general-purpose dispatch runs on opus-5-5/); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("the warning names the recorded model: a fable Explore record, and a same-tier other version", () => {
  const f = hook({ spawn: "claude-fable-5-5", session: "claude-fable-5-5", agent: "Explore" });
  try { assert.match(f.out, /a bare Explore dispatch runs on fable-5-5.*or \\"fable\\"/); } finally { rmSync(f.cfg, { recursive: true, force: true }); }
  const v = hook({ spawn: "claude-opus-4-8" });
  try { assert.match(v.out, /runs on opus-4-8/); } finally { rmSync(v.cfg, { recursive: true, force: true }); }
});

test("with a spawn record the warning is silenced by bareDispatch off and by exempt", () => {
  for (const config of [{ bareDispatch: "off" }, { exempt: ["general-purpose"] }]) {
    const r = hook({ spawn: "claude-opus-5-5", config });
    try { assert.equal(r.out, "", JSON.stringify(config)); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("the spawn record's effective agent is logged and judged for exempt, not the original", () => {
  const above = { spawn: "claude-opus-4-8", session: "claude-sonnet-5-5", agent: "model-routing:implementer", spawnAgent: "model-routing:reviewer" };
  const a = hook({ ...above, config: { exempt: ["reviewer"] } });
  try {
    assert.equal(a.log[0].agent, "model-routing:reviewer");
    assert.equal(a.out, "");
  } finally { rmSync(a.cfg, { recursive: true, force: true }); }
  const b = hook({ ...above, spawnAgent: undefined, config: { exempt: ["reviewer"] } });
  try {
    assert.equal(b.log[0].agent, "model-routing:implementer");
    assert.match(b.out, /above the session model/);
  } finally { rmSync(b.cfg, { recursive: true, force: true }); }
});

test("an unsafe tool_use_id is sanitised the way the mod writes it", () => {
  const cfg = freshConfigDir();
  const data = join(cfg, "plugin-data");
  mkdirSync(join(data, "spawns"), { recursive: true });
  writeFileSync(join(data, "spawns", "a_b_c.json"), JSON.stringify({ model: "claude-haiku-5-5", ts: Date.now() }));
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: "a/b.c", tool_input: {} }));
    assert.equal(JSON.parse(readFileSync(join(data, "dispatches.jsonl"), "utf-8")).ran, "claude-haiku-5-5");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a spawn record above the session model gets the above-session notice", () => {
  const r = hook({ spawn: "claude-opus-4-8", session: "claude-sonnet-5-5", agent: "model-routing:reviewer" });
  try {
    assert.match(JSON.parse(r.out).systemMessage, /^model-routing: model-routing:reviewer ran on opus-4-8, above the session model sonnet-5-5/);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("no spawn record, bare general-purpose on an opus session: fallback advice names sonnet", () => {
  const r = hook();
  try {
    assert.equal(r.log[0].ran, undefined);
    assert.match(JSON.parse(r.out).systemMessage, /^model-routing: a general-purpose dispatch with no model runs on opus-5-5\. Pass model "sonnet" for ordinary work, or "opus" when the task needs that reasoning\.$/);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("no advice with a model param, on a sonnet session, or under the env default", () => {
  for (const o of [{ model: "sonnet" }, { session: "claude-sonnet-5-5" }, { env: { CLAUDE_CODE_SUBAGENT_MODEL: "haiku" } }]) {
    const r = hook(o);
    try { assert.equal(r.out, ""); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("no spawn record: inherit and 0 in the env silence the advice as they skip the mod, and are not reported", () => {
  for (const env of [{ CLAUDE_CODE_SUBAGENT_MODEL: "inherit" }, { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "0" }]) {
    const r = hook({ env });
    try {
      assert.equal(r.out, "");
      assert.equal(r.log[0].env, undefined);
      assert.equal(r.log[0].envForce, undefined);
    } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("fallback advice skips a user agent named like a built-in that sets a model", () => {
  const cfg = freshConfigDir();
  mkdirSync(join(cfg, "agents"));
  writeFileSync(join(cfg, "agents", "gp.md"), "---\nname: general-purpose\nmodel: opus\n---\nbody\n");
  const transcript = join(cfg, "s.jsonl");
  writeFileSync(transcript, JSON.stringify({ model: "claude-opus-5-5" }) + "\n");
  try {
    assert.equal(run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "general-purpose" }, transcript_path: transcript, cwd: cfg })), "");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("no spawn record: a haiku-pinned project general-purpose gets no advice, nor does an event without cwd", () => {
  const cfg = freshConfigDir();
  const project = join(cfg, "repo", "sub");
  mkdirSync(join(cfg, "repo", ".claude", "agents"), { recursive: true });
  mkdirSync(project);
  writeFileSync(join(cfg, "repo", ".claude", "agents", "gp.md"), "---\nname: general-purpose\nmodel: haiku\n---\nbody\n");
  const transcript = join(cfg, "s.jsonl");
  writeFileSync(transcript, JSON.stringify({ model: "claude-opus-5-5" }) + "\n");
  try {
    for (const where of [{ cwd: project }, {}]) {
      assert.equal(run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "general-purpose" }, transcript_path: transcript, ...where })), "");
    }
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("no spawn record: the walk up from cwd skips the config dir, so an inherit user agent still gets advice", () => {
  const home = freshConfigDir();
  const cfg = join(home, ".claude");
  const work = join(home, "work");
  mkdirSync(join(cfg, "agents"), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(cfg, "agents", "helper.md"), "---\nname: helper\nmodel: inherit\n---\nbody\n");
  const transcript = join(cfg, "s.jsonl");
  writeFileSync(transcript, JSON.stringify({ model: "claude-opus-5-5" }) + "\n");
  try {
    const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "helper" }, transcript_path: transcript, cwd: work }), undefined, work);
    assert.match(out, /a helper dispatch with no model/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("stats and report count the legacy log ahead of the current one", () => {
  const cfg = freshConfigDir();
  const base = { agent: "general-purpose", model: null, session: "claude-opus-5-5", ran: "claude-sonnet-5-5" };
  writeLog(cfg, [{ ...base, ts: Date.now() }]);
  writeFileSync(join(cfg, "plugin-data", "dispatches-legacy.jsonl"), JSON.stringify({ ...base, ts: Date.now() - 2 * 86400e3 }) + "\n");
  try {
    assert.match(run(["stats"], cfg), /^routed-down: 1 today · 2 7d$/);
    assert.match(run(["report"], cfg), /2 of 2 dispatches/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("the hook prunes the legacy log to 30 days and deletes it once empty", () => {
  const r = hook();
  const legacy = join(r.data, "dispatches-legacy.jsonl");
  const old = { agent: "x", model: null, session: null, ts: Date.now() - 40 * 86400e3 };
  try {
    writeFileSync(legacy, [old, { ...old, ts: Date.now() - 86400e3 }].map((e) => JSON.stringify(e)).join("\n") + "\n");
    run([], r.cfg, JSON.stringify({ tool_name: "Agent", tool_input: {} }));
    assert.equal(readFileSync(legacy, "utf-8").trim().split("\n").length, 1);
    writeFileSync(legacy, JSON.stringify(old) + "\n");
    run([], r.cfg, JSON.stringify({ tool_name: "Agent", tool_input: {} }));
    assert.deepEqual(readdirSync(r.data).filter((n) => n.startsWith("dispatches-legacy")), []);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("spawn records older than 24h are pruned on the next hook run, fresh ones stay", () => {
  const r = hook({ old: { "stale.json": Date.now() - 25 * 3600e3, "fresh.json": Date.now() - 3600e3 } });
  try {
    assert.deepEqual(readdirSync(join(r.data, "spawns")), ["fresh.json"]);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("a logged ran drives stats and report: sonnet under opus is down, opus under sonnet is up", () => {
  const cfg = freshConfigDir();
  const base = { ts: Date.now(), agent: "general-purpose", model: null };
  writeLog(cfg, [{ ...base, session: "claude-opus-5-5", ran: "claude-sonnet-5-5" }]);
  try {
    assert.match(run(["stats"], cfg), /^routed-down: 1 today · 1 7d$/);
    assert.match(run(["report"], cfg), /1 of 1 dispatches \(100%\) ran on a lower tier[\s\S]*Ran cheaper[\s\S]*1  general-purpose/);
    writeLog(cfg, [{ ...base, session: "claude-sonnet-5-5", ran: "claude-opus-5-5" }]);
    assert.match(run(["stats"], cfg), /^routed-down: 0 today · 0 7d$/);
    const out = run(["report"], cfg);
    assert.match(out, /1 ran ABOVE the session tier/);
    assert.match(out, /Ran ABOVE the session tier:\n\s+1  general-purpose/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("fallback advice: Explore on fable reads opus and suggests haiku; claude suggests sonnet", () => {
  for (const [agent, session, runs, target] of [["Explore", "claude-fable-5-2", "opus", "haiku"], ["claude", "claude-opus-5-5", "opus-5-5", "sonnet"]]) {
    const r = hook({ agent, session });
    try {
      const msg = JSON.parse(r.out).systemMessage;
      assert.ok(msg.includes(`runs on ${runs}`), msg);
      assert.ok(msg.includes(`Pass model "${target}"`), msg);
    } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("fallback advice reaches a user agent with model: inherit, not one with a pin", () => {
  for (const [fm, expectAdvice] of [["model: inherit", true], ["model: haiku", false]]) {
    const cfg = freshConfigDir();
    mkdirSync(join(cfg, "agents"));
    writeFileSync(join(cfg, "agents", "mine.md"), `---\nname: mine\n${fm}\n---\nbody\n`);
    const transcript = join(cfg, "s.jsonl");
    writeFileSync(transcript, JSON.stringify({ model: "claude-opus-5-5" }) + "\n");
    try {
      const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "mine" }, transcript_path: transcript, cwd: cfg }));
      if (expectAdvice) assert.match(JSON.parse(out).systemMessage, /a mine dispatch with no model runs on opus-5-5\. Pass model "sonnet"/);
      else assert.equal(out, "");
    } finally { rmSync(cfg, { recursive: true, force: true }); }
  }
});

test("aboveSession off and exempt silence the notice, bareDispatch off and exempt silence the advice", () => {
  const above = { spawn: "claude-opus-4-8", session: "claude-sonnet-5-5", agent: "model-routing:reviewer" };
  for (const [o, config, silent] of [
    [above, {}, false],
    [above, { aboveSession: "off" }, true],
    [above, { exempt: ["reviewer"] }, true],
    [{}, { bareDispatch: "off" }, true],
    [{}, { bareDispatch: "deny" }, true],
    [{}, { exempt: ["general-purpose"] }, true],
    [{}, { bareDispatch: "warn" }, false],
  ]) {
    const r = hook({ ...o, config });
    try { assert.equal(r.out === "", silent, JSON.stringify(config)); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

function execRun(prompt, response) {
  const cfg = freshConfigDir();
  const data = join(cfg, "plugin-data");
  const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:cli-runner", prompt }, tool_response: response }));
  const stateFile = join(data, "routing-state.json");
  let state = null;
  try { state = JSON.parse(readFileSync(stateFile, "utf-8")); } catch {}
  return { cfg, out, state };
}
const textResponse = (text) => ({ status: "completed", agentType: "model-routing:cli-runner", content: [{ type: "text", text }] });
const EXEC_PROMPT = "model-routing-executor: codex\nRun this command exactly once.\ncodex exec hi";
const FAIL_NOTE = "model-routing: codex failed; the next call of this role goes to the next executor for 30 minutes.";

test("a failed executor run is marked for 30 minutes and announced", () => {
  const before = Date.now();
  const r = execRun(EXEC_PROMPT, textResponse("boom\nmodel-routing-exit: 1\n"));
  try {
    const until = r.state.failed.codex;
    assert.ok(until >= before + 30 * 60 * 1000 && until <= Date.now() + 30 * 60 * 1000);
    const o = JSON.parse(r.out);
    assert.equal(o.systemMessage, FAIL_NOTE);
    assert.equal(o.hookSpecificOutput.additionalContext, FAIL_NOTE);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("an ordinary agent whose prompt and output carry the markers writes no state and prints nothing", () => {
  for (const resp of [{ status: "completed", agentType: "general-purpose", content: [{ type: "text", text: "x\nmodel-routing-exit: 1" }] }, "x\nmodel-routing-exit: 1", { status: "completed", content: [{ type: "text", text: "x\nmodel-routing-exit: 1" }] }]) {
    const r = execRun(EXEC_PROMPT, resp);
    try { assert.equal(r.state, null); assert.equal(r.out, ""); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("an executor name with spaces is taken whole", () => {
  const r = execRun("model-routing-executor: review cli\nRun it.\nx", textResponse("boom\nmodel-routing-exit: 1"));
  try {
    assert.ok(r.state.failed["review cli"] > Date.now());
    assert.match(JSON.parse(r.out).systemMessage, /^model-routing: review cli failed;/);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("a failure that cannot be saved says so", () => {
  const cfg = freshConfigDir();
  const data = join(cfg, "plugin-data");
  mkdirSync(join(data, "routing-state.json"), { recursive: true });
  try {
    const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:cli-runner", prompt: EXEC_PROMPT }, tool_response: textResponse("model-routing-exit: 1") }));
    assert.equal(JSON.parse(out).systemMessage, "model-routing: codex failed, but the skip could not be saved; the next call may try it again.");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("exit 0, no exit line, or a non-executor prompt marks nothing and adds no line", () => {
  for (const [prompt, resp] of [
    [EXEC_PROMPT, textResponse("ok\nmodel-routing-exit: 0")],
    [EXEC_PROMPT, textResponse("model-routing-exit: 1\nmore text after")],
    [EXEC_PROMPT, textResponse("crashed")],
    ["plain task", textResponse("x\nmodel-routing-exit: 1")],
  ]) {
    const r = execRun(prompt, resp);
    try {
      assert.equal(r.state, null);
      assert.equal(r.out, "");
    } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

test("a failure mark keeps other state and appends to the existing notice", () => {
  const cfg = freshConfigDir();
  const data = join(cfg, "plugin-data");
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "routing-state.json"), JSON.stringify({ checks: {}, failed: { other: 5 }, chosen: {} }));
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:cli-runner", prompt: EXEC_PROMPT }, tool_response: textResponse("model-routing-exit: 3") }));
    const s = JSON.parse(readFileSync(join(data, "routing-state.json"), "utf-8"));
    assert.equal(s.failed.other, 5);
    assert.ok(s.failed.codex > Date.now());
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

function stopRun(agentType, prompt, last) {
  const cfg = freshConfigDir();
  const tp = join(cfg, "agent-1.jsonl");
  writeFileSync(tp, JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n" + JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: last }] } }) + "\n");
  const script = join(dirname(SCRIPT), "subagent-stop.mjs");
  const out = execFileSync(process.execPath, [script], {
    env: { ...process.env, CLAUDE_PLUGIN_DATA: join(cfg, "plugin-data") },
    input: JSON.stringify({ hook_event_name: "SubagentStop", agent_type: agentType, agent_transcript_path: tp, last_assistant_message: last }),
    encoding: "utf-8",
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(cfg, "plugin-data", "routing-state.json"), "utf-8")); } catch {}
  return { cfg, out, state };
}

test("SubagentStop marks a failed background cli-runner run", () => {
  const r = stopRun("model-routing:cli-runner", EXEC_PROMPT, "boom\nmodel-routing-exit: 1");
  try {
    assert.ok(r.state.failed.codex > Date.now());
    assert.equal(JSON.parse(r.out).systemMessage, FAIL_NOTE);
  } finally { rmSync(r.cfg, { recursive: true, force: true }); }
});

test("SubagentStop marks nothing for exit 0 or another agent type", () => {
  for (const [type, last] of [["model-routing:cli-runner", "ok\nmodel-routing-exit: 0"], ["model-routing:scout", "x\nmodel-routing-exit: 1"]]) {
    const r = stopRun(type, EXEC_PROMPT, last);
    try { assert.equal(r.state, null); assert.equal(r.out, ""); } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

const ROUTED = (code) => `model-routing-executor: failer\nRun this command exactly once and report its output, ending with a last line \`model-routing-exit: <code>\`:\necho boom; exit ${code}`;
const handbackResponse = (code) => ({ status: "completed", prompt: ROUTED(code), agentId: "adf4d14c670e49461", agentType: "model-routing:cli-runner", handback: "send", handbackReport: { text: `Exit code ${code}\nboom\nmodel-routing-exit: ${code}`, toolUseId: "toolu_01Rxq9jAnTYpYgWvAtbwNqnj" } });

test("PostToolUse reads the routed prompt and the handback report", () => {
  for (const [code, marked] of [[3, true], [0, false]]) {
    const r = execRun("List files.", handbackResponse(code));
    try {
      if (marked) assert.ok(r.state.failed.failer > Date.now());
      else { assert.equal(r.state, null); assert.equal(r.out, ""); }
    } finally { rmSync(r.cfg, { recursive: true, force: true }); }
  }
});

function handbackStop(withHandback) {
  const cfg = freshConfigDir();
  const tp = join(cfg, "agent-2.jsonl");
  const lines = [{ type: "user", message: { role: "user", content: ROUTED(3) } }];
  if (withHandback) lines.push({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_01Rxq9jAnTYpYgWvAtbwNqnj", name: "SubagentHandback", input: { message: "Exit code 3\nboom\nmodel-routing-exit: 3" } }] } });
  lines.push({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } });
  writeFileSync(tp, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  execFileSync(process.execPath, [join(dirname(SCRIPT), "subagent-stop.mjs")], {
    env: { ...process.env, CLAUDE_PLUGIN_DATA: join(cfg, "plugin-data") },
    input: JSON.stringify({ hook_event_name: "SubagentStop", agent_type: "model-routing:cli-runner", agent_transcript_path: tp, last_assistant_message: "Done." }),
    encoding: "utf-8",
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(cfg, "plugin-data", "routing-state.json"), "utf-8")); } catch {}
  return { cfg, state };
}

test("SubagentStop reads the SubagentHandback message, else last_assistant_message", () => {
  const a = handbackStop(true);
  try { assert.ok(a.state.failed.failer > Date.now()); } finally { rmSync(a.cfg, { recursive: true, force: true }); }
  const b = handbackStop(false);
  try { assert.equal(b.state, null); } finally { rmSync(b.cfg, { recursive: true, force: true }); }
});
