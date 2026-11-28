---
description: Show model-routing stats - dispatches and real token volume kept off the session model. Args - --days N (window size, default 7), --ago M (shift window M days back), --session <family> (only sessions on that model, e.g. fable)
argument-hint: [--days N] [--ago M] [--session fable]
allowed-tools: Bash
---

Dispatch report:

!`node "${CLAUDE_PLUGIN_ROOT}/hooks/dispatch-counter.mjs" report $ARGUMENTS 2>&1 || echo "model-routing: stats script failed - node 18+ must be on PATH"`

Real token volume (from subagent transcripts):

!`node "${CLAUDE_PLUGIN_ROOT}/hooks/dispatch-counter.mjs" tokens $ARGUMENTS 2>&1 || echo "model-routing: tokens script failed - node 18+ must be on PATH"`

If either block above is empty or shows a shell error (not a script message -
the script itself always explains empty data in words), the embedded shell run
failed silently. In that case run the two commands yourself through whatever
shell tool works in this session (`node <plugin>/hooks/dispatch-counter.mjs
report` and `... tokens`) and present those results instead.

Present both reports above to the user as-is in code blocks, then add 2-3
short sentences of interpretation: what share of dispatches and of token
volume stayed below the session model, how the per-session-model split
compares (e.g. fable sessions routing down more than opus sessions), and
anything that looks off (e.g. many subagents running AT the session tier).
Do not re-run the commands, no extra tables, no dollar estimates.

The two reports count different things, and each owns a different half of
the answer. A dispatch row is one line in a log whether it cost four
thousand tokens or four million, and only the token report knows which
model actually ran and how much it processed. Only the dispatch report
knows what was asked for. Both sides stamp the session at dispatch time:
the token side matches each agent back to the assistant message that
dispatched it.

So when a dispatch-side warning names an agent - a tier leak, or a dispatch
below its pin - carry its volume from the "By agent" block into the
sentence. When that volume is not there, say the count could not be
reconciled with measured volume and name the likely reason: most often an
agent from another plugin or a project's .claude/agents pinning a model
cheaper than the session, which the dispatch log cannot see unless that
agent is in FOREIGN_AGENT_PINS (the user's own agents in <config>/agents
are read from their frontmatter); or
the role fell outside the eight types the block prints, or had no readable
sidecar. Absent volume is not proof the count was wrong. When the two disagree, say that instead, and name the
cause: the dispatch log stamps the model of the PREVIOUS assistant turn for
the first dispatch right after a `/model` switch or a fallback, because
PostToolUse fires before the dispatching line is flushed (background
dispatches especially); nested agents are keyed to their dispatching agent
on the token side and to the main session on the log side; or the token side
could not read the parent transcript at all, which it says in its own
footer.
