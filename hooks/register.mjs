import { redirectTarget, tagDecision } from './lib/guard.mjs'
import { parseAgentPin } from './lib/agent-pin.mjs'
import { USER_SOURCES, defaultModelFor } from './lib/spawn-default.mjs'
import { MODES, autoMode, defaultConfig, parseConfig } from './lib/config-core.mjs'
import { migrateLegacy } from './lib/migrate.mjs'
import { fillRun, pickExecutor, routeFor, splitHeader } from './lib/routes.mjs'
import { availability, readState, updateState } from './lib/route-state.mjs'
import { checkExecutor } from './lib/run-check.mjs'
import { PRESETS, addPreset, isPreset, missingPresets, resolveExecutor } from './lib/presets.mjs'
import { STILL_RUNNING, runnerCommands } from './lib/runs.mjs'

const MAX_WAITS = 12
import { addSubagentStep, bandText, emptyLedger } from './lib/ledger.mjs'

let ledger = emptyLedger()
let sessionModel = null
let keptLogged = false
const sources = new Map()
const types = new Map()
const stats = { five: null, week: null }
let found = []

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
    return file && (await $.fs.exists(file)) ? parseConfig(await $.fs.read(file)) : defaultConfig()
  } catch {
    return defaultConfig()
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
  return c.isOn && target !== c.mode ? { ...c, mode: target } : null
})

const pct = (v) => `${Math.round(v)}%`

const refresh = ($) => { try { $.ui.invalidate('ui.render') } catch {} }

async function logSpawn($, entry) {
  const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!dir) return
  const id = String(entry.tool_use_id).replace(/[^A-Za-z0-9_-]/g, '_')
  await $.fs.write(`${dir.replaceAll('\\', '/')}/spawns/${id}.json`, JSON.stringify({ model: entry.model, ts: entry.ts, agent: entry.agent }))
}

const WEEK_MS = 7 * 24 * 3600 * 1000

function stateFs($) {
  return {
    exists: (p) => $.fs.exists(p),
    stat: (p) => $.fs.stat(p),
    read: (p) => $.fs.read(p),
    write: (p, t, o) => (o ? $.fs.write(p, t, o) : $.fs.write(p, t)),
  }
}

async function routeSpawn($, e, config) {
  const role = Object.keys(config.routes).find((k) => routeFor({ [k]: [] }, e.subagentType))
  if (role === undefined) return null
  try {
    return await routeRole($, e, config, role)
  } catch (err) {
    return { deny: `model-routing: routing ${role} failed (${err?.message ?? err}). Nothing ran. Tell the user, or call again.` }
  }
}

async function routeRole($, e, config, role) {
  const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA?.replaceAll('\\', '/').replace(/\/+$/, '')
  if (!dir) return null
  const fs = stateFs($)
  const file = `${dir}/routing-state.json`
  const sleep = (ms) => $.clock.sleep(ms)
  const state = await readState(fs, file)
  const reasons = {}
  const executors = Object.fromEntries(Object.entries(config.executors).map(([k, v]) => [k, resolveExecutor(v)]))
  const available = async (name) => {
    const ex = executors[name]
    let a = availability(state, name, Date.now())
    if (!a && !ex.check) a = { ok: true, reason: '' }
    a ??= await checkExecutor(name, ex.check, {
      run: (argv, o) => $.process.run(argv, o),
      now: Date.now(),
      fs,
      file,
      sleep,
      timeoutMs: 60000,
    })
    reasons[name] = a.reason
    return a
  }
  const picked = await pickExecutor({ chain: config.routes[role], executors, available })
  if (picked.name === null) {
    const list = picked.skipped.map((s) => `${s.name}: ${s.reason}`).join('; ')
    return { deny: `model-routing: no executor is available for ${role}. ${list}. Nothing ran. Tell the user, or call again after the limits reset.` }
  }
  const first = picked.skipped[0]
  const note = first ? `${first.name} ${first.reason}` : (reasons[picked.name] ?? '')
  const save = () => updateState(fs, file, (s) => ({ ...s, chosen: { ...s.chosen, [role]: { name: picked.name, note } } }), sleep)
  const ex = picked.executor
  if (ex === 'self') return { event: e, save }
  if (ex.agent) {
    const { model: _caller, ...rest } = e
    return { event: { ...rest, subagentType: ex.agent, ...(ex.model ? { model: ex.model } : {}) }, save }
  }
  const id = String(e.tool_use_id ?? Date.now()).replace(/[^A-Za-z0-9_-]/g, '_')
  const briefFile = `${dir}/briefs/${id}.md`
  const { values, body } = splitHeader(e.prompt ?? '')
  const filled = fillRun(ex.run, values, { brief: briefFile, cwd: await $.session.cwd() })
  if (filled.invalid) {
    return { deny: `model-routing: the value of \`${filled.invalid}\` is not allowed. Use letters, digits and . _ / : @ + , ~ - only, not starting with -.` }
  }
  if (filled.missing) {
    return { deny: `model-routing: the ${picked.name} command needs \`${filled.missing}\`. Add \`${filled.missing}: <value>\` as the first line of the prompt and call again.` }
  }
  await $.fs.write(briefFile, body)
  const base = `${dir}/runs/${id}`
  const cmds = runnerCommands(filled.command, base)
  const prompt = [
    `model-routing-executor: ${picked.name}`,
    `Use the Bash tool in the foreground (timeout 600000, never run_in_background). Run the start command once, as one Bash call. If it prints a line \`model-routing-exit: <code>\`, reply with its output unchanged and stop. Otherwise run the wait command; while its whole output is \`${STILL_RUNNING}\`, run the wait command again, at most ${MAX_WAITS} times in all. Reply with the last wait output unchanged; it ends with \`model-routing-exit: <code>\`.`,
    'start:',
    cmds.start,
    'wait:',
    cmds.wait,
  ].join('\n')
  return { event: { ...e, subagentType: 'model-routing:cli-runner', model: 'haiku', prompt }, save }
}

async function cleanBriefs($, dir) {
  const old = Date.now() - WEEK_MS
  for (const sub of ['briefs', 'runs']) {
    let files = []
    try { files = await $.fs.list(`${dir}/${sub}`) } catch {}
    for (const f of files) {
      if (f.kind === 'file' && f.mtimeMs < old) await $.fs.remove(`${dir}/${sub}/${f.name}`)
    }
  }
}

export function register(on) {
  on('agent.offer', async ($, e, next) => {
    if (!sources.has(e.agent)) sources.set(e.agent, new Set())
    sources.get(e.agent).add(e.source)
    return next(e)
  })

  on('agent.spawn', async ($, e0, next) => {
    if (e0.resume || e0.workflow) return next(e0)
    let e = e0
    let input = e
    let config = defaultConfig()
    let save = null
    try {
      config = await readConfig($)
      const target = config.isOn ? redirectTarget(Object.entries(config.redirect), e.subagentType) : null
      if (target) e = input = { ...e, subagentType: target }
      if (config.isOn && Object.keys(config.routes).length) {
        try {
          const r = await routeSpawn($, e, config)
          if (r?.deny) return { deny: r.deny }
          if (r?.event) { e = input = r.event; save = r.save }
        } catch (err) {
          try { $.ui.log(`model-routing: routing skipped: ${err?.message ?? err}`, { to: 'debug' }) } catch {}
        }
      }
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
      }
      const text = `${e.description} ${(e.prompt ?? '').slice(0, 300)}`
      const deny = tagDecision({
        agent: e.subagentType,
        model: e.model,
        text,
        config,
        session: e.parentModel,
        env: (env.CLAUDE_CODE_SUBAGENT_MODEL ?? '').trim(),
        envForce: ['1', 'true', 'yes', 'on'].includes((env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE ?? '').trim().toLowerCase()),
      })
      if (deny) return { deny }
      if (save) { try { await save() } catch {} }
      const model = defaultModelFor({ ...e, source, userPins: pins, env })
      if (model) input = { ...e, model }
    } catch { input = e }
    const result = await next(input)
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
    try {
      const dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA?.replaceAll('\\', '/').replace(/\/+$/, '')
      if (dataDir) await cleanBriefs($, dataDir)
    } catch {}
    try {
      if ((await readConfig($)).discover) {
        const probe = Object.entries(PRESETS).map(([n, p]) => `command -v ${p.bin} >/dev/null 2>&1 && echo ${n}`).join('; ')
        const { stdout } = await $.process.run(['bash', '-c', `${probe}; true`], { timeoutMs: 10000 })
        found = String(stdout ?? '').split('\n').map((s) => s.trim()).filter(isPreset)
        refresh($)
      }
    } catch {}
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
    const keys = Object.keys(config.routes).filter((k) => config.routes[k].some((n) => n !== 'self'))
    const offers = config.discover ? missingPresets(config, found) : []
    let roles = null
    if (keys.length || offers.length) {
      let state = { chosen: {}, failed: {}, checks: {} }
      let stateFile = null
      try {
        const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA?.replaceAll('\\', '/').replace(/\/+$/, '')
        if (dir) {
          stateFile = `${dir}/routing-state.json`
          state = await readState(stateFs($), stateFile)
        }
      } catch {}
      const clip = (s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s)
      const retry = (name, key) => Button({
        key,
        label: `retry ${name}`,
        variant: 'secondary',
        dimColor: true,
        onPress: async () => {
          try {
            if (stateFile) {
              await updateState(stateFs($), stateFile, (s) => {
                const { [name]: _f, ...failed } = s.failed
                const { [name]: _c, ...checks } = s.checks
                return { ...s, failed, checks }
              }, (ms) => $.clock.sleep(ms))
            }
          } catch {}
          refresh($)
        },
      })
      try {
        const now = Date.now()
        const shown = (n) => (n === 'self' ? 'claude' : n)
        const skipOf = (n) => {
          if (n === 'self') return null
          if (!config.executors[n]) return 'not defined'
          const a = availability(state, n, now)
          return a && !a.ok ? a.reason : null
        }
        const unchecked = (n) => n !== 'self' && !availability(state, n, now) && !!resolveExecutor(config.executors[n])?.check
        const width = Math.max(...keys.map((k) => k.slice(k.lastIndexOf(':') + 1).length))
        const rows = keys.map((k) => {
          const chain = config.routes[k]
          const short = k.slice(k.lastIndexOf(':') + 1)
          const label = keys.some((o) => o !== k && o.slice(o.lastIndexOf(':') + 1) === short) ? k : short.padEnd(width)
          const runs = chain.findIndex((n) => !skipOf(n))
          return Box({
            children: [
              dim(`${label}  `),
              ...chain.flatMap((n, i) => {
                const skip = skipOf(n)
                const mark = skip ? ` (${clip(skip)})` : unchecked(n) ? '?' : ''
                const btn = toggle(`pick:${k}:${i}`, `${i + 1} ${shown(n)}${mark}`, i === runs, (cfg) => {
                  const cur = cfg.routes[k]
                  const at = cur?.indexOf(n) ?? -1
                  return at > 0 ? { ...cfg, routes: { ...cfg.routes, [k]: [n, ...cur.slice(0, at), ...cur.slice(at + 1)] } } : null
                })
                const again = skip && skip !== 'not defined' ? [dim(' '), retry(n, `retry:${k}:${i}`)] : []
                return [...(i ? [dim(' ')] : []), btn, ...again]
              }),
            ],
          })
        })
        const add = offers.length
          ? Box({
              children: [
                dim('add  '),
                ...offers.flatMap((n, i) => [
                  ...(i ? [dim(' ')] : []),
                  toggle(`add:${n}`, `+ ${n}`, false, (cfg) => addPreset(cfg, n)),
                ]),
                dim(' '),
                toggle('add:hide', '×', false, (cfg) => ({ ...cfg, discover: false })),
              ],
            })
          : null
        roles = Box({ flexDirection: 'column', children: [...rows, ...(add ? [add] : [])] })
      } catch {
        roles = null
      }
    }
    const theirs = await next(e)
    return Box({
      flexDirection: 'column',
      children: [controls, ...(roles ? [roles] : []), ...(text ? [Text({ children: [text] })] : []), ...(theirs ? [theirs] : [])],
    })
  })
}
