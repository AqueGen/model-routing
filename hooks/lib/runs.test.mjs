import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STILL_RUNNING, runnerCommands } from "./runs.mjs";
import { PRESETS, addPreset, missingPresets, resolveExecutor } from "./presets.mjs";
import { parseConfig } from "./config-core.mjs";

const bash = (cmd) => execFileSync("bash", ["-c", cmd]).toString();
const fresh = (name) => join(mkdtempSync(join(tmpdir(), "mr runs ")), "runs", name).replaceAll("\\", "/");

test("start runs the command detached and wait returns its output and exit code", () => {
  const { start, wait } = runnerCommands("echo out; echo err >&2; exit 3 # comment", fresh("r1"));
  assert.equal(bash(start), "");
  assert.equal(bash(wait), "out\nerr\nmodel-routing-exit: 3\n");
});

test("a failed run prints the fail note before the exit line; a good run does not", () => {
  const failNote = "model-routing: x failed. Call it's role again.";
  const bad = runnerCommands("echo out; exit 2", fresh("f1"), { failNote });
  bash(bad.start);
  assert.equal(bash(bad.wait), `out\n\n${failNote}\nmodel-routing-exit: 2\n`);
  const good = runnerCommands("echo out", fresh("f2"), { failNote });
  bash(good.start);
  assert.equal(bash(good.wait), "out\nmodel-routing-exit: 0\n");
});

test("the start command carries the command, and neither command uses substitution", () => {
  const { start, wait } = runnerCommands("codex exec - < 'C:/b.md'", "C:/d/runs/r");
  assert.ok(start.includes("\ncodex exec - < 'C:/b.md'\n"));
  assert.doesNotMatch(start + wait, /\$\(/);
});

test("a command line equal to the heredoc delimiter does not end the script early", () => {
  const { start, wait } = runnerCommands("cat <<MODEL_ROUTING_RUN\nhi\nMODEL_ROUTING_RUN", fresh("r3"));
  bash(start);
  assert.equal(bash(wait), "hi\nmodel-routing-exit: 0\n");
});

test("wait reports still running while the job runs", () => {
  const { start, wait } = runnerCommands("sleep 3; echo late", fresh("r2"));
  bash(start);
  const quick = wait.replace(/\{1\.\.\d+\}/, "{1..1}").replace(/sleep \d+;/, "sleep 0;");
  assert.equal(bash(quick).trim(), STILL_RUNNING);
  assert.equal(bash(wait), "late\nmodel-routing-exit: 0\n");
});

test("a script that cannot be written fails at once with exit 127", () => {
  const base = fresh("r4");
  mkdirSync(`${base}.sh.tmp`, { recursive: true });
  const { start } = runnerCommands("echo never", base);
  assert.match(bash(start), /model-routing-exit: 127\n$/);
  assert.equal(existsSync(`${base}.log`), false);
});

test("a script that starts after the deadline never runs the command", () => {
  const base = fresh("r5");
  const { start } = runnerCommands("echo ran", base);
  const late = start.replace("{1..40}", "{1..1}").replace("{ nohup bash", "{ ( sleep 2; nohup bash").replace("2>&1 & }", "2>&1 ) > /dev/null 2>&1 & }");
  assert.match(bash(late), /model-routing-exit: 127\n$/);
  bash("sleep 4");
  assert.equal(existsSync(`${base}.log`), false);
});

test("a preset executor resolves to its command and own fields win", () => {
  assert.equal(resolveExecutor({ preset: "codex" }).run, PRESETS.codex.run);
  assert.equal(resolveExecutor({ preset: "codex" }).check, "codex login status");
  assert.equal(resolveExecutor({ preset: "codex", check: "my-check" }).check, "my-check");
  assert.equal(resolveExecutor({ preset: "codex" }).bin, undefined);
  assert.deepEqual(resolveExecutor({ run: "x" }), { run: "x" });
});

test("parseConfig keeps a known preset and drops an unknown one", () => {
  const c = parseConfig('{"executors":{"a":{"preset":"grok"},"b":{"preset":"nope"}}}');
  assert.deepEqual(c.executors, { a: { preset: "grok" } });
  assert.equal(c.discover, true);
  assert.equal(parseConfig('{"discover":false}').discover, false);
});

test("addPreset appends to the route the dispatch would use and keeps its order", () => {
  const c = addPreset({ executors: {}, routes: { reviewer: ["codex-review", "self"] } }, "codex");
  assert.deepEqual(c.routes, { reviewer: ["codex-review", "self", "codex"], "model-routing:advisor": ["self", "codex"] });
  assert.deepEqual(missingPresets(c, ["codex", "grok", "x"]), ["grok"]);
});

test("missingPresets hides an offer only when a command starts that tool", () => {
  const offered = (run) => missingPresets({ executors: { mine: { run } }, routes: {} }, ["codex"]).length === 1;
  for (const run of [
    "codex exec -",
    '"C:/Program Files/codex/codex.exe" exec -',
    "codex.cmd exec",
    "npx -y @openai/codex exec",
    'bash -c "codex exec -"',
    "cmd /c codex exec",
    "timeout 300 codex exec",
    "FOO=1 codex exec",
    "env FOO=1 codex exec",
    "node C:/x/codex-companion.mjs review",
    "npx -y @openai/codex@latest exec",
    "npx codex@0.5.1 exec",
    'cmd /s /c "codex exec"',
    'pwsh -Command "codex exec"',
  ]) assert.equal(offered(run), false, run);
  for (const run of [
    "echo codex",
    "grep codex log.txt",
    "node build.mjs codex",
    "cat {brief}",
    'node --title "codex runner" build.mjs',
    'bash -c "echo codex"',
    "",
    '"',
    "bash -c",
  ]) assert.equal(offered(run), true, run);
});

test("parseConfig drops an executor whose run is not a string", () => {
  assert.deepEqual(parseConfig('{"executors":{"a":{"preset":"codex","run":5}}}').executors, {});
});

test("addPreset never touches a route of another plugin with the same role name", () => {
  const c = addPreset({ executors: {}, routes: { "other:reviewer": ["self"] } }, "codex");
  assert.deepEqual(c.routes["other:reviewer"], ["self"]);
  assert.deepEqual(c.routes["model-routing:reviewer"], ["self", "codex"]);
});

test("addPreset is a no-op when the executor name already exists", () => {
  assert.equal(addPreset({ executors: { codex: { run: "mine" } }, routes: {} }, "codex"), null);
});
