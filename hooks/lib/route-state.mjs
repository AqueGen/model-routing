const CHECK_TTL_MS = 5 * 60000

const emptyState = () => ({ checks: {}, failed: {}, chosen: {} })

function parseState(text) {
  try {
    const raw = JSON.parse(text.replace(/^﻿/, ''))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState()
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
    return { checks: obj(raw.checks), failed: obj(raw.failed), chosen: obj(raw.chosen) }
  } catch {
    return emptyState()
  }
}

export async function readState(fs, file) {
  try {
    return (await fs.exists(file)) ? parseState(await fs.read(file)) : emptyState()
  } catch {
    return emptyState()
  }
}

export async function updateState(fs, file, change, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  for (let tries = 0; tries < 5; tries++) {
    if (tries) await sleep(20 * tries)
    try {
      const present = await fs.exists(file)
      const version = present ? (await fs.stat(file)).version : 0
      const next = change(present ? parseState(await fs.read(file)) : emptyState())
      if (!next) return true
      if ((await fs.write(file, JSON.stringify(next, null, 2), { ifVersion: version })).isSet) return true
    } catch {}
  }
  return false
}

export function availability(state, name, now) {
  const until = state.failed[name]
  if (until > now) {
    const d = new Date(until)
    const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    return { ok: false, reason: `failed a run, skipped until ${hhmm}` }
  }
  const c = state.checks[name]
  return c && now - c.at < CHECK_TTL_MS ? { ok: c.ok, reason: c.reason } : null
}
