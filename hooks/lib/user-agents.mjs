import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const scalar = (v) => v.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");

// User agents in <configDir>/agents, walked recursively as Claude Code does;
// project-level .claude/agents is out of reach because dispatch log entries
// carry no cwd. A file without `name` is documentation to Claude Code, not an
// agent, so it is skipped. `model: inherit` becomes `inherit: true`.
export function userAgentPins(dir) {
  const pins = {};
  let files = [];
  try { files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".md")); } catch { return pins; }
  for (const f of files) {
    try {
      const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, f), "utf-8").replace(/^﻿/, ""));
      if (!m) continue;
      const fm = {};
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^(name|model|effort):\s*(.*)$/.exec(line);
        if (kv) fm[kv[1]] = scalar(kv[2]);
      }
      if (!fm.name) continue;
      const pin = {};
      if (fm.model === "inherit") pin.inherit = true;
      else if (fm.model) pin.model = fm.model;
      if (fm.effort) pin.effort = fm.effort;
      pins[fm.name] = pin;
    } catch { /* unreadable file: skip */ }
  }
  return pins;
}
