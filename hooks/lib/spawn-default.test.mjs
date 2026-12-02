import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultModelFor as d, isUnpinned } from './spawn-default.mjs'

const engine = { plugin: 'engine' }
const opus = 'claude-opus-5-5'
const base = { provider: engine, parentModel: opus, userPins: {}, env: {} }
const run = (o) => d({ ...base, ...o })

test('bare general-purpose drops to sonnet only from above sonnet', () => {
  assert.equal(run({ subagentType: 'general-purpose' }), 'sonnet')
  assert.equal(run({ subagentType: 'general-purpose', parentModel: 'claude-sonnet-5-5' }), null)
  assert.equal(run({ subagentType: 'general-purpose', parentModel: 'claude-haiku-5-5' }), null)
})

test('bare Explore goes to haiku', () => {
  assert.equal(run({ subagentType: 'Explore', parentModel: 'claude-sonnet-5-5' }), 'haiku')
  assert.equal(run({ subagentType: 'Explore' }), 'haiku')
})

test('bare claude under fable goes to sonnet', () => {
  assert.equal(run({ subagentType: 'claude', parentModel: 'claude-fable-5' }), 'sonnet')
})

test('a named model is never touched', () => {
  assert.equal(run({ subagentType: 'general-purpose', model: 'haiku' }), null)
})

test('user agents', () => {
  assert.equal(run({ subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': { model: 'sonnet' } } }), null)
  assert.equal(run({ subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': { inherit: true } } }), 'sonnet')
  assert.equal(run({ subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': {} } }), 'sonnet')
})

test('built-ins with their own model and unknown agents are left alone', () => {
  assert.equal(run({ subagentType: 'claude-code-guide' }), null)
  assert.equal(run({ subagentType: 'web-fetch' }), null)
  assert.equal(run({ subagentType: 'statusline-setup' }), null)
  assert.equal(run({ subagentType: 'pre-push-reviewer' }), null)
  assert.equal(run({ subagentType: 'Plan' }), 'sonnet')
})

test('plugin agents are pinned', () => {
  assert.equal(run({ subagentType: 'model-routing:scout' }), null)
  assert.equal(run({ subagentType: 'other-plugin:helper' }), null)
  assert.equal(isUnpinned({ subagentType: 'other-plugin:helper', userPins: {} }), false)
})

test('unknown parent and forced env leave it alone', () => {
  assert.equal(run({ subagentType: 'general-purpose', parentModel: 'my-custom-model' }), null)
  assert.equal(run({ subagentType: 'general-purpose', env: { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' } }), null)
  assert.equal(run({ subagentType: 'general-purpose', env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' } }), null)
})
