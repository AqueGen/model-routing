import { expect, test } from 'claude-code/testing'

const PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10 }
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

test('the band stays empty until a subagent answers, then names models and both prices', async ($, on) => {
  let usage: any = null
  on('turn.step', async function* (_$, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  on('session.end', async (_$, e) => ({ sessionId: e.sessionId }))
  let shownModel = 'claude-opus-5-5'
  on('session.model', async () => ({ value: shownModel }) as any)
  const step = async (input: any, u: any) => {
    usage = u
    const s = $.turn.step({ turnId: 't', index: 0, messageCount: 1, ...input })
    for await (const _ of s) { /* drain */ }
    return s.result
  }

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'model-routing', surface, component: 'AbovePrompt', props: PROPS })
    expect(await ui.find({ type: 'Text', text: /model-routing/ })).toBeUndefined()
    await ui.unmount()
  }

  await step({ model: 'claude-opus-5-5' }, { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' })
  await step({ model: 'claude-haiku-5-5', agentId: 'a1' }, { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-haiku-5-5' })
  await step({ model: 'claude-sonnet-5-5', agentId: 'a2' }, { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-sonnet-5-5' })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ plugin: 'model-routing', surface, component: 'AbovePrompt', props: PROPS })
    const row = await ui.find({ type: 'Text', text: /model-routing/ })
    expect(row?.text).toBe('model-routing: 1 haiku, 1 sonnet - API $0.06 vs $0.24 at parent')
    await ui.unmount()
  }

  await $.session.end({ reason: 'clear', sessionId: 's', resume: undefined } as any)
  await step({ model: 'claude-sonnet-5-5', agentId: 'a3' }, { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-sonnet-5-5' })
  const after = await $.ui.mount({ plugin: 'model-routing', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect((await after.find({ type: 'Text', text: /model-routing/ }))?.text).toBe('model-routing: 1 sonnet - API $0.06 vs $0.12 at parent')
  await after.unmount()
  await $.session.end({ reason: 'other', sessionId: 's', resume: undefined } as any)

  shownModel = 'Opus 5.5'
  await step({ model: 'claude-sonnet-5-5', agentId: 'a4' }, { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-sonnet-5-5' })
  const unnamed = await $.ui.mount({ plugin: 'model-routing', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect((await unnamed.find({ type: 'Text', text: /model-routing/ }))?.text).toBe('model-routing: 1 sonnet - API $0.06')
  await unnamed.unmount()
  await $.session.end({ reason: 'clear', sessionId: 's', resume: undefined } as any)
  const ui = await $.ui.mount({ plugin: 'model-routing', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  expect(await ui.find({ type: 'Text', text: /model-routing/ })).toBeUndefined()
  await ui.unmount()
})

const USAGE = { input_tokens: 20000, output_tokens: 2000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' }

async function bandRow($: any, on: any) {
  on('turn.step', async function* (_$: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: USAGE }
  })
  on('session.end', async (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on('session.model', async () => ({ value: 'claude-sonnet-5-5' }) as any)
  await $.session.end({ reason: 'clear', sessionId: 's', resume: undefined })
  const s = $.turn.step({ turnId: 't', index: 0, messageCount: 1, model: 'claude-sonnet-5-5', agentId: 'a1' })
  for await (const _ of s) { /* drain */ }
  const ui = await $.ui.mount({ plugin: 'model-routing', surface: 'terminal', component: 'AbovePrompt', props: PROPS })
  const text = (await ui.find({ type: 'Text', text: /model-routing/ }))?.text
  await ui.unmount()
  return text
}

test('a subagent above the session model is named in the band', async ($, on) => {
  const text = await bandRow($, on)
  expect(text).toMatch(/above session: 1 opus \(\+\$[\d.<]+\)$/)
})

const slashed = (p: string) => p.split(String.fromCharCode(92)).join('/')
const CONFIG_FILE = 'C:/data/config.json'

function dataFs($: any, on: any, files: Record<string, string>, interfere?: () => void) {
  const ver: Record<string, number> = {}
  let pending = interfere
  const ctl = { partial: false, rejectWrite: false, rejectWith: '{"autoS' }
  on('clock.sleep', async () => ({ value: undefined }) as any)
  on('ui.log', async () => ({ value: undefined }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: 'C:/data' } }) as any)
  on('fs.exists', async (_$: any, e: any) => ({ value: slashed(e.path) in files }) as any)
  on('fs.stat', async (_$: any, e: any) => ({ value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false, version: ver[slashed(e.path)] ?? 1 } }) as any)
  on('fs.read', async (_$: any, e: any) => {
    if (ctl.partial) { ctl.partial = false; return { value: '{"autoS' } as any }
    return { value: files[slashed(e.path)] } as any
  })
  on('fs.write', async (_$: any, e: any) => {
    const p = slashed(e.path)
    if (ctl.rejectWrite && e.ifVersion !== undefined) {
      ctl.rejectWrite = false
      files[p] = ctl.rejectWith
      ver[p] = (ver[p] ?? 1) + 1
      throw new Error('rejected')
    }
    if (pending && e.ifVersion !== undefined) {
      const run = pending
      pending = undefined
      run()
      ver[p] = (ver[p] ?? 1) + 1
    }
    if (e.ifVersion !== undefined) {
      const cur = p in files ? (ver[p] ?? 1) : 0
      if (cur !== e.ifVersion) return { value: { isSet: false, version: cur } } as any
    }
    files[p] = e.text
    ver[p] = (ver[p] ?? 1) + 1
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: ver[p] } } as any
  })
  on('session.measure', async (_$: any, e: any) => ({ changed: e.changed }))
  return ctl
}
const mount = ($: any, surface = 'terminal') => $.ui.mount({ plugin: 'model-routing', surface, component: 'AbovePrompt', props: PROPS })
const limits = (...rows: [string, number][]) => ({ rateLimits: rows.map(([kind, percentUsed]) => ({ kind, percentUsed })), changed: ['rateLimits'], context: {} }) as any

test('the power, four mode and auto buttons render on every surface', async ($, on) => {
  dataFs($, on, {})
  for (const surface of SURFACES) {
    const ui = await mount($, surface)
    for (const label of ['on', 'economy', 'balanced', 'strict', 'quality', 'auto']) {
      expect(await ui.find({ type: 'Button', text: label })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('pressing strict writes config.json in plugin data and re-renders', async ($, on) => {
  const files: Record<string, string> = {}
  dataFs($, on, files)
  const ui = await mount($)
  expect(files[CONFIG_FILE]).toBeUndefined()
  await ui.press({ key: 'strict' })
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ isOn: true, mode: 'strict', manualMode: 'strict', autoSwitch: false, showStats: true, bareDispatch: 'warn' })
  await ui.press({ key: 'power' })
  expect(JSON.parse(files[CONFIG_FILE]).isOn).toBe(false)
  expect(await ui.find({ type: 'Button', text: 'off' })).toBeDefined()
  await ui.unmount()
})

for (const bad of ['{not json', '[1,2]', '"x"']) {
  test(`config.json ${bad} renders the defaults and a press leaves the file alone`, async ($, on) => {
    const files: Record<string, string> = { [CONFIG_FILE]: bad }
    dataFs($, on, files)
    const ui = await mount($)
    expect(await ui.find({ type: 'Button', text: 'on' })).toBeDefined()
    await ui.press({ key: 'balanced' })
    expect(files[CONFIG_FILE]).toBe(bad)
    await ui.unmount()
  })
}

test('a press keeps keys the mod does not own', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"mine":1}' }
  dataFs($, on, files)
  const ui = await mount($)
  await ui.press({ key: 'balanced' })
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ mine: 1, mode: 'balanced' })
  await ui.unmount()
})

test('a press that reads a partial file retries and lands', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"autoSwitch":true,"mode":"quality","manualMode":"quality"}' }
  const ctl = dataFs($, on, files)
  const ui = await mount($)
  ctl.partial = true
  await ui.press({ key: 'strict' })
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ mode: 'strict', manualMode: 'strict' })
  await ui.unmount()
})

test('a rejected write that left a partial file is rewritten at the new version', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"autoSwitch":true,"mode":"quality","manualMode":"quality"}' }
  const ctl = dataFs($, on, files)
  const ui = await mount($)
  ctl.rejectWrite = true
  await ui.press({ key: 'strict' })
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ mode: 'strict', manualMode: 'strict' })
  await ui.unmount()
})

test('a rejected write followed by another session valid write keeps that change and adds the press', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"autoSwitch":true,"mode":"quality","manualMode":"quality"}' }
  const ctl = dataFs($, on, files)
  const ui = await mount($)
  ctl.rejectWrite = true
  ctl.rejectWith = '{"autoSwitch":true,"mode":"quality","manualMode":"quality","mine":2}'
  await ui.press({ key: 'strict' })
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ mine: 2, mode: 'strict', manualMode: 'strict' })
  await ui.unmount()
})

test('an auto save that loses the race to a strict press keeps the pressed floor', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"autoSwitch":true,"mode":"quality","manualMode":"quality"}' }
  dataFs($, on, files, () => { files[CONFIG_FILE] = '{"autoSwitch":true,"mode":"strict","manualMode":"strict"}' })
  await $.session.measure(limits(['seven_day', 85]))
  expect(JSON.parse(files[CONFIG_FILE])).toMatchObject({ mode: 'strict', manualMode: 'strict' })
})

test('auto raises the mode from the week limit and never below manual', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"autoSwitch":true,"mode":"balanced","manualMode":"balanced"}' }
  dataFs($, on, files)
  await $.session.measure(limits(['five_hour', 12.4], ['seven_day', 85]))
  expect(JSON.parse(files[CONFIG_FILE]).mode).toBe('economy')
  await $.session.measure(limits(['seven_day', 92]))
  expect(JSON.parse(files[CONFIG_FILE]).mode).toBe('strict')
  await $.session.measure(limits(['seven_day', 10]))
  expect(JSON.parse(files[CONFIG_FILE]).mode).toBe('balanced')
  const ui = await mount($)
  expect((await ui.find({ type: 'Text', text: /week/ }))?.text).toBe('5h 12% - week 10%')
  await ui.unmount()
})

test('showStats false hides the limits, aboveSession off hides the above-session text', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"showStats":false,"aboveSession":"off"}' }
  dataFs($, on, files)
  on('turn.step', async function* (_$: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: { ...USAGE, model: 'claude-opus-5-5' } }
  })
  on('session.end', async (_$: any, e: any) => ({ sessionId: e.sessionId }))
  on('session.model', async () => ({ value: 'claude-sonnet-5-5' }) as any)
  await $.session.end({ reason: 'clear', sessionId: 's', resume: undefined } as any)
  await $.session.measure(limits(['five_hour', 12], ['seven_day', 41]))
  const s = $.turn.step({ turnId: 't', index: 0, messageCount: 1, model: 'claude-opus-5-5', agentId: 'a1' })
  for await (const _ of s) { /* drain */ }
  const ui = await mount($)
  const text = (await ui.find({ type: 'Text', text: /model-routing:/ }))?.text
  expect(text).toMatch(/^model-routing: 1 opus - API/)
  expect(text).not.toMatch(/above session|week|5h/)
  await ui.unmount()
})

const ROUTES = '{"executors":{"codex":{"run":"x"},"grok":{"run":"y"}},"routes":{"reviewer":["self","codex"],"advisor":["grok"]},"mine":1}'
const STATE_FILE = 'C:/data/routing-state.json'
const isLit = (b: any) => ((b as any).props?.dimColor ?? (b as any).dimColor) === false

test('no routes leaves the band without a roles row', async ($, on) => {
  dataFs($, on, {})
  const ui = await mount($)
  expect(await ui.find({ type: 'Button', text: /claude$/ })).toBeUndefined()
  await ui.unmount()
})

test('a route that holds only self shows no row; a route with an executor shows only that role', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"routes":{"reviewer":["self"]}}' }
  dataFs($, on, files)
  let ui = await mount($)
  expect(await ui.find({ type: 'Button', text: /claude$/ })).toBeUndefined()
  await ui.unmount()
  files[CONFIG_FILE] = '{"executors":{"codex":{"run":"x"}},"routes":{"reviewer":["self"],"advisor":["self","codex"]}}'
  ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^advisor/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^reviewer/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'pick:advisor:0', text: '1 claude' })).toBeDefined()
  await ui.unmount()
})

test('each role shows one button per executor and lights the one that runs', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: ROUTES }
  dataFs($, on, files)
  const ui = await mount($)
  const claude = await ui.find({ type: 'Button', key: 'pick:reviewer:0' })
  const codex = await ui.find({ type: 'Button', key: 'pick:reviewer:1' })
  expect(claude?.text).toBe('1 claude')
  expect(codex?.text).toBe('2 codex')
  expect(isLit(claude)).toBe(true)
  expect(isLit(codex)).toBe(false)
  expect(isLit(await ui.find({ type: 'Button', key: 'pick:advisor:0' }))).toBe(true)
  await ui.unmount()
})

test('picking an executor moves it to the front and keeps the other keys', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: ROUTES, [STATE_FILE]: '{"chosen":{}}' }
  dataFs($, on, files)
  let ui = await mount($)
  await ui.press({ key: 'pick:reviewer:1' })
  const saved = JSON.parse(files[CONFIG_FILE])
  expect(saved.routes).toEqual({ reviewer: ['codex', 'self'], advisor: ['grok'] })
  expect(saved.mine).toBe(1)
  expect(files[STATE_FILE]).toBe('{"chosen":{}}')
  await ui.unmount()
  ui = await mount($)
  expect(isLit(await ui.find({ type: 'Button', key: 'pick:reviewer:0' }))).toBe(true)
  await ui.press({ key: 'pick:reviewer:1' })
  expect(JSON.parse(files[CONFIG_FILE]).routes.reviewer).toEqual(['self', 'codex'])
  await ui.unmount()
})

test('a pick applies to the chain the file holds now and ignores a name it no longer has', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: ROUTES }
  dataFs($, on, files)
  const ui = await mount($)
  files[CONFIG_FILE] = '{"routes":{"reviewer":["a","codex","c"]},"mine":2}'
  await ui.press({ key: 'pick:reviewer:1' })
  expect(JSON.parse(files[CONFIG_FILE]).routes).toEqual({ reviewer: ['codex', 'a', 'c'] })
  files[CONFIG_FILE] = '{"routes":{"reviewer":["a"]}}'
  await ui.press({ key: 'pick:reviewer:2' })
  expect(JSON.parse(files[CONFIG_FILE]).routes).toEqual({ reviewer: ['a'] })
  await ui.unmount()
})

test('two keys with the same short role name keep their full keys', async ($, on) => {
  dataFs($, on, { [CONFIG_FILE]: '{"executors":{"x":{"run":"x"},"y":{"run":"y"}},"routes":{"a:advisor":["x"],"b:advisor":["y"]}}' })
  const ui = await mount($)
  expect(await ui.find({ type: 'Text', text: /^a:advisor/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^b:advisor/ })).toBeDefined()
  await ui.unmount()
})

const startWith = async ($: any, on: any, stdout: string) => {
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }) as any)
  on('fs.list', async () => ({ value: [] }) as any)
  on('process.run', async () => ({ value: { exitCode: 0, stdout, stderr: '' } }) as any)
  on('clock.after', async () => ({ value: undefined }) as any)
  await $.session.start({ cwd: 'C:/w', surface: null, isInteractive: false })
}

test('found tools are offered; a press adds the preset after self, the cross hides the offers', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"mine":1}' }
  dataFs($, on, files)
  await startWith($, on, 'codex\ngrok\n')
  let ui = await mount($)
  expect(await ui.find({ type: 'Button', text: '+ codex' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '+ grok' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '+ gemini' })).toBeUndefined()
  await ui.press({ key: 'add:codex' })
  const saved = JSON.parse(files[CONFIG_FILE])
  expect(saved.executors).toEqual({ codex: { preset: 'codex' } })
  expect(saved.routes).toEqual({ 'model-routing:reviewer': ['self', 'codex'], 'model-routing:advisor': ['self', 'codex'] })
  expect(saved.mine).toBe(1)
  await ui.unmount()
  ui = await mount($)
  expect(await ui.find({ type: 'Button', text: '+ codex' })).toBeUndefined()
  expect(isLit(await ui.find({ type: 'Button', key: 'pick:model-routing:reviewer:0' }))).toBe(true)
  await ui.press({ key: 'add:hide' })
  expect(JSON.parse(files[CONFIG_FILE]).discover).toBe(false)
  await ui.unmount()
  ui = await mount($)
  expect(await ui.find({ type: 'Button', text: '+ grok' })).toBeUndefined()
  await ui.unmount()
})

test('a tool that an executor already runs is not offered', async ($, on) => {
  dataFs($, on, { [CONFIG_FILE]: '{"executors":{"codex-review":{"run":"node C:/p/openai-codex/plugins/codex/scripts/codex-companion.mjs review"},"advice":{"run":"codex exec - < {brief}"}}}' })
  await startWith($, on, 'codex\ngemini\n')
  const ui = await mount($)
  expect(await ui.find({ type: 'Button', text: '+ codex' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', text: '+ gemini' })).toBeDefined()
  await ui.unmount()
})

test('a skipped executor shows its reason and a retry; the next available one is lit', async ($, on) => {
  const until = Date.now() + 20 * 60000
  const files: Record<string, string> = {
    [CONFIG_FILE]: '{"executors":{"codex":{"run":"x"},"grok":{"run":"y"}},"routes":{"advisor":["codex","grok","self"]}}',
    [STATE_FILE]: JSON.stringify({ failed: { codex: until, grok: until }, checks: { codex: { ok: true, reason: '', at: 0 } } }),
  }
  dataFs($, on, files)
  const ui = await mount($)
  const codex = await ui.find({ type: 'Button', key: 'pick:advisor:0' })
  expect(codex?.text).toMatch(/^1 codex \(failed a run, skipped until \d\d:\d\d\)$/)
  expect(isLit(codex)).toBe(false)
  expect(isLit(await ui.find({ type: 'Button', key: 'pick:advisor:2' }))).toBe(true)
  await ui.press({ key: 'retry:advisor:0' })
  const state = JSON.parse(files[STATE_FILE])
  expect(Object.keys(state.failed)).toEqual(['grok'])
  expect(state.checks).toEqual({})
  await ui.unmount()
})

test('a stale + press does not replace an executor added since the render', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{}' }
  dataFs($, on, files)
  await startWith($, on, 'codex\n')
  const ui = await mount($)
  files[CONFIG_FILE] = '{"executors":{"codex":{"run":"mine"}}}'
  await ui.press({ key: 'add:codex' })
  expect(JSON.parse(files[CONFIG_FILE]).executors).toEqual({ codex: { run: 'mine' } })
  await ui.unmount()
})

test('an executor whose check has not run yet has no mark', async ($, on) => {
  dataFs($, on, { [CONFIG_FILE]: '{"executors":{"codex":{"run":"x","check":"c"}},"routes":{"reviewer":["codex","self"]}}' })
  const ui = await mount($)
  expect((await ui.find({ type: 'Button', key: 'pick:reviewer:0' }))?.text).toBe('1 codex')
  await ui.unmount()
})

test('a pick moves one entry of a repeated name and a press on place 1 changes nothing', async ($, on) => {
  const files: Record<string, string> = { [CONFIG_FILE]: '{"executors":{"a":{"run":"x"}},"routes":{"reviewer":["self","a","a"]}}' }
  dataFs($, on, files)
  const ui = await mount($)
  await ui.press({ key: 'pick:reviewer:1' })
  expect(JSON.parse(files[CONFIG_FILE]).routes.reviewer).toEqual(['a', 'self', 'a'])
  await ui.press({ key: 'pick:reviewer:0' })
  expect(JSON.parse(files[CONFIG_FILE]).routes.reviewer).toEqual(['a', 'self', 'a'])
  await ui.unmount()
})

test('offers follow the program a command starts, not any word in it', async ($, on) => {
  dataFs($, on, { [CONFIG_FILE]: '{"executors":{"say":{"run":"echo codex gemini"},"g":{"run":"\\"C:/bin/gemini.cmd\\" -p x"}}}' })
  await startWith($, on, 'codex\ngemini\n')
  const ui = await mount($)
  expect(await ui.find({ type: 'Button', text: '+ codex' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: '+ gemini' })).toBeUndefined()
  await ui.unmount()
})
