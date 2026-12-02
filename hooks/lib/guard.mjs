const OPUS_REASON = /\[opus:\s*(asked|retry|security|money|migration|concurrency)\]/i
const FINAL_REVIEW = /\[final\]/i
const OFF = 'Turn it off with requireOpusReason in /config.'

const isPlugin = (agent, name) => agent === name || agent === `model-routing:${name}`

// Returns the deny reason, or null to allow. Pure: the caller prints.
export function tagDecision({ agent, model = '', text, unpinned }) {
  const m = model.toLowerCase()
  if ((unpinned || isPlugin(agent, 'implementer')) && /opus|fable/.test(m) && !OPUS_REASON.test(text)) {
    return `model-routing: ${agent} with model=${m} needs a stated reason: add [opus: asked], [opus: retry],[opus: security], [opus: money], [opus: migration] or [opus: concurrency] to the description. Otherwise drop model or pass model=sonnet. ${OFF}`
  }
  if (isPlugin(agent, 'reviewer') && !FINAL_REVIEW.test(text)) {
    return `model-routing: ${agent} (opus) is for final branch reviews only - add [final] to the description, or use model-routing:task-reviewer for a per-task review. ${OFF}`
  }
  return null
}
