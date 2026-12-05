#!/usr/bin/env node
// SubagentStop hook: marks a failed CLI executor run when the subagent ran in the background.
import { readFileSync } from "node:fs";
import { markFailedRun } from "./lib/mark-failed.mjs";

function firstPrompt(file) {
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.type !== "user") continue;
    const c = o.message?.content;
    return typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("\n") : "";
  }
  return "";
}

try {
  const event = JSON.parse(readFileSync(0, "utf-8"));
  const dir = process.env.CLAUDE_PLUGIN_DATA?.trim();
  if (dir && event.agent_type === "model-routing:cli-runner" && event.agent_transcript_path) {
    const note = await markFailedRun(dir, firstPrompt(event.agent_transcript_path), event.last_assistant_message);
    if (note) process.stdout.write(JSON.stringify({ systemMessage: note }));
  }
} catch {}
process.exit(0);
