import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateLegacy } from './migrate.mjs'

const fs = {
  exists: async (p) => existsSync(p),
  stat: async (p) => ({ isLink: (await fsp.lstat(p)).isSymbolicLink() }),
  list: async (d) => (await fsp.readdir(d, { withFileTypes: true })).map((e) => ({ name: e.name, kind: e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other', isLink: e.isSymbolicLink() })),
  read: (p) => fsp.readFile(p, 'utf8'),
  write: async (p, t) => { await fsp.mkdir(join(p, '..'), { recursive: true }); await fsp.writeFile(p, t) },
  copy: async (a, b) => { await fsp.mkdir(join(b, '..'), { recursive: true }); await fsp.copyFile(a, b) },
  rename: (a, b) => fsp.rename(a, b),
  remove: async (p) => { const s = await fsp.lstat(p); await (s.isDirectory() ? fsp.rmdir(p) : fsp.unlink(p).catch(() => fsp.rmdir(p))) },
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

test('a data log from a fallback dispatch is merged after the legacy lines, once', async () => {
  const d = await setup()
  const fallback = '{"a":9}\n'
  await fsp.writeFile(`${d.dataDir}/dispatches.jsonl`, fallback)
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: true, merged: true })
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: false })
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), LINES + fallback)
  assert.equal(existsSync(d.legacyDir), false)
})

test('a merge that finds the legacy lines already in place adds no duplicates', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.dataDir}/dispatches.jsonl`, `${LINES}{"a":9}\n`)
  await migrateLegacy({ ...d, fs })
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), `${LINES}{"a":9}\n`)
})

test('a data log changed during the merge keeps both logs for the next start', async () => {
  const d = await setup()
  const dest = `${d.dataDir}/dispatches.jsonl`
  await fsp.writeFile(dest, 'x\n')
  let reads = 0
  const racy = { ...fs, read: async (p) => { const t = await fs.read(p); if (p === dest && ++reads === 1) await fsp.appendFile(dest, 'y\n'); return t } }
  await assert.rejects(migrateLegacy({ ...d, fs: racy }), /changed during the migration/)
  assert.equal(await fsp.readFile(dest, 'utf8'), 'x\ny\n')
  assert.equal(existsSync(`${d.legacyDir}/dispatches.jsonl`), true)
  assert.deepEqual(await fsp.readdir(d.dataDir), ['dispatches.jsonl'])
})

test('a linked legacy dir: only the link goes, its target survives two migrations', async () => {
  const d = await setup({ legacy: false })
  const target = join(d.dataDir, '..', 'elsewhere')
  await fsp.mkdir(target)
  await fsp.writeFile(join(target, 'unrelated.txt'), 'keep')
  await fsp.writeFile(join(target, 'dispatches.jsonl'), LINES)
  await fsp.symlink(target, d.legacyDir, 'junction')
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true, linked: true })
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: false })
  assert.equal(await fsp.readFile(join(target, 'unrelated.txt'), 'utf8'), 'keep')
  assert.equal(await fsp.readFile(join(target, 'dispatches.jsonl'), 'utf8'), LINES)
  assert.equal(await fsp.readFile(`${d.dataDir}/dispatches.jsonl`, 'utf8'), LINES)
  assert.equal(existsSync(d.legacyDir), false)
})

test('a link inside the legacy dir is removed, not followed', async () => {
  const d = await setup()
  const target = join(d.dataDir, '..', 'elsewhere')
  await fsp.mkdir(target)
  await fsp.writeFile(join(target, 'unrelated.txt'), 'keep')
  await fsp.symlink(target, `${d.legacyDir}/link`, 'junction')
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true })
  assert.equal(await fsp.readFile(join(target, 'unrelated.txt'), 'utf8'), 'keep')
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
