import { redirectTarget, tagDecision } from './lib/guard.mjs'
import { parseAgentPin } from './lib/agent-pin.mjs'
import { USER_SOURCES, defaultModelFor, isTruthyVar } from './lib/spawn-default.mjs'
import { MODES, autoMode, defaultConfig, offConfig, parseConfig } from './lib/config-core.mjs'
import { migrateLegacy } from './lib/migrate.mjs'
import { addSubagentStep, bandText, emptyLedger } from './lib/ledger.mjs'
import { modeModelsNotice } from './lib/notice.mjs'

let ledger = emptyLedger()
let sessionModel = null
let keptLogged = false
let isNoticeDue = false
const sources = new Map()
const types = new Map()
const stats = { five: null, week: null }

async function claudeDir($) {
  const own = (await $.env.get('CLAUDE_CONFIG_DIR'))?.trim()
  const home = own ? null : (await $.env.get('USERPROFILE'))?.trim() || (await $.env.get('HOME'))?.trim()
  if (!own && !home) throw new Error('no config dir')
  const dir = own || `${home}/.claude`
  return dir.replaceAll('\\', '/').replace(/\/+$/, '')
}

async function userPins($, dir, pins = {}) {
  let entries = []
  try { entries = await $.fs.list(dir) } catch {}
  for (const f of entries) {
    if (f.kind === 'dir') await userPins($, `${dir}/${f.name}`, pins)
    else if (f.kind === 'file' && f.name.endsWith('.md')) {
      try {
        const p = parseAgentPin(await $.fs.read(`${dir}/${f.name}`))
        if (p) pins[p[0]] = p[1]
      } catch {}
    }
  }
  return pins
}

async function configFile($) {
  const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  return dir ? `${dir.replaceAll('\\', '/').replace(/\/+$/, '')}/config.json` : null
}

async function readConfig($) {
  try {
    const file = await configFile($)
    if (!file) return offConfig()
    if (!(await $.fs.exists(file))) return defaultConfig()
    const config = parseConfig(await $.fs.read(file))
    if (!config.isBroken) return config
    // Another session may be saving the file right now.
    await $.clock.sleep(20)
    return parseConfig(await $.fs.read(file))
  } catch {
    return offConfig()
  }
}

async function updateConfig($, change) {
  const file = await configFile($)
  if (!file) return true
  for (let tries = 0; tries < 5; tries++) {
    if (tries) await $.clock.sleep(20 * tries)
    let raw = {}
    let version = 0
    let text = '{}'
    if (await $.fs.exists(file)) {
      version = (await $.fs.stat(file)).version
      text = (await $.fs.read(file)).replace(/^﻿/, '')
      try {
        raw = JSON.parse(text)
      } catch {
        continue
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
    }
    const next = change(parseConfig(text))
    if (!next) return true
    const out = JSON.stringify({ ...raw, ...next }, null, 2)
    try {
      if ((await $.fs.write(file, out, { ifVersion: version })).isSet) return true
    } catch {
      try {
        let valid = true
        try { JSON.parse((await $.fs.read(file)).replace(/^﻿/, '')) } catch { valid = false }
        if (!valid && (await $.fs.write(file, out, { ifVersion: (await $.fs.stat(file)).version })).isSet) return true
      } catch {}
    }
  }
  return false
}

const applyAuto = ($) => stats.week == null ? undefined : updateConfig($, (c) => {
  const target = autoMode(c, stats.week)
  return c.isOn && c.autoSwitch && target !== c.mode ? { ...c, mode: target } : null
})

const pct = (v) => `${Math.round(v)}%`

// Shown from the band, so a headless run cannot use the one showing up.
async function showNotice($, config) {
  if (!isNoticeDue || config.isBroken) return
  isNoticeDue = false
  try {
    const file = await configFile($)
    if (!file) return
    const marker = file.replace(/config\.json$/, 'mode-models-notice')
    if (await $.fs.exists(marker)) return
    const text = (await $.fs.exists(file)) && modeModelsNotice(config)
    if (!(await $.fs.write(marker, '', { ifVersion: 0 })).isSet) return
    if (text) $.ui.log(text)
  } catch {}
}

const refresh = ($) => { try { $.ui.invalidate('ui.render') } catch {} }

async function logSpawn($, entry) {
  const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!dir) return
  const id = String(entry.tool_use_id).replace(/[^A-Za-z0-9_-]/g, '_')
  await $.fs.write(`${dir.replaceAll('\\', '/')}/spawns/${id}.json`, JSON.stringify({ model: entry.model, ts: entry.ts, agent: entry.agent }))
}

export function register(on) {
  on('agent.offer', async ($, e, next) => {
    if (!sources.has(e.agent)) sources.set(e.agent, new Set())
    sources.get(e.agent).add(e.source)
    return next(e)
  })

  on('agent.spawn', async ($, e0, next) => {
    if (e0.resume) return next(e0)
    let e = e0
    let input = e
    try {
      const config = await readConfig($)
      const target = config.isOn && !e.workflow ? redirectTarget(Object.entries(config.redirect), e.subagentType) : null
      if (target) e = input = { ...e, subagentType: target }
      const seen = sources.get(e.subagentType)
      const source = seen?.size === 1 ? [...seen][0] : undefined
      let pins = {}
      if (USER_SOURCES.includes(source)) {
        const dir = `${await claudeDir($)}/agents`
        if (await $.fs.exists(dir)) pins = await userPins($, dir)
      }
      const env = {
        CLAUDE_CODE_SUBAGENT_MODEL: await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL'),
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE'),
        CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL: await $.env.get('CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL'),
      }
      const text = `${e.description} ${(e.prompt ?? '').slice(0, 300)}`
      const deny = !e.workflow && tagDecision({
        agent: e.subagentType,
        model: e.model,
        text,
        config,
        session: e.parentModel,
        env: (env.CLAUDE_CODE_SUBAGENT_MODEL ?? '').trim(),
        envForce: isTruthyVar(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE),
      })
      if (deny) return { deny }
      const model = defaultModelFor({ ...e, source, userPins: pins, env, config })
      if (model) input = { ...e, model }
    } catch { input = e }
    const result = await next(input)
    if (e.workflow) return result
    if (result?.agentId) types.set(result.agentId, input.subagentType)
    if (!e.tool_use_id) return result
    try { await logSpawn($, { tool_use_id: e.tool_use_id, model: result?.model, ts: Date.now(), agent: input.subagentType }) } catch {}
    return result
  })

  on('session.measure', async ($, e, next) => {
    try {
      const limits = e.rateLimits ?? []
      if (limits.length) {
        const find = (kind) => limits.find((r) => r.kind === kind)?.percentUsed
        if (find('five_hour') != null) stats.five = find('five_hour')
        if (find('seven_day') != null) stats.week = find('seven_day')
        await applyAuto($)
        refresh($)
      }
    } catch {}
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && e.model) sessionModel = e.model
    const r = yield* next(e)
    if (e.agentId && r?.usage) {
      let parent = sessionModel
      if (!parent) { try { parent = await $.session.model() } catch {} }
      ledger = addSubagentStep(ledger, e.agentId, r.usage, parent, types.get(e.agentId) ?? null)
      refresh($)
    }
    return r
  })

  on('session.start', async ($, e, next) => {
    try {
      const dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA?.replaceAll('\\', '/').replace(/\/+$/, '')
      if (dataDir) {
        const fs = {
          exists: (p) => $.fs.exists(p),
          stat: (p) => $.fs.stat(p),
          list: (p) => $.fs.list(p),
          read: (p) => $.fs.read(p),
          write: (p, t, o) => (o ? $.fs.write(p, t, o) : $.fs.write(p, t)),
          copy: (a, b) => $.fs.copy(a, b),
          rename: (a, b) => $.fs.rename(a, b),
          remove: (p) => $.fs.remove(p),
        }
        const legacyDir = `${await claudeDir($)}/model-routing`
        const r = await migrateLegacy({ legacyDir, dataDir, fs })
        if (r.kept && !keptLogged) {
          keptLogged = true
          $.ui.log(`model-routing: ${dataDir}/config.json is unreadable, so the old config.json in ${legacyDir} was kept. Fix or delete ${dataDir}/config.json to finish the move.`)
        }
        if (r.moved || r.config || r.removed) {
          const what = [
            r.moved && `old dispatch log moved to ${dataDir}/dispatches-legacy.jsonl, stats read it with the current log`,
            r.config && `old config.json moved to ${dataDir}/config.json`,
          ].filter(Boolean).join('; ') || 'old settings removed'
          const link = r.linked ? ` ${legacyDir} was a link: only the link was removed, its target was left as is.` : ''
          $.ui.log(`model-routing: ${what}.${link} Routing modes are set with the band buttons.`)
        }
      }
    } catch (err) {
      try { $.ui.log(`model-routing migration failed: ${err?.message ?? err}`, { to: 'debug' }) } catch {}
    }
    isNoticeDue = true
    refresh($)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    ledger = emptyLedger()
    keptLogged = false
    if (e.reason !== 'clear' && e.reason !== 'resume') sessionModel = null
    refresh($)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props?.hasSurvey) return next(e)
    const config = await readConfig($)
    await showNotice($, config)
    const { Box, Button, Text } = $.ui.resolve(e)
    const toggle = (key, label, isOn, change) => Button({
      key,
      label,
      variant: isOn ? 'primary' : 'secondary',
      dimColor: !isOn,
      onPress: async () => {
        const notSaved = () => { try { $.ui.log('model-routing: config.json is unreadable or changing, the press was not saved.') } catch {} }
        try {
          if (!(await updateConfig($, change))) notSaved()
        } catch {
          notSaved()
        }
        try { await applyAuto($) } catch (err) { try { $.ui.log(`model-routing: auto mode update failed: ${err?.message ?? err}`, { to: 'debug' }) } catch {} }
        refresh($)
      },
    })
    const dim = (s) => Text({ dimColor: true, children: [s] })
    const limits = []
    if (config.showStats && stats.five != null) limits.push(`5h ${pct(stats.five)}`)
    if (config.showStats && stats.week != null) limits.push(`week ${pct(stats.week)}`)
    const text = [bandText(ledger, { config }), ...limits].filter(Boolean).join(' - ')
    const controls = Box({
      children: [
        dim('routing '),
        toggle('power', config.isOn ? 'on' : 'off', config.isOn, (c) => ({ ...c, isOn: !c.isOn })),
        dim('  '),
        ...MODES.map((m) => toggle(m, m, config.isOn && config.mode === m, (c) => ({ ...c, mode: m, manualMode: m, isOn: true }))),
        dim('  '),
        toggle('auto', 'auto', config.autoSwitch, (c) => ({ ...c, autoSwitch: !c.autoSwitch, mode: c.manualMode })),
      ],
    })
    const theirs = await next(e)
    return Box({
      flexDirection: 'column',
      children: [controls, ...(text ? [Text({ children: [text] })] : []), ...(theirs ? [theirs] : [])],
    })
  })
}
