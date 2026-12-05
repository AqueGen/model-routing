import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { checkExecutor } from './run-check.mjs'

function run(argv, { cwd, env, stdin, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('timeout'))
    }, timeoutMs)
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (exitCode) => {
      clearTimeout(timer)
      resolve({ exitCode, stdout, stderr })
    })
    child.stdin.end(stdin ?? '')
  })
}

function fakeFs() {
  const data = new Map()
  return {
    data,
    exists: async (p) => data.has(p),
    stat: async (p) => ({ version: data.get(p).version }),
    read: async (p) => data.get(p).text,
    write: async (p, text, { ifVersion } = {}) => {
      const cur = data.get(p)
      if (cur && cur.version !== ifVersion) return { isSet: false }
      data.set(p, { text, version: (cur?.version ?? 0) + 1 })
      return { isSet: true }
    },
  }
}

const F = '/d/routing-state.json'
const NOW = 1000
const sleep = async () => {}
const node = (code) => `node -e "${code}"`
const deps = (fs, extra = {}) => ({ run, now: NOW, fs, file: F, sleep, ...extra })

test('exit 0 is ok and the first stdout line is the reason', async () => {
  const fs = fakeFs()
  const r = await checkExecutor('a', node("console.log('5h 40%'); process.exit(0)"), deps(fs))
  assert.deepEqual(r, { ok: true, reason: '5h 40%' })
  assert.deepEqual(JSON.parse(fs.data.get(F).text).checks.a, { ok: true, reason: '5h 40%', at: NOW })
})

test('non-zero exit is not ok and keeps the stdout reason', async () => {
  const r = await checkExecutor('a', node("console.log('BLOCKED: week'); process.exit(1)"), deps(fakeFs()))
  assert.deepEqual(r, { ok: false, reason: 'BLOCKED: week' })
})

test('leading blank lines and carriage returns are skipped', async () => {
  const r = await checkExecutor('a', node("process.stdout.write('\\\\n\\\\r\\\\n  ok 1\\\\r\\\\nmore')"), deps(fakeFs()))
  assert.deepEqual(r, { ok: true, reason: 'ok 1' })
})

test('non-zero exit with empty stdout names the exit code', async () => {
  const r = await checkExecutor('a', node('process.exit(3)'), deps(fakeFs()))
  assert.deepEqual(r, { ok: false, reason: 'check failed (exit 3)' })
})

test('timeout gives check timed out', async () => {
  const r = await checkExecutor('a', node('setTimeout(()=>{},5000)'), deps(fakeFs(), { timeoutMs: 300 }))
  assert.deepEqual(r, { ok: false, reason: 'check timed out' })
})

test('a runner that cannot start gives check failed to start', async () => {
  const r = await checkExecutor('a', 'x', deps(fakeFs(), { run: async () => { throw new Error('nope') } }))
  assert.deepEqual(r, { ok: false, reason: 'check failed to start' })
})

test('a failed state write does not change the result and nothing throws', async () => {
  const fs = fakeFs()
  fs.write = async () => { throw new Error('disk') }
  const r = await checkExecutor('a', node("console.log('fine')"), deps(fs))
  assert.deepEqual(r, { ok: true, reason: 'fine' })
})
