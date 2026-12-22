import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultModelFor as d, isUnpinned } from './spawn-default.mjs'

const opus = 'claude-opus-5-5'
const base = { source: 'built-in', parentModel: opus, userPins: {}, env: {} }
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
  for (const source of ['user', 'userSettings']) {
    assert.equal(run({ source, subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': { model: 'sonnet' } } }), null)
    assert.equal(run({ source, subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': { inherit: true } } }), 'sonnet')
    assert.equal(run({ source, subagentType: 'ui-reviewer', userPins: { 'ui-reviewer': {} } }), 'sonnet')
  }
})

test('built-ins with their own model and unknown agents are left alone', () => {
  assert.equal(run({ subagentType: 'claude-code-guide' }), null)
  assert.equal(run({ subagentType: 'web-fetch' }), null)
  assert.equal(run({ subagentType: 'statusline-setup' }), null)
  assert.equal(run({ subagentType: 'pre-push-reviewer', source: undefined }), null)
  assert.equal(run({ subagentType: 'Plan' }), 'sonnet')
})

test('a workflow agent with no type is unpinned only inside a workflow', () => {
  const wf = { subagentType: 'workflow-subagent', source: undefined, workflow: { runId: 'wf_1', agentIndex: 1 } }
  assert.equal(run(wf), 'sonnet')
  assert.equal(run({ ...wf, parentModel: 'claude-sonnet-5-6' }), null)
  assert.equal(run({ ...wf, model: 'inherit' }), null)
  assert.equal(run({ ...wf, source: 'userSettings' }), null)
  assert.equal(run({ ...wf, workflow: undefined }), null)
  assert.equal(run({ ...wf, subagentType: 'Explore', source: 'built-in' }), 'haiku')
  assert.equal(run({ ...wf, subagentType: 'model-routing:scout', source: 'plugin' }), null)
})

test('the workflow variable turns the default off for workflow agents only', () => {
  const env = { CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL: 'inherit' }
  assert.equal(run({ subagentType: 'workflow-subagent', source: undefined, workflow: {}, env }), null)
  assert.equal(run({ subagentType: 'general-purpose', env }), 'sonnet')
})

test('plugin agents are pinned', () => {
  assert.equal(run({ subagentType: 'model-routing:scout', source: 'plugin' }), null)
  assert.equal(isUnpinned({ subagentType: 'other-plugin:helper', source: 'plugin', userPins: {} }), false)
})

test('the resolved source decides, not the name', () => {
  const unpinnedUser = { ui: {}, 'general-purpose': {} }
  assert.equal(run({ subagentType: 'ui', source: 'projectSettings', userPins: unpinnedUser }), null)
  assert.equal(run({ subagentType: 'ui', source: 'project', userPins: unpinnedUser }), null)
  assert.equal(run({ subagentType: 'general-purpose', source: 'user', userPins: { 'general-purpose': { model: 'opus' } } }), null)
  assert.equal(run({ subagentType: 'general-purpose', source: 'user', userPins: unpinnedUser }), 'sonnet')
  assert.equal(run({ subagentType: 'general-purpose', source: 'projectSettings' }), null)
  assert.equal(run({ subagentType: 'general-purpose', source: undefined }), null)
  assert.equal(run({ subagentType: 'ui', source: 'built-in', userPins: unpinnedUser }), null)
})

test('unknown parent and forced env leave it alone', () => {
  assert.equal(run({ subagentType: 'general-purpose', parentModel: 'my-custom-model' }), null)
  for (const env of [{ CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' }, { CLAUDE_CODE_SUBAGENT_MODEL: 'inherit' }, { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' }, { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '0' }]) {
    assert.equal(run({ subagentType: 'general-purpose', env }), null)
  }
})
