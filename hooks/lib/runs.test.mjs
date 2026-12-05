import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STILL_RUNNING, runnerCommands } from "./runs.mjs";
import { PRESETS, addPreset, missingPresets, resolveExecutor } from "./presets.mjs";
import { parseConfig } from "./config-core.mjs";

const bash = (cmd) => execFileSync("bash", ["-c", cmd]).toString();

test("start runs the command detached and wait returns its output and exit code", () => {
  const base = join(mkdtempSync(join(tmpdir(), "mr runs ")), "r1").replaceAll("\\", "/");
  const { script, start, wait } = runnerCommands("echo out; echo err >&2; exit 3 # comment", base);
  writeFileSync(`${base}.sh`, script);
  assert.equal(bash(start), "");
  assert.equal(bash(wait), "out\nerr\nmodel-routing-exit: 3\n");
});

test("no command substitution in start or wait", () => {
  const { start, wait } = runnerCommands("x", "C:/d/r");
  assert.doesNotMatch(start + wait, /\$\(/);
});

test("wait reports still running while the job runs", () => {
  const base = join(mkdtempSync(join(tmpdir(), "mr runs ")), "r2").replaceAll("\\", "/");
  const { script, start, wait } = runnerCommands("sleep 3; echo late", base);
  writeFileSync(`${base}.sh`, script);
  bash(start);
  const quick = wait.replace(/\{1\.\.\d+\}/, "{1..1}").replace(/sleep \d+;/, "sleep 0;");
  assert.equal(bash(quick).trim(), STILL_RUNNING);
  assert.equal(bash(wait), "late\nmodel-routing-exit: 0\n");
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

test("addPreset appends to an existing route key and keeps its order", () => {
  const c = addPreset({ executors: {}, routes: { reviewer: ["codex-review", "self"] } }, "codex");
  assert.deepEqual(c.routes, { reviewer: ["codex-review", "self", "codex"], "model-routing:advisor": ["self", "codex"] });
  assert.deepEqual(addPreset(c, "codex").routes, c.routes);
  assert.deepEqual(missingPresets(c, ["codex", "grok", "x"]), ["grok"]);
});
