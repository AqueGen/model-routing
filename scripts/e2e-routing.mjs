// End-to-end check of role routing with real `claude -p` sessions and the plugin from this folder.
// Run before a release: node scripts/e2e-routing.mjs [--real] [name ...]
// --real also calls the installed codex, gemini and grok (a few short calls on their limits).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "plugins", "data", "model-routing-inline");
const work = mkdtempSync(join(tmpdir(), "mr-e2e-"));
const args = process.argv.slice(2);
const real = args.includes("--real");
const only = args.filter((a) => !a.startsWith("--"));

const echo = { run: "echo FROM-ECHO; cat {brief}" };
const scenarios = [
  {
    name: "self",
    config: { executors: { echo }, routes: { "model-routing:advisor": ["self", "echo"] } },
    prompt: "Reply with the single word PONG.",
    expect: (r) => /PONG/.test(r) && !/model-routing-exit/.test(r),
  },
  {
    name: "cli",
    config: { executors: { echo }, routes: { "model-routing:advisor": ["echo", "self"] } },
    prompt: "brief body line",
    expect: (r) => /FROM-ECHO/.test(r) && /brief body line/.test(r) && /model-routing-exit: 0/.test(r),
  },
  {
    name: "header",
    config: { executors: { echo: { run: "echo BASE={base}" } }, routes: { "model-routing:advisor": ["echo"] } },
    prompt: "base: feature/x-1\n\nignored body",
    expect: (r) => /BASE=feature\/x-1/.test(r) && /model-routing-exit: 0/.test(r),
  },
  {
    name: "bad-header",
    config: { executors: { echo: { run: "echo BASE={base}" } }, routes: { "model-routing:advisor": ["echo"] } },
    prompt: "base: a;touch PWNED\n\nbody",
    expect: (r) => /not allowed/.test(r) && !existsSync(join(work, "PWNED")),
  },
  {
    name: "check-fallback",
    config: { executors: { blocked: { run: "echo NEVER", check: "echo BLOCKED-TEST; exit 1" }, echo }, routes: { "model-routing:advisor": ["blocked", "echo"] } },
    prompt: "x",
    expect: (r) => /FROM-ECHO/.test(r) && !/NEVER/.test(r),
  },
  {
    name: "failed-run",
    config: { executors: { failer: { run: "echo boom; exit 3" }, echo }, routes: { "model-routing:advisor": ["failer", "echo"] } },
    prompt: "x",
    expect: (r) => /model-routing-exit: 3/.test(r),
    then: { prompt: "x", expect: (r) => /FROM-ECHO/.test(r) },
  },
  {
    name: "multi-wait",
    config: { executors: { slow: { run: "sleep 20; echo SLOW-DONE" } }, routes: { "model-routing:advisor": ["slow"] } },
    prompt: "x",
    expect: (r) => /SLOW-DONE/.test(r) && /model-routing-exit: 0/.test(r),
  },
];
const preset = (name) => ({
  name,
  real: true,
  config: { executors: { [name]: { preset: name } }, routes: { "model-routing:advisor": [name] } },
  prompt: "Reply with the single word PONG and nothing else.",
  expect: (r) => /PONG/.test(r) && /model-routing-exit: 0/.test(r),
});
scenarios.push(preset("codex"), preset("gemini"), preset("grok"));

function dispatch(prompt) {
  const outer = `Dispatch the model-routing:advisor agent in the foreground with exactly this prompt, keeping every line:\n<<<\n${prompt}\n>>>\nThen print a line E2E-BEGIN, the agent's full reply verbatim (or the refusal text if the dispatch was refused), and a line E2E-END. Nothing else.`;
  const r = spawnSync("claude", ["-p", "--plugin-dir", repo, "--allowedTools", "Agent", "--output-format", "text"], { cwd: work, input: outer, encoding: "utf8", timeout: 15 * 60000, shell: process.platform === "win32" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const m = out.match(/E2E-BEGIN([\s\S]*?)E2E-END/);
  return m ? m[1] : out;
}

const backup = mkdtempSync(join(tmpdir(), "mr-e2e-data-"));
if (existsSync(data)) cpSync(data, backup, { recursive: true });
const results = [];
try {
  const unit = spawnSync("claude", ["plugin", "test", "."], { cwd: repo, encoding: "utf8", shell: process.platform === "win32" });
  results.push({ name: "mod tests", ok: unit.status === 0, detail: (unit.stdout.match(/\d+ pass\s+\d+ fail/) ?? [""])[0].replace(/\s+/g, " ") });
  for (const s of scenarios) {
    if (only.length && !only.includes(s.name)) continue;
    if (s.real && !real) continue;
    rmSync(data, { recursive: true, force: true });
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "config.json"), JSON.stringify(s.config));
    let reply = dispatch(s.prompt);
    let ok = s.expect(reply);
    if (ok && s.then) {
      reply = dispatch(s.then.prompt);
      ok = s.then.expect(reply);
    }
    results.push({ name: s.name, ok, detail: ok ? "" : reply.trim().split("\n").slice(-6).join(" | ") });
    console.log(`${ok ? "PASS" : "FAIL"} ${s.name}`);
  }
} finally {
  rmSync(data, { recursive: true, force: true });
  if (readdirSync(backup).length) cpSync(backup, data, { recursive: true });
  rmSync(backup, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
console.log("\n" + results.map((r) => `${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  ${r.detail}` : ""}`).join("\n"));
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
