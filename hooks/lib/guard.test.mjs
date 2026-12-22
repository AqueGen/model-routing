import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultConfig } from './config-core.mjs'
import { redirectTarget, tagDecision } from './guard.mjs'

const cfg = (over = {}) => ({ ...defaultConfig(), ...over })
const gp = (text, over, model = 'opus') => tagDecision({ agent: 'general-purpose', model, text, unpinned: true, config: cfg(over) })
const rv = (text, over, agent = 'model-routing:reviewer', model = '') => tagDecision({ agent, model, text, config: cfg(over) })
const REASONS = ['asked', 'retry', 'security', 'money', 'migration', 'concurrency']

test('quality checks nothing, and isOn false checks nothing', () => {
  assert.equal(gp('x', { mode: 'quality' }), null)
  assert.equal(rv('review', { mode: 'quality' }), null)
  for (const mode of ['balanced', 'economy', 'strict']) {
    assert.equal(gp('x', { mode, isOn: false }), null)
    assert.equal(rv('review', { mode, isOn: false }), null)
  }
})

test('balanced and economy: opus on an unpinned agent needs a reason tag', () => {
  for (const mode of ['balanced', 'economy']) {
    assert.match(gp('x', { mode }), /\[opus: asked\]/)
    assert.match(gp('x', { mode }), new RegExp(`mode '${mode}'`))
    assert.match(gp('x', { mode }), /buttons above the prompt/)
    assert.doesNotMatch(gp('x', { mode }), /\/config/)
    for (const r of REASONS) assert.equal(gp(`fix [opus: ${r}]`, { mode }), null)
  }
})

test('strict accepts only security, money, migration', () => {
  for (const r of REASONS) assert.equal(gp(`fix [opus: ${r}]`, { mode: 'strict' }) === null, ['security', 'money', 'migration'].includes(r), r)
  assert.match(gp('x', { mode: 'strict' }), /strict/)
})

test('sonnet is never gated by the reason rule', () => {
  for (const mode of ['balanced', 'economy', 'strict']) assert.equal(gp('x', { mode }, 'sonnet'), null)
})

test('implementer and reviewer are gated by bare name', () => {
  const t = (agent) => tagDecision({ agent, model: 'fable', text: 'x', unpinned: false, config: cfg({ mode: 'balanced' }) })
  assert.equal(typeof t('model-routing:implementer'), 'string')
  assert.equal(typeof t('other:implementer'), 'string')
  assert.equal(typeof t('implementer'), 'string')
  const r = (agent) => tagDecision({ agent, model: 'opus', text: 'x', unpinned: false, config: cfg({ mode: 'economy' }) })
  assert.equal(typeof r('reviewer'), 'string')
  assert.equal(typeof r('other:reviewer'), 'string')
})

test('the opus check covers exactly general-purpose, Explore and implementer, whatever the pin discovery says', () => {
  const t = (agent, unpinned) => tagDecision({ agent, model: 'opus', text: 'x', unpinned, config: cfg({ mode: 'balanced' }) })
  for (const agent of ['general-purpose', 'Explore', 'implementer']) assert.match(t(agent, false), /needs a stated reason/)
  for (const agent of ['Plan', 'claude', 'my-agent']) assert.equal(t(agent, true), null)
})

test('reviewer needs [final] in economy and strict only', () => {
  for (const mode of ['economy', 'strict']) {
    assert.match(rv('review', { mode }), /\[final\]/)
    assert.equal(rv('review [final]', { mode }), null)
  }
  for (const mode of ['quality', 'balanced']) assert.equal(rv('review', { mode }), null)
  assert.match(rv('review', { mode: 'strict' }, 'other:reviewer'), /\[final\]/)
})

test('reviewer accepts an opus reason tag instead of [final]', () => {
  assert.equal(rv('[opus: database migration review] x', { mode: 'economy' }), null)
  assert.equal(rv('[opus: migrations] x', { mode: 'strict' }), null)
  assert.match(rv('[opus: concurrency] x', { mode: 'strict' }), /\[final\]/)
})

test('a reason tag may carry extra words or a plural', () => {
  assert.equal(gp('[opus: concurrency in migration run loops] x', { mode: 'economy' }), null)
  assert.equal(gp('[opus: migrations] x', { mode: 'strict' }), null)
  assert.match(gp('[opus: database review] x', { mode: 'economy' }), /needs a stated reason/)
  assert.match(gp('[opus: moneyball] x', { mode: 'economy' }), /needs a stated reason/)
})

test('a reviewer on a lower model than the session is refused outside quality', () => {
  const run = (mode) => tagDecision({ agent: 'model-routing:reviewer', model: 'sonnet', text: 'x [final]', session: 'claude-opus-5-5', config: cfg({ mode }) })
  assert.match(run('balanced'), /below its opus pin/)
  assert.equal(run('quality'), null)
})

test('fallback agents are named in opus refusals, skipping the refused agent and redirected ones', () => {
  const over = { mode: 'balanced', fallback: ['a:alt', 'general-purpose', 'gone'], redirect: { gone: 'a:alt' } }
  assert.match(gp('x', over), /Or hand it to: a:alt\./)
  assert.doesNotMatch(gp('x', over), /general-purpose, |gone/)
})

test('bareDispatch deny judges a model-less dispatch on a higher session; warn and off do not', () => {
  const bare = (over, extra = {}) => tagDecision({ agent: 'general-purpose', text: 'x', unpinned: true, session: 'claude-opus-5-5', config: cfg(over), ...extra })
  assert.match(bare({ bareDispatch: 'deny' }), /bare general-purpose dispatch/)
  assert.equal(bare({ bareDispatch: 'warn' }), null)
  assert.equal(bare({ bareDispatch: 'off' }), null)
  assert.equal(bare({ bareDispatch: 'deny', exempt: ['general-purpose'] }), null)
  assert.equal(bare({ bareDispatch: 'deny' }, { model: 'sonnet' }), null)
  assert.equal(bare({ bareDispatch: 'deny' }, { envForce: true }), null)
  assert.equal(bare({ bareDispatch: 'deny', isOn: false }), null)
  assert.equal(bare({ bareDispatch: 'deny' }, { session: 'claude-sonnet-5-5' }), null)
})

test('a bare dispatch is refused only with bareDispatch deny, in every mode', () => {
  const bare = (over) => tagDecision({ agent: 'general-purpose', text: 'x', unpinned: true, session: 'claude-opus-5-5', config: cfg(over) })
  for (const mode of ['balanced', 'economy', 'strict']) {
    assert.equal(bare({ mode }), null)
    assert.match(bare({ mode, bareDispatch: 'deny' }), /bare general-purpose dispatch.*routing mode '.*' opus needs/)
  }
  assert.equal(bare({ mode: 'quality', bareDispatch: 'warn' }), null)
  assert.match(bare({ mode: 'quality', bareDispatch: 'deny' }), /bare general-purpose dispatch/)
  assert.equal(bare({ mode: 'economy', bareDispatch: 'deny', isOn: false }), null)
  assert.equal(bare({ mode: 'economy', bareDispatch: 'deny', exempt: ['general-purpose'] }), null)
})

test('the opus refusal suggests dropping the model only when that call would pass', () => {
  const text = (over) => tagDecision({ agent: 'general-purpose', model: 'opus', text: 'x', session: 'claude-opus-5-5', config: cfg({ mode: 'balanced', ...over }) })
  assert.match(text({}), /Otherwise drop model or pass model=sonnet/)
  assert.match(text({ bareDispatch: 'deny' }), /Otherwise pass model=sonnet/)
  assert.match(text({}), /"mode" in config\.json/)
})

test('redirect chains are followed, cycles and self-redirects ignored, matching by bare or full name', () => {
  assert.equal(redirectTarget([['implementer', 'b']], 'model-routing:implementer'), 'b')
  assert.equal(redirectTarget([['other:implementer', 'b']], 'model-routing:implementer'), null)
  assert.equal(redirectTarget([['a', 'b'], ['b', 'c']], 'a'), 'c')
  assert.equal(redirectTarget([['a', 'b'], ['b', 'a']], 'a'), null)
  assert.equal(redirectTarget([['a', 'a']], 'a'), null)
})

test('the bare-dispatch refusal offers only the tags its mode accepts, and honours a qualified exempt', () => {
  const bare = (config, agent = 'general-purpose') => tagDecision({ agent, model: '', text: '', session: 'claude-opus-5-6', config: { ...defaultConfig(), bareDispatch: 'deny', ...config } })
  assert.match(bare({ mode: 'strict' }), /\[opus: security\|money\|migration\]/)
  assert.match(bare({ mode: 'balanced' }), /\[opus: asked\|retry\|/)
  assert.equal(bare({ exempt: ['other:Explore'] }, 'other:Explore'), null)
  assert.match(bare({ exempt: ['other:Explore'] }, 'different:Explore'), /bare Explore dispatch/)
})

test('an untagged opus implementer may drop the model even with bareDispatch deny', () => {
  const config = { ...defaultConfig(), bareDispatch: 'deny' }
  assert.match(tagDecision({ agent: 'implementer', model: 'opus', text: '', config }), /Otherwise drop model or pass model=sonnet/)
})
