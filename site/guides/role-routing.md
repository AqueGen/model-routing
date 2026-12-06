# Role routing

Role routing sends a dispatch of one agent type to an executor you choose: another agent, another model, or a command line tool such as Codex or Grok. It is off by default. Nothing changes until `routes` in `config.json` is not empty.

It is an option for people who run other tools next to Claude. If you do not, skip this page.

## Set it up

1. Do nothing, and Claude Code does every role. The band shows no role lines.
2. Add a tool. If `codex`, `gemini` or `grok` is on your PATH, the band shows a `+ <name>` button: a press adds the tool to the routes of its roles, after `claude`. For any other tool, or to change a command, edit `config.json` (see [Example](#example) and [Presets and found tools](#presets-and-found-tools)).
3. Set the order. Each role line shows its executors as numbered buttons; a press moves one to place 1. The first executor that is available runs, so `[1 codex] [2 claude]` means Codex while it can, Claude after that.
4. Give a tool a `check` if it has limits. Without one, the tool is tried until a run fails. With one, the plugin asks the check first and goes to the next executor when it fails, so no call is spent on a tool that is out of limits.
5. Tell Claude to call the roles (see [Tell Claude to use the roles](#tell-claude-to-use-the-roles)).

When a tool fails during a run, for example because its limits ran out mid-call, the reply ends with a line that tells Claude to call the role again; that call goes to the next executor (see [A failed run](#a-failed-run)).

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

## Presets and found tools

The plugin knows three tools. An executor can name one with `preset` instead of writing the command:

| Preset | Command | Check | Added to |
| --- | --- | --- | --- |
| `codex` | `codex exec --sandbox read-only --skip-git-repo-check - < {brief}` | `codex login status` | reviewer, advisor |
| `grok` | `grok --prompt-file {brief} --permission-mode dontAsk --tools read_file --no-memory --disable-web-search --no-auto-update --cwd {cwd}` | none | advisor |
| `gemini` | `gemini --skip-trust -p "Answer the brief above." --approval-mode plan -o text < {brief}` | none | advisor |

```json
{ "executors": { "codex": { "preset": "codex", "check": "my-codex-limits-check" } } }
```

Fields you write next to `preset` replace the preset's own, as `check` does here.

At session start the plugin looks for `codex`, `grok` and `gemini` on your PATH. A tool that is found, is not yet an executor and is not already run by one of your executors gets a `+ <name>` button in the band. A press adds `{ "preset": "<name>" }` and puts the name at the end of the routes of the roles in the table (a new route starts with `self`), so Claude Code stays the default and the tool gets its own button to pick it. The `×` button sets `"discover": false` and hides the offers; set it back to `true` to see them again.

## Checks

An executor with a `check` is available only while the check passes. The check runs as `bash -c <check>` with a 60 second timeout.

- Exit code 0 means available. Any other exit code, a timeout or a start failure means not available.
- The first line the check prints is the reason. When the check fails, it shows in the refusal text and, after a fallback, in the band.
- The result is cached for 5 minutes in `${CLAUDE_PLUGIN_DATA}/routing-state.json`, so a check does not run on every dispatch.

An executor without a `check` is available unless it failed a run in the last 30 minutes. Checks and command executors need a `bash` on your PATH, for example Git Bash on Windows.

## Command executors

A command executor runs through the `model-routing:cli-runner` agent, which is pinned to haiku. The runner gets two commands. The start command holds your command in full, so a Bash guard hook sees it; it writes it to a script in `${CLAUDE_PLUGIN_DATA}/runs/` and runs the script detached. If the script cannot be written, or does not start within 20 seconds, the start command prints the error and `model-routing-exit: 127`, and a late script exits without running your command. The wait command waits up to about 9 minutes; it prints the output and a last line `model-routing-exit: <code>` when the script has ended, or `model-routing-still-running`. The runner repeats the wait command up to 12 times, so a command gets about 110 minutes. A longer run ends with `model-routing-exit: unknown`, and the executor is not marked as failed. Run files are deleted after 7 days.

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

If the command exits with a non-zero code, the executor is skipped for 30 minutes, and the next call of the role goes to the next executor in the chain. The output the runner returns ends with a line for Claude, just before the exit line:

```text
model-routing: <name> failed and is skipped for 30 minutes. Call <agent> again now with the same prompt: the next executor in the route (<next>) runs.
model-routing-exit: <code>
```

So the same request is answered by the next executor at once, for example Claude when Codex ran out of limits during a review. When the failed executor is the last one in the route, the line says `model-routing: <name> failed and the route of <role> has no other executor. Tell the user.` A second line tells you:

```text
model-routing: <name> failed; the next call of this role goes to the next executor for 30 minutes.
```

The failure is detected from the `model-routing-exit:` line. A foreground run is read by the PostToolUse hook; a background run is read by the SubagentStop hook. See [Dispatch counter](/reference/dispatch-counter). In the refusal text the skip shows as `failed a run, skipped until HH:MM`.

## The band

The band shows one line per role whose route names an executor besides `self`, and an `add` line when a found tool is offered (see [Presets and found tools](#presets-and-found-tools)). A route that holds only `self` gets no line.

```text
reviewer  [1 codex-review (BLOCKED: week)] retry codex-review [2 claude]
advisor   [1 codex-advice] [2 gemini] [3 claude]
add       [+ grok] [×]
```

The route's order is its priority. Each executor has a button with its place in the order; `self` is shown as `claude`. The lit button is the executor the next call runs: the first one that is not skipped right now. Here Codex is out of limits, so reviews run on Claude until it is back. A press moves that executor to place 1. To set an order such as Codex, then Gemini, then Claude, press them from last to first: `claude`, `gemini`, `codex`. The change is written to `config.json`.

An executor that is skipped right now (its check failed in the last 5 minutes, or it failed a run in the last 30) shows the reason in its button, cut to 40 characters, and a `retry <name>` button follows. Retry clears the skip and the cached check, so the next call tries that executor again.

With no routes, Claude Code does every role. A `+` press keeps it that way: the new tool goes to the end of the route, after `claude`, until you press it.

Before 0.23 the band had one button per role that rotated the route on each press. Your routes need no change: the same `config.json` works with the new buttons.

## Tell Claude to use the roles

Claude routes only the agents it dispatches. Add this to your `CLAUDE.md`:

```text
Call `model-routing:reviewer` for reviews and `model-routing:advisor` for second opinions; start the prompt with `base: <branch>` when the reviewer route needs it.
```
