import test from 'node:test'
import assert from 'node:assert/strict'
import { readState, updateState, availability } from './route-state.mjs'

function fakeFs(files = {}) {
  const data = new Map(Object.entries(files).map(([k, v]) => [k, { text: v, version: 1 }]))
  return {
    exists: async (p) => data.has(p),
    stat: async (p) => ({ version: data.get(p).version }),
    read: async (p) => { await Promise.resolve(); return data.get(p).text },
    write: async (p, text, { ifVersion } = {}) => {
      await Promise.resolve()
      const cur = data.get(p)
      if (cur && cur.version !== ifVersion) return { isSet: false }
      data.set(p, { text, version: (cur?.version ?? 0) + 1 })
      return { isSet: true }
    },
  }
}

const empty = { checks: {}, failed: {}, chosen: {} }
const F = '/d/routing-state.json'

test('missing file gives the empty state', async () => {
  assert.deepEqual(await readState(fakeFs(), F), empty)
})

test('broken file gives the empty state', async () => {
  assert.deepEqual(await readState(fakeFs({ [F]: '{bad' }), F), empty)
})

test('availability uses a check younger than 5 minutes only', () => {
  const state = { ...empty, checks: { codex: { ok: true, reason: 'ok', at: 0 } } }
  assert.deepEqual(availability(state, 'codex', 4 * 60000 + 59000), { ok: true, reason: 'ok' })
  assert.equal(availability(state, 'codex', 5 * 60000 + 1000), null)
})

test('failed mark wins over a passing cached check', () => {
  const now = 1_000_000
  const until = now + 30 * 60000
  const state = { ...empty, checks: { codex: { ok: true, reason: 'ok', at: now } }, failed: { codex: until } }
  const d = new Date(until)
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  assert.deepEqual(availability(state, 'codex', now), { ok: false, reason: `failed a run, skipped until ${hhmm}` })
})

test('two racing updates both land', async () => {
  const fs = fakeFs()
  const ok = await Promise.all([
    updateState(fs, F, (s) => ({ ...s, failed: { ...s.failed, a: 1 } }), async () => {}),
    updateState(fs, F, (s) => ({ ...s, chosen: { ...s.chosen, r: { name: 'b', note: '' } } }), async () => {}),
  ])
  assert.deepEqual(ok, [true, true])
  const s = await readState(fs, F)
  assert.equal(s.failed.a, 1)
  assert.equal(s.chosen.r.name, 'b')
})

test('five lost races return false', async () => {
  const fs = fakeFs({ [F]: '{}' })
  fs.write = async () => ({ isSet: false })
  assert.equal(await updateState(fs, F, (s) => ({ ...s }), async () => {}), false)
})

test('null or non-object sections become empty objects', async () => {
  const fs = fakeFs({ [F]: '{"failed": null, "checks": 3}' })
  const s = await readState(fs, F)
  assert.deepEqual(s, empty)
  assert.equal(availability(s, 'x', 1), null)
})
