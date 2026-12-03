import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requireOpusReason } from './options.mjs'

test('requireOpusReason is true only for "true"', () => {
  assert.equal(requireOpusReason({}), false)
  assert.equal(requireOpusReason({ CLAUDE_PLUGIN_OPTION_REQUIREOPUSREASON: 'true' }), true)
  assert.equal(requireOpusReason({ CLAUDE_PLUGIN_OPTION_REQUIREOPUSREASON: 'TRUE' }), true)
  assert.equal(requireOpusReason({ CLAUDE_PLUGIN_OPTION_REQUIREOPUSREASON: '1' }), false)
})
