import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tagDecision } from './guard.mjs'

const gp = (text, model = 'opus') => tagDecision({ agent: 'general-purpose', model, text, unpinned: true })

test('opus on an unpinned agent needs a reason tag', () => {
  assert.match(gp('x'), /\[opus: asked\]/)
  assert.match(gp('x'), /requireOpusReason/)
})

test('a reason tag allows opus', () => {
  for (const r of ['asked', 'retry','security', 'money', 'migration', 'concurrency']) assert.equal(gp(`fix [opus: ${r}]`), null)
})

test('sonnet is never gated', () => assert.equal(gp('x', 'sonnet'), null))

test('implementer is gated, qualified match only', () => {
  assert.equal(typeof tagDecision({ agent: 'model-routing:implementer', model: 'fable', text: 'x', unpinned: false }), 'string')
  assert.equal(tagDecision({ agent: 'other:implementer', model: 'opus', text: 'x', unpinned: false }), null)
  assert.equal(tagDecision({ agent: 'implementer', model: 'opus', text: 'x', unpinned: false }), null)
})

test('reviewer needs [final]', () => {
  assert.match(tagDecision({ agent: 'model-routing:reviewer', text: 'review' }), /\[final\]/)
  assert.equal(tagDecision({ agent: 'model-routing:reviewer', text: 'review [final]' }), null)
  assert.equal(tagDecision({ agent: 'other:reviewer', text: 'review' }), null)
  assert.equal(tagDecision({ agent: 'reviewer', text: 'review' }), null)
})
