import { expect, test } from 'claude-code/testing'

const BS = String.fromCharCode(92)
const norm = (p: string) => p.split(BS).join('/')

function stub($: any, on: any, data: string, files: Record<string, string>, links: string[] = []) {
  const logs: any[] = []
  on('fs.stat', async (_$: any, e: any) => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: links.includes(norm(e.path)) } }) as any)
  on('fs.read', async (_$: any, e: any) => ({ value: files[norm(e.path)] }) as any)
  on('fs.write', async (_$: any, e: any) => {
    const p = norm(e.path)
    if (e.ifVersion === 0 && p in files) return { value: { isSet: false, version: 1 } } as any
    files[p] = e.text
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } } as any
  })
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
  expect(files['C:/data/dispatches-legacy.jsonl']).toBe('a\n')
  expect(Object.keys(files).some((k) => k.startsWith('C:/cfg/model-routing'))).toBe(false)
  expect(logs.length).toBe(1)
  expect(logs[0].to).not.toBe('debug')
  expect(logs[0].text).toMatch(/moved to C:\/data\/dispatches-legacy\.jsonl/)
  expect(logs[0].text).toMatch(/band buttons/)
})

test('two starts with an unreadable data config print the kept line once and no moved line the second time', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\n', 'C:/cfg/model-routing/config.json': '{"mode":"strict"}', 'C:/data/config.json': '{"mo' }
  const logs = stub($, on, 'C:/data', files)
  await start($)
  const first = logs.length
  await start($)
  expect(logs.length).toBe(first)
  expect(logs.filter((l) => /was kept/.test(l.text)).length).toBe(1)
  expect(logs.filter((l) => /moved to/.test(l.text)).length).toBe(1)
  expect(logs.find((l) => /was kept/.test(l.text)).text).toMatch(/C:\/data\/config\.json is unreadable/)
  expect(logs.find((l) => /was kept/.test(l.text)).to).not.toBe('debug')
})

test('an empty CLAUDE_PLUGIN_DATA skips the migration', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\n' }
  const logs = stub($, on, '', files)
  await start($)
  expect(Object.keys(files)).toEqual(['C:/cfg/model-routing/dispatches.jsonl'])
  expect(logs.length).toBe(0)
})

test('a data log from a fallback dispatch stays as is and the old log lands beside it, once', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\nb\n', 'C:/cfg/model-routing/config.json': '{}', 'C:/data/dispatches.jsonl': 'c\n' }
  const logs = stub($, on, 'C:/data', files)
  await start($)
  await start($)
  expect(files['C:/data/dispatches.jsonl']).toBe('c\n')
  expect(files['C:/data/dispatches-legacy.jsonl']).toBe('a\nb\n')
  expect(Object.keys(files).some((k) => k.startsWith('C:/cfg/model-routing'))).toBe(false)
  expect(logs.length).toBe(1)
})

test('a linked legacy dir: only the link is removed and the notice says so', async ($, on) => {
  const files: Record<string, string> = { 'C:/cfg/model-routing/dispatches.jsonl': 'a\n', 'C:/cfg/model-routing/unrelated.txt': 'keep' }
  const logs = stub($, on, 'C:/data', files, ['C:/cfg/model-routing'])
  await start($)
  expect(files['C:/data/dispatches-legacy.jsonl']).toBe('a\n')
  expect(files['C:/cfg/model-routing/unrelated.txt']).toBe('keep')
  expect(logs[0].text).toMatch(/was a link: only the link was removed/)
})
