import { expect, test } from 'claude-code/testing'

const DATA = 'C:/data'

async function spawn($: any, on: any, input: any, files: Record<string, string>, env: Record<string, string> = {}, list?: (path: string) => any) {
  on('agent.spawn', async (_$: any, e: any) => ({ model: e.model ?? e.parentModel, agentId: 'a1' }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }) as any)
  on('env.get', async (_$: any, e: any) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' && !(e.name in env) ? 'C:/cfg' : env[e.name] }) as any)
  on('fs.list', async (_$: any, e: any) => ({ value: list ? list(e.path.split(String.fromCharCode(92)).join('/')) : [] }) as any)
  on('fs.exists', async (_$: any, e: any) => ({ value: e.path.split(String.fromCharCode(92)).join('/') in files || e.path.split(String.fromCharCode(92)).join('/').endsWith('/agents') }) as any)
  on('fs.read', async (_$: any, e: any) => ({ value: files[e.path.split(String.fromCharCode(92)).join('/')] }) as any)
  on('fs.write', async (_$: any, e: any) => { files[e.path.split(String.fromCharCode(92)).join('/')] = e.text; return { value: undefined } as any })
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

test('requireOpusReason denies an untagged opus spawn', { options: { requireOpusReason: true } }, async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, {})
  expect(r.deny).toMatch(/needs a stated reason/)
})

test('a resumed reviewer is left alone: no deny, no spawn record', { options: { requireOpusReason: true } }, async ($, on) => {
  const files: Record<string, string> = {}
  const r = await spawn($, on, { subagentType: 'model-routing:reviewer', model: 'opus', resume: true }, files)
  expect(r.deny).toBeUndefined()
  expect(files[`${DATA}/spawns/tu1.json`]).toBeUndefined()
})

test('with the switch off the opus spawn passes', async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, {})
  expect(r.model).toBe('opus')
})

test('a forced subagent model env leaves the spawn alone', async ($, on) => {
  const r = await spawn($, on, {}, {}, { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })
  expect(r.model).toBe('claude-opus-5-5')
})

test('with the switch on the default still applies and a tagged opus passes', { options: { requireOpusReason: true } }, async ($, on) => {
  expect((await spawn($, on, {}, {})).model).toBe('sonnet')
})

test('with the switch on a tagged opus passes', { options: { requireOpusReason: true } }, async ($, on) => {
  expect((await spawn($, on, { model: 'opus', description: 'x [opus: asked]' }, {})).model).toBe('opus')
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
