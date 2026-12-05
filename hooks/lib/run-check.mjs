import { updateState } from './route-state.mjs'

export async function checkExecutor(name, check, { run, now, fs, file, sleep, timeoutMs = 60000 }) {
  let result
  try {
    const { exitCode, stdout } = await run(['bash', '-c', check], { timeoutMs })
    const line = String(stdout ?? '').split('\n').map((l) => l.replace(/\r/g, '').trim()).find(Boolean)
    result = exitCode === 0
      ? { ok: true, reason: line ?? '' }
      : { ok: false, reason: line ?? `check failed (exit ${exitCode})` }
  } catch (e) {
    result = { ok: false, reason: /time(d)?\s?out/i.test(String(e?.message ?? e)) ? 'check timed out' : 'check failed to start' }
  }
  try {
    await updateState(fs, file, (s) => ({ ...s, checks: { ...s.checks, [name]: { ...result, at: now } } }), sleep)
  } catch {}
  return result
}
