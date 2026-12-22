# Configuration

Everything works with no setup. One optional file, `config.json`, controls the [routing modes](/guides/routing-modes), the above-session notice, the bare-dispatch advice, the default for workflow agents and the band. The band buttons write it for you. Pins are not an option - they stay in the agent files, see [Overriding pins](/guides/overriding-pins).

## The file

`config.json` in the plugin's data directory, `${CLAUDE_PLUGIN_DATA}` (see [Data](#data)). The band buttons create it on the first press; you can also edit it by hand.

```json
{
  "mode": "balanced",
  "autoSwitch": true,
  "exempt": ["reviewer"],
  "redirect": { "model-routing:implementer": "implementer" },
  "fallback": ["codex:codex-rescue"]
}
```

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `isOn` | `true` or `false` | `true` | The power switch. `false` turns every mode check and the bare-dispatch refusal off. The band `on` / `off` button sets it. |
| `mode` | `"economy"`, `"balanced"`, `"strict"` or `"quality"` | `"quality"` | The active [routing mode](/guides/routing-modes). The band mode buttons set it. |
| `manualMode` | same as `mode` | the value of `mode` | The mode you picked yourself; `autoSwitch` never goes below it. |
| `autoSwitch` | `true` or `false` | `false` | Tightens the mode to `economy` from 80% and `strict` from 90% of the weekly limit, see [Auto-switch](/guides/routing-modes#auto-switch). The band `auto` button sets it. |
| `showStats` | `true` or `false` | `true` | Show the Claude 5h and week figures in the band. |
| `aboveSession` | `"warn"` or `"off"` | `"warn"` | `"off"` hides the `above session` part of the cost line and the [above-session notice](#the-hook-notices). |
| `bareDispatch` | `"warn"`, `"deny"` or `"off"` | `"warn"` | `"warn"` keeps the [bare-dispatch advice](#the-hook-notices). A `general-purpose` or `Explore` dispatch that passes no `model` while the session model is above sonnet (above haiku for `Explore`) is refused, judged as the call was written and before the automatic default applies, when the value is not `"off"` and either the routing mode is not `quality` or the value is `"deny"`. In `balanced`, `economy` and `strict` the refusal also says opus needs an `[opus: ...]` tag; in `quality` only `"deny"` refuses. `"off"` silences the advice and the refusal. It is skipped when `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set, when `CLAUDE_CODE_SUBAGENT_MODEL` names another model, and for `exempt` agents. |
| `exempt` | list of agent type names | `[]` | Agents left out of the above-session notice, the cost line's `above session` part and the bare-dispatch advice and refusal. |
| `redirect` | object, agent type to agent type | `{}` | Rewrites the agent type of a dispatch to the target, see [Redirect](/guides/routing-modes#redirect). |
| `fallback` | list of agent types | `[]` | Agents named in opus refusals as alternatives, see [Fallback agents](/guides/routing-modes#fallback-agents). |
| `workflowDefault` | `true` or `false` | `false` | `true` gives the automatic default to workflow agents too, see [Workflow agents](#workflow-agents). |

An `exempt` or `redirect` entry without a colon matches the agent's name after the last colon, so `reviewer` matches `reviewer` and `model-routing:reviewer`. An entry with a colon matches only that exact agent type, so `other-plugin:reviewer` does not match `model-routing:reviewer`. With a non-empty `exempt` the cost line cannot always see an agent's type, so an agent it cannot name is not excluded.

A missing, unreadable or invalid file means the defaults. A key with a wrong value falls back to its own default and the other keys are still read. The mod reads the file on every dispatch and every time the band draws; the dispatch counter hook reads it on every dispatch. A change applies at the next dispatch. A band button press keeps keys it does not own, and leaves a file that is not valid JSON or not an object as it is, so fix such a file by hand.

## What you get with no configuration

- **A default model for bare dispatches.** `general-purpose`, `Explore`, `claude` and your own agents that set no `model` (or `model: inherit`) run on `sonnet`, and `Explore` on `haiku`, but only when the session model is strictly above that. It never raises a model. The built-in `Plan` agent is left on the session model, because the work that follows depends on its plan (up to 0.24 it ran on `sonnet`). It is skipped when the call passes `model`, or when `CLAUDE_CODE_SUBAGENT_MODEL` or `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set to any value (the plugin does not special-case `inherit` or `0`). Your own agents here means those in `<config>/agents`; project `.claude/agents` are not read. The definition Claude Code resolves for the name decides: a project or plugin agent that shadows one of these names is left alone, and so is your own agent named like a built-in when it sets a `model`. It runs in the plugin's mod, so it needs Claude Code 2.1.287 or later (see [Install](/get-started/install)); without the mod a bare dispatch inherits the session model and the dispatch counter prints the advice below instead. Agents of a workflow run are left alone unless you turn [`workflowDefault`](#workflow-agents) on.
- **The routing mode `quality`**, which checks nothing, and the band with its buttons, see [Routing modes](/guides/routing-modes).
- **A dispatch log** and `/model-routing:stats`, see [Dispatch counter](/reference/dispatch-counter).

## Workflow agents

An `agent()` call in a workflow script that names no `model` runs on the session model, times the fan-out. The bundled `/deep-research` is an example: on Claude Code 2.1.354 one run started 101 agents and named a model for none of them. To run such agents on a cheaper tier, add this key to `config.json`:

```json
{
  "workflowDefault": true
}
```

- An agent with no `model` and no `agentType` runs on `sonnet` when the session model is above it. With an `agentType` the rules for bare dispatches apply: `Explore` goes to `haiku`, `general-purpose` to `sonnet`, `Plan` keeps the session model, and an agent that pins a model keeps it.
- A stage that names a `model` keeps it. `model: "inherit"` keeps the session model, so use it in your own scripts on the stages that judge or combine results.
- You cannot leave out single stages of a script you do not edit. In `/deep-research` the final synthesis moves to `sonnet` with the rest. The quality of its reports on `sonnet` is not measured.
- The key works in every routing mode and also when the band is `off`. Workflow agents are still never refused or redirected.
- It is skipped when `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` or `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` is set to any value.
- It needs Claude Code 2.1.300 or later. No band button sets it. To turn it off, set it to `false` or remove the key.

## The cost line

From the session's first subagent on, the mod draws one line above the prompt:

```text
model-routing: 3 opus, 3 sonnet - API $4.58 vs $2.42 at parent, above session: 3 opus (+$2.16)
```

It counts subagents by the model that answered, prices each response at API list prices and prices the same tokens on the main session's model at the moment the response arrived. The `above session` part names the subagents that ran on a higher tier than the session model and what that cost beyond the same tokens on the session model. It is printed with its own sign: a higher tier is not always the dearer one when cache reads dominate, so the amount can be negative. Nothing is printed when no subagent ran above the session model, or with `aboveSession: "off"`. Above the line sit the routing buttons, and after it the Claude 5h and week figures once they arrive (hide them with `showStats: false`), see [Routing modes](/guides/routing-modes#the-band). A response from a model that is not in the price table, such as a version newer than the plugin, adds no amount to any part of the line, and the line marks that subagent `not priced`. When the session model itself is not in the table, the line shows what ran without `vs ... at parent`, and those responses add nothing to `above session`. `/clear` resets the line.

## The hook notices

After every `Agent` or `Task` dispatch the dispatch counter hook (PostToolUse) can print one of two lines. `aboveSession: "off"` silences the first and `bareDispatch` other than `"warn"` silences the second; `exempt` agents get neither. Both are emitted as JSON carrying the text in `systemMessage` and `additionalContext`.

```text
model-routing: <agent> ran on <model>, above the session model <session model>. This may cost more than planned.
```

This one appears when the model the dispatch will run on can be inferred and ranks above the session model. The hook infers the model from the `model` parameter, this plugin's agent pins, three curated foreign pins, the frontmatter of your own agents in `<config>/agents` (project `.claude/agents` are not read) and `CLAUDE_CODE_SUBAGENT_MODEL`. It cannot see the frontmatter pin of another plugin's agent or of a project's `.claude/agents`, so such an agent gets no notice.

```text
model-routing: a <agent> dispatch with no model runs on <inherited model>. Pass model "<suggested>" for ordinary work, or "<family>" when the task needs that reasoning.
```

This one appears when the dispatch had no `model`, the automatic default would have applied, and the mod left no record of the dispatch (usually because the mod is not running; it also shows if the mod ran but could not write its record). It does not appear when the default was applied and recorded, nor when the plugin cannot be sure which definition the agent name resolves to: a project agent of that name in `.claude/agents` of the dispatch's folder or any parent folder, or a dispatch with no known folder, keeps it silent.

## Data

The dispatch log is `dispatches.jsonl` in `${CLAUDE_PLUGIN_DATA}`, which is `~/.claude/plugins/data/<id>/` (`<id>` is the plugin identifier with every character other than a letter, digit, `_` or `-` replaced by `-`). It is kept across plugin updates, pruned to 30 days, and Claude Code deletes the directory when you uninstall the plugin from its last install place (`claude plugin uninstall --keep-data` keeps it). Delete it, and `dispatches-legacy.jsonl` if present, any time to reset the stats.

Role routing (0.21 to 0.23) was removed in 0.24: `executors`, `routes` and `discover` in `config.json` are ignored, and `routing-state.json`, `briefs/` and `runs/` are no longer used. You can delete them. The `model-routing:advisor` and `model-routing:cli-runner` agents are gone too; a dispatch of `model-routing:advisor` now fails as an unknown agent type, so point it at another agent, for example with `redirect`.

`config.json` lives in the same directory and is deleted with it when you uninstall the plugin.

Earlier versions kept both in `~/.claude/model-routing`. On the first session start after the update the plugin moves the old log to `dispatches-legacy.jsonl` beside the new one, moves the old `config.json` to the data directory when there is none there yet (an existing one is kept), removes the old directory once the move is done, and prints a one-line notice. The current `dispatches.jsonl` is never touched by the move. Stats and reports read both log files, the legacy one first; the 30-day prune applies to both and deletes the legacy file once it is empty. If an earlier move was interrupted, the next start adds only the lines not already in the legacy file. If `~/.claude/model-routing` is a link, only the link is removed and the folder it points to is left as is. This runs in the mod, so on a Claude Code without mods the old files are not moved and stats start empty. The `requireOpusReason` setting from 0.21 no longer exists; the routing mode replaces it.
