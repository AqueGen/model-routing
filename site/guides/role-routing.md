# Role routing

Role routing sends a dispatch of one agent type to an executor you choose: another agent, another model, or a command line tool such as Codex or Grok. It is off by default. Nothing changes until `routes` in `config.json` is not empty.

It is an option for people who run other tools next to Claude. If you do not, skip this page.

## How it works

You define executors and routes in [`config.json`](/guides/configuration):

- An **executor** is a name with either an agent (`{ "agent": ..., "model": ... }`) or a shell command (`{ "run": ... }`). Both take an optional `check`. An executor or a route that is not valid is dropped when the file is read, and an executor name in a chain that is no longer defined shows up as `not defined` in the refusal.
- A **route** is an agent type with an ordered list of executor names. The first executor that is available wins. The name `self` means: run the dispatch as written, with no change.

A route key matches the dispatched agent the same way `redirect` does. A key without a colon matches the agent's name after the last colon, so `reviewer` matches `model-routing:reviewer`. A key with a colon matches only that exact agent type.

The routing is one hop. The executor you pick is final: it is not routed again. A [redirect](/guides/routing-modes#redirect) runs first, and the route sees the redirected agent type. A resumed agent and the agents a workflow script starts are never routed.

Routing is off when `routes` is empty or `isOn` is `false`.

## Example

```json
{
  "executors": {
    "codex-review": {
      "run": "codex exec --sandbox read-only - < {brief}",
      "check": "my-codex-limits-check"
    },
    "grok-advisor": {
      "run": "grok --prompt-file {brief} --permission-mode dontAsk --tools read_file --no-memory --cwd {cwd}"
    },
    "opus-advisor": { "agent": "model-routing:advisor", "model": "opus" }
  },
  "routes": {
    "model-routing:reviewer": ["codex-review", "self"],
    "model-routing:advisor": ["grok-advisor", "opus-advisor"]
  }
}
```

- `codex-review` is a command executor. `codex exec` reads its prompt from standard input when the prompt is `-`, so the command feeds it the brief file, and the read-only sandbox keeps it from editing files. `codex review --base {base}` is a simpler command, but it takes no custom instructions, and a prompt starting with `base: <branch>` is then needed. Replace `my-codex-limits-check` with a command of your own that exits 0 while Codex has room left.
- `grok-advisor` runs Grok as a read-only advisor: it may only read files, and the flags turn off memory and prompts for permission. It sends the prompt and the files it reads to xAI. Use it only for work you are willing to send there.
- `opus-advisor` is an agent executor. The advisor runs as before, but on opus. When an executor changes the agent type, the `model` the caller passed is dropped. The executor's `model` applies, or the agent's own pin when the executor has none.

With this file a review goes to Codex while Codex is available, and runs as a normal `reviewer` when it is not. An advisor call goes to Grok first, then to the advisor agent on opus.

## Checks

An executor with a `check` is available only while the check passes. The check runs as `bash -c <check>` with a 60 second timeout.

- Exit code 0 means available. Any other exit code, a timeout or a start failure means not available.
- The first line the check prints is the reason. When the check fails, it shows in the refusal text and, after a fallback, in the band.
- The result is cached for 5 minutes in `${CLAUDE_PLUGIN_DATA}/routing-state.json`, so a check does not run on every dispatch.

An executor without a `check` is available unless it failed a run in the last 30 minutes. Checks and command executors need a `bash` on your PATH, for example Git Bash on Windows.

## Command executors

A command executor runs through the `model-routing:cli-runner` agent, which is pinned to haiku. It runs the command once in the foreground and returns the output unchanged. The plugin wraps the command so that bash itself prints the last line `model-routing-exit: <code>`. A command gets at most 10 minutes, the Bash tool's limit. A longer run ends with `model-routing-exit: unknown`, and the executor is not marked as failed. To run a long job in the background, dispatch the role with `run_in_background`: the runner still waits in its own run.

The command may use placeholders in braces. A header line value is put in the command as is, so it may use only letters, digits and `. _ / : @ + , ~ -`, and must not start with `-`. Such a value is one word that means the same to bash anywhere in the command. Any other value is refused. `{brief}` and `{cwd}` are put in single quotes by the plugin, so write them as separate unquoted words: `< {brief}` and `--cwd {cwd}`, not `"--cwd={cwd}"`. A header line can't replace `{brief}` or `{cwd}`.

| Placeholder | Value |
| --- | --- |
| `{brief}` | Path of a file that holds the prompt you wrote, without the header lines. |
| `{cwd}` | The session's working directory. |
| `{name}` | Any header line key, see below. |

Header lines are lines at the top of the prompt that look like `key: value`, where the key starts with a lowercase letter and has only lowercase letters, digits, `-` and `_`. They end at the first line that does not match. They are removed from the brief. For the example above, the prompt for a review has no header line, because the command needs no value besides the brief:

```text
Review the changes on this branch against `main` for correctness bugs.
```

With `codex review --base {base}` the prompt starts with a header line instead:

```text
base: main
```

The brief files are written to `${CLAUDE_PLUGIN_DATA}/briefs/` and deleted after 7 days.

## Refusals

Routing refuses a dispatch in four cases. Nothing runs, and the text tells Claude what to do.

When no executor in the chain is available:

```text
model-routing: no executor is available for <role>. <name>: <reason>; <name>: <reason>. Nothing ran. Tell the user, or call again after the limits reset.
```

An executor that is not defined in `executors` is listed with the reason `not defined`.

When a command needs a placeholder that the prompt does not provide:

```text
model-routing: the <name> command needs `<key>`. Add `<key>: <value>` as the first line of the prompt and call again.
```

When a header line value the command uses has a character outside the allowed set:

```text
model-routing: the value of `<key>` is not allowed. Use letters, digits and . _ / : @ + , ~ - only, not starting with -.
```

When the route matched but preparing it failed, for example the brief file could not be written, the original agent is not run instead:

```text
model-routing: routing <role> failed (<error>). Nothing ran. Tell the user, or call again.
```

## A failed run

If the command exits with a non-zero code, the executor is skipped for 30 minutes. The next call of the role goes to the next executor in the chain. A line tells you:

```text
model-routing: <name> failed; the next call of this role goes to the next executor for 30 minutes.
```

The failure is detected from the `model-routing-exit:` line. A foreground run is read by the PostToolUse hook; a background run is read by the SubagentStop hook. See [Dispatch counter](/reference/dispatch-counter). In the refusal text the skip shows as `failed a run, skipped until HH:MM`.

## The band

A `roles` row appears in the band only when a route names an executor besides `self`. Each such role has one button; a route that holds only `self` gets none.

To keep Claude Code as the default and switch to your own executor by hand, put `self` first, for example `"model-routing:reviewer": ["self", "codex-review"]`. A press makes `codex-review` first; the next press brings `self` back.

```text
roles reviewer: self (codex-review BLOCKED: week)   advisor: grok-advisor
```

The label is `<role>: <name>`. `<role>` is the route key after its last colon, or the whole key when two keys would get the same short name. The name is the executor used by the last dispatch of the role, or the first one in the chain before any dispatch. When a fallback ran, the label ends with `(<note>)`: why the earlier executor was skipped, cut to 40 characters. The button is dimmed when the executor shown is not the first in the chain. A press moves the first executor of the chain to the end, so the next call tries the next one first. The change is written to `config.json`.

## Tell Claude to use the roles

Claude routes only the agents it dispatches. Add this to your `CLAUDE.md`:

```text
Call `model-routing:reviewer` for reviews and `model-routing:advisor` for second opinions; start the prompt with `base: <branch>` when the reviewer route needs it.
```
