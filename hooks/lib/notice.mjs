import { isExempt } from './config-core.mjs'
import { isAboveSession } from './tiers.mjs'

export const shortModel = (m) => (m ? m.replace(/^claude-/, '').replace(/-\d{8}$/, '') : m)

export function aboveSessionNotice({ agent, ran, session, config }) {
  if (config.aboveSession === 'off' || isExempt(config, agent) || !isAboveSession(ran, session)) return null
  return `model-routing: ${agent} ran on ${shortModel(ran)}, above the session model ${shortModel(session)}. This may cost more than planned.`
}

// Shown once after the update to 0.25, where the routing mode started to pick the model.
export function modeModelsNotice({ isOn, mode, manualMode, autoSwitch }) {
  const lines = []
  if (!isOn) lines.push("with routing off, dispatches that name no model run on the session model since 0.25. The 'balanced' button brings back the sonnet and haiku defaults and also turns the checks on.")
  else if (mode === 'quality' || manualMode === 'quality') lines.push("in 'quality', dispatches that name no model run on the session model since 0.25. Press 'balanced' for the sonnet and haiku defaults; it also asks for a reason before opus.")
  if (isOn && (autoSwitch || mode === 'economy' || mode === 'strict')) lines.push("in 'economy' and 'strict', workflow stages that name no model run on sonnet since 0.25. Write model: \"inherit\" on a stage that needs the session model.")
  return lines.length ? `model-routing: the routing mode now picks the model: ${lines.join(' Also, ')}` : null
}
