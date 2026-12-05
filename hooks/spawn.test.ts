import { expect, test } from 'claude-code/testing'

const DATA = 'C:/data'
let last: any = null

async function spawn($: any, on: any, input: any, files: Record<string, string>, env: Record<string, string> = {}, list?: (path: string) => any) {
  on('agent.spawn', async (_$: any, e: any) => (last = e, { model: e.model ?? e.parentModel, agentId: 'a1' }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }) as any)
  on('env.get', async (_$: any, e: any) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' && !(e.name in env) ? 'C:/cfg' : env[e.name] }) as any)
  on('fs.list', async (_$: any, e: any) => ({ value: list ? list(e.path.split(String.fromCharCode(92)).join('/')) : [] }) as any)
  on('fs.exists', async (_$: any, e: any) => ({ value: e.path.split(String.fromCharCode(92)).join('/') in files || e.path.split(String.fromCharCode(92)).join('/').endsWith('/agents') }) as any)
  on('fs.read', async (_$: any, e: any) => ({ value: files[e.path.split(String.fromCharCode(92)).join('/')] }) as any)
  on('fs.write', async (_$: any, e: any) => { files[e.path.split(String.fromCharCode(92)).join('/')] = e.text; return { value: { isSet: true } } as any })
  on('fs.stat', async () => ({ value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false, version: 1 } }) as any)
  on('session.cwd', async () => ({ value: 'C:/work' }) as any)
  on('clock.sleep', async () => ({ value: undefined }) as any)
  on('agent.offer', async () => ({ isOffered: true }) as any)
  const { offers, ...rest } = input
  const type = rest.subagentType ?? 'general-purpose'
  const own = type.includes(':') ? 'plugin' : ['general-purpose', 'Explore', 'claude', 'Plan'].includes(type) ? 'built-in' : 'userSettings'
  for (const source of offers ?? [own]) await $.agent.offer({ agent: type, description: '', source, provider: { plugin: 'engine', tier: 'core' } })
  return $.agent.spawn({ tool_use_id: 'tu1', prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5', ...rest })
}

const agentFile = (name: string, model: string) => ['---', `name: ${name}`, `model: ${model}`, '---', 'body'].join(String.fromCharCode(10))

test('a bare spawn under opus runs on sonnet and is logged', async ($, on) => {
  const files: Record<string, string> = {}
  const r = await spawn($, on, {}, files)
  expect(r.model).toBe('sonnet')
  expect(JSON.parse(files[`${DATA}/spawns/tu1.json`]).model).toBe('sonnet')
})

const cfg = (mode: string, extra = ''): Record<string, string> => ({ [`${DATA}/config.json`]: `{"mode":"${mode}"${extra}}` })

test('balanced denies an untagged opus spawn', async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, cfg('balanced'))
  expect(r.deny).toMatch(/needs a stated reason/)
  expect(r.deny).not.toMatch(/\/config/)
})

test('quality (default) checks nothing', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, cfg('quality'))).model).toBe('opus')
})

test('a missing config checks nothing', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, {})).model).toBe('opus')
})

test('a broken config checks nothing', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, { [`${DATA}/config.json`]: '{nope' })).model).toBe('opus')
})

test('isOn false turns the check off', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, cfg('strict', ',"isOn":false'))).model).toBe('opus')
})

test('strict refuses [opus: asked]', async ($, on) => {
  expect((await spawn($, on, { model: 'opus', description: 'x [opus: asked]' }, cfg('strict'))).deny).toMatch(/strict/)
})

test('strict accepts [opus: security]', async ($, on) => {
  expect((await spawn($, on, { model: 'opus', description: 'x [opus: security]' }, cfg('strict'))).model).toBe('opus')
})

test('economy needs [final] on the reviewer', async ($, on) => {
  expect((await spawn($, on, { subagentType: 'model-routing:reviewer' }, cfg('economy'))).deny).toMatch(/\[final\]/)
})

test('economy accepts a [final] reviewer', async ($, on) => {
  expect((await spawn($, on, { subagentType: 'model-routing:reviewer', description: 'x [final]' }, cfg('economy'))).deny).toBeUndefined()
})

test('a resumed reviewer is left alone: no deny, no spawn record', async ($, on) => {
  const files = cfg('strict')
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', model: 'opus', resume: true }, files)
  expect(r.deny).toBeUndefined()
  expect(files[`${DATA}/spawns/tu1.json`]).toBeUndefined()
})

test('a forced subagent model env leaves the spawn alone', async ($, on) => {
  const r = await spawn($, on, {}, {}, { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })
  expect(r.model).toBe('claude-opus-5-5')
})

test('in balanced a bare dispatch is refused before the default', async ($, on) => {
  expect((await spawn($, on, {}, cfg('balanced'))).deny).toMatch(/bare general-purpose dispatch/)
})

test('in balanced a tagged opus passes', async ($, on) => {
  expect((await spawn($, on, { model: 'opus', description: 'x [opus: asked]' }, cfg('balanced'))).model).toBe('opus')
})

test('a user agent with model: inherit is defaulted via the agents dir', async ($, on) => {
  const files = { 'C:/cfg/agents/ui.md': ['---', 'name: ui', 'model: inherit', '---', 'body'].join(String.fromCharCode(10)) }
  const list = (p: string) => (p.endsWith('/agents') ? [{ name: 'ui.md', kind: 'file', size: 1 }] : [])
  const r = await spawn($, on, { subagentType: 'ui' }, files, {}, list)
  expect(r.model).toBe('sonnet')
})

test('a failing agents walk does not break the dispatch', async ($, on) => {
  const r = await spawn($, on, { subagentType: 'ui' }, {}, {}, () => { throw new Error('boom') })
  expect(r.model).toBe('claude-opus-5-5')
})

for (const [name, env] of [['HOME', { HOME: 'C:/home' }], ['USERPROFILE', { USERPROFILE: 'C:\\home' }]] as const) {
  test(`with CLAUDE_CONFIG_DIR unset the agents dir comes from ${name}`, async ($, on) => {
    const files = { 'C:/home/.claude/agents/ui.md': ['---', 'name: ui', 'model: inherit', '---', 'body'].join(String.fromCharCode(10)) }
    const list = (p: string) => (p === 'C:/home/.claude/agents' ? [{ name: 'ui.md', kind: 'file', size: 1 }] : [])
    const r = await spawn($, on, { subagentType: 'ui' }, files, { CLAUDE_CONFIG_DIR: '', ...env }, list)
    expect(r.model).toBe('sonnet')
  })
}

test('workflow spawns and spawns without a tool call leave no spawn record', async ($, on) => {
  const files: Record<string, string> = {}
  await spawn($, on, { tool_use_id: '' }, files)
  for (const id of ['wf1', 'wf2', 'wf3']) {
    const r = await $.agent.spawn({ tool_use_id: id, prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5', workflow: { runId: `wf_${id}`, agentIndex: 1 } } as any)
    expect(r.model).toBe('claude-opus-5-5')
  }
  expect(Object.keys(files).filter((k) => k.includes('/spawns/'))).toEqual([])
})

test('a pinned project agent shadowing an unpinned user agent is not touched', async ($, on) => {
  const files = { 'C:/cfg/agents/shadow.md': agentFile('shadow', 'inherit') }
  const list = (p: string) => (p.endsWith('/agents') ? [{ name: 'shadow.md', kind: 'file', size: 1 }] : [])
  const r = await spawn($, on, { subagentType: 'shadow', offers: ['projectSettings'] }, files, {}, list)
  expect(r.model).toBe('claude-opus-5-5')
})

test('an agent the engine never offered is not touched', async ($, on) => {
  const files = { 'C:/cfg/agents/quiet.md': agentFile('quiet', 'inherit') }
  const list = (p: string) => (p.endsWith('/agents') ? [{ name: 'quiet.md', kind: 'file', size: 1 }] : [])
  const r = await spawn($, on, { subagentType: 'quiet', offers: [] }, files, {}, list)
  expect(r.model).toBe('claude-opus-5-5')
})

test('a user agent named like a built-in with a pin is not touched', async ($, on) => {
  const files = { 'C:/cfg/agents/gp.md': agentFile('Plan', 'opus') }
  const list = (p: string) => (p.endsWith('/agents') ? [{ name: 'gp.md', kind: 'file', size: 1 }] : [])
  const r = await spawn($, on, { subagentType: 'Plan', offers: ['userSettings'] }, files, {}, list)
  expect(r.model).toBe('claude-opus-5-5')
})

test('redirect rewrites the subagent type, matching by bare name', async ($, on) => {
  await spawn($, on, { subagentType: 'model-routing:implementer' }, { [`${DATA}/config.json`]: '{"redirect":{"implementer":"other-impl"}}' })
  expect(last.subagentType).toBe('other-impl')
})

test('a redirect to the user implementer is checked by bare name', async ($, on) => {
  const files = { [`${DATA}/config.json`]: '{"mode":"balanced","redirect":{"model-routing:implementer":"implementer"}}' }
  expect((await spawn($, on, { subagentType: 'model-routing:implementer', model: 'opus', description: 'x' }, files)).deny).toMatch(/needs a stated reason/)
})

test('bareDispatch deny refuses a model-less general-purpose dispatch before the default', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"bareDispatch":"deny"}' })).deny).toMatch(/bare general-purpose dispatch/)
})

test('bareDispatch deny with the agent exempt lets the default apply', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"bareDispatch":"deny","exempt":["general-purpose"]}' })).model).toBe('sonnet')
})

test('economy refuses a bare general-purpose dispatch under opus with the 0.20.1 text', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy"}' })).deny).toMatch(/a bare general-purpose dispatch runs on .*In routing mode 'economy' opus needs an \[opus: retry\|security\|money\|migration\|concurrency\] tag/)
})

test('economy with bareDispatch off lets the default apply', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy","bareDispatch":"off"}' })).model).toBe('sonnet')
})

test('economy with isOn false lets the default apply', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy","isOn":false}' })).model).toBe('sonnet')
})

test('quality with bareDispatch deny refuses a bare dispatch', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"quality","bareDispatch":"deny"}' })).deny).toMatch(/bare general-purpose dispatch/)
})

test('a workflow spawn is never denied, redirected or defaulted', async ($, on) => {
  const files = cfg('economy', ',"bareDispatch":"deny","redirect":{"general-purpose":"other"}')
  const r = await spawn($, on, { workflow: true }, files)
  expect(r.deny).toBeUndefined()
  expect(last.subagentType).toBe('general-purpose')
  expect(last.model).toBeUndefined()
  expect(files[`${DATA}/spawns/tu1.json`]).toBeUndefined()
})

test('balanced denies an untagged general-purpose opus spawn with no prior offer', async ($, on) => {
  expect((await spawn($, on, { model: 'opus', offers: [] }, cfg('balanced'))).deny).toMatch(/needs a stated reason/)
})

test('balanced allows an untagged Plan opus spawn', async ($, on) => {
  expect((await spawn($, on, { subagentType: 'Plan', model: 'opus' }, cfg('balanced'))).model).toBe('opus')
})

test('the spawn record carries the redirected agent type', async ($, on) => {
  const files = { [`${DATA}/config.json`]: '{"redirect":{"implementer":"other-impl"}}' }
  await spawn($, on, { subagentType: 'model-routing:implementer' }, files)
  expect(JSON.parse(files[`${DATA}/spawns/tu1.json`]).agent).toBe('other-impl')
})

test('bareDispatch warn lets the default apply', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"bareDispatch":"warn"}' })).model).toBe('sonnet')
})

test('fallback agents are named in an opus refusal', async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, { [`${DATA}/config.json`]: '{"mode":"balanced","fallback":["a:alt"]}' })
  expect(r.deny).toMatch(/hand it to: a:alt/i)
})

const routed = (extra: string): Record<string, string> => ({ [`${DATA}/config.json`]: `{${extra}}` })
const codex = '"codex":{"run":"codex review --base {base} --cwd {cwd} --prompt-file {brief}","check":"limits"}'
const checkRun = (code: number, out: string) => (on: any) => on('process.run', async () => ({ value: { exitCode: code, stdout: out, stderr: '' } }) as any)

test('executors without routes leave the spawn alone', async ($, on) => {
  await spawn($, on, { subagentType: 'model-routing:reviewer' }, routed('"executors":{"opus":{"agent":"model-routing:scout"}}'))
  expect(last.subagentType).toBe('model-routing:reviewer')
})

test('an agent executor swaps type and model and is not routed again', async ($, on) => {
  const files = routed('"executors":{"opus":{"agent":"model-routing:reviewer","model":"opus"}},"routes":{"reviewer":["opus"]}')
  await spawn($, on, { subagentType: 'model-routing:reviewer' }, files)
  expect(last.subagentType).toBe('model-routing:reviewer')
  expect(last.model).toBe('opus')
})

test('an agent executor target is not routed a second time', async ($, on) => {
  const files = routed('"executors":{"s":{"agent":"model-routing:scout"}},"routes":{"reviewer":["s"],"scout":["s2"]}')
  await spawn($, on, { subagentType: 'model-routing:reviewer' }, files)
  expect(last.subagentType).toBe('model-routing:scout')
})

test('a failing check falls to self and the state says why', async ($, on) => {
  checkRun(1, '5h 95%\nmore')(on)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex","self"]}`)
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer' }, files)
  expect(r.deny).toBeUndefined()
  expect(last.subagentType).toBe('model-routing:reviewer')
  expect(JSON.parse(files[`${DATA}/routing-state.json`]).chosen.reviewer).toEqual({ name: 'self', note: 'codex 5h 95%' })
})

test('a CLI executor becomes a haiku cli-runner with the brief file', async ($, on) => {
  checkRun(0, '5h 10%')(on)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nreview it' }, files)
  expect(last.subagentType).toBe('model-routing:cli-runner')
  expect(last.model).toBe('haiku')
  expect(last.prompt.startsWith('model-routing-executor: codex\n')).toBe(true)
  expect(last.prompt).toContain(`\nstart:\nrm -f '${DATA}/runs/tu1.code'; nohup bash '${DATA}/runs/tu1.sh' > /dev/null 2>&1 &\nwait:\n`)
  const script = files[`${DATA}/runs/tu1.sh`]
  expect(script).toContain('--base main --cwd')
  expect(script).toContain("--cwd 'C:/work'")
  expect(script.startsWith('(\n')).toBe(true)
  expect(files[`${DATA}/briefs/tu1.md`]).toBe('review it')
  expect(JSON.parse(files[`${DATA}/routing-state.json`]).chosen.reviewer).toEqual({ name: 'codex', note: '5h 10%' })
})

test('the haiku cli-runner passes every mode', async ($, on) => {
  checkRun(0, '')(on)
  const files = routed(`"mode":"strict","executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nx' }, files)
  expect(r.deny).toBeUndefined()
  expect(last.subagentType).toBe('model-routing:cli-runner')
})

test('a missing placeholder refuses and names the key', async ($, on) => {
  checkRun(0, '')(on)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'review it' }, files)
  expect(r.deny).toBe('model-routing: the codex command needs `base`. Add `base: <value>` as the first line of the prompt and call again.')
})

test('no available executor refuses with every reason', async ($, on) => {
  checkRun(1, '5h 95%')(on)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nx' }, files)
  expect(r.deny).toContain('codex: 5h 95%')
  expect(r.deny).toMatch(/Nothing ran\. Tell the user, or call again after the limits reset\.$/)
})

test('isOn false turns routing off', async ($, on) => {
  const files = routed(`"isOn":false,"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  await spawn($, on, { subagentType: 'model-routing:reviewer' }, files)
  expect(last.subagentType).toBe('model-routing:reviewer')
})

const stateOf = (s: object) => ({ checks: {}, failed: {}, chosen: {}, ...s })

test('a refused call leaves the chosen executor unchanged', async ($, on) => {
  checkRun(0, '')(on)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  files[`${DATA}/routing-state.json`] = JSON.stringify(stateOf({ chosen: { reviewer: { name: 'self', note: '' } } }))
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'no header' }, files)
  expect(r.deny).toMatch(/needs `base`/)
  expect(JSON.parse(files[`${DATA}/routing-state.json`]).chosen.reviewer).toEqual({ name: 'self', note: '' })
})

test('an agent executor without model drops the caller model and passes strict', async ($, on) => {
  const files = routed('"mode":"strict","executors":{"rev":{"agent":"model-routing:reviewer"}},"routes":{"task-reviewer":["rev"]}')
  const r = await spawn($, on, { subagentType: 'model-routing:task-reviewer', model: 'sonnet', description: 'x [final]' }, files)
  expect(r.deny).toBeUndefined()
  expect(last.subagentType).toBe('model-routing:reviewer')
  expect(last.model).toBeUndefined()
})

test('a fresh cached passing check makes no process call', async ($, on) => {
  let calls = 0
  on('process.run', async () => (calls++, { value: { exitCode: 1, stdout: 'no', stderr: '' } }) as any)
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  files[`${DATA}/routing-state.json`] = JSON.stringify(stateOf({ checks: { codex: { ok: true, reason: 'cached', at: Date.now() - 60000 } } }))
  await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nx' }, files)
  expect(calls).toBe(0)
  expect(last.subagentType).toBe('model-routing:cli-runner')
})

test('a failed mark skips the executor with its reason', async ($, on) => {
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  files[`${DATA}/routing-state.json`] = JSON.stringify(stateOf({ failed: { codex: Date.now() + 600000 } }))
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nx' }, files)
  expect(r.deny).toContain('codex: failed a run, skipped until')
})

test('session.start removes briefs older than 7 days and keeps fresh ones', async ($, on) => {
  const removed: string[] = []
  const day = 86400000
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }) as any)
  on('fs.list', async (_$: any, e: any) => ({ value: e.path.endsWith('briefs') ? [{ name: 'old.md', kind: 'file', size: 1, mtimeMs: Date.now() - 8 * day }, { name: 'new.md', kind: 'file', size: 1, mtimeMs: Date.now() - day }] : [] }) as any)
  on('fs.remove', async (_$: any, e: any) => { removed.push(e.path.split(String.fromCharCode(92)).join('/')); return { value: undefined } as any })
  await $.session.start({ cwd: 'C:/w', surface: null, isInteractive: false })
  expect(removed).toEqual([`${DATA}/briefs/old.md`])
})

test('a matched CLI route whose brief write fails refuses instead of forwarding the original agent', async ($, on) => {
  checkRun(0, '')(on)
  last = null
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  Object.defineProperty(files, `${DATA}/briefs/tu1.md`, { set() { throw new Error('disk full') }, enumerable: true, configurable: true })
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: main\nx' }, files)
  expect(r.deny).toMatch(/^model-routing: routing reviewer failed (.+). Nothing ran. Tell the user, or call again.$/)
  expect(last).toBeNull()
})

test('a header value outside the safe charset refuses and names the key', async ($, on) => {
  checkRun(0, '')(on)
  last = null
  const files = routed(`"executors":{${codex}},"routes":{"reviewer":["codex"]}`)
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', prompt: 'base: $(echo PWNED>&2)\nx' }, files)
  expect(r.deny).toBe('model-routing: the value of `base` is not allowed. Use letters, digits and . _ / : @ + , ~ - only, not starting with -.')
  expect(last).toBeNull()
})
