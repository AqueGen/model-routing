# Why each choice

Every model and effort assignment follows from where a tier actually
earns its cost (the knobs themselves:
[Model tiers and effort ladder](/how-it-works/model-tiers)):

| Situation | Model | Effort | Why this model | Why this effort |
| --------- | ----- | ------ | -------------- | --------------- |
| Exploration (`scout`) | sonnet | low | Finding and tracing code is retrieval, not reasoning - a cheap tier reports as well as a costly one, and the file volume stays in the subagent regardless. | The work is mechanical lookup; extra thinking buys nothing. |
| Ordinary implementation (`implementer`) | sonnet | medium | Sonnet 5.6 pairs speed with intelligence at half the opus price ($2/$10 against $4/$20) - for work whose approach the plan already decided, the margin never changes the outcome. | The plan already decided the approach; the agent executes real logic, not design, and medium is where Sonnet 5.6's own guidance starts. Low passed the same evals but saved only 4-8%. |
| Risky implementation (`implementer` `model=opus`) | opus | medium (pinned) | Security, money, data migrations or concurrency, or a retry after a weak sonnet result - a wrong approach is expensive there. Multi-file work alone stays on sonnet: on `evals/implementer-multi-file` it cost 53% less than opus with every hidden test passing, and Opus 5.5 is stronger again at 20% less than Opus 5 ($4/$20, cache reads 60% less), a price Opus 5.6 keeps. This holds on every session model, Fable included: Opus 5.6 costs half of Fable 5.2 on input, cache writes and output, and the same on cache reads ($0.20/MTok). (Ambiguous tasks are not an escalation case: implementer stops on ambiguity by contract - clarify first.) | `model=opus` alone changes the model, not the pinned medium; an `effort` param on the dispatch raises it. |
| Code review (`reviewer`) | opus | high | Review is an asymmetric bet - one pass guards against a bug that costs far more if it ships, so it is the one place to prefer the top tier by default. | High. On `evals/reviewer-seeded-bugs` Opus 5.6 found 12/12 seeded bugs at low, medium and high, for about the same cost ($0.192 without a cold first run, $0.185 and $0.199). A lower pin would save almost nothing on a small diff, and the case is too easy to show what it would miss on a hard one. |
| Per-task review in a plan loop (`task-reviewer`) | sonnet | high | Superpowers SDD scales the model of its per-task reviews and scoped re-reviews to the diff, with a mid-tier floor; a sonnet-pinned agent takes those seats instead of `reviewer` with `model=sonnet`, which undercuts its pin. Final, whole-branch, high-risk and pre-PR review stays on `reviewer`. | High: same correctness job as `reviewer`, on a smaller diff. |
| Breadth sweeps (`surveyor`) | haiku | medium | Enumerating and tracing is breadth, and breadth runs correctly a tier down (see the exploration essay below). | Medium: completeness is the job, and at `low` Haiku 5.5 "is more likely to skip a search, stop early, or skip a check". |
| Tests / builds (`test-runner`) | haiku | low | Running a command and summarizing output is mechanical; the value is keeping raw logs out of the main context, not the model doing it. | Low: no reasoning, just report. |
| E2E / failure interpretation (`e2e-runner`) | sonnet | medium | Driving a browser and telling a product bug from a flake needs some judgment, but not top-tier reasoning. | Medium: real interpretation, clear method. |
| Planning, architecture (and a high-risk review, if you ask the main session for it) | main session (strongest) | high | These set the direction everything else follows - the one place raw capability changes the outcome most. | High: a wrong call here is the most expensive kind to unwind. |

The 0.10.0 report caps follow the same accounting. [Anthropic's own
context-engineering
guidance](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
describes the shape a subagent should have: it may spend tens of
thousands of tokens exploring and return a distilled summary of
roughly 1,000-2,000 tokens. The caps (test-runner PASS <= 5
lines, scout <= 15, e2e step log <= 20) are that principle applied to a
success path - failures are never truncated, because a failure IS the
high-signal content.

Research backing: task-type routing beats complexity-score routing
([RouteLLM, ICLR 2025](https://arxiv.org/pdf/2406.18665)); the
sonnet-vs-opus tier gap on benchmarks such as
[SWE-bench Verified](https://www.swebench.com) is what makes sonnet
the implementation default with opus reserved for the margin cases; the
dispatch report's "Ran ABOVE the session tier" section is descriptive, not a verdict - it
says what ran above the session model and leaves the judgment call to the reader. Benchmark numbers are a
snapshot (last reviewed July 2026, at the
[Opus 5 launch](https://www.anthropic.com/news/claude-opus-5)) and shift
with every release; the principle - a small tier gap on ordinary work, a
decisive one on hard work - has held across generations, with one
refinement per generation: when a new top-of-family ships at unchanged
price (Opus 5 did), the escalation bar drops, not the default tier.

The overall shape - one strong orchestrator delegating scoped tasks to
cheaper workers and consuming their compact reports - is the
orchestrator-workers pattern from Anthropic's
[Building Effective Agents](https://www.anthropic.com/engineering/building-effective-agents),
implemented on Claude Code's native
[subagents](https://code.claude.com/docs/en/sub-agents) (frontmatter
`model`/`effort` pins, per-dispatch `model` override) rather than any
external machinery.

## Routing makes a dispatch cheaper, not cheap

A subagent starts empty, so everything it reads is a cache write, while the main session pays cache read for context it already holds. That penalty is paid whether or not the tier is routed down, so routing only pays off on work that was going to be delegated anyway. On one wide-reading session, doing the work inline cost $1.36 and delegating with the tier routed down $1.68, both measured; delegating at the session tier comes to $2.01, which is the same measured subagent tokens repriced at the higher tier. Route every dispatch, and do not manufacture dispatches to collect the saving.

## Effort is the second knob

Effort moves cost as hard as tier does, and it shapes every token in a response, tool calls included: at lower effort the model folds operations into fewer calls and skips preamble, so a cheap pin saves twice. An effort pin is measured against the level the dispatch would otherwise run at. On the session's own model that is the session level. On another model it is the level saved for that model, or its default (Claude Code v2.1.317 or later; before that, the session level). So `implementer` at `medium` steps down from a Sonnet session running `high`, while from an Opus session it buys nothing unless you saved a higher level for Sonnet, because medium is already Sonnet 5.6's default. Re-sweep effort on your own evals after a model change instead of carrying old settings across generations. The top levels also change what a model does after the work is done: at `xhigh` and `max` Sonnet 5.5 starts its own rounds of review and verification, which is why they are session or Workflow choices and never an agent pin.

## Splitting exploration by what the question demands

Enumerating and tracing (list these stages in order, which files import X) is breadth, and breadth runs correctly a tier down: that is `surveyor` on haiku. Working out what code actually does (does this loop retry, what does this function return for that input) is not breadth, and the cheap tier fails it in a way that looks confident: that is `scout` on sonnet. Both halves are measured in `evals/` on one generated fixture at three runs each: on a twelve-stage tracing question Haiku 4.5 answered correctly every run at a third of sonnet's price; on a question whose code contains an obvious wrong answer it took the bait once in three runs while sonnet took it in none. Three runs cannot pin a failure rate. The reason to keep judgement on sonnet is the asymmetry: a cheap right answer saves cents, while a cheap wrong one arrives looking identical and sends the main session back to read the files itself.

## Sizing implementer dispatches

Each subagent re-reads files from scratch, so ten one-line edits as ten agents cost more than one agent with ten edits. The other end costs more: every turn re-reads the agent's whole context, so volume grows with turns times context. Over 30 days of one user's subagent transcripts (421 `implementer` runs), the heaviest tenth processed 61% of implementer input volume and 60% of cost at API list prices; those runs took 118-777 turns and 98% of their input was cache reads. About half of the fifteen heaviest were multi-task batches or whole review-fix lists, the rest single plan tasks too big for one run. The saving from splitting is a prediction: each fresh agent pays the file re-read and a new cache write again.

## Refusals are not weak results

Fable, Opus and Sonnet 5.5 and 5.6, and Haiku 5.5 ship safety classifiers that can decline a request outright. A step up no longer reliably clears it: some decline categories are not retried by a fallback model at all, and which classifier fired is invisible from inside a dispatch. So a declined dispatch goes back to the main session to rephrase or drop, not to opus by reflex.

## A pin states what a role needs

A pin states how much reasoning a role needs, so `reviewer` dispatched with `model=haiku` is a weaker review rather than a cheaper one. Outside `quality` the routing mode refuses a `reviewer` below the session model; nothing checks the other agents, so pick the agent pinned for the tier you need instead of overriding a role agent downward. A pinned agent runs its pin on any session model, unless the call passes `model` or `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set; it is not capped by the session. [The model a routing mode picks](/guides/routing-modes#the-model-a-mode-picks) covers the case where nothing was chosen at all: it acts only when the session model is strictly higher and never raises a model. `Plan` keeps the session model in every mode but `strict`, because a weak plan costs more later than the plan itself saves; that is a judgement, not a measurement.

## Advise before the work

When implementation is dispatched with no approved plan, briefing a cheap agent to return the plan only and checking it in the main session costs one short turn and beats finding the wrong approach in a finished diff. Anthropic reports this as the advisor strategy: Sonnet 5 with a Fable 5 advisor within 10% of Fable 5's SWE-bench Pro score at 63% of the price. With a plan already approved, that check has happened.

## Workflows

Every `agent()` call without `model` or `effort` opts inherits the session model at session effort, multiplied by the fan-out, so one forgotten opt in a 50-agent workflow can outweigh every other routing decision. The routing modes `economy` and `strict` move such agents to `sonnet`, `balanced` and `quality` [leave them alone](/guides/routing-modes#workflow-agents): a script you did not write may rely on the session model for its judging and synthesis stages, and the plugin cannot tell those stages from the mechanical ones. Mechanical stages get a cheap model and `effort: low`; a haiku search stage that has to be complete gets `medium`. On resume, completed agents return cached results, but replay follows start order: an agent that was still running starts over, and completed agents that started after a failed one can run again too, so many small agents survive a pause better than one long one. A run is flagged as a large workflow above 25 agents or a projected 1.5M tokens, and the runtime caps a run at 1000 agents, 16 at once by default. Workflow agents use your permission rules, so a broad allowlist applies to every agent in the fan-out.

## Model aliases

Pins use family aliases (opus, sonnet, haiku), which the harness resolves to the current model of each family on the Anthropic API; on the cloud platforms `haiku` is still Haiku 4.5. A generation jump upgrades every pin automatically, but prices and per-model effort defaults do not follow the alias, so check them on every launch.
