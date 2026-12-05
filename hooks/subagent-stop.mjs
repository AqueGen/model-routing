#!/usr/bin/env node
// SubagentStop hook: marks a failed CLI executor run when the subagent ran in the background.
import { readFileSync } from "node:fs";
import { markFailedRun } from "./lib/mark-failed.mjs";

function readTranscript(file) {
  let prompt = null;
  let handback = null;
  for (const line of readFileSync(file, "utf-8").split("\n")) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const c = o?.message?.content;
    if (o?.type === "user" && prompt === null) {
      prompt = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? "").join("\n") : "";
    } else if (o?.type === "assistant" && Array.isArray(c)) {
      for (const b of c) {
        if (b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string") handback = b.input.message;
      }
    }
  }
  return { prompt: prompt ?? "", handback };
}

try {
  const event = JSON.parse(readFileSync(0, "utf-8"));
  const dir = process.env.CLAUDE_PLUGIN_DATA?.trim();
  if (dir && event.agent_type === "model-routing:cli-runner" && event.agent_transcript_path) {
    const t = readTranscript(event.agent_transcript_path);
    const note = await markFailedRun(dir, t.prompt, t.handback ?? event.last_assistant_message);
    if (note) process.stdout.write(JSON.stringify({ systemMessage: note }));
  }
} catch {}
process.exit(0);
