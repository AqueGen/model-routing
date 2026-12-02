import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateLegacy } from './migrate.mjs'

const fs = {
  exists: async (p) => existsSync(p),
  list: async (d) => (await fsp.readdir(d, { withFileTypes: true })).map((e) => ({ name: e.name, kind: e.isDirectory() ? 'dir' : 'file' })),
  copy: async (a, b) => { await fsp.mkdir(join(b, '..'), { recursive: true }); await fsp.copyFile(a, b) },
  rename: (a, b) => fsp.rename(a, b),
  remove: async (p) => { const s = await fsp.stat(p); await (s.isDirectory() ? fsp.rmdir(p) : fsp.unlink(p)) },
}

const LINES = '{"a":1}\n{"a":2}\n{"a":3}\n'

async function setup({ legacy = true } = {}) {
  const root = await fsp.mkdtemp(join(tmpdir(), 'mig-'))
  const legacyDir = join(root, 'old').replaceAll('\\', '/')
  const dataDir = join(root, 'data').replaceAll('\\', '/')
  await fsp.mkdir(dataDir)
  if (legacy) {
    await fsp.mkdir(`${legacyDir}/sub`, { recursive: true })
    await fsp.writeFile(`${legacyDir}/dispatches.jsonl`, LINES)
    await fsp.writeFile(`${legacyDir}/config.json`, '{}')
    await fsp.writeFile(`${legacyDir}/update-check.json`, '{}')
    await fsp.writeFile(`${legacyDir}/sub/x`, '')
  }
  return { legacyDir, dataDir }
}

test('moves log and removes legacy dir', async () => {
  const d = await setup()
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true })
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), LINES)
  assert.equal(existsSync(d.legacyDir), false)
})

test('existing data log is kept', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.dataDir}/dispatches.jsonl`, 'keep\n')
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: true, dropped: true })
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), 'keep\n')
  assert.equal(existsSync(d.legacyDir), false)
})

test('a failed rename leaves no temp file and keeps the legacy dir', async () => {
  const d = await setup()
  const bad = { ...fs, rename: async () => { throw new Error('EBUSY') } }
  await assert.rejects(migrateLegacy({ ...d, fs: bad }), /EBUSY/)
  assert.deepEqual(await fsp.readdir(d.dataDir), [])
  assert.equal(existsSync(`${d.legacyDir}/dispatches.jsonl`), true)
})

test('no legacy dir does nothing', async () => {
  const d = await setup({ legacy: false })
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: false })
  assert.deepEqual(await fsp.readdir(d.dataDir), [])
})

test('second call is a no-op', async () => {
  const d = await setup()
  await migrateLegacy({ ...d, fs })
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: false })
  assert.equal((await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8')).trim().split('\n').length, 3)
})

test('leftover temp file is ignored', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.dataDir}/dispatches.jsonl.tmp-1`, LINES)
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true })
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), LINES)
})
