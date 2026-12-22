import { bareDispatchAdvice, bareDispatchText } from './bare-dispatch.mjs'
import { isExempt } from './config-core.mjs'
import { tierOf } from './tiers.mjs'

const bare = (s) => s.slice(s.lastIndexOf(':') + 1)
const OPUS_REASON = /\[opus:[^\]]*\b(asked|retry|security|money|migrations?|concurrency)\b[^\]]*\]/i
const STRICT_REASON = /\[opus:[^\]]*\b(security|money|migrations?)\b[^\]]*\]/i
const FINAL_REVIEW = /\[final\]/i
const OFF = 'The user can change the routing mode or turn routing off with the buttons above the prompt, or set "mode" in config.json in the plugin data directory.'

const matchesAgent = (key, agent) => (key.includes(':') ? key === agent : key === bare(agent))
const isPlugin = (agent, name) => bare(agent) === name

// Follows a redirect chain to its end; reusing an entry (cycle) or redirecting to the same name redirects nothing.
export function redirectTarget(redirects, agent) {
  const used = new Set()
  let current = agent
  for (;;) {
    const entry = redirects.find(([key]) => matchesAgent(key, current))
    if (!entry) return current === agent ? null : current
    if (used.has(entry[0]) || entry[1] === current) return null
    used.add(entry[0])
    current = entry[1]
  }
}

// Returns the deny reason, or null to allow. Pure: the caller prints. `model` is as the call wrote it.
export function tagDecision({ agent, model = '', text, config, session = null, env = '', envForce = false }) {
  if (!config.isOn) return null
  const mode = config.mode
  const m = model.toLowerCase()

  if (['general-purpose', 'Explore'].includes(bare(agent)) && !m && config.bareDispatch === 'deny' && !isExempt(config, agent)) {
    const advice = bareDispatchAdvice({
      input: { subagent_type: bare(agent) },
      session,
      env,
      envForce,
      config,
    })
    if (advice) {
      const hint = mode === 'quality' ? '' : ` In routing mode '${mode}' opus needs an [opus: ${mode === 'strict' ? 'security|money|migration' : 'asked|retry|security|money|migration|concurrency'}] tag in the description.`
      return bareDispatchText(advice) + hint
    }
  }
  if (mode === 'quality') return null

  if (isPlugin(agent, 'reviewer') && /sonnet|haiku/.test(m)) {
    const sessionTier = tierOf(session)
    const modelTier = tierOf(m)
    if (sessionTier != null && modelTier != null && sessionTier > modelTier) {
      return `model-routing: ${agent} with model=${m} runs the same role below its opus pin. Drop the model override, or use model-routing:task-reviewer for a light review.`
    }
  }
  if (['general-purpose', 'Explore', 'implementer'].includes(bare(agent)) && /opus|fable/.test(m)) {
    const entries = Object.entries(config.redirect)
    const usable = config.fallback.filter((f) => !matchesAgent(f, agent) && !matchesAgent(agent, f) && redirectTarget(entries, f) === null)
    const handTo = usable.length ? ` Or hand it to: ${usable.join(', ')}.` : ''
    if (mode === 'strict' && !STRICT_REASON.test(text)) {
      return `model-routing: ${agent} with model=${m} in routing mode 'strict': opus only with [opus: security], [opus: money] or [opus: migration] in the description. For a retry or concurrency work retry on sonnet with a fixed brief.${handTo} ${OFF}`
    }
    if (!OPUS_REASON.test(text)) {
      const instead = config.bareDispatch === 'deny' && bare(agent) !== 'implementer' ? 'pass model=sonnet' : 'drop model or pass model=sonnet'
      return `model-routing: ${agent} with model=${m} in routing mode '${mode}' needs a stated reason: add [opus: asked], [opus: retry], [opus: security], [opus: money], [opus: migration] or [opus: concurrency] to the description. Otherwise ${instead}.${handTo} ${OFF}`
    }
  }
  const reviewerReason = mode === 'strict' ? STRICT_REASON : OPUS_REASON
  if ((mode === 'economy' || mode === 'strict') && isPlugin(agent, 'reviewer') && !FINAL_REVIEW.test(text) && !reviewerReason.test(text)) {
    return `model-routing: routing mode '${mode}': ${agent} (opus) is for final branch reviews only - add [final] or an [opus: <reason>] tag to the description, or use model-routing:task-reviewer for a per-task review. ${OFF}`
  }
  return null
}
