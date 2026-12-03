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
  write: async (p, t, o) => {
    await fsp.mkdir(join(p, '..'), { recursive: true })
    if (o?.ifVersion !== 0) return void (await fsp.writeFile(p, t))
    if (existsSync(p)) return { isSet: false, version: 1 }
    await fsp.writeFile(p, t, { flag: 'wx' })
    return { isSet: true, version: 1 }
  },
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
const LEGACY = (d) => `${d.dataDir}/dispatches-legacy.jsonl`
const ACTIVE = (d) => `${d.dataDir}/dispatches.jsonl`
const CAP = 4 * 1024 * 1024
const capped = {
  ...fs,
  read: async (p) => { const t = await fs.read(p); if (t.length > CAP) throw new Error('over 4 MiB'); return t },
  write: async (p, t, o) => { if (t.length > CAP) throw new Error('over 4 MiB'); return fs.write(p, t, o) },
}

test('moves the log to the legacy file and removes the legacy dir', async () => {
  const d = await setup()
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true, config: true })
  assert.equal(await fsp.readFile(LEGACY(d), 'utf8'), LINES)
  assert.equal(existsSync(ACTIVE(d)), false)
  assert.equal(existsSync(d.legacyDir), false)
})

test('an append to the active log during either branch is never lost', async () => {
  for (const pre of [null, '{"a":1}\n']) {
    const d = await setup()
    await fsp.writeFile(ACTIVE(d), 'x\n')
    if (pre) await fsp.writeFile(LEGACY(d), pre)
    const racy = {
      ...fs,
      copy: async (a, b) => { await fsp.appendFile(ACTIVE(d), 'y\n'); await fs.copy(a, b); await fsp.appendFile(ACTIVE(d), 'z\n') },
      read: async (p) => { await fsp.appendFile(ACTIVE(d), 'y\n'); const t = await fs.read(p); await fsp.appendFile(ACTIVE(d), 'z\n'); return t },
      rename: async (a, b) => { await fs.rename(a, b); await fsp.appendFile(ACTIVE(d), 'w\n') },
    }
    await migrateLegacy({ ...d, fs: racy })
    const active = lines(await fsp.readFile(ACTIVE(d), 'utf8'))
    assert.equal(active[0], 'x')
    assert.ok(active.includes('y') && active.includes('z') && active.includes('w'), active.join(','))
    assert.equal(await fsp.readFile(LEGACY(d), 'utf8'), LINES)
  }
})

test('a legacy log over 4 MiB migrates under the $.fs read and write caps', async () => {
  const d = await setup()
  const big = `${'{"pad":"' + 'x'.repeat(200) + '"}\n'}`.repeat(25000)
  await fsp.writeFile(`${d.legacyDir}/dispatches.jsonl`, big)
  assert.ok(big.length > CAP)
  assert.deepEqual(await migrateLegacy({ ...d, fs: capped }), { moved: true, removed: true, config: true })
  assert.equal((await fsp.stat(LEGACY(d))).size, big.length)
})

test('an earlier partial move is deduplicated, and two runs add nothing twice', async () => {
  const d = await setup()
  await fsp.writeFile(LEGACY(d), '{"a":1}\n{"a":2}\n')
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true, config: true })
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: false, removed: false })
  assert.equal(await fsp.readFile(LEGACY(d), 'utf8'), LINES)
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
  assert.equal(await fsp.readFile(LEGACY(d), 'utf8'), LINES)
  assert.equal(existsSync(d.legacyDir), false)
})

test('a link inside the legacy dir is removed, not followed', async () => {
  const d = await setup()
  const target = join(d.dataDir, '..', 'elsewhere')
  await fsp.mkdir(target)
  await fsp.writeFile(join(target, 'unrelated.txt'), 'keep')
  await fsp.symlink(target, `${d.legacyDir}/link`, 'junction')
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true, config: true })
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

test('leftover temp file is ignored', async () => {
  const d = await setup()
  await fsp.writeFile(`${LEGACY(d)}.tmp-1`, LINES)
  assert.deepEqual(await migrateLegacy({ ...d, fs }), { moved: true, removed: true, config: true })
  assert.equal(await fsp.readFile(LEGACY(d), 'utf8'), LINES)
})

function lines(t) { return t.split('\n').filter(Boolean) }

test('the old config.json moves into the data dir unchanged; an existing data config is kept', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.legacyDir}/config.json`, '{"mode":"strict","exempt":["x"]}')
  assert.equal((await migrateLegacy({ ...d, fs })).config, true)
  assert.equal(await fsp.readFile(`${d.dataDir}/config.json`, 'utf8'), '{"mode":"strict","exempt":["x"]}')
  assert.equal(existsSync(d.legacyDir), false)
  const e = await setup()
  await fsp.writeFile(`${e.dataDir}/config.json`, '{"mode":"balanced"}')
  assert.equal((await migrateLegacy({ ...e, fs })).config, undefined)
  assert.equal(await fsp.readFile(`${e.dataDir}/config.json`, 'utf8'), '{"mode":"balanced"}')
})

test('a data config created after the existence check is kept, not replaced', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.legacyDir}/config.json`, '{"mode":"strict"}')
  const dest = `${d.dataDir}/config.json`
  const racing = {
    ...fs,
    exists: async (p) => {
      const found = existsSync(p)
      if (p === dest && !found) await fsp.writeFile(dest, '{"mode":"balanced"}')
      return found
    },
  }
  assert.equal((await migrateLegacy({ ...d, fs: racing })).config, undefined)
  assert.equal(await fsp.readFile(dest, 'utf8'), '{"mode":"balanced"}')
})

test('a failed config write keeps the legacy directory', async () => {
  const d = await setup()
  const failing = { ...fs, write: async (p, t, o) => { if (o?.ifVersion === 0) throw new Error('locked'); return fs.write(p, t, o) } }
  await assert.rejects(migrateLegacy({ ...d, fs: failing }))
  assert.equal(existsSync(`${d.legacyDir}/config.json`), true)
})

test('a rejected write that left a partial destination keeps the legacy config on the next start', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.legacyDir}/config.json`, '{"mode":"strict"}')
  const dest = `${d.dataDir}/config.json`
  const partial = { ...fs, write: async (p, t, o) => { if (o?.ifVersion === 0) { await fsp.writeFile(p, '{"mo'); throw new Error('rejected') } return fs.write(p, t, o) } }
  await assert.rejects(migrateLegacy({ ...d, fs: partial }))
  const second = await migrateLegacy({ ...d, fs })
  assert.equal(second.kept, true)
  assert.equal(second.removed, false)
  assert.equal(await fsp.readFile(`${d.legacyDir}/config.json`, 'utf8'), '{"mode":"strict"}')
  assert.equal(await fsp.readFile(dest, 'utf8'), '{"mo')
})

test('a kept state reports moved only when lines were added', async () => {
  const d = await setup()
  await fsp.writeFile(`${d.legacyDir}/dispatches.jsonl`, 'a\n')
  await fsp.writeFile(`${d.legacyDir}/config.json`, '{"mode":"strict"}')
  await fsp.writeFile(`${d.dataDir}/config.json`, '{"mo')
  const first = await migrateLegacy({ ...d, fs })
  const second = await migrateLegacy({ ...d, fs })
  assert.equal(first.moved, true)
  assert.equal(second.moved, false)
  assert.equal(second.kept, true)
})
