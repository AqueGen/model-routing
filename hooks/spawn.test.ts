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

const cfg = (mode: string, extra = ''): Record<string, string> => ({ [`${DATA}/config.json`]: `{"mode":"${mode}"${extra}}` })

test('balanced denies an untagged opus spawn', async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, cfg('balanced'))
  expect(r.deny).toMatch(/needs a stated reason/)
  expect(r.deny).not.toMatch(/\/config/)
})

test('quality checks nothing and leaves a bare dispatch alone', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, cfg('quality'))).model).toBe('opus')
  await $.agent.spawn({ tool_use_id: 'tu2', prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5' } as any)
  expect(last.model).toBeUndefined()
})

test('a missing config means balanced', async ($, on) => {
  expect((await spawn($, on, { model: 'opus' }, {})).deny).toMatch(/routing mode 'balanced' needs a stated reason/)
})

for (const text of ['{nope', '[]', 'null']) {
  test(`a broken config (${text}) checks and changes nothing`, async ($, on) => {
    expect((await spawn($, on, { model: 'opus' }, { [`${DATA}/config.json`]: text })).model).toBe('opus')
    await $.agent.spawn({ tool_use_id: 'tu2', prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5' } as any)
    expect(last.model).toBeUndefined()
  })
}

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

test('in balanced a bare dispatch runs on sonnet, not refused', async ($, on) => {
  expect((await spawn($, on, {}, cfg('balanced'))).model).toBe('sonnet')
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

test('economy with bareDispatch deny refuses a bare dispatch and names the tag', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy","bareDispatch":"deny"}' })).deny).toMatch(/a bare general-purpose dispatch runs on .*In routing mode 'economy' opus needs an \[opus: asked\|retry\|security\|money\|migration\|concurrency\] tag/)
})

test('economy with bareDispatch off lets the default apply', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy","bareDispatch":"off"}' })).model).toBe('sonnet')
})

test('isOn false leaves a bare dispatch alone', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"economy","isOn":false}' })).model).toBe('claude-opus-5-5')
})

test('quality with bareDispatch deny refuses a bare dispatch', async ($, on) => {
  expect((await spawn($, on, {}, { [`${DATA}/config.json`]: '{"mode":"quality","bareDispatch":"deny"}' })).deny).toMatch(/bare general-purpose dispatch/)
})

const WF = { subagentType: 'workflow-subagent', offers: [], workflow: { runId: 'wf_1', agentIndex: 1 } }

for (const mode of ['quality', 'balanced']) {
  test(`${mode} leaves workflow agents alone`, async ($, on) => {
    const files = cfg(mode, ',"bareDispatch":"deny","redirect":{"general-purpose":"other"}')
    const r = await spawn($, on, { workflow: WF.workflow }, files)
    expect(r.deny).toBeUndefined()
    expect(last.subagentType).toBe('general-purpose')
    expect(last.model).toBeUndefined()
    expect(files[`${DATA}/spawns/tu1.json`]).toBeUndefined()
  })
}

test('economy gives an untyped workflow agent sonnet and nothing else', async ($, on) => {
  const files = cfg('economy', ',"bareDispatch":"deny","redirect":{"workflow-subagent":"other"}')
  const r = await spawn($, on, WF, files)
  expect(r.deny).toBeUndefined()
  expect(last.subagentType).toBe('workflow-subagent')
  expect(last.model).toBe('sonnet')
  expect(files[`${DATA}/spawns/tu1.json`]).toBeUndefined()
})

for (const [subagentType, model] of [['general-purpose', 'sonnet'], ['Explore', 'haiku']]) {
  test(`economy gives a workflow's ${subagentType} ${model} and never refuses it`, async ($, on) => {
    const r = await spawn($, on, { subagentType, workflow: WF.workflow }, cfg('economy', ',"bareDispatch":"deny"'))
    expect(r.deny).toBeUndefined()
    expect(last.model).toBe(model)
  })
}

test('strict never refuses a workflow agent on opus, and leaves inherit and a resumed agent alone', async ($, on) => {
  const files = cfg('strict')
  await spawn($, on, { ...WF, model: 'opus' }, files)
  expect(last.model).toBe('opus')
  await $.agent.spawn({ tool_use_id: 'tu2', prompt: 'p', description: 'x', subagentType: 'workflow-subagent', parentModel: 'claude-opus-5-5', workflow: { runId: 'wf_1', agentIndex: 2 }, model: 'inherit' } as any)
  expect(last.model).toBe('inherit')
  await $.agent.spawn({ tool_use_id: 'tu3', prompt: 'p', description: 'x', subagentType: 'workflow-subagent', parentModel: 'claude-opus-5-5', workflow: { runId: 'wf_1', agentIndex: 3 }, resume: true } as any)
  expect(last.model).toBeUndefined()
})

test('CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL wins over the mode', async ($, on) => {
  await spawn($, on, WF, cfg('economy'), { CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL: 'haiku' })
  expect(last.model).toBeUndefined()
})

test('strict moves the built-in Plan to sonnet', async ($, on) => {
  await spawn($, on, { subagentType: 'Plan' }, cfg('strict'))
  expect(last.model).toBe('sonnet')
})

test('economy leaves the built-in Plan alone', async ($, on) => {
  await spawn($, on, { subagentType: 'Plan' }, cfg('economy'))
  expect(last.model).toBeUndefined()
})

test('CLAUDE_CODE_SUBAGENT_MODEL does not keep the mode off Explore', async ($, on) => {
  await spawn($, on, { subagentType: 'Explore' }, cfg('economy'), { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' })
  expect(last.model).toBe('haiku')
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

test('without a plugin data directory the dispatch is left alone', async ($, on) => {
  on('agent.spawn', async (_$: any, e: any) => ({ model: e.model ?? e.parentModel, agentId: 'a1' }) as any)
  on('process.hookEnv', async () => ({ value: {} }) as any)
  on('env.get', async () => ({ value: undefined }) as any)
  const r = await $.agent.spawn({ tool_use_id: 'tu1', prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5', model: 'opus' } as any)
  expect(r.deny).toBeUndefined()
  expect(r.model).toBe('opus')
})
