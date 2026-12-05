import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateState } from "./route-state.mjs";

const versionOf = (p) => { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; };
const fs = {
  exists: async (p) => existsSync(p),
  stat: async (p) => ({ version: versionOf(p) }),
  read: async (p) => readFileSync(p, "utf-8"),
  write: async (p, t, { ifVersion }) => {
    if ((existsSync(p) ? versionOf(p) : 0) !== ifVersion) return { isSet: false };
    writeFileSync(p, t);
    return { isSet: true };
  },
};

export async function markFailedRun(dir, prompt, body) {
  const name = String(prompt ?? "").match(/^model-routing-executor: (\S+)/)?.[1];
  const code = String(body ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop()?.match(/^model-routing-exit: (\d+)$/)?.[1];
  if (!name || !code || Number(code) === 0) return null;
  try {
    mkdirSync(dir, { recursive: true });
    await updateState(fs, join(dir, "routing-state.json"), (s) => ({ ...s, failed: { ...s.failed, [name]: Date.now() + 30 * 60 * 1000 } }));
  } catch {}
  return `model-routing: ${name} failed; the next call of this role goes to the next executor for 30 minutes.`;
}
