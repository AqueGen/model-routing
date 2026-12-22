import { tierOf } from './tiers.mjs'

export const BARE = ['general-purpose', 'Explore', 'claude', 'Plan']

export const USER_SOURCES = ['user', 'userSettings']

export function isUnpinned({ subagentType, source, userPins = {}, workflow }) {
  if (workflow && !source && subagentType === 'workflow-subagent') return true
  if (source === 'built-in') return BARE.includes(subagentType)
  if (!USER_SOURCES.includes(source)) return false
  const pin = userPins[subagentType]
  return !!pin && (!pin.model || pin.inherit === true)
}

// Never raises a model: null unless the parent sits strictly above the default.
export function defaultModelFor({ subagentType, model, parentModel, source, userPins, env = {}, workflow }) {
  if (workflow && env.CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL) return null
  if (model || env.CLAUDE_CODE_SUBAGENT_MODEL || env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE) return null
  if (!isUnpinned({ subagentType, source, userPins, workflow })) return null
  const parent = tierOf(parentModel)
  const target = subagentType === 'Explore' ? 'haiku' : 'sonnet'
  return parent != null && parent > tierOf(target) ? target : null
}
