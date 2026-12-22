# Configuration

Everything works with no setup. One optional file, `config.json`, controls the [routing modes](/guides/routing-modes), the above-session notice, the bare-dispatch advice and the band. The band buttons write it for you. Pins are not an option - they stay in the agent files, see [Overriding pins](/guides/overriding-pins).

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
| `isOn` | `true` or `false` | `true` | The power switch. `false` stops everything the routing mode does: the model it picks, its checks and the bare-dispatch refusal and advice. The band `on` / `off` button sets it. |
| `mode` | `"economy"`, `"balanced"`, `"strict"` or `"quality"` | `"balanced"` | The active [routing mode](/guides/routing-modes): it picks the model for dispatches that name none and decides when opus needs a reason. The band mode buttons set it. |
| `manualMode` | same as `mode` | the value of `mode` | The mode you picked yourself; `autoSwitch` never goes below it. With `autoSwitch` on, change this key and not `mode` when you edit the file by hand. |
| `autoSwitch` | `true` or `false` | `false` | Tightens the mode to `economy` from 80% and `strict` from 90% of the weekly limit, see [Auto-switch](/guides/routing-modes#auto-switch). The band `auto` button sets it. |
| `showStats` | `true` or `false` | `true` | Show the Claude 5h and week figures in the band. |
| `aboveSession` | `"warn"` or `"off"` | `"warn"` | `"off"` hides the `above session` part of the cost line and the [above-session notice](#the-hook-notices). |
| `bareDispatch` | `"warn"`, `"deny"` or `"off"` | `"warn"` | What happens to a `general-purpose` or `Explore` dispatch that passes no `model` while the session model is above sonnet (above haiku for `Explore`). `"warn"` lets it run on the model the mode picks and keeps the [bare-dispatch advice](#the-hook-notices). `"deny"` refuses it in every mode, so Claude has to name a model. `"off"` lets it run and silences the advice. The refusal is skipped when `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set, for `exempt` agents, and for `general-purpose` when `CLAUDE_CODE_SUBAGENT_MODEL` names another model. |
| `exempt` | list of agent type names | `[]` | Agents left out of the above-session notice, the cost line's `above session` part and the bare-dispatch advice and refusal. |
| `redirect` | object, agent type to agent type | `{}` | Rewrites the agent type of a dispatch to the target, see [Redirect](/guides/routing-modes#redirect). |
| `fallback` | list of agent types | `[]` | Agents named in opus refusals as alternatives, see [Fallback agents](/guides/routing-modes#fallback-agents). |

An `exempt` or `redirect` entry without a colon matches the agent's name after the last colon, so `reviewer` matches `reviewer` and `model-routing:reviewer`. An entry with a colon matches only that exact agent type, so `other-plugin:reviewer` does not match `model-routing:reviewer`. With a non-empty `exempt` the cost line cannot always see an agent's type, so an agent it cannot name is not excluded.

A missing file, or one without a `mode`, means the defaults. A file that exists but cannot be read or is not a JSON object turns routing off until you fix it, so a typo cannot change which models you pay for. A key with a wrong value falls back to its own default and the other keys are still read. The mod reads the file on every dispatch and every time the band draws; the dispatch counter hook reads it on every dispatch. A change applies at the next dispatch. A band button press keeps keys it does not own, and leaves a file that is not valid JSON or not an object as it is, so fix such a file by hand.

## What you get with no configuration

- **The routing mode `balanced`.** A dispatch that names no model runs on a cheaper one when the session model is above it: `Explore` on haiku, `general-purpose`, `claude` and your own agents with no pinned model on sonnet. `Plan` and workflow agents stay on the session model. See [the model a mode picks](/guides/routing-modes#the-model-a-mode-picks).
- **A check on opus.** `general-purpose`, `Explore` and `implementer` on opus or fable need a tag with the reason in the description. Without it the dispatch is refused and Claude sends it again with a tag or on sonnet. `reviewer` on a model below the session's is refused too; `task-reviewer` is the agent for a lighter review.
- **The band** with the mode buttons, see [Routing modes](/guides/routing-modes#the-band).
- **A dispatch log** and `/model-routing:stats`, see [Dispatch counter](/reference/dispatch-counter).

## Upgrading to 0.25

Up to 0.24 the sonnet and haiku defaults were always on and the mode only decided what was refused. From 0.25 the mode decides both. The band shows a short notice once if your saved mode is `quality`, `economy` or `strict`, or if routing is off or `autoSwitch` is on. The other rows change without a notice.

| Your setup | What changes | To keep what you had |
| --- | --- | --- |
| No `config.json`, or one without a `mode` | The mode is now `balanced`: an opus or fable `general-purpose`, `Explore` or `implementer` needs a tag, and `reviewer` on sonnet or haiku is refused on a higher session model | Nothing gives exactly the old mix. `quality` removes the refusals and the defaults |
| `mode: "quality"`, or `isOn: false` | Dispatches with no model now run on the session model | Press `balanced`; it also asks for a reason before opus |
| `economy`, `strict` or `autoSwitch` | Workflow stages with no model run on sonnet | Write `model: "inherit"` on a stage in your own script, or use `balanced` without `auto` |
| `bareDispatch: "warn"` outside `quality` | A dispatch with no model is no longer refused, it runs on the model the mode picks | Set `"deny"` |
| Any mode but `strict` | The built-in `Plan` stays on the session model; it ran on sonnet | Pass `model: "sonnet"`, or use `strict` |
| `CLAUDE_CODE_SUBAGENT_MODEL` set to a model | The mode still picks for `Explore`, `Plan` and your own agents with `model: inherit`, which this variable does not move | Pass `model`, or use `quality` |
| `CLAUDE_CODE_SUBAGENT_MODEL=inherit` or `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=0` | It counts as not set, so the mode picks the model; any value used to switch the defaults off | Use `quality` |
| A `config.json` that is not a JSON object | Routing is off; it fell back to the defaults | Fix the file |

For headless runs (`claude -p`) set `mode` in `config.json`, there are no buttons to press.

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

This one appears when the dispatch had no `model`, the routing mode would have picked a cheaper model, and the mod left no record of the dispatch (usually because the mod is not running; it also shows if the mod ran but could not write its record). It does not appear when the mode's model was applied and recorded, nor when the plugin cannot be sure which definition the agent name resolves to: a project agent of that name in `.claude/agents` of the dispatch's folder or any parent folder, or a dispatch with no known folder, keeps it silent.

## Data

The dispatch log is `dispatches.jsonl` in `${CLAUDE_PLUGIN_DATA}`, which is `~/.claude/plugins/data/<id>/` (`<id>` is the plugin identifier with every character other than a letter, digit, `_` or `-` replaced by `-`). It is kept across plugin updates, pruned to 30 days, and Claude Code deletes the directory when you uninstall the plugin from its last install place (`claude plugin uninstall --keep-data` keeps it). Delete it, and `dispatches-legacy.jsonl` if present, any time to reset the stats.

Role routing (0.21 to 0.23) was removed in 0.24: `executors`, `routes` and `discover` in `config.json` are ignored, and `routing-state.json`, `briefs/` and `runs/` are no longer used. You can delete them. The `model-routing:advisor` and `model-routing:cli-runner` agents are gone too; a dispatch of `model-routing:advisor` now fails as an unknown agent type, so point it at another agent, for example with `redirect`.

`config.json` lives in the same directory and is deleted with it when you uninstall the plugin.

Earlier versions kept both in `~/.claude/model-routing`. On the first session start after the update the plugin moves the old log to `dispatches-legacy.jsonl` beside the new one, moves the old `config.json` to the data directory when there is none there yet (an existing one is kept), removes the old directory once the move is done, and prints a one-line notice. The current `dispatches.jsonl` is never touched by the move. Stats and reports read both log files, the legacy one first; the 30-day prune applies to both and deletes the legacy file once it is empty. If an earlier move was interrupted, the next start adds only the lines not already in the legacy file. If `~/.claude/model-routing` is a link, only the link is removed and the folder it points to is left as is. This runs in the mod, so on a Claude Code without mods the old files are not moved and stats start empty. The `requireOpusReason` setting from 0.21 no longer exists; the routing mode replaces it.
