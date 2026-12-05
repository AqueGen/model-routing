import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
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

test("a job that cannot start ends the start command with exit 127", () => {
  const base = fresh("r4");
  mkdirSync(`${base}.sh`, { recursive: true });
  const { start } = runnerCommands("echo never", base);
  const out = bash(start.replace("{1..40}", "{1..2}"));
  assert.match(out, /model-routing-exit: 127\n$/);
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

test("addPreset never touches a route of another plugin with the same role name", () => {
  const c = addPreset({ executors: {}, routes: { "other:reviewer": ["self"] } }, "codex");
  assert.deepEqual(c.routes["other:reviewer"], ["self"]);
  assert.deepEqual(c.routes["model-routing:reviewer"], ["self", "codex"]);
});

test("addPreset is a no-op when the executor name already exists", () => {
  assert.equal(addPreset({ executors: { codex: { run: "mine" } }, routes: {} }, "codex"), null);
});
