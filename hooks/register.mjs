import { tagDecision } from './lib/guard.mjs'
import { parseAgentPin } from './lib/agent-pin.mjs'
import { USER_SOURCES, defaultModelFor, isUnpinned } from './lib/spawn-default.mjs'
import { migrateLegacy } from './lib/migrate.mjs'
import { addSubagentStep, bandText, emptyLedger } from './lib/ledger.mjs'

let ledger = emptyLedger()
let sessionModel = null
const sources = new Map()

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

const refresh = ($) => { try { $.ui.invalidate('ui.render') } catch {} }

async function logSpawn($, entry) {
  const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!dir) return
  const id = String(entry.tool_use_id).replace(/[^A-Za-z0-9_-]/g, '_')
  await $.fs.write(`${dir.replaceAll('\\', '/')}/spawns/${id}.json`, JSON.stringify({ model: entry.model, ts: entry.ts }))
}

export function register(on, options = {}) {
  on('agent.offer', async ($, e, next) => {
    if (!sources.has(e.agent)) sources.set(e.agent, new Set())
    sources.get(e.agent).add(e.source)
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    if (e.resume) return next(e)
    let input = e
    try {
      const seen = sources.get(e.subagentType)
      const source = seen?.size === 1 ? [...seen][0] : undefined
      let pins = {}
      if (USER_SOURCES.includes(source)) {
        const dir = `${await claudeDir($)}/agents`
        if (await $.fs.exists(dir)) pins = await userPins($, dir)
      }
      if (options.requireOpusReason === true) {
        const unpinned = isUnpinned({ subagentType: e.subagentType, source, userPins: pins })
        const text = `${e.description} ${(e.prompt ?? '').slice(0, 300)}`
        const deny = tagDecision({ agent: e.subagentType, model: e.model, text, unpinned })
        if (deny) return { deny }
      }
      const env = {
        CLAUDE_CODE_SUBAGENT_MODEL: await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL'),
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: await $.env.get('CLAUDE_CODE_SUBAGENT_MODEL_FORCE'),
      }
      const model = defaultModelFor({ ...e, source, userPins: pins, env })
      if (model) input = { ...e, model }
    } catch { input = e }
    const result = await next(input)
    if (e.workflow || !e.tool_use_id) return result
    try { await logSpawn($, { tool_use_id: e.tool_use_id, model: result?.model, ts: Date.now() }) } catch {}
    return result
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && e.model) sessionModel = e.model
    const r = yield* next(e)
    if (e.agentId && r?.usage) {
      let parent = sessionModel
      if (!parent) { try { parent = await $.session.model() } catch {} }
      ledger = addSubagentStep(ledger, e.agentId, r.usage, parent)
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
          write: (p, t) => $.fs.write(p, t),
          copy: (a, b) => $.fs.copy(a, b),
          rename: (a, b) => $.fs.rename(a, b),
          remove: (p) => $.fs.remove(p),
        }
        const legacyDir = `${await claudeDir($)}/model-routing`
        const r = await migrateLegacy({ legacyDir, dataDir, fs })
        if (r.moved || r.removed) {
          const log = `${dataDir}/dispatches.jsonl`
          const what = r.moved ? `dispatch log moved to ${log}` : r.merged ? `old dispatch log merged into ${log} (old entries first), old settings removed` : 'old settings removed'
          const link = r.linked ? ` ${legacyDir} was a link: only the link was removed, its target was left as is.` : ''
          $.ui.log(`model-routing: ${what}.${link} The old "mode" setting is replaced by requireOpusReason in /config.`)
        }
      }
    } catch (err) {
      try { $.ui.log(`model-routing migration failed: ${err?.message ?? err}`, { to: 'debug' }) } catch {}
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    ledger = emptyLedger()
    if (e.reason !== 'clear' && e.reason !== 'resume') sessionModel = null
    refresh($)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props?.hasSurvey) return next(e)
    const text = bandText(ledger)
    const { Box, Text } = $.ui.resolve(e)
    const theirs = await next(e)
    if (!text) return theirs
    return Box({ flexDirection: 'column', children: [Text({ children: [text] }), ...(theirs ? [theirs] : [])] })
  })
}
