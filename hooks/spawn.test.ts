import { expect, test } from 'claude-code/testing'

const DATA = 'C:/data'

async function spawn($: any, on: any, input: any, files: Record<string, string>) {
  on('agent.spawn', async (_$: any, e: any) => ({ model: e.model ?? e.parentModel, agentId: 'a1' }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: DATA } }) as any)
  on('env.get', async (_$: any, e: any) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? 'C:/cfg' : undefined }) as any)
  on('fs.exists', async (_$: any, e: any) => ({ value: e.path.split(String.fromCharCode(92)).join('/') in files }) as any)
  on('fs.read', async (_$: any, e: any) => ({ value: files[e.path.split(String.fromCharCode(92)).join('/')] }) as any)
  on('fs.write', async (_$: any, e: any) => { files[e.path.split(String.fromCharCode(92)).join('/')] = e.text; return { value: undefined } as any })
  return $.agent.spawn({ tool_use_id: 'tu1', prompt: 'p', description: 'x', subagentType: 'general-purpose', parentModel: 'claude-opus-5-5', ...input })
}

test('a bare spawn under opus runs on sonnet and is logged', async ($, on) => {
  const files: Record<string, string> = {}
  const r = await spawn($, on, {}, files)
  expect(r.model).toBe('sonnet')
  const lines = files[`${DATA}/spawns.jsonl`].trim().split('\n')
  expect(lines.length).toBe(1)
  expect(JSON.parse(lines[0]).tool_use_id).toBe('tu1')
})

test('requireOpusReason denies an untagged opus spawn', { options: { requireOpusReason: true } }, async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, {})
  expect(r.deny).toMatch(/needs a stated reason/)
})

test('with the switch off the opus spawn passes', async ($, on) => {
  const r = await spawn($, on, { model: 'opus' }, {})
  expect(r.model).toBe('opus')
})
