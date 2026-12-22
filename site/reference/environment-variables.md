# Environment variables

The Claude Code variables the plugin's docs and reports rely on, plus where the plugin looks for its own files. Pins are not configurable here; the routing options live in `config.json`, see [Configuration](/guides/configuration).

| Variable | Effect |
| --- | --- |
| `CLAUDE_CONFIG_DIR` | The Claude Code config directory, written `<config>` in these docs. The dispatch counter reads transcripts from `<config>/projects` and your agents from `<config>/agents`. Unset, it is `~/.claude`. |
| `CLAUDE_PLUGIN_DATA` | Set by Claude Code for the plugin: `~/.claude/plugins/data/<id>/`, kept across updates and deleted on uninstall. The dispatch log `dispatches.jsonl` and `config.json` live here. |
| `CLAUDE_CODE_SUBAGENT_MODEL` | Since Claude Code 2.1.251 a DEFAULT below everything else: an explicit `model` param wins, then a frontmatter pin, then this var, then the session model (`inherit` is the same as leaving it unset). The dispatch report marks the rows it actually decided `agent (env=...)`. While it names a model, the [routing mode](/guides/routing-modes#the-model-a-mode-picks) picks no model for the agents this variable moves; `inherit` or an empty value counts as not set. The built-in `Explore` and `Plan` agents do not follow it: with the variable on `sonnet` and an Opus session both ran on Opus (tested on 2.1.354). So the mode still picks for those two, and for your own agents with `model: inherit`. |
| `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` | Since Claude Code 2.1.257, `=1` inverts the above and makes the harness ignore every param and every pin. With both set, subagents run the env model; with only FORCE set they run the session model. Those rows read `agent (forced=...)`. The routing mode then picks no model. `1`, `true`, `yes` and `on` count as set. |
| `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` | Since Claude Code 2.1.296, runs every workflow agent on one model while other subagents keep theirs. It also replaces a `model` set in the workflow script (tested on 2.1.354). While it names a model, the [routing mode](/guides/routing-modes#workflow-agents) leaves workflow agents alone. Listed in the changelog, not yet in the Claude Code docs. |
| `CLAUDE_CODE_SUBAGENT_EFFORT` | Since Claude Code 2.1.315, the default effort for subagents and workflow agents that name none: `low` to `max`. An `effort` param or a frontmatter pin wins, so the bundled agents keep theirs. |
| `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` | How many subagents one session runs at once. Since Claude Code 2.1.349 the default is 64, or 32 on a machine with 4 GB of memory or less; it was 20. Workflow agents do not count. Set it lower to slow down how fast a large fan-out spends your limit. |
| `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` | Since Claude Code 2.1.269, how many agents one workflow run executes at once, 1 to 256. The default is 16, fewer on a machine with few CPUs. |

See [Overriding pins](/guides/overriding-pins) for how these fit with the other override paths, and the [dispatch counter](/reference/dispatch-counter) for how the report treats them.
