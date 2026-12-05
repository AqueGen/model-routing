import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig, parseConfig } from './config-core.mjs'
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
  assert.deepEqual(fillRun('x {base-ref}', { 'base-ref': 'm' }), { command: "x 'm'" })
  assert.deepEqual(fillRun('x {base-ref}', {}), { missing: 'base-ref' })
})

test('shQuote keeps one argument', () => {
  assert.equal(shQuote("it's $HOME"), `'it'\\''s $HOME'`)
  assert.equal(shQuote('C:\\a b'), `'C:\\a b'`)
})

test('fillRun fills and reports the first missing key', () => {
  assert.deepEqual(fillRun('x --base {base} {brief}', { brief: '/d/b.md' }), { missing: 'base' })
  assert.deepEqual(fillRun('x --base {base} {brief}', { brief: '/d/b.md', base: 'main' }), {
    command: "x --base 'main' '/d/b.md'",
  })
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

test('fillRun refuses a placeholder inside quotes, a subshell or backticks', () => {
  const vals = { a: 'x', b: 'y' }
  for (const run of ['x "{a}"', 'x "--p={a}"', "x '{a}'", 'x $(cat {a})', 'x `cat {a}`', 'x "$(y {a})"', 'x "a" "{a}"']) {
    assert.deepEqual(fillRun(run, vals), { unsafe: 'a' }, run)
  }
})

test('fillRun still fills unquoted placeholders next to quoted text and escapes', () => {
  assert.deepEqual(fillRun("x \"lit\" {a} 'lit' < {b} $(date)", { a: 'p', b: 'q' }), { command: "x \"lit\" 'p' 'lit' < 'q' $(date)" })
  assert.deepEqual(fillRun('x \\" {a}', { a: 'p' }), { command: "x \\\" 'p'" })
  assert.deepEqual(fillRun('codex exec --sandbox read-only - < {brief}', { brief: '/b.md' }), { command: "codex exec --sandbox read-only - < '/b.md'" })
})

test('fillRun refuses an escaped placeholder, quoted or not', () => {
  assert.deepEqual(fillRun('x "\\{base}"', { base: 'm' }), { unsafe: 'base' })
  assert.deepEqual(fillRun('x \\{base}', { base: 'm' }), { unsafe: 'base' })
})

test('fillRun copies shell comments as is and fills around them', () => {
  assert.deepEqual(fillRun("# it's a comment\necho {base}", { base: 'm' }), { command: "# it's a comment\necho 'm'" })
  assert.deepEqual(fillRun('echo {base} # "{x}"', { base: 'm' }), { command: `echo 'm' # "{x}"` })
  assert.deepEqual(fillRun('echo a;# {x}\necho {base}', { base: 'm' }), { command: "echo a;# {x}\necho 'm'" })
  assert.deepEqual(fillRun('echo a#{base}', { base: 'm' }), { command: "echo a#'m'" })
  assert.deepEqual(fillRun('echo "# {base}"', { base: 'm' }), { unsafe: 'base' })
})
