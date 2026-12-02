import { expect, test } from 'claude-code/testing'

const BS = String.fromCharCode(92)
const norm = (p: string) => p.split(BS).join('/')

function stub($: any, on: any, data: string, files: Record<string, string>) {
  const logs: any[] = []
  on('session.start', async (_$: any, e: any) => ({ cwd: e.cwd }) as any)
  on('process.hookEnv', async () => ({ value: { CLAUDE_PLUGIN_DATA: data } }) as any)
  on('env.get', async (_$: any, e: any) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? 'C:/cfg' : undefined }) as any)
  on('fs.exists', async (_$: any, e: any) => {
    const p = norm(e.path)
    return { value: p in files || Object.keys(files).some((k) => k.startsWith(`${p}/`)) } as any
  })
  on('fs.list', async (_$: any, e: any) => {
    const p = norm(e.path)
    return { value: Object.keys(files).filter((k) => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/')).map((k) => ({ name: k.slice(p.length + 1), kind: 'file', size: 1 })) } as any
  })
  on('fs.copy', async (_$: any, e: any) => { files[norm(e.to)] = files[norm(e.from)]; return { value: undefined } as any })
  on('fs.rename', async (_$: any, e: any) => { files[norm(e.to)] = files[norm(e.from)]; delete files[norm(e.from)]; return { value: undefined } as any })
  on('fs.remove', async (_$: any, e: any) => { delete files[norm(e.path)]; return { value: undefined } as any })
  on('ui.log', async (_$: any, e: any) => { logs.push(e); return { value: undefined } as any })
  return logs
}

const start = ($: any) => $.session.start({ cwd: 'C:/w', surface: null, isInteractive: false })

test('session.start moves the legacy log and shows one transcript line', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\n', 'C:/cfg/model-routing/config.json': '{}' }
  const logs = stub($, on, 'C:/data', files)
  await start($)
  expect(files['C:/data/dispatches.jsonl']).toBe('a\n')
  expect(Object.keys(files).some((k) => k.startsWith('C:/cfg/model-routing'))).toBe(false)
  expect(logs.length).toBe(1)
  expect(logs[0].to).not.toBe('debug')
  expect(logs[0].text).toMatch(/moved to C:\/data\/dispatches\.jsonl/)
  expect(logs[0].text).toMatch(/requireOpusReason/)
})

test('an empty CLAUDE_PLUGIN_DATA skips the migration', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\n' }
  const logs = stub($, on, '', files)
  await start($)
  expect(Object.keys(files)).toEqual(['C:/cfg/model-routing/dispatches.jsonl'])
  expect(logs.length).toBe(0)
})
