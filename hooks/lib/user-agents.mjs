import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAgentPin } from "./agent-pin.mjs";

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
