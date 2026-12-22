import { tierOf } from './tiers.mjs'

export const BARE = ['general-purpose', 'Explore', 'claude', 'Plan']

export const USER_SOURCES = ['user', 'userSettings']

// The model for a dispatch that names none. A missing entry leaves the dispatch alone.
export const MODE_MODELS = {
  quality: {},
  balanced: { work: 'sonnet', Explore: 'haiku' },
  economy: { work: 'sonnet', Explore: 'haiku', workflow: 'sonnet' },
  strict: { work: 'sonnet', Explore: 'haiku', workflow: 'sonnet', Plan: 'sonnet' },
}

const OWN_ROW = ['Explore', 'Plan']

export function modeModel(config, { subagentType, workflow }) {
  const row = config.isOn ? MODE_MODELS[config.mode] : {}
  if (workflow && (!row.workflow || subagentType === 'workflow-subagent')) return row.workflow ?? null
  return row[OWN_ROW.includes(subagentType) ? subagentType : 'work'] ?? null
}

export const isTruthyVar = (v) => ['1', 'true', 'yes', 'on'].includes((v ?? '').trim().toLowerCase())

const namesModel = (v) => !['', 'inherit'].includes((v ?? '').trim())

export function isUnpinned({ subagentType, source, userPins = {}, workflow }) {
  if (workflow && !source && subagentType === 'workflow-subagent') return true
  if (source === 'built-in') return BARE.includes(subagentType)
  if (!USER_SOURCES.includes(source)) return false
  const pin = userPins[subagentType]
  return !!pin && (!pin.model || pin.inherit === true)
}

// CLAUDE_CODE_SUBAGENT_MODEL loses to a model field in the definition, `inherit` included; built-in Explore and Plan carry one.
const isMovedByVar = ({ subagentType, source, userPins = {} }) =>
  source === 'built-in' ? !OWN_ROW.includes(subagentType) : !userPins[subagentType]?.inherit

// Never raises a model: null unless the parent sits strictly above the mode's model.
export function defaultModelFor({ subagentType, model, parentModel, source, userPins, env = {}, workflow, config }) {
  if (model || isTruthyVar(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE)) return null
  if (workflow && namesModel(env.CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL)) return null
  if (!isUnpinned({ subagentType, source, userPins, workflow })) return null
  if (namesModel(env.CLAUDE_CODE_SUBAGENT_MODEL) && isMovedByVar({ subagentType, source, userPins })) return null
  const target = modeModel(config, { subagentType, workflow })
  const parent = tierOf(parentModel)
  return target && parent != null && parent > tierOf(target) ? target : null
}
