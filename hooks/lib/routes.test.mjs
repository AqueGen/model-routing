import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig, parseConfig } from './config-core.mjs'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { routeFor, splitHeader, shQuote, fillRun, pickExecutor } from './routes.mjs'

test('parseConfig keeps valid executors and routes, drops bad ones', () => {
  const c = parseConfig(
    '{"executors":{"a":{"run":"x"},"b":{"agent":"scout","model":"opus"},"c":{"run":5},"d":{}},"routes":{"reviewer":["a","self"],"x":"a","y":[]}}',
  )
  assert.deepEqual(Object.keys(c.executors), ['a', 'b'])
  assert.deepEqual(c.routes, { reviewer: ['a', 'self'] })
})

test('defaults have empty executors and routes', () => {
  assert.deepEqual(defaultConfig().executors, {})
  assert.deepEqual(defaultConfig().routes, {})
})

test('routeFor matches bare and full names', () => {
  assert.deepEqual(routeFor({ reviewer: ['a'] }, 'model-routing:reviewer'), ['a'])
  assert.equal(routeFor({ 'other:reviewer': ['a'] }, 'model-routing:reviewer'), null)
})

test('splitHeader stops at the first non-header line', () => {
  assert.deepEqual(splitHeader('base: main\ncwd2: x\n\nReview it\nkey: v'), {
    values: { base: 'main', cwd2: 'x' },
    body: '\nReview it\nkey: v',
  })
})

test('splitHeader accepts only lowercase keys with a value', () => {
  for (const p of ['https://example.com/x\nmore', 'Context: x\nbody', 'key:\nbody']) {
    assert.deepEqual(splitHeader(p), { values: {}, body: p })
  }
  assert.deepEqual(splitHeader('base-ref: x\r\nbody'), { values: { 'base-ref': 'x' }, body: 'body' })
})

test('fillRun handles hyphenated keys', () => {
  assert.deepEqual(fillRun('x {base-ref}', { 'base-ref': 'm' }, {}), { command: 'x m' })
  assert.deepEqual(fillRun('x {base-ref}', {}, {}), { missing: 'base-ref' })
})

test('shQuote keeps one argument', () => {
  assert.equal(shQuote("it's $HOME"), `'it'\\''s $HOME'`)
  assert.equal(shQuote('C:\\a b'), `'C:\\a b'`)
})

test('fillRun fills and reports the first missing key', () => {
  assert.deepEqual(fillRun('x --base {base} {brief}', {}, { brief: '/d/b.md' }), { missing: 'base' })
  assert.deepEqual(fillRun('x --base {base} {brief}', { base: 'main' }, { brief: '/d/b.md' }), {
    command: "x --base main '/d/b.md'",
  })
})

test('fillRun never lets a header value replace brief or cwd', () => {
  assert.deepEqual(fillRun('x {brief} {cwd}', { brief: 'evil', cwd: 'evil' }, { brief: '/b', cwd: '/c' }), { command: "x '/b' '/c'" })
})

test('fillRun ignores header values the command does not use', () => {
  assert.deepEqual(fillRun('x {base}', { base: 'main', note: 'free text; $(rm)' }, {}), { command: 'x main' })
})

test('pickExecutor skips unavailable and undefined names', async () => {
  const calls = []
  const r = await pickExecutor({
    chain: ['ghost', 'codex', 'self'],
    executors: { codex: { run: 'c' } },
    available: (name) => {
      calls.push(name)
      return { ok: false, reason: '5h 95%' }
    },
  })
  assert.equal(r.name, 'self')
  assert.equal(r.executor, 'self')
  assert.deepEqual(r.skipped, [
    { name: 'ghost', reason: 'not defined' },
    { name: 'codex', reason: '5h 95%' },
  ])
  assert.deepEqual(calls, ['codex'])
})

test('pickExecutor stops at the first available executor', async () => {
  const calls = []
  const r = await pickExecutor({
    chain: ['a', 'b'],
    executors: { a: { run: 'x' }, b: { run: 'y' } },
    available: async (name) => (calls.push(name), { ok: true, reason: '' }),
  })
  assert.equal(r.name, 'a')
  assert.deepEqual(calls, ['a'])
})

test('pickExecutor returns name null when nothing is left', async () => {
  const r = await pickExecutor({
    chain: ['a'],
    executors: { a: { run: 'x' } },
    available: () => ({ ok: false, reason: 'down' }),
  })
  assert.deepEqual(r, { name: null, skipped: [{ name: 'a', reason: 'down' }] })
})

const bypassTemplates = {
  word: 'echo {base}',
  doubleQuotes: 'echo "x {base} y"',
  singleQuotes: "echo 'x {base} y'",
  heredoc: 'cat <<EOF\nreview {base}\nEOF',
  heredocDash: 'cat <<-EOF\n\treview {base}\n\tEOF',
  ansiC: String.raw`echo $'it\'s' x '{base}'`,
  dqInCmdSub: `echo "$(echo '"')" ') {base} '`,
  cmdSub: 'echo $(echo {base})',
  backticks: 'echo `echo {base}`',
  procSub: 'cat <(echo {base})',
  hereString: 'cat <<< {base}',
  adjacent: 'echo a{base}b --x={base}',
  crHash: "echo a\r#'\necho {base} '",
  nbspHash: "echo a\u00a0#'\necho {base} '",
  subshellHash: "(true)#'\necho {base} '",
  arith: '(( {base} )); echo done',
  dblBracket: '[[ {base} -eq 1 ]]; echo done',
  let: 'let x={base}; echo done',
  oldArith: 'echo $[ {base} ]',
}
const arithmetic = new Set(['arith', 'dblBracket', 'let', 'oldArith'])
const bash = (command) => spawnSync('bash', ['-c', command], { encoding: 'utf8' })

test('every bypass template refuses each payload value', () => {
  for (const value of ['$(echo PWNED>&2)', 'a[$(echo PWNED>&2)]', "x'y", '-o/tmp/x', 'a b', 'a;b', '`id`', 'a\nb', 'café', '', 'PATH=/tmp/x', 'a=b']) {
    for (const [name, run] of Object.entries(bypassTemplates)) {
      assert.deepEqual(fillRun(run, { base: value }, {}), { invalid: 'base' }, `${name} ${JSON.stringify(value)}`)
    }
  }
})

test('an allowed value runs as plain text in every non-arithmetic template', () => {
  for (const value of ['main', 'feature/x-1.2', 'v1.0+build,a~b@c:d']) {
    for (const [name, run] of Object.entries(bypassTemplates)) {
      if (arithmetic.has(name)) continue
      const { command } = fillRun(run, { base: value }, {})
      assert.equal(command, run.replaceAll('{base}', value), name)
      const p = bash(command)
      assert.ok(!/PWNED/.test(p.stdout + p.stderr), name)
      if (!/Hash|ansiC|dqInCmdSub/.test(name)) assert.ok(p.stdout.includes(value), `${name}: ${p.stdout}`)
    }
  }
})

test('a brief path with a space stays one word', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mr brief '))
  const brief = join(dir, 'b 1.md').replaceAll('\\', '/')
  writeFileSync(brief, 'hello brief')
  const { command } = fillRun('cat {brief}', {}, { brief })
  const p = bash(command)
  assert.equal(p.stdout, 'hello brief', p.stderr)
})
