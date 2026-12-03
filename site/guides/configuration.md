# Configuration

There is one option, and it is off by default. Everything else works with no setup. Pins are not an option either - they stay in the agent files, see [Overriding pins](/guides/overriding-pins).

## The option

| Option | Values | Default |
| --- | --- | --- |
| `requireOpusReason` | on or off | off |

With it on, the plugin refuses three kinds of dispatch until they carry a reason, see [Tag check](/guides/tag-check). With it off, nothing is refused: the plugin never blocks a dispatch.

## Where to change it

The option is a row in `/config` (Claude Code 2.1.269 or later), titled "Require an opus reason". Toggle it there. Claude Code saves non-sensitive plugin options under `pluginConfigs` in your `settings.json`. Start a new session after changing it.

## What you get with no configuration

- **A default model for bare dispatches.** `general-purpose`, `Explore`, `claude`, `Plan` and your own agents that set no `model` (or `model: inherit`) run on `sonnet`, and `Explore` on `haiku`, but only when the session model is strictly above that. It never raises a model. It is skipped when the call passes `model`, or when `CLAUDE_CODE_SUBAGENT_MODEL` or `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set to any value (the plugin does not special-case `inherit` or `0`). Your own agents here means those in `<config>/agents`; project `.claude/agents` are not read. The definition Claude Code resolves for the name decides: a project or plugin agent that shadows one of these names is left alone, and so is your own agent named like a built-in when it sets a `model`. It runs in the plugin's mod, so it needs Claude Code 2.1.287 or later (see [Install](/get-started/install)); without the mod a bare dispatch inherits the session model and the dispatch counter prints the advice below instead.
- **A cost line** above the prompt, read-only, see [the cost line](#the-cost-line).
- **A dispatch log** and `/model-routing:stats`, see [Dispatch counter](/reference/dispatch-counter).

## The cost line

From the session's first subagent on, the mod draws one line above the prompt:

```text
model-routing: 3 opus, 3 sonnet - API $4.58 vs $2.42 at parent, above session: 3 opus (+$2.16)
```

It counts subagents by the model that answered, prices each response at API list prices and prices the same tokens on the main session's model at the moment the response arrived. The `above session` part names the subagents that ran on a higher tier than the session model and what that cost beyond the same tokens on the session model. It is printed with its own sign: a higher tier is not always the dearer one when cache reads dominate, so the amount can be negative. Nothing is printed when no subagent ran above the session model. The line has no buttons and no limits; `/clear` resets it.

## The hook notices

After every `Agent` or `Task` dispatch the dispatch counter hook (PostToolUse) can print one of two lines. Both are emitted as JSON carrying the text in `systemMessage` and `additionalContext`.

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

Earlier versions kept it in `~/.claude/model-routing`. On the first session start after the update the plugin moves the old log to `dispatches-legacy.jsonl` beside the new one, removes the old directory including the old `config.json` once the move is done, and prints a one-line notice. The current `dispatches.jsonl` is never touched by the move. Stats and reports read both files, the legacy one first; the 30-day prune applies to both and deletes the legacy file once it is empty. If an earlier move was interrupted, the next start adds only the lines not already in the legacy file. If `~/.claude/model-routing` is a link, only the link is removed and the folder it points to is left as is. This runs in the mod, so on a Claude Code without mods the old log is not moved and stats start empty. The old `mode`, `exempt`, `redirect`, `bareDispatch`, `isOn`, `autoSwitch` and `showStats` keys are gone; the closest replacement for `mode` is `requireOpusReason`.
