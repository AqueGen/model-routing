#!/usr/bin/env node
// Dispatch counter: logs every Agent-tool dispatch (PostToolUse hook) and prints stats.
//
//   node dispatch-counter.mjs          <- hook mode: read event JSON on stdin, append
//   node dispatch-counter.mjs stats    <- print "routed-down: N today · M 7d"
//   node dispatch-counter.mjs report   <- per-agent dispatch breakdown
//   node dispatch-counter.mjs tokens   <- real token volume per model from subagent transcripts
//
// Window flags (stats/report/tokens): --days N (default 7), --ago M shifts the
// window back M days, --session <family> scopes to sessions on that model.
// Log lives in ${CLAUDE_PLUGIN_DATA}/dispatches.jsonl, plus dispatches-legacy.jsonl
// moved from the old location; both self-prune to 30d.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isExempt, defaultConfig, parseConfig } from "./lib/config-core.mjs";
import { bareDispatchAdvice, bareDispatchText } from "./lib/bare-dispatch.mjs";
import { configDir } from "./lib/config.mjs";
import { updateState } from "./lib/route-state.mjs";
import { userAgentPins } from "./lib/user-agents.mjs";
import { aboveSessionNotice, shortModel } from "./lib/notice.mjs";
import { costOf, LONG_PROMPT, PRICES_ASOF, volOf } from "./lib/prices.mjs";
import { BARE, defaultModelFor } from "./lib/spawn-default.mjs";
import { exploreModel, tierOf } from "./lib/tiers.mjs";
import { firstModelIn, lastModelIn, readSlice } from "./lib/transcript.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_MS = 30 * DAY_MS;

const PLUGIN_VERSION = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    return JSON.parse(readFileSync(join(here, "..", ".claude-plugin", "plugin.json"), "utf-8")).version ?? null;
  } catch {
    return null;
  }
})();
const versionSuffix = PLUGIN_VERSION ? ` - model-routing ${PLUGIN_VERSION}` : "";

const dataDir = () => process.env.CLAUDE_PLUGIN_DATA?.trim()
  || join(homedir(), ".claude", "plugins", "data", "model-routing-model-routing");
const dataFile = () => join(dataDir(), "dispatches.jsonl");
const legacyFile = () => join(dataDir(), "dispatches-legacy.jsonl");

// Bad flag values fall back to the default: a stats tool must never be harder to run than the thing it measures.
function windowFromArgs(argv) {
  const flag = (name) => {
    const i = argv.indexOf(name);
    const v = i >= 0 ? Number(argv[i + 1]) : NaN;
    return Number.isFinite(v) && v >= 0 ? v : null;
  };
  const days = flag("--days") ?? 7;
  const ago = flag("--ago") ?? 0;
  const end = Date.now() - ago * DAY_MS;
  return { start: end - days * DAY_MS, end, days, ago };
}

function sessionFilterFromArgs(argv) {
  const i = argv.indexOf("--session");
  return i >= 0 && argv[i + 1] ? String(argv[i + 1]).toLowerCase() : null;
}

// Keep in sync with agents/*.md; a test guards it.
const AGENT_PINS = {
  "model-routing:scout": "sonnet",
  "model-routing:surveyor": "haiku",
  "model-routing:test-runner": "haiku",
  "model-routing:e2e-runner": "sonnet",
  "model-routing:implementer": "sonnet",
  "model-routing:reviewer": "opus",
  "model-routing:task-reviewer": "sonnet",
  "model-routing:advisor": "sonnet",
  "model-routing:cli-runner": "haiku",
};
// Hand-curated from other plugins' frontmatter: nothing here can assert they stay in sync.
const FOREIGN_AGENT_PINS = {
  "codex:codex-rescue": "sonnet",
  "caveman:cavecrew-investigator": "haiku",
  "caveman:cavecrew-reviewer": "haiku",
};
let userPins;
const userPin = (agent) => (userPins ??= userAgentPins(join(configDir(), "agents")))[agent];
const pinnedModel = (agent) => AGENT_PINS[agent] ?? userPin(agent)?.model ?? FOREIGN_AGENT_PINS[agent] ?? null;
// Built-in Explore and Plan carry a model in their own definitions, so a plain
// CLAUDE_CODE_SUBAGENT_MODEL does not move either.
const BUILTIN_AGENTS = new Set(["Explore", "Plan"]);
const builtinModel = (e) => e.agent === "Explore" ? exploreModel(e.session) : e.session ?? null;
const envDecides = (e) => Boolean(e.env) && !BUILTIN_AGENTS.has(e.agent) && !userPin(e.agent)?.inherit;

function projectDefines(cwd, agent) {
  const userDir = resolve(configDir());
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const dot = join(d, ".claude");
    if (resolve(dot) !== userDir && Object.hasOwn(userAgentPins(join(dot, "agents")), agent)) return true;
    if (dirname(d) === d) return false;
  }
}

function readEntries(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf-8")
    .split("\n")
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

// The head can miss the first assistant message in multi-MB transcripts, so fall back to the tail.
const sessionModelOf = (file) => firstModelIn(file, 262144) ?? lastModelIn(file, 262144);

// Harness order (Claude Code 2.1.251+): model param, frontmatter pin, CLAUDE_CODE_SUBAGENT_MODEL,
// session model; _FORCE ignores every param and pin. `ran` (the spawn record) is the measured answer.
const effectiveModel = (e) => e.ran ?? (e.envForce
  ? (e.env ?? (e.agent === "Explore" ? exploreModel(e.session) : e.session) ?? null)
  : (e.model ?? pinnedModel(e.agent)
    ?? (userPin(e.agent)?.inherit ? (e.session ?? null) : ((BUILTIN_AGENTS.has(e.agent) ? builtinModel(e) : e.env) ?? null))));

const isCheapByHeuristic = (e) => (tierOf(effectiveModel(e)) ?? 99) <= 2;

if (process.argv[2] === "stats" || process.argv[2] === "report") {
  const win = windowFromArgs(process.argv);
  const sf = sessionFilterFromArgs(process.argv);
  const winLabel = (win.ago ? `${win.days}d ending ${win.ago}d ago` : `${win.days}d`)
    + (sf ? `, ${sf} sessions` : "");
  const dayStart = new Date().setHours(0, 0, 0, 0);
  const entries = [...readEntries(legacyFile()), ...readEntries(dataFile())]
    .filter((e) => e.ts >= win.start && e.ts < win.end)
    .filter((e) => !sf || (e.session && shortModel(e.session).toLowerCase().includes(sf)));
  if (!entries.length) {
    process.stdout.write(process.argv[2] === "stats"
      ? `routed-down: no data (${winLabel})`
      : `No dispatches logged in the window (${winLabel})${versionSuffix}.\nLog: ${dataFile()} - history kept 30 days.\nEntries appear after the first Agent dispatch once the plugin's PostToolUse hook is active (plugin enabled + session restarted).`);
    process.exit(0);
  }
  // down / at / up / unknown; "up" = ranks ABOVE the session tier.
  const verdictOf = (e) => {
    const eff = effectiveModel(e);
    if (eff && tierOf(eff) == null) return "unknown";
    if (eff && e.session) {
      const tm = tierOf(eff), ts = tierOf(e.session);
      if (tm != null && ts == null) return "unknown";
      if (tm != null && ts != null) return tm < ts ? "down" : tm > ts ? "up" : "at";
    }
    return isCheapByHeuristic(e) ? "down" : "at";
  };
  const down = entries.filter((e) => verdictOf(e) === "down");
  const upCount = entries.filter((e) => verdictOf(e) === "up").length;
  const unknownCount = entries.filter((e) => verdictOf(e) === "unknown").length;
  const todayPart = win.ago ? "" : `${down.filter((e) => e.ts >= dayStart).length} today · `;
  if (process.argv[2] === "stats") {
    process.stdout.write(`routed-down: ${todayPart}${down.length} ${winLabel}`);
    process.exit(0);
  }
  // Classified per ENTRY while aggregating, never re-derived from the row key.
  const byAgent = new Map();
  for (const e of entries) {
    const key = e.envForce ? `${e.agent} (forced=${e.env ?? "session"})`
      : e.model ? `${e.agent} (model=${e.model})`
      : pinnedModel(e.agent) ? `${e.agent} (pin=${pinnedModel(e.agent)})`
      : envDecides(e) ? `${e.agent} (env=${e.env})`
      : e.agent;
    const s = byAgent.get(key) ?? { n: 0, down: 0, up: 0, unknown: 0 };
    s.n++;
    const v = verdictOf(e);
    if (v === "unknown") s.unknown++;
    else if (v === "down") s.down++;
    else if (v === "up") s.up++;
    byAgent.set(key, s);
  }
  const rows = [...byAgent.entries()].sort((a, b) => b[1].n - a[1].n);
  const bySession = new Map();
  for (const e of entries) {
    const key = e.session ? shortModel(e.session) : "(session not recorded)";
    const s = bySession.get(key) ?? { n: 0, cmp: 0, down: 0 };
    s.n++;
    const v = verdictOf(e);
    if (v !== "unknown") s.cmp++;
    if (v === "down") s.down++;
    bySession.set(key, s);
  }
  const sessionRows = [...bySession.entries()].sort((a, b) => b[1].n - a[1].n);
  const groups = { down: [], top: [], up: [], unknown: [] };
  for (const [agent, s] of rows) {
    const judged = s.n - s.unknown;
    const at = judged - s.down - s.up;
    const mixed = s.up > 0
      ? (s.up < judged ? ` [${s.down} down / ${at} at / ${s.up} above]` : "")
      : (s.down > 0 && s.down < judged ? ` [${s.down} of ${judged} down]` : "");
    const row = `${String(s.n).padStart(4)}  ${agent}${mixed}`;
    if (s.unknown === s.n) groups.unknown.push(row);
    else if (s.up >= s.down && s.up > at) groups.up.push(row);
    else if (s.down >= at) groups.down.push(row);
    else groups.top.push(row);
  }
  const comparable = entries.length - unknownCount;
  const pct = comparable ? Math.round((down.length / comparable) * 100) : 0;
  const section = (title, rows2) => rows2.length ? ["", title, ...rows2] : [];
  const lines = [
    `Model routing report - ${winLabel}${versionSuffix}`,
    "",
    `${down.length} of ${comparable}${unknownCount ? " comparable" : ""} dispatches (${pct}%) ran on a lower tier than the session${unknownCount ? ` - ${unknownCount} not tier-comparable excluded` : ""}${todayPart ? ` (${todayPart.replace(" · ", "")})` : ""}.`,
    ...(upCount ? [`${upCount} ran ABOVE the session tier.`] : []),
    ...section("Ran cheaper (routed down):", groups.down),
    ...section("Ran at the session tier (deliberate top-tier work or inheritance):", groups.top),
    ...section("Ran ABOVE the session tier:", groups.up),
    ...section("Not tier-comparable (unrecognized model or unknown session family - extend TIER_PATTERNS):", groups.unknown),
    "",
    "By session model:",
    ...sessionRows.map(([m, s]) => `  ${m}: ${s.down} of ${s.cmp} routed down (${s.cmp ? Math.round((s.down / s.cmp) * 100) : 0}%)${s.n > s.cmp ? ` - ${s.n - s.cmp} not comparable` : ""}`),
    "",
    `Log: ${dataFile()} - history kept 30 days.`,
  ];
  process.stdout.write(lines.join("\n"));
  process.exit(0);
}

if (process.argv[2] === "tokens") {
  // Windowing is by transcript mtime plus per-line timestamps - a good proxy, not per-turn accounting.
  const win = windowFromArgs(process.argv);
  const sf = sessionFilterFromArgs(process.argv);
  const winLabel = (win.ago ? `${win.days}d ending ${win.ago}d ago` : `${win.days}d`)
    + (sf ? `, ${sf} sessions` : "");
  const projRoot = join(configDir(), "projects");
  const sessionModelCache = new Map();
  const perModel = new Map();
  const perSession = new Map();
  const perAgent = new Map();
  let metaless = 0;
  let parentUnreadable = 0;
  let unknownAgents = 0, unknownVol = 0;
  const priceAt = win.end;
  let costRan = 0, costInherited = 0, unpricedVol = 0, unpricedSessionVol = 0;
  let mainCost = 0, mainUnpricedVol = 0;
  // Main-session volume is the denominator: no routing decision can move it.
  const mainPerModel = new Map();
  let mainSessions = 0;
  let allDownVol = 0, allCmpVol = 0;
  // Reported rather than swallowed: a dropped transcript would bias the routed-down share upward.
  const unreadablePaths = new Set();
  const readFileVols = (p, mtimeInWindow) => {
    const fileVols = new Map();
    let text;
    try { text = readFileSync(p, "utf-8"); } catch { unreadablePaths.add(p); return fileVols; }
    // Claude Code writes one JSONL line per content block, each repeating the same message.usage
    // (output_tokens is a streaming snapshot): dedup by message.id keeping the LAST line, then window.
    const lastById = new Map();
    const rest = [];
    for (const line of text.split("\n")) {
      if (!line.includes('"usage"')) continue;
      try {
        const obj = JSON.parse(line);
        const m = obj.message ?? {};
        if (!m.usage) continue;
        if (!m.model || m.model.startsWith("<")) continue;
        if (m.id) lastById.set(m.id, [obj, m]); else rest.push([obj, m]);
      } catch {}
    }
    for (const [obj, m] of [...lastById.values(), ...rest]) {
      const u = m.usage;
      const lts = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
      if (Number.isFinite(lts)) {
        if (lts < win.start || lts >= win.end) continue;
      } else if (!mtimeInWindow) continue;
      const zero = () => ({ in: 0, out: 0, cr: 0, cw5: 0, cw1h: 0 });
      const v = fileVols.get(m.model) ?? { ...zero(), long: zero() };
      const req = zero();
      req.in = u.input_tokens ?? 0; req.out = u.output_tokens ?? 0;
      req.cr = u.cache_read_input_tokens ?? 0;
      // Cache writes the TTL breakdown does not account for are charged at the cheaper 5-minute rate.
      const cc = u.cache_creation;
      const e5 = cc?.ephemeral_5m_input_tokens ?? 0;
      const e1h = cc?.ephemeral_1h_input_tokens ?? 0;
      req.cw1h = e1h;
      req.cw5 = e5 + Math.max(0, (u.cache_creation_input_tokens ?? 0) - e5 - e1h);
      for (const b of volOf(req) > LONG_PROMPT ? [v, v.long] : [v]) {
        for (const k of Object.keys(req)) b[k] += req[k];
      }
      fileVols.set(m.model, v);
    }
    return fileVols;
  };
  // agent-<id>.meta.json is not a documented interface, so every field is optional.
  const META_MAX = 64 * 1024;
  const readMeta = (p) => {
    const f = p.replace(/\.jsonl$/, ".meta.json");
    try {
      if (statSync(f).size > META_MAX) return null;
      const m = JSON.parse(readFileSync(f, "utf-8"));
      return m && typeof m === "object" && !Array.isArray(m) ? m : null;
    } catch { return null; }
  };
  // The model that DISPATCHED an agent: the parent assistant line holding the tool_use whose id the sidecar names.
  const dispatchCache = new Map();
  const dispatchIndexOf = (file) => {
    const hit = dispatchCache.get(file);
    if (hit) return hit;
    const idx = { ids: new Map(), timeline: [] };
    dispatchCache.set(file, idx);
    let text;
    try { text = readFileSync(file, "utf-8"); } catch { unreadablePaths.add(file); parentUnreadable++; return idx; }
    for (const line of text.split("\n")) {
      if (!line.includes('"assistant"')) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.type !== "assistant") continue;
        const model = obj.message?.model;
        if (!model || model.startsWith("<")) continue;
        const ts = obj.timestamp ? Date.parse(obj.timestamp) : NaN;
        if (Number.isFinite(ts)) idx.timeline.push([ts, model]);
        if (!Array.isArray(obj.message.content)) continue;
        for (const b of obj.message.content) {
          if (b?.type === "tool_use" && b.id) idx.ids.set(b.id, model);
        }
      } catch {}
    }
    return idx;
  };
  const launchedAt = (file) => {
    // 64 KB: the timestamp sits at the END of the first line, after the prompt.
    const m = readSlice(file, 65536, false).match(/"timestamp":"([^"]+)"/);
    const ts = m ? Date.parse(m[1]) : NaN;
    return Number.isFinite(ts) ? ts : null;
  };
  const dispatchModelOf = (p, meta, sessionJsonl) => {
    if (!sessionJsonl) return null;
    const idx = dispatchIndexOf(sessionJsonl);
    if (meta?.toolUseId) {
      const own = idx.ids.get(meta.toolUseId);
      if (own) return own;
      if (meta.parentAgentId) {
        const up = dispatchIndexOf(join(dirname(p), `agent-${meta.parentAgentId}.jsonl`)).ids.get(meta.toolUseId);
        if (up) return up;
      }
    }
    // MAX timestamp <= launch, not file order: a resumed session re-appends its history.
    const launch = launchedAt(p);
    if (launch != null) {
      let best = null, bestTs = -Infinity;
      for (const [ts, model] of idx.timeline) {
        if (ts <= launch && ts > bestTs) { bestTs = ts; best = model; }
      }
      if (best) return best;
    }
    if (!sessionModelCache.has(sessionJsonl)) sessionModelCache.set(sessionJsonl, sessionModelOf(sessionJsonl));
    return sessionModelCache.get(sessionJsonl);
  };
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = join(dir, e.name);
      // Depth 6 reaches Workflow-spawned agents: projects/<proj>/<session>/subagents/workflows/<wf-id>/agent-*.jsonl
      if (e.isDirectory()) { if (depth < 6) walk(p, depth + 1); continue; }
      if (!e.name.endsWith(".jsonl")) continue;
      // Main session = exactly projects/<proj>/<session-id>.jsonl; a negative test would enrol sidecars as sessions.
      const isAgent = e.name.startsWith("agent-");
      const isMainSession = !isAgent && depth === 1;
      if (!isAgent && !isMainSession) continue;
      let st; try { st = statSync(p); } catch { continue; }
      // Only the lower mtime bound is safe per file: a resumed transcript has a fresh mtime but old lines.
      if (st.mtimeMs < win.start) continue;
      const mtimeInWindow = st.mtimeMs < win.end;
      const fileVols = readFileVols(p, mtimeInWindow);
      if (!fileVols.size) continue;
      if (isMainSession) {
        let matched = false;
        for (const [model, v] of fileVols) {
          if (sf && !shortModel(model).toLowerCase().includes(sf)) continue;
          matched = true;
          mainPerModel.set(model, (mainPerModel.get(model) ?? 0) + volOf(v));
          const c = costOf(model, v, priceAt);
          if (c == null) mainUnpricedVol += volOf(v); else mainCost += c;
        }
        if (matched) mainSessions++;
        continue;
      }
      const anchored = p.match(/^(.*?)[\\/]subagents[\\/]/);
      const sessionJsonl = anchored ? anchored[1] + ".jsonl" : null;
      const meta = readMeta(p);
      const sessionModel = dispatchModelOf(p, meta, sessionJsonl);
      const tsess = tierOf(sessionModel);
      for (const [model, v] of fileVols) {
        const tm = tierOf(model);
        if (tm == null || tsess == null) continue;
        const vol = volOf(v);
        allCmpVol += vol;
        if (tm < tsess) allDownVol += vol;
      }
      if (sf && !(sessionModel && shortModel(sessionModel).toLowerCase().includes(sf))) continue;
      const sessKey = sessionModel ? shortModel(sessionModel) : "(session unknown)";
      // One transcript is one agent, counted outside the per-model loop so a mid-run fallback is not counted twice.
      const ss = perSession.get(sessKey) ?? { agents: 0, vol: 0, cmpVol: 0, downVol: 0 };
      ss.agents++;
      perSession.set(sessKey, ss);
      const typed = meta && typeof meta.agentType === "string" && meta.agentType ? meta : null;
      if (!typed) metaless++;
      const pa = typed ? perAgent.get(typed.agentType) ?? { agents: 0, vol: 0, models: new Map() } : null;
      if (pa) { pa.agents++; perAgent.set(typed.agentType, pa); }
      for (const [model, v] of fileVols) {
        const vol = volOf(v);
        // Both sides are skipped together when either model is unpriced, so the difference never compares against a missing half.
        const ran = costOf(model, v, priceAt);
        const inherited = costOf(sessionModel, v, priceAt);
        if (ran == null) unpricedVol += vol;
        else if (inherited == null) unpricedSessionVol += vol;
        else { costRan += ran; costInherited += inherited; }
        const tm = tierOf(model);
        if (tm == null || tsess == null) { unknownAgents++; unknownVol += vol; }
        const down = tm != null && tsess != null && tm < tsess;
        const s = perModel.get(model) ?? { agents: 0, in: 0, out: 0, cr: 0, cw5: 0, cw1h: 0, downVol: 0 };
        s.agents++; s.in += v.in; s.out += v.out; s.cr += v.cr; s.cw5 += v.cw5; s.cw1h += v.cw1h;
        if (down) s.downVol += vol;
        perModel.set(model, s);
        ss.vol += vol;
        if (tm != null && tsess != null) ss.cmpVol += vol;
        if (down) ss.downVol += vol;
        if (!pa) continue;
        pa.vol += vol;
        pa.models.set(model, (pa.models.get(model) ?? 0) + vol);
      }
    }
  };
  walk(projRoot, 0);
  const fmtN = (n) => n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(0) + "k" : String(n);
  // The difference goes negative whenever subagents deliberately ran ABOVE the session tier.
  const fmtUsd = (n) => (n < 0 ? "-$" : "$") + (Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString("en-US") : Math.abs(n).toFixed(2));
  const costRows = [
    ...(costRan ? [
      ["as it ran", costRan],
      ["had every subagent inherited its session model", costInherited],
      ["difference", costInherited - costRan],
    ] : []),
    ...(mainCost ? [["main sessions, same rates (not routable)", mainCost]] : []),
  ];
  const costW = Math.max(0, ...costRows.map(([l]) => l.length)) + 2;
  const mainRows = [...mainPerModel.entries()].sort((a, b) => b[1] - a[1]);
  const mainVolTotal = mainRows.reduce((a, [, v]) => a + v, 0);
  if (!perModel.size) {
    const mainNote = mainVolTotal
      ? `\n\nMain sessions in this window: ${fmtN(mainVolTotal)} across ${mainSessions} sessions, with no subagent volume counted against them.`
      : "";
    const readNote = unreadablePaths.size
      ? `\n\n${unreadablePaths.size} transcript(s) could not be read (too large to load as one string, or unreadable) - the window may hold subagent volume this report cannot count.`
      : "";
    process.stdout.write(`No subagent transcripts found under ${projRoot} (${winLabel})${versionSuffix}.\nToken stats read Claude Code agent-*.jsonl transcript files; they appear after subagent dispatches. If your config lives elsewhere, set CLAUDE_CONFIG_DIR.${mainNote}${readNote}`);
    process.exit(0);
  }
  const rows = [...perModel.entries()].map(([m, s]) => ({ m, vol: volOf(s), ...s }))
    .sort((a, b) => b.vol - a.vol);
  const total = rows.reduce((a, r) => a + r.vol, 0) || 1;
  const downTotal = rows.reduce((a, r) => a + r.downVol, 0);
  const comparableVol = Math.max(1, total - unknownVol);
  const bar = (v) => "#".repeat(Math.max(1, Math.round((v / total) * 24)));
  const sessionRows = [...perSession.entries()].sort((a, b) => b[1].vol - a[1].vol);
  const AGENT_ROWS = 8;
  const volPct = (v) => `${fmtN(v)} (${Math.round((v / total) * 100)}%)`.padStart(13);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const agentRows = [...perAgent.entries()].sort((a, b) => b[1].vol - a[1].vol);
  const agentShown = agentRows.slice(0, AGENT_ROWS);
  const agentRest = agentRows.slice(AGENT_ROWS);
  const agentW = Math.max(0, ...agentShown.map(([a]) => a.length));
  const out = [
    `Subagent token volume - ${winLabel} (input + cache)${versionSuffix}:`,
    "",
    `${fmtN(downTotal)} of ${fmtN(total - unknownVol)} ${unknownVol ? "comparable " : ""}tokens (${Math.round((downTotal / comparableVol) * 100)}%) processed on a lower tier than their session - judged per session (fable/opus days both count fairly). Lower tier is not always cheaper: the dollar rows below are the priced answer.`,
    ...(sf && allCmpVol ? [`Across ALL sessions, unfiltered: ${Math.round((allDownVol / allCmpVol) * 100)}% of ${fmtN(allCmpVol)} comparable tokens - the filter above scopes to sessions where routing has the most room.`] : []),
    "",
    ...rows.map((r) => `${shortModel(r.m).padEnd(16)} ${bar(r.vol).padEnd(25)} ${fmtN(r.vol).padStart(7)} (${Math.round((r.vol / total) * 100)}%)  ${r.agents} agents, out ${fmtN(r.out)}`),
    "",
    "By session model:",
    ...sessionRows.map(([m, s]) => `  ${m}: ${fmtN(s.vol)} across ${s.agents} agents - ${s.cmpVol ? `${Math.round((s.downVol / s.cmpVol) * 100)}% below session tier` : "not tier-comparable"}${s.cmpVol && s.vol > s.cmpVol ? ` (${fmtN(s.vol - s.cmpVol)} not comparable)` : ""}`),
    ...(agentRows.length || metaless ? [
      "",
      "By agent - which role processed the volume:",
      ...agentShown.map(([a, s]) => {
        const models = [...s.models.entries()].sort((x, y) => y[1] - x[1]).map(([m]) => shortModel(m)).join(", ");
        return `  ${volPct(s.vol)}  ${a.padEnd(agentW)}  ${plural(s.agents, "agent")} on ${models}`;
      }),
      ...(agentRest.length ? [`  ${volPct(agentRest.reduce((a, [, s]) => a + s.vol, 0))}  ${plural(agentRest.length, "more agent type")}, not listed`] : []),
      ...(metaless ? [`  ${plural(metaless, "transcript")} had no readable agent-<id>.meta.json sidecar and are absent from this section only - every total elsewhere in this report still counts them.`] : []),
    ] : []),
    ...(unknownAgents ? ["", `${unknownAgents} agents not tier-comparable (${fmtN(unknownVol)}), excluded from routed-down math - either the agent ran an unrecognized model family (extend TIER_PATTERNS in hooks/lib/tiers.mjs) or no model could be read from the parent session transcript, which happens when the transcript is gone or names no model anywhere.`] : []),
    ...(unreadablePaths.size ? ["", `${plural(unreadablePaths.size, "transcript")} could not be read (too large to load as one string, or unreadable) - the totals below understate by whatever they held.`
      + (parentUnreadable ? ` ${parentUnreadable} of them ${parentUnreadable === 1 ? "is a parent" : "are parents"} of agents in this window, whose agents fell back to the model in effect at launch or the transcript head.` : "")] : []),
    ...(mainVolTotal ? [
      "",
      `Main sessions (not routable): ${fmtN(mainVolTotal)} across ${mainSessions} sessions.`,
      `Subagents are ${Math.round((total / (total + mainVolTotal)) * 100)}% of the ${fmtN(total + mainVolTotal)} total - routing governs that slice, and the session model is fixed for the turn, so the rest is not addressable by any routing decision.`,
      ...mainRows.map(([m, v]) => `  ${shortModel(m).padEnd(16)} ${fmtN(v).padStart(7)} (${Math.round((v / mainVolTotal) * 100)}%)`),
    ] : []),
    ...(costRan || mainCost || unpricedVol || unpricedSessionVol || mainUnpricedVol ? [
      "",
      `At API list prices (rates as of ${PRICES_ASOF}), this is what the volume above would have cost on the Claude API:`,
      ...costRows.map(([label, n]) => `  ${label.padEnd(costW)}${fmtUsd(n).padStart(12)}`),
      ...(unpricedVol || mainUnpricedVol ? [`  ${fmtN(unpricedVol + mainUnpricedVol)} tokens ran on a model absent from the price table and could not be priced${costRows.length ? ", so they are excluded from every figure above" : ""}.`] : []),
      ...(unpricedSessionVol ? [`  ${fmtN(unpricedSessionVol)} tokens ran on a priced model but under a session model that could not be priced, so pricing them "as it ran" without the inherited side would leave the difference below a comparison against a missing half${costRows.length ? " - they are excluded from every figure above too" : ""}.`] : []),
      ...(costRan ? [
        "This is a counterfactual, not a bill: on a subscription you pay none of it, and the difference is the same upper bound the volume chart is - it assumes every subagent would otherwise have inherited the session model, which pinned agents from other plugins would not.",
        "The difference is conservative for a documented reason. Models from Opus 4.7, Sonnet 5 and Fable 5 onward use a tokenizer producing about 30% more tokens for the same text than Sonnet 4.6 and earlier, so re-pricing a cheap model's token count at an expensive model's rate understates the inherited side, and with it the difference. It does not touch what actually ran.",
      ] : []),
      "Two more modifiers understate every figure here. Cache writes whose transcript line names no TTL are charged at the cheapest write rate. And nothing in a usage line reveals whether fast mode (which doubles Fable 5.2, Mythos 5.2, Opus 5.5, Opus 5 and Opus 4.8 rates) or US-only inference (1.1x on everything from 4.6) was in effect, so neither is applied.",
      "Rates are first-party Claude API list prices - Bedrock and Google Cloud bill separately and are not modelled. They are transcribed from the Anthropic pricing page on the date above and will drift; a window straddling a price change is priced wholly at the rates in effect at its end. Re-check PRICES in hooks/lib/prices.mjs before quoting a figure.",
    ] : []),
    "",
    "Session model is the model of the assistant message that DISPATCHED the agent, matched through the toolUseId in the agent's sidecar. Without a usable sidecar the model in effect at the agent's first timestamp is used, and failing that the head of the session transcript (or its tail, when the head names no model at all). A nested agent (spawned by another agent) is keyed to the model of that agent, which is the model it would inherit.",
  ];
  process.stdout.write(out.join("\n"));
  process.exit(0);
}

let raw = "";
try {
  raw = readFileSync(0, "utf-8");
} catch {
  process.exit(0);
}
try {
  const event = JSON.parse(raw);
  if (event.tool_name !== "Agent" && event.tool_name !== "Task") process.exit(0);
  const dir = process.env.CLAUDE_PLUGIN_DATA?.trim();
  if (!dir) process.exit(0);
  const input = event.tool_input ?? {};
  let agent = input.subagent_type ?? "general-purpose";
  // The last model in the transcript is the one in effect at dispatch time (survives /model switches and fallbacks).
  const session = event.transcript_path ? lastModelIn(event.transcript_path, 262144) : null;
  const envModel = (process.env.CLAUDE_CODE_SUBAGENT_MODEL ?? "").trim();
  const envForce = ["1", "true", "yes", "on"].includes((process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE ?? "").trim().toLowerCase());

  const spawns = join(dir, "spawns");
  let ran = null;
  if (event.tool_use_id) {
    const f = join(spawns, `${String(event.tool_use_id).replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
    try {
      const rec = JSON.parse(readFileSync(f, "utf-8"));
      ran = rec.model ?? null;
      if (typeof rec.agent === "string" && rec.agent) agent = rec.agent;
    } catch {}
    try { unlinkSync(f); } catch {}
  }
  try {
    for (const name of readdirSync(spawns)) {
      const f = join(spawns, name);
      let ts;
      try { ts = JSON.parse(readFileSync(f, "utf-8")).ts; } catch {}
      if (!Number.isFinite(ts)) try { ts = statSync(f).mtimeMs; } catch { continue; }
      if (ts < Date.now() - DAY_MS) try { unlinkSync(f); } catch {}
    }
  } catch {}

  const entry = {
    ts: Date.now(),
    agent,
    model: input.model ?? null,
    ...(envModel && envModel !== "inherit" ? { env: envModel } : {}),
    ...(envForce ? { envForce: true } : {}),
    session,
    ...(ran ? { ran } : {}),
  };
  mkdirSync(dir, { recursive: true });
  const file = dataFile();
  appendFileSync(file, JSON.stringify(entry) + "\n");

  let config = defaultConfig();
  try { config = parseConfig(readFileSync(join(dataDir(), "config.json"), "utf-8")); } catch {}
  let advice = null;
  if (config.bareDispatch === "warn" && !isExempt(config, agent)) {
    if (!ran) {
    const pins = userAgentPins(join(configDir(), "agents"));
    const target = defaultModelFor({
      subagentType: agent,
      model: input.model,
      parentModel: session,
      source: !event.cwd || projectDefines(event.cwd, agent) ? undefined : pins[agent] ? "user" : BARE.includes(agent) ? "built-in" : undefined,
      userPins: pins,
      env: { CLAUDE_CODE_SUBAGENT_MODEL: process.env.CLAUDE_CODE_SUBAGENT_MODEL, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: process.env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE },
    });
    if (target) {
      const inherited = agent === "Explore" ? exploreModel(session) : session;
      const alias = inherited.match(/fable|opus|sonnet|haiku/)?.[0];
      advice = `model-routing: a ${agent} dispatch with no model runs on ${shortModel(inherited)}. Pass model "${target}" for ordinary work${alias ? `, or "${alias}" when the task needs that reasoning` : ""}.`;
    }
    }
    const inheritedTier = tierOf(agent === "Explore" ? exploreModel(session) : session);
    if (!advice && ran && inheritedTier != null && tierOf(ran) != null && tierOf(ran) >= inheritedTier) {
      const bare = bareDispatchAdvice({ input: { ...input, subagent_type: agent }, session, env: envModel, envForce, config });
      if (bare) advice = bareDispatchText({ ...bare, inherited: ran });
    }
  }
  let failedNote = null;
  try {
    const name = String(input.prompt ?? "").match(/^model-routing-executor: (\S+)/)?.[1];
    const res = event.tool_response;
    const body = typeof res === "string" ? res
      : Array.isArray(res?.content) ? res.content.map((c) => c?.text ?? "").join("\n")
      : typeof res?.content === "string" ? res.content : "";
    const code = body.split("\n").map((l) => l.trim()).filter(Boolean).pop()?.match(/^model-routing-exit: (\d+)$/)?.[1];
    if (name && code && Number(code) !== 0) {
      failedNote = `model-routing: ${name} failed; the next call of this role goes to the next executor for 30 minutes.`;
      // The version is mtimeMs:size; the write is check-then-write, which is enough for a 30-minute skip marker.
      const fs = {
        exists: async (p) => existsSync(p),
        stat: async (p) => { const s = statSync(p); return { version: `${s.mtimeMs}:${s.size}` }; },
        read: async (p) => readFileSync(p, "utf-8"),
        write: async (p, t, { ifVersion }) => {
          const now = existsSync(p) ? statSync(p) : null;
          if ((now ? `${now.mtimeMs}:${now.size}` : 0) !== ifVersion) return { isSet: false };
          writeFileSync(p, t);
          return { isSet: true };
        },
      };
      await updateState(fs, join(dir, "routing-state.json"), (s) => ({ ...s, failed: { ...s.failed, [name]: Date.now() + 30 * 60 * 1000 } }));
    }
  } catch {}
  const text = [
    aboveSessionNotice({ agent, ran: effectiveModel(entry), session, config }),
    advice,
    failedNote,
  ].filter(Boolean).join(" ");
  if (text) {
    process.stdout.write(JSON.stringify({
      systemMessage: text,
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text },
    }));
  }
  // The negated >= form also fires when the head entry's ts is missing or NaN, so a junk head line cannot block pruning forever.
  const cutoff = Date.now() - RETENTION_MS;
  for (const f of [file, legacyFile()]) {
    const entries = readEntries(f);
    if (!entries.length || entries[0].ts >= cutoff) continue;
    const keep = entries.filter((e) => e.ts >= cutoff);
    if (!keep.length && f !== file) unlinkSync(f);
    else writeFileSync(f, keep.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
} catch {
  // Never fail the hook: a broken counter must not break tool use.
}
process.exit(0);
