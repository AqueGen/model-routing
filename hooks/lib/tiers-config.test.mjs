import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { isAboveSession, tierOf } from './tiers.mjs'
import { configDir } from './config.mjs'

test('tierOf keeps the ladder', () => {
  assert.deepEqual(['fable-1', 'mythos-1', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5', 'claude-x-9', null].map(tierOf), [4, 4, 3, 2, 1, null, null])
})

test('isAboveSession is true only when both rank and ran is higher', () => {
  assert.equal(isAboveSession('claude-opus-5-5', 'claude-sonnet-5-5'), true)
  assert.equal(isAboveSession('claude-sonnet-5-5', 'claude-opus-5-5'), false)
  assert.equal(isAboveSession('claude-sonnet-5-5', 'claude-sonnet-5-5'), false)
  assert.equal(isAboveSession('claude-x-9', 'claude-sonnet-5-5'), false)
  assert.equal(isAboveSession('claude-opus-5-5', 'claude-x-9'), false)
  assert.equal(isAboveSession(null, 'claude-sonnet-5-5'), false)
  assert.equal(isAboveSession('claude-opus-5-5', null), false)
  assert.equal(isAboveSession('claude-fable-1', 'claude-mythos-1'), false)
})

test('configDir honours CLAUDE_CONFIG_DIR', () => {
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = tmpdir()
  try { assert.equal(configDir(), tmpdir()) } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prev
  }
})
