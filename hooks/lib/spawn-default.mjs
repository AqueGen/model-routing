import { tierOf } from './tiers.mjs'

export const BARE = ['general-purpose', 'Explore', 'claude', 'Plan']

export function isUnpinned({ subagentType, userPins = {} }) {
  if (BARE.includes(subagentType)) return true
  const pin = userPins[subagentType]
  return !!pin && (!pin.model || pin.inherit === true)
}

// Never raises a model: null unless the parent sits strictly above the default.
export function defaultModelFor({ subagentType, model, parentModel, provider, userPins, env = {} }) {
  if (model || env.CLAUDE_CODE_SUBAGENT_MODEL || env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE) return null
  if (!isUnpinned({ subagentType, provider, userPins })) return null
  const parent = tierOf(parentModel)
  const target = subagentType === 'Explore' ? 'haiku' : 'sonnet'
  return parent != null && parent > tierOf(target) ? target : null
}
