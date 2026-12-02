import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgentPin } from "./agent-pin.mjs";

// User agents in <configDir>/agents, walked recursively as Claude Code does;
// project-level .claude/agents is out of reach because dispatch log entries
// carry no cwd. A file without `name` is documentation to Claude Code, not an
// agent, so it is skipped.
export function userAgentPins(dir) {
  const pins = {};
  let files = [];
  try { files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".md")); } catch { return pins; }
  for (const f of files) {
    try {
      const p = parseAgentPin(readFileSync(join(dir, f), "utf-8"));
      if (p) pins[p[0]] = p[1];
    } catch { /* unreadable file: skip */ }
  }
  return pins;
}
