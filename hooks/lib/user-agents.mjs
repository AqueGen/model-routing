import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const scalar = (v) => v.trim().replace(/^(["'])(.*)\1$/, "$2");

// User agents in <configDir>/agents only; project-level .claude/agents is out of
// reach because dispatch log entries carry no cwd.
export function userAgentPins(dir) {
  const pins = {};
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith(".md")); } catch { return pins; }
  for (const f of files) {
    try {
      const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, f), "utf-8").replace(/^﻿/, ""));
      if (!m) continue;
      const fm = {};
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^(name|model|effort):\s*(.*)$/.exec(line);
        if (kv) fm[kv[1]] = scalar(kv[2]);
      }
      const pin = {};
      if (fm.model && fm.model !== "inherit") pin.model = fm.model;
      if (fm.effort) pin.effort = fm.effort;
      pins[fm.name || f.slice(0, -3)] = pin;
    } catch { /* unreadable file: skip */ }
  }
  return pins;
}
