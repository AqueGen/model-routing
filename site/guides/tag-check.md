# Tag check

The skill already advises Claude which tier to use. The tag check turns part of that advice into a refusal: before an `Agent` or `Task` dispatch runs, it checks that an opus dispatch states why. The refusal names what is missing, Claude fixes the dispatch and sends it again. The plugin itself never dispatches anything.

It is off by default. Turn it on with the `requireOpusReason` row in `/config`, see [Configuration](/guides/configuration). With it off, no dispatch is ever refused.

## What it refuses

A dispatch goes through unless it is one of these:

| Case | Needs |
| --- | --- |
| `model-routing:implementer`, or an agent with no pin of its own (`general-purpose`, `Explore`, `claude`, `Plan`, and your agents in `<config>/agents` that set no `model` or `model: inherit`), dispatched with `model` opus or fable | an `[opus: ...]` tag |
| `model-routing:reviewer` | `[final]` |

Everything else is allowed: pinned agents on their own pin, `task-reviewer`, `test-runner`, `scout`, `fork` and agents from other plugins. Agents are matched by their full name, so only this plugin's `implementer` and `reviewer` count.

Tags are read, case-insensitively, from the dispatch description plus the first 300 characters of the prompt.

| Tag | Meaning |
| --- | --- |
| `[opus: asked]` | You asked for opus |
| `[opus: security]`, `[opus: money]`, `[opus: migration]` | High-risk work where a mistake costs more than the tokens |
| `[opus: concurrency]` | Locking, races, ordering |
| `[opus: retry]` | A sonnet attempt came back weak |
| `[final]` | The final branch review by `reviewer` |

A dispatch described as `[opus: migration] backfill order totals` with `model: "opus"` passes. `fix the login form` with `model: "opus"` is refused and goes out again on sonnet, or with a tag when opus is justified. A `reviewer` dispatch without `[final]` is refused; per-task reviews belong to `task-reviewer`.

## The refusal text

```text
model-routing: <agent> with model=<model> needs a stated reason: add [opus: asked], [opus: retry], [opus: security], [opus: money], [opus: migration] or [opus: concurrency] to the description. Otherwise drop model or pass model=sonnet. Turn it off with requireOpusReason in /config.
```

```text
model-routing: <agent> (opus) is for final branch reviews only - add [final] to the description, or use model-routing:task-reviewer for a per-task review. Turn it off with requireOpusReason in /config.
```

## Where it runs

The check runs in the plugin's mod, in the `agent.spawn` hook, so it needs Claude Code 2.1.287 or later (see [Install](/get-started/install)). On a version without mods nothing is checked and nothing is refused.
