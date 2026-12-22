# Routing modes

Routing modes let you pick how hard the plugin holds subagents to cheaper models. A mode does two things on every `Agent` or `Task` dispatch:

- it picks the model when the dispatch names none, see [the model table](#the-model-a-mode-picks);
- it refuses opus where the mode wants a stated reason. The refusal names what was missing, Claude fixes the dispatch and sends it again.

The plugin itself never dispatches anything.

The mode is one setting per machine: it lives in `config.json` in the plugin's data directory and applies to every session at its next dispatch. The default is `balanced`.

Both parts run in the plugin's mod, in the `agent.spawn` hook, so they need Claude Code 2.1.287 or later (see [Install](/get-started/install)). On a version without mods no model is picked and nothing is refused. A resumed agent is never checked, redirected or given a model. The agents a workflow script starts are never refused or redirected; `economy` and `strict` pick a model for them, see [Workflow agents](#workflow-agents).

## Which mode to pick

| You want | Mode |
| --- | --- |
| The best result, whatever it costs | `quality` |
| A strong session model for the thinking, cheaper models for the legwork | `balanced` |
| To save, with many runs or large workflows | `economy` |
| The fewest tokens on opus, with the weekly limit nearly used up | `strict` |

## The model a mode picks

This applies only to a dispatch that names no model. A `model` in the call always wins, and so does a model pinned in the agent's definition, this plugin's agents included.

| Dispatch with no model | quality | balanced | economy | strict |
| --- | --- | --- | --- | --- |
| Built-in `Plan` | left alone | left alone | left alone | sonnet |
| `general-purpose`, `claude`, your own agents with no model or `model: inherit` | left alone | sonnet | sonnet | sonnet |
| Built-in `Explore` | left alone | haiku | haiku | haiku |
| Workflow stage | left alone | left alone | sonnet | sonnet |

- "Left alone" means Claude Code decides. For most agents that is the session model; the built-in `Explore` can run on opus under a Fable session.
- A mode never raises a model: it acts only when the session model is above the one in the table.
- `Plan` keeps the session model outside `strict`, because the work that follows depends on the plan. How good its plans are on sonnet is not measured.
- Your own agents are those in `<config>/agents`; project `.claude/agents` are not read. The definition Claude Code resolves for the name decides: a project or plugin agent that shadows one of these names is left alone. Your own agent named `Plan` or `Explore` with no model follows that row.
- With routing `off` nothing is picked.
- `CLAUDE_CODE_SUBAGENT_MODEL` and two related variables take over from the mode, see [Environment variables](/reference/environment-variables).

### Workflow agents

An `agent()` call in a workflow script that names no `model` runs on the session model, times the fan-out. The bundled `/deep-research` is an example: on Claude Code 2.1.354 one run started 101 agents and named a model for none of them. In `economy` and `strict` such stages run on sonnet (Claude Code 2.1.300 or later).

- A stage with an `agentType` follows the row of that type: `Explore` goes to haiku, `general-purpose` to sonnet, `Plan` to sonnet only in `strict`, and an agent that pins a model keeps it.
- A stage that names a `model` keeps it. In your own scripts write `model: "inherit"` on a stage that judges or combines results and needs the session model.
- You cannot leave out single stages of a script you do not edit. In `/deep-research` the final synthesis moves to sonnet with the rest, and the quality of its reports on sonnet is not measured. Switch to `balanced` or `quality` before a run that matters.
- The mode is read when each agent starts, so a switch in the middle of a run, by a button or by [auto-switch](#auto-switch), changes the model of the agents that start after it.

## What each mode refuses

### quality

Nothing is refused. Any agent may run on opus without a reason. Options that are not part of the check still apply: a [redirect](#redirect) you configured, and `bareDispatch: "deny"`, see [Configuration](/guides/configuration).

Use it when the result matters more than the bill, or for a hard debugging day.

### balanced

Opus stays available, but each use needs a stated reason:

- `general-purpose`, `Explore` and `implementer` (matched by name, with or without a plugin prefix), on opus or fable need an `[opus: ...]` [tag](#stating-a-reason-tags);
- `model-routing:reviewer` with model `sonnet` or `haiku` is refused when the session runs on a higher model (on an opus session a sonnet `reviewer` is refused; on a sonnet session it is fine).

A `general-purpose` or `Explore` dispatch with no `model` is not refused in any mode, it gets the model from the table above. To refuse it instead, set `bareDispatch: "deny"`, see [Configuration](/guides/configuration).

Use it for everyday work on a strong session model.

### economy

Everything in `balanced`, and the opus `model-routing:reviewer` is kept for the final branch review: a `reviewer` dispatch needs `[final]` or an `[opus: ...]` tag, and per-task reviews go to `task-reviewer` (sonnet).

Use it when many runs go in parallel, or the weekly limit is getting close.

### strict

Everything in `economy`, and opus is allowed only for work where a mistake costs more than the tokens: `[opus: security]`, `[opus: money]` or `[opus: migration]`. `[opus: asked]`, `[opus: retry]` and `[opus: concurrency]` are refused, so a weak sonnet result is retried on sonnet with a better brief.

Use it when the weekly limit is nearly used up.

### Summary

| | quality | balanced | economy | strict |
| --- | --- | --- | --- | --- |
| Opus on general-purpose, Explore or implementer | free | with any tag | with any tag | security, money, migration only |
| reviewer on sonnet or haiku, below the session model | allowed | refused | refused | refused |
| reviewer with neither `[final]` nor an accepted `[opus: ...]` tag | allowed | allowed | refused | refused |
| general-purpose or Explore with no model, on a session above sonnet (above haiku for Explore) | refused only with `bareDispatch: "deny"` | same | same | same |
| redirect | enforced | enforced | enforced | enforced |

With the power switch off (`isOn: false`) no check runs and no model is picked, whatever the mode. Other agents (`task-reviewer`, `test-runner`, `scout`, `fork`, pinned agents and agents from other plugins) are never refused by a mode, unless a `redirect` names them. `implementer` and `reviewer` are matched by name without the plugin prefix, so a user agent called `implementer`, for example one reached through a `redirect`, is checked like this plugin's.

## Stating a reason: tags

Outside `quality`, an opus dispatch carries its reason as a tag in the dispatch description (the first 300 characters of the prompt count too, and tags are case-insensitive):

| Tag | Meaning | Accepted in |
| --- | --- | --- |
| `[opus: security]`, `[opus: money]`, `[opus: migration]` | High-risk work where a mistake costs more than the tokens | balanced, economy, strict |
| `[opus: asked]` | You asked for opus | balanced, economy |
| `[opus: concurrency]` | Locking, races, ordering | balanced, economy |
| `[opus: retry]` | A sonnet attempt came back weak | balanced, economy |
| `[final]` | The final branch review by `reviewer` | economy, strict |

A dispatch described as `[opus: migration] backfill order totals` with `model: "opus"` passes in every mode. `fix the login form` with `model: "opus"` is refused outside `quality` and goes out again on sonnet.

## The refusal text

```text
model-routing: <agent> with model=<model> in routing mode '<mode>' needs a stated reason: add [opus: asked], [opus: retry], [opus: security], [opus: money], [opus: migration] or [opus: concurrency] to the description. Otherwise drop model or pass model=sonnet. The user can change the routing mode or turn routing off with the buttons above the prompt, or set "mode" in config.json in the plugin data directory.
```

```text
model-routing: routing mode '<mode>': <agent> (opus) is for final branch reviews only - add [final] or an [opus: <reason>] tag to the description, or use model-routing:task-reviewer for a per-task review. The user can change the routing mode or turn routing off with the buttons above the prompt, or set "mode" in config.json in the plugin data directory.
```

## The band

Two rows above the prompt show and switch the mode:

```text
routing [on]  [economy] [balanced] [strict] [quality]  [auto]
model-routing: 3 opus, 3 sonnet - API $4.58 vs $2.42 at parent - 5h 12% - week 41%
```

- `on` / `off` turns everything on this page off and back on, the picked models included, and keeps the chosen mode. For models without checks there is no setting: `off` stops both.
- A mode button switches the mode at once; the next dispatch in every open session on the machine follows it.
- `auto` turns on the [auto-switch](#auto-switch).
- Row 2 is the session's cost line, then the Claude 5-hour and weekly limits (hidden with `showStats: false`). Each limit appears once a reading for it has arrived, so the 5-hour one can be missing while the weekly one shows.

The buttons write `config.json`; you can also edit the file by hand, see [Configuration](/guides/configuration).

### Where the band shows

| Where | Band | Modes |
| --- | --- | --- |
| Claude Code in a terminal (CLI) | yes | yes |
| VS Code extension | yes | yes |
| Claude desktop app | yes | yes |
| Claude mobile app | yes | yes |
| Headless runs (`claude -p`) | no, there is no prompt to draw above | yes, the mode from `config.json` applies |

To change the mode for scripted runs, edit `config.json` or press a button in any interactive session on the same machine.

## Auto-switch

With `auto` on, the mode follows the Claude weekly limit: from 80% it tightens to `economy`, from 90% to `strict`, and after the weekly reset it returns to the mode you picked. The picked models change with the mode, so from 80% unnamed workflow stages move to sonnet. It only ever tightens, never loosens below your choice, never turns routing back on when you switched it off, and changes nothing until the session's first weekly reading has arrived.

## Redirect

`redirect` sends dispatches of one agent type to another, for example to your own implementer instead of this plugin's:

```json
{
  "mode": "economy",
  "redirect": { "model-routing:implementer": "implementer" }
}
```

A redirected dispatch is rewritten to the target before the checks run, so the target is judged by the active mode. Redirects apply in every mode while routing is on. A chain is followed to its end, and a chain that loops back redirects nothing. A key without a colon matches the agent's name after the last colon; a key with a colon matches that exact agent type.

## Fallback agents

`fallback` lists the agents a refused opus dispatch may go to instead, in the order you prefer them. Any subagent type works, including agents from other plugins:

```json
{
  "mode": "strict",
  "fallback": ["implementer", "codex:codex-rescue"]
}
```

When a mode refuses an opus `general-purpose`, `Explore` or `implementer` dispatch, the refusal names the list and Claude can pick one: `Or hand it to: implementer, codex:codex-rescue.`. The list leaves out the refused agent itself and any agent that is itself redirected. Other refusals do not mention it. With an empty list, refusals suggest sonnet only.
