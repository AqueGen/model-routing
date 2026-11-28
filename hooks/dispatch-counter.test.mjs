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
    // CLAUDE_CODE_SUBAGENT_MODEL, CLAUDE_CODE_SUBAGENT_MODEL_FORCE and
    // CLAUDE_CODE_EFFORT_LEVEL are blanked by default so a developer's own
    // overrides cannot leak into the hermetic tests; set any via extraEnv.
    env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, CLAUDE_CODE_SUBAGENT_MODEL: "", CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "", CLAUDE_CODE_EFFORT_LEVEL: "", ...(extraEnv ?? {}) },
    // Default the working directory to the temp config dir, never the directory
    // the suite happens to run from: the hook reads <cwd>/.claude/settings*.json
    // for the session effort, so an ambient cwd would let a real settings file
    // two levels up decide a test outcome. Tests that need a specific project
    // cascade pass their own cwd.
    cwd: cwd ?? configDir,
    input: stdin ?? "",
    encoding: "utf-8",
  });
}

function freshConfigDir() {
  return mkdtempSync(join(tmpdir(), "mr-test-"));
}

function writeLog(configDir, entries) {
  const dir = join(configDir, "model-routing");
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

test("a user agent in <config>/agents with a model and effort pin is not a leak and not inheriting effort", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  mkdirSync(join(cfg, "agents"));
  writeFileSync(join(cfg, "agents", "my-reviewer.md"), "---\nname: my-reviewer\nmodel: sonnet\neffort: high\n---\nbody\n");
  writeLog(cfg, [
    { ts: now, agent: "my-reviewer", model: null, session: "claude-opus-5", effort: "high", effortFrom: "default" },
    { ts: now, agent: "general-purpose", model: null, session: "claude-opus-5", effort: "high", effortFrom: "default" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Ran cheaper[\s\S]*my-reviewer \(pin=sonnet\)/);
    assert.match(out, /Tier leaks: 1 of 1 dispatches on agent types with no MODEL pin this plugin knows/);
    assert.match(out, /Effort: 1 of 2 dispatches ran on an agent type carrying no EFFORT pin/);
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
    assert.match(out, /Tier leaks: 1 of 1 dispatches/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a curated foreign agent pin classifies like a bundled one, not a leak", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  // codex:codex-rescue pins sonnet in its own frontmatter (openai-codex
  // plugin) - this plugin cannot see that file, but FOREIGN_AGENT_PINS
  // records it by hand because it was the exact agent causing false leak
  // warnings before this test existed. A bare dispatch on an opus session
  // should route down on the strength of that known pin, the same as a
  // bundled agent, and must not count toward "tier leaks" at all.
  writeLog(cfg, [
    { ts: now, agent: "codex:codex-rescue", model: null, session: "claude-opus-5" },
    // A genuinely unpinned type, for contrast - this one SHOULD leak.
    { ts: now, agent: "general-purpose", model: null, session: "claude-opus-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /1 of 2 dispatches \(50%\) ran on a lower tier/);
    assert.match(out, /Ran cheaper[\s\S]*codex:codex-rescue \(pin=sonnet\)/);
    assert.match(out, /Tier leaks: 1 of 1 dispatches on agent types with no MODEL pin this plugin knows \(100%\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a foreign-pinned agent dispatched below its own pin is still called out", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  // Knowing a foreign pin has to cut both ways: if this plugin now credits
  // codex:codex-rescue with a sonnet pin for the routed-down math, a
  // dispatch that explicitly overrides it to haiku is undercutting a role
  // this plugin claims to understand, same as it would flag for its own
  // reviewer agent.
  writeLog(cfg, [{ ts: now, agent: "codex:codex-rescue", model: "haiku", session: "claude-opus-5" }]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Ran BELOW the agent's pin[\s\S]*codex:codex-rescue \(model=haiku, pin=sonnet\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a dispatch below its agent's pin is called out, not counted as a win", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // reviewer pins opus and the session IS opus, so haiku undercuts the role by
    // two tiers. Still cheaper than the session, which is why it would otherwise
    // have padded the routed-down figure.
    { ts: now, agent: "model-routing:reviewer", model: "haiku", session: "claude-opus-5" },
    // implementer pins sonnet: haiku is one tier under.
    { ts: now, agent: "model-routing:implementer", model: "haiku", session: "claude-opus-5" },
    // A legitimate cheap dispatch for contrast: unpinned agent, no floor.
    { ts: now, agent: "general-purpose", model: "haiku", session: "claude-opus-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /2 of the cheaper ones went BELOW their agent's own pin/);
    // Section-scoped assertions: a [\s\S]* reaching from one heading to the end
    // of the report would pass with the row in the wrong group, which is the
    // whole thing under test here.
    const sect = (title) => out.split(/\n(?=\S.*:$)/m).find((s) => s.startsWith(title)) ?? "";
    const under = sect("Ran BELOW the agent's pin");
    assert.match(under, /reviewer \(model=haiku, pin=opus\)/);
    assert.match(under, /implementer \(model=haiku, pin=sonnet\)/);
    // The unpinned one stays a legitimate saving, and the undercut roles must NOT
    // also appear in the win column - no double listing.
    const cheaper = sect("Ran cheaper");
    assert.match(cheaper, /general-purpose \(model=haiku\)/);
    assert.doesNotMatch(cheaper, /reviewer|implementer/);
    // All three are still cheaper than the session, so the headline does not move
    // - the annotation qualifies it instead of redefining it.
    assert.match(out, /3 of 3 dispatches \(100%\) ran on a lower tier/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an unreadable session model leaves a below-pin dispatch unjudged", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [
    // Session recorded but on a family this script cannot rank. Judging the
    // floor against the raw pin would announce a below-pin dispatch in the
    // headline while the row itself filed under "not tier-comparable" - a claim
    // with no section under it.
    { ts: Date.now(), agent: "model-routing:reviewer", model: "haiku", session: "claude-newfamily-1" },
    // And a pre-0.5.3 entry with no session at all: it may well have been the
    // correct cap on a haiku session, so it is not a violation either.
    { ts: Date.now(), agent: "model-routing:reviewer", model: "haiku" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.doesNotMatch(out, /BELOW their agent's own pin/);
    assert.doesNotMatch(out, /Ran BELOW the agent's pin/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a session below the pin still has a floor of its own", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [
    // reviewer pins opus, the session is sonnet so the cap is sonnet, and haiku
    // is under THAT. The session could not afford opus, which is why the wording
    // claims only that nothing required going under the cap.
    { ts: Date.now(), agent: "model-routing:reviewer", model: "haiku", session: "claude-sonnet-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /1 of the cheaper ones went BELOW their agent's own pin/);
    assert.doesNotMatch(out, /the session could afford it/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an env override is never counted as undercutting the pin", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [
    // CLAUDE_CODE_SUBAGENT_MODEL ranks BELOW the frontmatter pin since 2.1.251,
    // so it cannot put a pinned agent under its pin at all: this reviewer ran
    // opus. Covered indirectly by the env-override test above, but a rule
    // should carry its own case.
    { ts: Date.now(), agent: "model-routing:reviewer", env: "haiku", session: "claude-opus-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.doesNotMatch(out, /BELOW/);
    assert.match(out, /reviewer \(pin=opus\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("capping a pin at a cheaper session model is not below-pin", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // The pins-are-ceilings rule REQUIRES this: reviewer pins opus, the session
    // is sonnet, so sonnet is the correct dispatch and must not be flagged.
    { ts: now, agent: "model-routing:reviewer", model: "sonnet", session: "claude-sonnet-5" },
    // Same for a bare dispatch of a haiku-pinned agent on a haiku session.
    { ts: now, agent: "model-routing:verifier", model: null, session: "claude-haiku-4-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.doesNotMatch(out, /BELOW their agent's own pin/);
    assert.doesNotMatch(out, /Ran BELOW the agent's pin/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a bare Explore inherits the session model capped at opus and counts as a leak", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // Capped at opus under a Fable session: cheaper than the session, still inherited.
    { ts: now, agent: "Explore", model: null, session: "claude-fable-5-1" },
    // Uncapped under opus: runs the session model.
    { ts: now, agent: "Explore", model: null, session: "claude-opus-5" },
    // A plain env default does not move Explore, so this one inherited too.
    { ts: now, agent: "Explore", model: null, env: "haiku", session: "claude-opus-5" },
    // Passing a model is what makes it cheap.
    { ts: now, agent: "Explore", model: "haiku", session: "claude-opus-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /2 of 4 dispatches \(50%\) ran on a lower tier/);
    assert.match(out, /Tier leaks: 3 of 4 dispatches on agent types with no MODEL pin this plugin knows \(75%\)/);
    // The env var decided nothing, so the row must not name it.
    assert.doesNotMatch(out, /Explore \(env=/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a plain env default does not move Plan, and FORCE alone keeps Explore's cap", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // Plan inherits uncapped: at the session tier and a leak, whatever env says.
    { ts: now, agent: "Plan", model: null, env: "haiku", session: "claude-opus-5" },
    // FORCE with no env model: the session model, but Explore keeps its opus cap.
    { ts: now, agent: "Explore", model: null, envForce: true, session: "claude-fable-5-1" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /1 of 2 dispatches \(50%\) ran on a lower tier/);
    assert.match(out, /Ran cheaper[\s\S]*Explore \(forced=session\)[\s\S]*Ran at the session tier[\s\S]*\n\s+1\s+Plan\n/);
    assert.match(out, /Tier leaks: 1 of 2 dispatches/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an unpinned agent has no floor to fall below", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [
    { ts: Date.now(), agent: "general-purpose", model: "haiku", session: "claude-fable-5" },
    { ts: Date.now(), agent: "Explore", model: null, session: "claude-fable-5" },
  ]);
  try {
    const out = run(["report"], cfg);
    // Named rather than a bare /BELOW/, which would pass for the wrong reason if
    // the section title were reworded.
    assert.doesNotMatch(out, /BELOW their agent's own pin/);
    assert.doesNotMatch(out, /Ran BELOW the agent's pin/);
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
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n");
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

test("AGENT_PINS mirrors agents/*.md frontmatter, both columns", () => {
  // The exact drift class 0.7.1 fixes: a pin changed in frontmatter but not
  // in the stats table. Bidirectional deepEqual catches a stale pin, a new
  // agent missing from the table, and an orphaned table entry alike - and it
  // now covers effort as well as model, because both live in one table.
  const agentsDir = join(dirname(SCRIPT), "..", "agents");
  const fromFrontmatter = Object.fromEntries(
    readdirSync(agentsDir).filter((f) => f.endsWith(".md")).map((f) => {
      const fm = readFileSync(join(agentsDir, f), "utf-8").match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
      return [`model-routing:${f.replace(/\.md$/, "")}`, {
        model: fm.match(/^model:\s*(\S+)/m)?.[1] ?? null,
        effort: fm.match(/^effort:\s*(\S+)/m)?.[1] ?? null,
      }];
    }));
  const table = readFileSync(SCRIPT, "utf-8").match(/const AGENT_PINS = \{([\s\S]*?)^\};/m)[1];
  const pinned = Object.fromEntries(
    [...table.matchAll(/"([^"]+)":\s*\{\s*model:\s*"([^"]+)",\s*effort:\s*"([^"]+)"\s*\}/g)]
      .map((m) => [m[1], { model: m[2], effort: m[3] }]));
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
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.length, 3);
    assert.equal(log[0].agent, "model-routing:scout");
    assert.equal(log[0].session, "claude-opus-4-8");
    assert.equal(log[1].agent, "general-purpose");
    // Vendor prefix (Bedrock/Vertex) is accepted, capture starts at claude-.
    assert.equal(log[2].session, "claude-opus-4-8-v1");
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("hook logs an effort param and the report counts it instead of calling it inherited", () => {
  const cfg = freshConfigDir();
  const sess = join(cfg, "fake-session.jsonl");
  writeFileSync(sess, '{"model":"claude-opus-5-5"}\n');
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer", effort: "high" }, transcript_path: sess }));
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "general-purpose", model: "sonnet", effort: "low" }, transcript_path: sess }));
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "general-purpose", model: "sonnet" }, transcript_path: sess }));
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].effortParam, "high");
    assert.equal(log[1].effortParam, "low");
    assert.equal(log[2].effortParam, null);
    const out = run(["report"], cfg);
    assert.match(out, /Passed an `effort` param: .*1 model-routing:reviewer effort=high/);
    assert.match(out, /Effort: 1 of 3 dispatches .* and passed no `effort` param the Agent tool applies, and so inherited/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("hook records no effort param for a fork or a value outside the effort ladder", () => {
  const cfg = freshConfigDir();
  const sess = join(cfg, "fake-session.jsonl");
  writeFileSync(sess, '{"model":"claude-opus-5-5"}\n');
  const efforts = [{ toString: 1 }, ["high"], true, 5, "bogus", ""];
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "fork", effort: "low" }, transcript_path: sess }));
    for (const effort of efforts) run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "general-purpose", model: "sonnet", effort }, transcript_path: sess }));
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.length, efforts.length + 1);
    for (const e of log) assert.equal(e.effortParam, null);
    assert.doesNotMatch(run(["report"], cfg), /Passed an `effort` param/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report survives junk effortParam values already in the log and ignores a fork's", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-5-5", effort: "medium", effortFrom: "settings", effortParam: { toString: 1 } },
    { ts: now, agent: "fork", session: "claude-opus-5-5", effort: "medium", effortFrom: "settings", effortParam: "low" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Effort: 2 of 2 dispatches/);
    assert.doesNotMatch(out, /Passed an `effort` param|\[object Object\]/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report keeps the unrecorded-param caveat for entries logged before the param was recorded", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  const base = { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-5-5", effort: "medium", effortFrom: "settings" };
  writeLog(cfg, [base, { ...base, effortParam: null }]);
  try {
    assert.match(run(["report"], cfg), /Effort: 2 of 2 dispatches .* unless the dispatch passed an `effort` param, which this log does not record for 1 of them \(logged before it did\)\./);
    writeLog(cfg, [base, base, { ...base, effortParam: "low" }]);
    const mixed = run(["report"], cfg);
    assert.match(mixed, /Effort: 2 of 3 dispatches .* which this log does not record for all 2 of them \(logged before it did\)\./);
    assert.match(mixed, /Passed an `effort` param: 1 general-purpose effort=low\./);
    writeLog(cfg, [base]);
    assert.match(run(["report"], cfg), /Effort: 1 of 1 dispatches .* unless the dispatch passed an `effort` param, which this log does not record\. /);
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
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log.length, 2); // 31d-old pruned; recent + newly appended survive
    assert.ok(log.every((e) => e.ts >= now - 30 * DAY));
    run([], cfg, event); // fresh head: append only, nothing rewritten away
    assert.equal(readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").length, 3);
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

test("tier-leak section: rate line and bundled-only absence", () => {
  const now = Date.now();
  const mk = (bare, explicit) => {
    const cfg = freshConfigDir();
    writeLog(cfg, [
      ...Array.from({ length: bare }, () => ({ ts: now, agent: "general-purpose", session: "claude-opus-4-8" })),
      ...Array.from({ length: explicit }, () => ({ ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-4-8" })),
    ]);
    return cfg;
  };
  let cfg = mk(1, 4); // 20%
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Tier leaks: 1 of 5 dispatches on agent types with no MODEL pin this plugin knows \(20%\)/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
  cfg = freshConfigDir(); // bundled-only log: no unpinned dispatches, no section
  writeLog(cfg, [{ ts: now, agent: "model-routing:scout", session: "claude-opus-4-8" }]);
  try {
    assert.ok(!run(["report"], cfg).includes("Tier leaks"));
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
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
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
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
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
  // A bare general-purpose dispatch under an env override did NOT inherit
  // the session model - it must not count as a tier leak.
  const cfg3 = freshConfigDir();
  writeLog(cfg3, [{ ts: Date.now(), agent: "general-purpose", model: null, env: "sonnet", session: "claude-opus-4-8" }]);
  try {
    assert.match(run(["report"], cfg3), /Tier leaks: 0 of 1 dispatches on agent types with no MODEL pin this plugin knows/);
  } finally { rmSync(cfg3, { recursive: true, force: true }); }
});

test("CLAUDE_CODE_SUBAGENT_MODEL=inherit is the same as unset", () => {
  const cfg = freshConfigDir();
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } }), { CLAUDE_CODE_SUBAGENT_MODEL: "inherit" });
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(log[0].env, undefined);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("CLAUDE_CODE_SUBAGENT_MODEL_FORCE is recorded on its own and overrules the pin", () => {
  const cfg = freshConfigDir();
  try {
    run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "model-routing:reviewer" } }), { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" });
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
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
      const log = readFileSync(join(cfg3, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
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


// Effort has three sources with a precedence between them, so these tests pin
// every rung: a temp CLAUDE_CONFIG_DIR for the user file, a temp cwd for the two
// project files, and an explicit env var for the override. Nothing here may read
// the directory the suite happens to run from - run() defaults cwd to the temp
// config dir for exactly that reason.
function freshCwd() {
  return mkdtempSync(join(tmpdir(), "mr-cwd-"));
}

function logEntries(cfg) {
  return readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8")
    .split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

// One dispatch through the hook, returning the logged entry. `settings` maps a
// rung to its JSON: "user" -> <cfg>/settings.json, "project" ->
// <cwd>/.claude/settings.json, "local" -> <cwd>/.claude/settings.local.json; a
// string value is written verbatim so a rung can hold unparseable content.
// sessionModel defaults to a supported model so the precedence cases exercise
// the real clamp path - with no model the clamp cannot run and every one of them
// would assert against an early return instead. Pass null to test that.
function dispatchWithSettings({ settings = {}, env, sessionModel = "claude-opus-5" }) {
  const cfg = freshConfigDir();
  const cwd = freshCwd();
  const write = (p, v) => writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v));
  try {
    if (settings.user !== undefined) write(join(cfg, "settings.json"), settings.user);
    if (settings.project !== undefined || settings.local !== undefined) mkdirSync(join(cwd, ".claude"), { recursive: true });
    if (settings.project !== undefined) write(join(cwd, ".claude", "settings.json"), settings.project);
    if (settings.local !== undefined) write(join(cwd, ".claude", "settings.local.json"), settings.local);
    const event = { tool_name: "Agent", tool_input: { subagent_type: "x" }, cwd };
    if (sessionModel) {
      const sess = join(cfg, "sess.jsonl");
      writeFileSync(sess, JSON.stringify({ message: { model: sessionModel } }) + "\n");
      event.transcript_path = sess;
    }
    run([], cfg, JSON.stringify(event), env);
    return logEntries(cfg)[0];
  } finally {
    rmSync(cfg, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("hook records the session effort from the user settings file", () => {
  const e = dispatchWithSettings({ settings: { user: { effortLevel: "high" } } });
  assert.equal(e.effort, "high");
  assert.equal(e.effortFrom, "settings");
});

test("the project settings file outranks the user one for effort", () => {
  // The middle rung: without a test here, dropping or misordering it passes.
  const e = dispatchWithSettings({ settings: { user: { effortLevel: "high" }, project: { effortLevel: "medium" } } });
  assert.equal(e.effort, "medium");
});

test("the local settings file outranks the project one for effort", () => {
  const e = dispatchWithSettings({ settings: { project: { effortLevel: "medium" }, local: { effortLevel: "low" } } });
  assert.equal(e.effort, "low");
});

test("CLAUDE_CODE_EFFORT_LEVEL overrides every settings rung", () => {
  // The env var wins in Claude Code, so reporting the settings value would name
  // an effort the session did not run on.
  const e = dispatchWithSettings({
    settings: { user: { effortLevel: "high" }, local: { effortLevel: "high" } },
    env: { CLAUDE_CODE_EFFORT_LEVEL: "low" },
  });
  assert.equal(e.effort, "low");
  assert.equal(e.effortFrom, "env");
});

test("max is accepted from the env var but rejected from a settings file", () => {
  // Settings reject max as session-only; the env var accepts it.
  const fromEnv = dispatchWithSettings({ env: { CLAUDE_CODE_EFFORT_LEVEL: "max" } });
  assert.equal(fromEnv.effort, "max");
  const fromSettings = dispatchWithSettings({ settings: { user: { effortLevel: "max" } } });
  assert.equal("effort" in fromSettings, false);
});

test("ultracode is accepted from no source", () => {
  // It is a Claude Code setting, not a model effort level: the persisted key
  // and the env var both reject it, so it must never appear as a level.
  assert.equal("effort" in dispatchWithSettings({ env: { CLAUDE_CODE_EFFORT_LEVEL: "ultracode" } }), false);
  assert.equal("effort" in dispatchWithSettings({ settings: { user: { effortLevel: "ultracode" } } }), false);
});

test("a model the docs list as having no effort support gets no level", () => {
  // The support table is an enumeration, not a version threshold: Haiku 4.5 is
  // absent from it, and claude-3-5-sonnet ranks fine under TIER_PATTERNS while
  // predating adaptive reasoning entirely. Neither may be handed a default, and
  // neither may be handed a configured level as though it had run.
  const haiku = dispatchWithSettings({ sessionModel: "claude-haiku-4-5" });
  assert.equal("effort" in haiku, false);
  const old = dispatchWithSettings({ sessionModel: "claude-3-5-sonnet-20241022", settings: { user: { effortLevel: "high" } } });
  assert.equal("effort" in old, false);
});

test("a level the model does not support is recorded as the level that ran", () => {
  // "xhigh runs as high on Opus 4.6" - so logging xhigh there would name an
  // effort the session never used.
  const clamped = dispatchWithSettings({ settings: { user: { effortLevel: "xhigh" } }, sessionModel: "claude-opus-4-6" });
  assert.equal(clamped.effort, "high");
  assert.equal(clamped.effortFrom, "settings");
  // Control: the same level on a model that does support it is untouched.
  const kept = dispatchWithSettings({ settings: { user: { effortLevel: "xhigh" } }, sessionModel: "claude-opus-5" });
  assert.equal(kept.effort, "xhigh");
});

test("CLAUDE_CODE_EFFORT_LEVEL=auto records the model default, not the settings value", () => {
  const e = dispatchWithSettings({
    settings: { user: { effortLevel: "low" } },
    env: { CLAUDE_CODE_EFFORT_LEVEL: "auto" },
    sessionModel: "claude-opus-5",
  });
  assert.equal(e.effort, "high");
  assert.equal(e.effortFrom, "default");
});

test("an unset effortLevel records the documented model default", () => {
  // The most common configuration of all: nothing set anywhere. Omitting it
  // left the report blank for most users.
  const opus5 = dispatchWithSettings({ sessionModel: "claude-opus-5" });
  assert.equal(opus5.effort, "high");
  assert.equal(opus5.effortFrom, "default");
  // Claude Code's defaults, not the API's: Opus 5.5 medium, Opus 4.7 xhigh.
  const opus55 = dispatchWithSettings({ sessionModel: "claude-opus-5-5" });
  assert.equal(opus55.effort, "medium");
  assert.equal(opus55.effortFrom, "default");
  const opus47 = dispatchWithSettings({ sessionModel: "claude-opus-4-7" });
  assert.equal(opus47.effort, "xhigh");
  assert.equal(opus47.effortFrom, "default");
  const auto55 = dispatchWithSettings({ sessionModel: "claude-opus-5-5", env: { CLAUDE_CODE_EFFORT_LEVEL: "auto" } });
  assert.equal(auto55.effort, "medium");
  // Sonnet 5.5 defaults to medium in Claude Code too, while Sonnet 5 stays at
  // high: the two share a family and a price row, not a default.
  const sonnet55 = dispatchWithSettings({ sessionModel: "claude-sonnet-5-5" });
  assert.equal(sonnet55.effort, "medium");
  assert.equal(sonnet55.effortFrom, "default");
  const sonnet5 = dispatchWithSettings({ sessionModel: "claude-sonnet-5" });
  assert.equal(sonnet5.effort, "high");
  const haiku55 = dispatchWithSettings({ sessionModel: "claude-haiku-5-5" });
  assert.equal(haiku55.effort, "medium");
  assert.equal(haiku55.effortFrom, "default");
  // Fable 5.2 joins the medium group in Claude Code; Fable 5.1 stays at high.
  const fable52 = dispatchWithSettings({ sessionModel: "claude-fable-5-2" });
  assert.equal(fable52.effort, "medium");
  assert.equal(fable52.effortFrom, "default");
  const fable51 = dispatchWithSettings({ sessionModel: "claude-fable-5-1" });
  assert.equal(fable51.effort, "high");
});

test("haiku-5.5 supports the full effort ladder, unlike haiku-4.5", () => {
  const xhigh = dispatchWithSettings({ sessionModel: "claude-haiku-5-5", settings: { project: { effortLevel: "xhigh" } } });
  assert.equal(xhigh.effort, "xhigh");
  assert.equal(xhigh.effortFrom, "settings");
  const max = dispatchWithSettings({ sessionModel: "claude-haiku-5-5", env: { CLAUDE_CODE_EFFORT_LEVEL: "max" } });
  assert.equal(max.effort, "max");
});

test("the effort footer names the same per-model defaults the log records", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-sonnet-5-5", effort: "medium", effortFrom: "default" },
  ]);
  try {
    const out = run(["report"], cfg);
    // The footer explains where a recorded level came from; a model missing
    // from it contradicts the level printed above it.
    assert.match(out, /the model default \(medium on Fable 5\.2, Opus 5\.5, Sonnet 5\.5 and Haiku 5\.5, xhigh on Opus 4\.7, high elsewhere\)/);
    // The sentence above it promises what a pin buys; an unconditional claim
    // there is wrong for a haiku agent and for a session already at the pin.
    assert.match(out, /can buy a cheaper model tier and, where that model supports effort and the pinned level is lower than the one it would otherwise inherit, a lower effort too/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a user-file top-level effortLevel reaches neither Opus 5.5 nor Sonnet 5.5, a project one does", () => {
  const user = dispatchWithSettings({ sessionModel: "claude-opus-5-5", settings: { user: { effortLevel: "high" } } });
  assert.equal(user.effort, "medium");
  assert.equal(user.effortFrom, "default");
  const project = dispatchWithSettings({ sessionModel: "claude-opus-5-5", settings: { project: { effortLevel: "low" } } });
  assert.equal(project.effort, "low");
  assert.equal(project.effortFrom, "settings");
  const opus5 = dispatchWithSettings({ sessionModel: "claude-opus-5", settings: { user: { effortLevel: "low" } } });
  assert.equal(opus5.effort, "low");
  // "Opus 5.5 and models released after it" covers Sonnet 5.5; Sonnet 5 still
  // reads the same key.
  const sonnet55 = dispatchWithSettings({ sessionModel: "claude-sonnet-5-5", settings: { user: { effortLevel: "high" } } });
  assert.equal(sonnet55.effort, "medium");
  assert.equal(sonnet55.effortFrom, "default");
  const sonnet5 = dispatchWithSettings({ sessionModel: "claude-sonnet-5", settings: { user: { effortLevel: "low" } } });
  assert.equal(sonnet5.effort, "low");
  // Fable 5.2 shipped after Opus 5.5; the docs name Fable 5.1 among the models
  // the key still reaches.
  const fable52 = dispatchWithSettings({ sessionModel: "claude-fable-5-2", settings: { user: { effortLevel: "high" } } });
  assert.equal(fable52.effort, "medium");
  assert.equal(fable52.effortFrom, "default");
  const fable51 = dispatchWithSettings({ sessionModel: "claude-fable-5-1", settings: { user: { effortLevel: "low" } } });
  assert.equal(fable51.effort, "low");
  // The exemption is the user file's top-level key only: a per-model entry in
  // the same file, and a project file, still decide Sonnet 5.5.
  const saved = dispatchWithSettings({
    sessionModel: "claude-sonnet-5-5",
    settings: { user: { effortLevel: "high", modelSettings: { "claude-sonnet-5-5": { effortLevel: "low" } } } },
  });
  assert.equal(saved.effort, "low");
  assert.equal(saved.effortFrom, "settings");
  const project55 = dispatchWithSettings({ sessionModel: "claude-sonnet-5-5", settings: { project: { effortLevel: "xhigh" } } });
  assert.equal(project55.effort, "xhigh");
  // A dated id is the same model to every table here. The `[1m]` form never
  // reaches them: MODEL_RE reads the id out of the transcript and stops at the
  // bracket, so only the settings side (canonicalModel) ever sees that suffix.
  const datedSonnet5 = dispatchWithSettings({ sessionModel: "claude-sonnet-5-20260601" });
  assert.equal(datedSonnet5.effort, "high");
});

test("a level saved for the model in modelSettings outranks effortLevel in the same file", () => {
  const e = dispatchWithSettings({
    sessionModel: "claude-opus-5-5",
    settings: { user: { effortLevel: "low", modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } } } },
  });
  assert.equal(e.effort, "xhigh");
  assert.equal(e.effortFrom, "settings");
  // Another model's entry is not this session's level.
  const other = dispatchWithSettings({
    sessionModel: "claude-opus-5",
    settings: { user: { effortLevel: "low", modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } } } },
  });
  assert.equal(other.effort, "low");
  // Across files the higher-precedence file decides, whichever key it holds.
  const cross = dispatchWithSettings({
    sessionModel: "claude-opus-5-5",
    settings: { user: { modelSettings: { "claude-opus-5-5": { effortLevel: "xhigh" } } }, project: { effortLevel: "low" } },
  });
  assert.equal(cross.effort, "low");
});

test("no default is invented for a model absent from the support table", () => {
  // Named for the gate that actually fires: effort SUPPORT, not rankability.
  // An unknown family fails both tests, which is why the claude-3-5-sonnet case
  // above is the one that discriminates between them.
  const e = dispatchWithSettings({ sessionModel: "claude-zephyr-1" });
  assert.equal("effort" in e, false);
});

test("every model in the effort table is rankable by the tier table", () => {
  // A model with effort support and no tier would be excluded from the
  // routed-down math while still reporting an effort.
  const { src, rows } = assertRankable("EFFORT_SUPPORT", 6);
  // Every level named in a support row must exist on the ladder clampEffort
  // walks: a stray one would pass `levels.includes` and then fall out of the
  // downward walk silently, since indexOf returns -1 for it.
  const ladder = new Set([...src.match(/const EFFORT_LADDER = \[([^\]]*)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const level of [...rows.matchAll(/"([^"]+)"/g)].map((m) => m[1])) {
    assert.ok(ladder.has(level), `${level} is in EFFORT_SUPPORT but not on EFFORT_LADDER`);
  }
});

test("an effort value outside the ladder is ignored rather than logged", () => {
  // A typo or a future level must not become a fabricated data point.
  const e = dispatchWithSettings({ settings: { user: { effortLevel: "turbo" } } });
  assert.equal("effort" in e, false);
});

test("a bad value stops the walk instead of falling through to the next rung", () => {
  // Falling through would log the user-level "high" for a session whose local
  // file tried to set something else: a wrong data point replacing a missing
  // one. The harness would not have read past that rung either.
  const e = dispatchWithSettings({
    settings: { user: { effortLevel: "high" }, local: { effortLevel: "turbo" } },
    sessionModel: "claude-opus-5",
  });
  assert.equal("effort" in e, false);
});

test("a malformed settings file defers to the next rung", () => {
  // A file the harness cannot parse is ignored wholesale, so the next rung
  // decides - unlike a parseable file carrying a bad value.
  const e = dispatchWithSettings({ settings: { user: { effortLevel: "medium" }, local: "{ not json" } });
  assert.equal(e.effort, "medium");
});

test("nothing is recorded when the session model could not be read", () => {
  // The clamp needs the model: the same configured level means different things
  // on different models, and on Haiku 4.5 it means nothing at all. So an
  // unreadable session model records no effort rather than the configured value,
  // matching how the rest of the report excludes an unknown session.
  const fromSettings = dispatchWithSettings({ settings: { user: { effortLevel: "high" } }, sessionModel: null });
  assert.equal("effort" in fromSettings, false);
  const fromEnv = dispatchWithSettings({ env: { CLAUDE_CODE_EFFORT_LEVEL: "max" }, sessionModel: null });
  assert.equal("effort" in fromEnv, false);
});

test("report separates inherited effort from pinned, and flags inferred levels", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-opus-5", effort: "high", effortFrom: "settings" },
    { ts: now, agent: "general-purpose", model: "haiku", session: "claude-opus-5", effort: "high", effortFrom: "default" },
    // Frontmatter-pinned: carries its own effort, so it never inherits. Two of
    // them, both on the model default, so a count scoped to the whole
    // population instead of the inherited subset would print 3 of these under a
    // total of 2 - the fixture has to be able to tell those apart.
    { ts: now, agent: "model-routing:scout", session: "claude-opus-5", effort: "high", effortFrom: "default" },
    { ts: now, agent: "model-routing:reviewer", session: "claude-opus-5", effort: "high", effortFrom: "default" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Effort: 2 of 4 dispatches ran on an agent type carrying no EFFORT pin this plugin knows about/);
    assert.match(out, /\(2 at high\)/);
    // An inferred default must never read as an observed setting, and the count
    // must be the inherited subset - 1 here, not the 3 in the whole population.
    assert.match(out, /1 of these levels are the documented model default rather than an observed setting/);
    // The source order and the invisible-change limit are stated, not implied.
    assert.match(out, /CLAUDE_CODE_EFFORT_LEVEL, then the level saved for the model in modelSettings or a settings effortLevel, then the model default \(medium on Fable 5\.2, Opus 5\.5/);
    assert.match(out, /an agent from another plugin or a project's \.claude\/agents may pin its own effort/i);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report collapses the effort section to one line when nothing inherited", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "model-routing:scout", session: "claude-fable-5-1", effort: "high", effortFrom: "settings" },
    { ts: now, agent: "model-routing:test-runner", session: "claude-fable-5-1", effort: "high", effortFrom: "default" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /^Effort: all 2 dispatches ran on agent types that pin their own effort\.$/m);
    assert.doesNotMatch(out, /Source order is|documented model default rather than/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report lists effort params in the one-line branch and without a session effort", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    { ts: now, agent: "model-routing:reviewer", session: "claude-opus-5-5", effort: "medium", effortFrom: "settings" },
    { ts: now, agent: "model-routing:reviewer", session: "claude-opus-5-5", effort: "medium", effortFrom: "settings", effortParam: "high" },
    { ts: now, agent: "general-purpose", model: "sonnet", session: "claude-haiku-4-5", effortParam: "low" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /^Effort: all 2 dispatches ran on an agent type that pins its own effort or passed an `effort` param\.$/m);
    assert.match(out, /Passed an `effort` param: .*1 model-routing:reviewer effort=high/);
    assert.match(out, /Passed an `effort` param: .*1 general-purpose effort=low/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("report omits the effort section when no entry recorded one", () => {
  const cfg = freshConfigDir();
  writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", model: "sonnet", session: "claude-opus-5" }]);
  try {
    assert.doesNotMatch(run(["report"], cfg), /^Effort:/m);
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
  const dated = dispatchWithSettings({ sessionModel: "claude-fable-5-20260415", settings: { user: { effortLevel: "low" } } });
  assert.equal(dated.effort, "low");
  assert.equal(dispatchWithSettings({ sessionModel: "claude-fable-5-20260415" }).effort, "high");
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

test("tier leaks leave out dispatches whose session cannot be ranked", () => {
  const cfg = freshConfigDir();
  const now = Date.now();
  writeLog(cfg, [
    // The one answerable case: unpinned, bare, strong session. A leak.
    { ts: now, agent: "general-purpose", session: "claude-opus-5" },
    // Session on a family TIER_PATTERNS cannot rank. `?? 0` used to call that
    // the cheapest tier there is, so this counted as a clean non-leak and
    // diluted the rate - a false negative, in the flattering direction.
    { ts: now, agent: "general-purpose", session: "claude-zephyr-9" },
    // No session recorded at all: can never be a leak, so it has no business
    // sitting in the denominator either.
    { ts: now, agent: "general-purpose" },
  ]);
  try {
    const out = run(["report"], cfg);
    assert.match(out, /Tier leaks: 1 of 1 dispatches on agent types with no MODEL pin this plugin knows \(100%\)/);
    assert.match(out, /2 unpinned dispatch\(es\) left out/);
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

test("a model in the tier table also has an effort row", () => {
  // mythos-5 was priced and rankable but absent from EFFORT_SUPPORT, so a
  // session on it recorded no effort at all - the one direction the table-
  // consistency test does not cover, since it only walks effort/price -> tier.
  const e = dispatchWithSettings({ sessionModel: "claude-mythos-5" });
  assert.equal(e.effort, "high");
  assert.equal(e.effortFrom, "default");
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
      env: { ...process.env, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_SUBAGENT_MODEL: "", CLAUDE_CODE_EFFORT_LEVEL: "" },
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

test("below-pin volume is judged on the model the transcript actually ran", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // reviewer pins opus; this one ran sonnet under an opus session - the pin was
  // undercut, and the sidecar's own `model` field is not what decides that.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 4000) + "\n");
  metaFor(dir, "a", "model-routing:reviewer", "sonnet");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Below the agent's own pin: 4k \(100% of the volume seen here\) - model-routing:reviewer 4k/);
    assert.doesNotMatch(out, /Inherited the session model bare/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a bare Explore capped at opus under Fable is bare inheritance, not a routing choice", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-opus-5", 4000) + "\n");
  metaFor(dir, "a", "Explore");
  // The same run under an explicit model= is a choice and stays out of the callout.
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-opus-5", 2000) + "\n");
  metaFor(dir, "b", "general-purpose", "opus");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Inherited the session model bare: 4k \(67% of the volume seen here\) - Explore 4k\./);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("from a fable-5.2 session, opus-5 cache reads are named and opus-5.5 ones are not", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-2"}\n');
  // 10M cache reads: opus-5 at 0.1x of $5 = $5.00 vs fable-5.2 at 0.025x of $8 = $2.00;
  // opus-5.5 at 0.05x of $4 = $2.00 ties the session and is not named.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "opus");
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-opus-5-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "b", "model-routing:reviewer");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /model-routing:implementer on opus-5 from fable-5-2 \$5\.00 vs \$2\.00/);
    assert.doesNotMatch(out, /on opus-5-5 from fable-5-2/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a routed-down agent priced above its session model is named with both amounts", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // 10M cache reads: opus-5 at 0.1x of $5 = $5.00, fable-5.1 at 0.025x of $10 = $2.50.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "opus");
  // Base input: haiku $1.00 against fable $10.00 - cheaper, so never named.
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-haiku-4-5", { input: 1e6 }) + "\n");
  metaFor(dir, "b", "model-routing:test-runner");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Routed down but priced higher than the same tokens on the session model: model-routing:implementer on opus-5 from fable-5-1 \$5\.00 vs \$2\.50 \(cache reads \$0\.50 vs \$0\.25 per MTok\)\./);
    assert.match(out, /model-routing:implementer: the model= on these dispatches cost more than model=<session model> would have/);
    assert.doesNotMatch(out, /evidence for revisiting that pin/);
    assert.doesNotMatch(out, /test-runner on/);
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

test("sonnet-5.5 re-reading under an opus-5.5 session costs half and is not named", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5-5"}\n');
  // Both read cache at 0.05x of their input: $0.10/MTok against $0.20/MTok.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-sonnet-5-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "sonnet");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$1\.00/);
    assert.match(out, /had every subagent inherited its session model\s+\$2\.00/);
    assert.match(out, /opus-5-5: 10\.0M across 1 agents - 100% below session tier/);
    assert.doesNotMatch(out, /Routed down but priced higher/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("opus-5.5 under a fable-5.1 session is cheaper even on cache reads, so it is not named", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // 10M cache reads: opus-5.5 at 0.05x of $4 = $2.00, fable-5.1 at 0.025x of $10 = $2.50.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "opus");
  try {
    const out = run(["tokens"], cfg);
    assert.doesNotMatch(out, /Routed down but priced higher/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a tier set by nothing the report can see gets no model= advice", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // Another plugin's agent on its own opus pin: no model=, no pin this plugin knows.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "other:heavy-agent");
  // model=sonnet asked, opus ran (a fallback): the model= did not set the tier.
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "b", "general-purpose", "sonnet");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /other:heavy-agent on opus-5 from fable-5-1 \$5\.00 vs \$2\.50/);
    assert.match(out, /general-purpose on opus-5 from fable-5-1 \$5\.00 vs \$2\.50/);
    assert.match(out, / (other:heavy-agent, general-purpose|general-purpose, other:heavy-agent): no model= or pin this report can see set the tier that ran/);
    assert.doesNotMatch(out, /model=<session model> would have|evidence for revisiting that pin/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a pin at the tier that ran is named as evidence, and bare volume stays with the bare line", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // reviewer runs its own opus pin: $5.00 against $2.50 on fable-5.1.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "a", "model-routing:reviewer");
  // A bare Explore capped at opus: same amounts, but inheritance, not a choice.
  writeFileSync(join(dir, "agent-b.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir, "b", "Explore");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Routed down but priced higher than the same tokens on the session model: model-routing:reviewer on opus-5 from fable-5-1 \$5\.00 vs \$2\.50/);
    assert.match(out, /model-routing:reviewer: the agent's own pin is the tier that ran, so this is evidence for revisiting that pin, not a reason to dispatch below it\./);
    assert.doesNotMatch(out, /model=<session model> would have/);
    assert.doesNotMatch(out, /Explore on opus-5/);
    assert.match(out, /Inherited the session model bare: 10\.0M \(50% of the volume seen here\) - Explore 10\.0M/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a cheap pair of the same agent type does not cancel out a costlier pair", () => {
  const cfg = freshConfigDir();
  const proj = join(cfg, "projects", "proj");
  const dir1 = join(proj, "sess-1", "subagents");
  const dir2 = join(proj, "sess-2", "subagents");
  mkdirSync(dir1, { recursive: true });
  mkdirSync(dir2, { recursive: true });
  writeFileSync(join(proj, "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  writeFileSync(join(proj, "sess-2.jsonl"), '{"model":"claude-opus-5"}\n');
  // +$2.50 on opus-5 under fable-5.1; -$60.00 on sonnet-5 ($40) under opus-5 ($100).
  writeFileSync(join(dir1, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir1, "a", "model-routing:implementer", "opus");
  writeFileSync(join(dir2, "agent-b.jsonl"), costLine("claude-sonnet-5", { input: 20e6 }) + "\n");
  metaFor(dir2, "b", "model-routing:implementer", "sonnet");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /model-routing:implementer on opus-5 from fable-5-1 \$5\.00 vs \$2\.50/);
    assert.doesNotMatch(out, /on sonnet-5 from opus-5/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a difference below one cent, or against an unpriced session, names no agent", () => {
  const cfg = freshConfigDir();
  const proj = join(cfg, "projects", "proj");
  const dir1 = join(proj, "sess-1", "subagents");
  const dir2 = join(proj, "sess-2", "subagents");
  mkdirSync(dir1, { recursive: true });
  mkdirSync(dir2, { recursive: true });
  writeFileSync(join(proj, "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // Ranks as the top tier, absent from PRICES: the inherited side cannot be priced.
  writeFileSync(join(proj, "sess-2.jsonl"), '{"model":"claude-fable-9"}\n');
  // 1000 cache reads: $0.0005 against $0.00025, both print as $0.00.
  writeFileSync(join(dir1, "agent-a.jsonl"), costLine("claude-opus-5", { cacheRead: 1000 }) + "\n");
  metaFor(dir1, "a", "model-routing:reviewer");
  writeFileSync(join(dir2, "agent-b.jsonl"), costLine("claude-opus-5", { cacheRead: 10e6 }) + "\n");
  metaFor(dir2, "b", "model-routing:implementer", "opus");
  try {
    assert.doesNotMatch(run(["tokens"], cfg), /Routed down but priced higher/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("amounts that print identically above $1,000 name no agent", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-fable-5-1"}\n');
  // opus-5: 66.653333M x $5 + 1334.266667M x $0.50 = $1,000.40
  // fable-5.1: 66.653333M x $10 + 1334.266667M x $0.25 = $1,000.10 - both print as $1,000.
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-opus-5", { input: 66653333, cacheRead: 1334266667 }) + "\n");
  metaFor(dir, "a", "model-routing:implementer", "opus");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /as it ran\s+\$1,000\n\s+had every subagent inherited its session model\s+\$1,000\n/);
    assert.doesNotMatch(out, /Routed down but priced higher/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("above-tier work costing more than the session model is not called out", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  writeFileSync(join(dir, "agent-a.jsonl"), costLine("claude-fable-5", { input: 1e6 }) + "\n");
  metaFor(dir, "a", "general-purpose", "fable");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /difference\s+-\$5\.00/);
    assert.doesNotMatch(out, /Routed down but priced higher/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("an agent pinning its own model in frontmatter is not counted as inherited", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // The dispatch report can only see "bare dispatch, agent type unknown to this
  // plugin" and has to allow that it inherited opus. The transcript shows it
  // ran sonnet, so its own frontmatter pinned one: not a leak, and this is the
  // case that made the count-based warning overstate leaks by 11 of 18.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 5000) + "\n");
  metaFor(dir, "a", "other-plugin:relay");
  // The same false positive one tier up: a foreign pin can name a SIBLING of
  // the session model, which a tier comparison cannot tell from inheritance.
  // Only model identity can, so identity is what the verdict uses.
  writeFileSync(join(dir, "agent-c.jsonl"), usageLine("claude-opus-4-8", 3000) + "\n");
  metaFor(dir, "c", "other-plugin:thinker");
  // A genuinely bare inheritance, for contrast: unpinned type, ran the session model.
  writeFileSync(join(dir, "agent-b.jsonl"), usageLine("claude-opus-5", 2000) + "\n");
  metaFor(dir, "b", "general-purpose");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Inherited the session model bare: 2k \(20% of the volume seen here\) - general-purpose 2k\./);
    assert.doesNotMatch(out, /other-plugin:relay \d/);
    assert.doesNotMatch(out, /other-plugin:thinker \d/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a FOREIGN_AGENT_PINS entry does not blind tokens' bare-inheritance detector", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // codex:codex-rescue is curated in FOREIGN_AGENT_PINS as pinning sonnet - but
  // that table is a hand-maintained guess `report` needs because it has no
  // other way to know, not a measurement. If the guess ever goes stale
  // (upstream drops the pin, or it was simply wrong), `tokens` is the one
  // report that can still tell, because it reads what actually ran instead of
  // trusting the table. This dispatch ran the SESSION'S OWN model bare -
  // genuine inheritance - and must still be caught even though the agent type
  // has a curated entry.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-opus-5", 5000) + "\n");
  metaFor(dir, "a", "codex:codex-rescue");
  try {
    const out = run(["tokens"], cfg);
    assert.match(out, /Inherited the session model bare: 5k \(100% of the volume seen here\) - codex:codex-rescue 5k\./);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("tokens flags a foreign agent running below ITS OWN measured model, using only the pin this plugin owns", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // codex-rescue's curated pin (sonnet) is intentionally NOT consulted here -
  // ownPinnedModel only knows this plugin's own AGENT_PINS, so a dispatch
  // running below the curated guess is neither flagged as below-pin (this
  // plugin does not own that policy) nor miscounted as bare inheritance
  // (haiku is not the session's opus-5). It just contributes plain volume.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-haiku-4-5", 4000) + "\n");
  metaFor(dir, "a", "codex:codex-rescue", "haiku");
  try {
    const out = run(["tokens"], cfg);
    assert.doesNotMatch(out, /Below the agent's own pin/);
    assert.doesNotMatch(out, /Inherited the session model bare/);
    assert.match(out, /codex:codex-rescue\s+1 agent on haiku-4-5/);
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

test("the env-override caveat prints only in a window that contains one", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // A pinned agent that ran below its pin - enough to print a callout.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-sonnet-5", 4000) + "\n");
  metaFor(dir, "a", "model-routing:reviewer", "sonnet");
  try {
    // No dispatch log at all: the callout stands without the caveat.
    assert.doesNotMatch(run(["tokens"], cfg), /CLAUDE_CODE_SUBAGENT_MODEL/);
    // A plain env dispatch is NOT the caveat for this callout: since 2.1.251
    // the variable ranks below the pin, so it cannot put a pinned agent under
    // one, and only the bare-inheritance callout it can spoil says so.
    writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", model: null, env: "haiku", session: "claude-opus-5" }]);
    assert.doesNotMatch(run(["tokens"], cfg), /CLAUDE_CODE_SUBAGENT_MODEL/);
    // One FORCE dispatch inside the window: the below-pin caveat appears,
    // because FORCE does overrule a pin and reads as one in a usage line.
    writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", envForce: true, session: "claude-opus-5" }]);
    assert.match(run(["tokens"], cfg), /1 dispatch in it ran under CLAUDE_CODE_SUBAGENT_MODEL_FORCE/);
    // Same log, a window that ends before it: no caveat.
    assert.doesNotMatch(run(["tokens", "--ago", "30"], cfg), /CLAUDE_CODE_SUBAGENT_MODEL/);
    // --session scopes the caveat like everything else in the report: the
    // forced dispatch above happened on an opus session, so a fable-scoped run
    // must not say "1 dispatch in it" about a population it is not describing.
    assert.doesNotMatch(run(["tokens", "--session", "fable"], cfg), /CLAUDE_CODE_SUBAGENT_MODEL/);
    assert.match(run(["tokens", "--session", "opus"], cfg), /1 dispatch in it ran under CLAUDE_CODE_SUBAGENT_MODEL_FORCE/);
  } finally { rmSync(cfg, { recursive: true, force: true }); }
});

test("a plain env dispatch caveats the bare-inheritance callout, not the pin one", () => {
  const cfg = freshConfigDir();
  const dir = join(cfg, "projects", "proj", "sess-1", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(cfg, "projects", "proj", "sess-1.jsonl"), '{"model":"claude-opus-5"}\n');
  // An unpinned type that ran the session model - the bare-inheritance callout.
  writeFileSync(join(dir, "agent-a.jsonl"), usageLine("claude-opus-5", 4000) + "\n");
  metaFor(dir, "a", "general-purpose");
  try {
    writeLog(cfg, [{ ts: Date.now(), agent: "general-purpose", model: null, env: "opus", session: "claude-opus-5" }]);
    const out = run(["tokens"], cfg);
    assert.match(out, /1 dispatch in it ran with CLAUDE_CODE_SUBAGENT_MODEL set/);
    assert.doesNotMatch(out, /CLAUDE_CODE_SUBAGENT_MODEL_FORCE/);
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

const NOTICE = "model-routing: model-routing:reviewer ran on opus, above the session model sonnet-5-5. This may cost more than planned.";

function noticeRun({ session = "claude-sonnet-5-5", config, rawConfig, env, agent = "model-routing:reviewer", model, agents } = {}) {
  const cfg = freshConfigDir();
  try {
    if (agents) {
      for (const [file, text] of Object.entries(agents)) {
        mkdirSync(join(cfg, "agents", file, ".."), { recursive: true });
        writeFileSync(join(cfg, "agents", file), text);
      }
    }
    let transcript;
    if (session) {
      transcript = join(cfg, "session.jsonl");
      writeFileSync(transcript, JSON.stringify({ model: session }) + "\n");
    }
    if (config || rawConfig !== undefined) {
      mkdirSync(join(cfg, "model-routing"), { recursive: true });
      writeFileSync(join(cfg, "model-routing", "config.json"), rawConfig ?? JSON.stringify(config));
    }
    const out = run([], cfg, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: agent, ...(model ? { model } : {}) }, transcript_path: transcript }), env);
    const log = readFileSync(join(cfg, "model-routing", "dispatches.jsonl"), "utf-8").trim().split("\n");
    return { out, lines: log.length };
  } finally { rmSync(cfg, { recursive: true, force: true }); }
}

test("hook prints one JSON notice for a dispatch above the session model", () => {
  const { out, lines } = noticeRun();
  assert.deepEqual(JSON.parse(out), {
    systemMessage: NOTICE,
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: NOTICE },
  });
  assert.equal(lines, 1);
});

test("hook prints nothing when off, exempt, at or below the session, without a transcript, or under FORCE", () => {
  const cases = [
    { config: { aboveSession: "off" } },
    { config: { exempt: ["reviewer"] } },
    { session: "claude-opus-4-8" },
    { session: null },
    { env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" } },
    { model: "haiku" },
    { agent: "Explore", config: { bareDispatch: "off" } },
    { agent: "Plan" },
    { agent: "Explore", config: { bareDispatch: "off" }, env: { CLAUDE_CODE_SUBAGENT_MODEL: "opus" } },
    { agent: "Plan", env: { CLAUDE_CODE_SUBAGENT_MODEL: "opus" } },
  ];
  for (const c of cases) {
    const { out, lines } = noticeRun(c);
    assert.equal(out, "", JSON.stringify(c));
    assert.equal(lines, 1, JSON.stringify(c));
  }
});

test("hook judges the model an unpinned dispatch really ran on: the model param, then the env default", () => {
  const cases = [
    { agent: "general-purpose", model: "opus" },
    { agent: "general-purpose", env: { CLAUDE_CODE_SUBAGENT_MODEL: "opus" } },
  ];
  for (const c of cases) {
    const { out, lines } = noticeRun(c);
    const text = "model-routing: general-purpose ran on opus, above the session model sonnet-5-5. This may cost more than planned.";
    assert.equal(JSON.parse(out).systemMessage, text, JSON.stringify(c));
    assert.equal(lines, 1, JSON.stringify(c));
  }
});

test("hook reads a user agent's frontmatter pin: opus above the session gets the notice, a pin or inherit beats the env model", () => {
  const above = noticeRun({ agent: "my-reviewer", agents: { "my-reviewer.md": "---\nname: my-reviewer\nmodel: opus\n---\nx" } });
  assert.equal(JSON.parse(above.out).systemMessage, "model-routing: my-reviewer ran on opus, above the session model sonnet-5-5. This may cost more than planned.");
  const env = { CLAUDE_CODE_SUBAGENT_MODEL: "opus" };
  for (const text of ["---\nname: my-helper\nmodel: sonnet\n---\nx", "---\nname: my-helper\nmodel: inherit\n---\nx"]) {
    const { out } = noticeRun({ agent: "my-helper", env, agents: { "sub/my-helper.md": text } });
    assert.equal(out, "", text);
  }
});

const ADVICE = "model-routing: a bare general-purpose dispatch runs on opus-5-5. Pass model \"sonnet\" for ordinary work, or \"opus\" when the task needs that reasoning.";

test("hook prints the bare-dispatch advice by default, once, and logs once", () => {
  const { out, lines } = noticeRun({ session: "claude-opus-5-5", agent: "general-purpose" });
  assert.deepEqual(JSON.parse(out), {
    systemMessage: ADVICE,
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: ADVICE },
  });
  assert.equal(lines, 1);
});

test("hook prints no bare-dispatch advice under deny or off config, on a sonnet session, or with a model", () => {
  const cases = [
    { config: { bareDispatch: "deny" } },
    { config: { bareDispatch: "off" } },
    { session: "claude-sonnet-5-5" },
    { model: "sonnet" },
  ];
  for (const c of cases) {
    const { out, lines } = noticeRun({ session: "claude-opus-5-5", agent: "general-purpose", ...c });
    assert.equal(out, "", JSON.stringify(c));
    assert.equal(lines, 1, JSON.stringify(c));
  }
});

test("a malformed config.json still exits 0, logs once and judges by the defaults", () => {
  const { out, lines } = noticeRun({ rawConfig: "{not json" });
  assert.equal(JSON.parse(out).systemMessage, NOTICE);
  assert.equal(lines, 1);
});
