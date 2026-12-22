# Recommended settings

**Session model + effort (the weighted price/quality pick).** The plugin
adds no dispatches, so everything you do not delegate runs on the session
model - pick it for the work you keep there, and let the agents price the
work you do delegate. That makes the balanced default:

- **Session model: Opus.** Strong reasoning for the decisions that cascade
  through everything downstream. Drop to a **Sonnet** session for
  pure-implementation days with no hard decisions.
- **Fable 5.2 is no longer the step up for hard days.** In the
  [Opus 5.6 launch post](https://www.anthropic.com/claude-opus-5-6-and-sonnet-5-6)
  Opus 5.6 scores above Fable 5.2 on every benchmark that lists both, at
  half the input and output price. For a hard session raise the effort on Opus 5.6
  first, and pick Fable only if your own work shows a gain. These are
  Anthropic's figures; this site has not measured the two against each other.
- **Effort: medium** as the everyday session setting - a deliberate step
  DOWN from Claude Code's per-model default of high (Fable 5.2, Opus
  and Sonnet 5.5 and 5.6, and Haiku 5.5 excepted: there medium already IS the default; Opus 4.7 defaults to xhigh). Use **high** for sessions
  built around architecture or subtle debugging. Session effort mainly
  governs main-session work - the bundled agents pin their own - so raise
  it when the thinking you keep in the main seat is genuinely hard, not
  across the board.

Rule of thumb: pick the session tier for the *hardest thing the main
session does*. The plugin adds no dispatches, so only work you or a skill
send to a subagent leaves that tier.

Generation jumps need no plugin update: agent pins name model FAMILIES (opus, sonnet,
haiku), so when a new family member ships (Opus 5.5 -> Opus 5.6,
Sonnet 5.5 -> Sonnet 5.6), reviewer, the sonnet-pinned agents and every
`model=opus` escalation upgrade automatically on the Anthropic API (the 5.6
models need Claude Code v2.1.354 or later). On Enterprise plans both 5.6
models are off until an admin turns them on. An effort level or auto-compact window
you saved for a 5.5 model does not carry over to 5.6: set it again with
`/effort` or `/autocompact`. The cloud platforms still resolve `haiku` to Haiku 4.5, so the figures below are first-party ones. Prices and every
rule derived from them do not follow the alias, though: the stats price
table and the cost-driven exceptions above need a check on each launch.
`/model-routing:stats` shows which
models actually ran. One behavioral note for Opus 5 sessions: the model
delegates to subagents more readily than its predecessors, which makes
the conscious-tier rule (explicit `model=` on unpinned dispatches) more
load-bearing, not less - watch the "Ran ABOVE the session tier" section in the report.

### Built-in settings that help

These are Claude Code's own settings, no plugin involved.

**`fallbackModel`** names models to try when the current one is overloaded or unavailable. It is an array in `~/.claude/settings.json`, holds up to 3 entries, applies for the current turn only, and covers subagents too:

```json
{
  "fallbackModel": ["opus", "sonnet"]
}
```

**`/model opusplan`** is the built-in hybrid for sessions that do not need the strongest tier: Opus in plan mode, Sonnet while executing.

```text
/model opusplan
```

**`/advisor`** is on its way out, so do not build a setup on it. Anthropic [deprecated it](https://code.claude.com/docs/en/advisor) and recommends one strong session model instead (`/model`).

- It turns off on January 5, 2027 for Claude subscriptions and Console accounts.
- It turns off on January 20, 2027 for Claude Platform on AWS, Claude Models on Google Cloud (Anthropic managed) and Enterprise organizations billed through AWS Marketplace.
- To keep it after that, set `CLAUDE_CODE_ENABLE_DEPRECATED_ADVISOR=1` and restart Claude Code (v2.1.353 or later).
- Advisor calls never show up in `/model-routing:stats`, because a server tool is not an Agent dispatch. They land in `/usage`.

**A mid-session `/model` switch** changes what bare dispatches inherit, because a subagent's model is resolved when Claude starts it. Pinned agents keep their pin; the routing mode compares against whatever the session model is at that moment.

### Dynamic workflows

A workflow run spawns subagents per stage, so its cost scales with
fan-out rather than with your session. These settings decide most of it
([dynamic workflows](https://code.claude.com/docs/en/workflows)):

- **Dynamic workflow size** in `/config` (or the `workflowSizeGuideline`
  key in any settings file) defaults to `medium`, and to `small` on a Pro
  plan. The values are `small` under 5 agents, `medium` under 10 (15 before
  v2.1.271), `large` under 50, and `unrestricted`. It steers the fan-out before a run starts and needs
  no plugin - but it is advice, not a cap: a prompt that calls for a
  different scale still overrides it. The hard limits are 1000 agents per
  run and 16 at once; `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` changes
  the second one (1 to 256). Choosing a value
  yourself also moves the `Large workflow` warning to that agent count
  (the other trigger, a projected 1.5M tokens, stays), which cuts both
  ways: `small` warns earlier, `large` warns later, at 50. The warning
  tracks the choice, not the value: leave the setting untouched and it
  stays at 25, even though the default value is `medium`.
- **The routing mode `economy` or `strict`** (v2.1.300 or later) moves
  workflow agents that name no model to `sonnet` when your session model is
  above it, and leaves stages that name one alone. That includes the final
  synthesis of a script you did not write. `balanced` and `quality` leave
  workflow agents on the session model. See
  [Workflow agents](/guides/routing-modes#workflow-agents).
- **`CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`** (v2.1.296 or later) runs every
  workflow agent on one model and leaves other subagents alone. It is blunter
  than a routing mode: in a test on 2.1.354 it also replaced a `model` set
  in the script, so do not combine it with per-stage models. While it names a
  model, the routing mode leaves workflow agents alone. It is in the
  [changelog](https://code.claude.com/docs/en/changelog) but not in the docs yet.
- **Ultracode** (`/effort ultracode`) is the deliberate opposite:
  `xhigh` effort plus automatic workflow planning for every substantial
  task, and it suppresses the large-run warning because switching it on
  already consents to large runs. This plugin does not fight it. What
  changes is where the savings come from: with fan-out consented to,
  set `model`/`effort` per `agent()` call so each node is cheap, instead
  of trying to keep the fan-out small.

Inside a script, every `agent()` call without `model`/`effort` opts
inherits the session model at session effort, except in the routing modes
`economy` and `strict`, which put it on `sonnet`; with a `model` other than the
session's and no `effort`, it runs at that model's own level - see the skill's Workflows
chapter for the full set of rules.
