import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, autoMode, defaultConfig, offConfig, parseConfig } from './config-core.mjs'

test('empty, invalid and non-object input turn routing off; an empty object gives the defaults', () => {
  for (const text of ['', '{not json', 'null', '5', '"x"', '[1]']) assert.deepEqual(parseConfig(text), offConfig(), text)
  assert.equal(offConfig().isOn, false)
  assert.deepEqual(parseConfig('{}'), DEFAULT_CONFIG)
  assert.equal(DEFAULT_CONFIG.mode, 'balanced')
  assert.equal(DEFAULT_CONFIG.manualMode, 'balanced')
  assert.equal(DEFAULT_CONFIG.isOn, true)
  assert.equal(DEFAULT_CONFIG.autoSwitch, false)
})

test('an old config with only bareDispatch keeps it and gets the new defaults', () => {
  assert.deepEqual(parseConfig('{"bareDispatch":"deny"}'), { ...defaultConfig(), bareDispatch: 'deny' })
})

test('valid new fields are read; manualMode defaults to mode', () => {
  const c = parseConfig(JSON.stringify({ isOn: false, mode: 'strict', autoSwitch: true, showStats: false, redirect: { a: 'b' } }))
  assert.deepEqual(c, { ...defaultConfig(), isOn: false, mode: 'strict', manualMode: 'strict', autoSwitch: true, showStats: false, redirect: { a: 'b' } })
  assert.equal(parseConfig('{"mode":"economy","manualMode":"quality"}').manualMode, 'quality')
})

test('each wrong-typed field falls back on its own', () => {
  const c = parseConfig(JSON.stringify({ isOn: 'yes', mode: 'turbo', manualMode: 5, autoSwitch: 1, showStats: 'no',redirect: ['x'], bareDispatch: 'deny' }))
  assert.deepEqual(c, { ...defaultConfig(), bareDispatch: 'deny' })
  assert.deepEqual(parseConfig('{"redirect":{"a":"b","c":5}}').redirect, { a: 'b' })
  assert.equal(parseConfig('{"mode":"strict","manualMode":"nope"}').manualMode, 'strict')
})

test('fallback parses to unique non-empty strings in order, else []', () => {
  assert.deepEqual(parseConfig('{}').fallback, [])
  assert.deepEqual(parseConfig('{"fallback":"a"}').fallback, [])
  assert.deepEqual(parseConfig('{"fallback":{"a":1}}').fallback, [])
  assert.deepEqual(parseConfig('{"fallback":["a",5,"",null,"b","a"]}').fallback, ['a', 'b'])
})

test('autoMode: pressure raises strictness, never loosens, off or unknown keeps manual', () => {
  const on = (manualMode, autoSwitch = true) => ({ ...defaultConfig(), manualMode, autoSwitch })
  assert.equal(autoMode(on('balanced'), 79), 'balanced')
  assert.equal(autoMode(on('balanced'), 80), 'economy')
  assert.equal(autoMode(on('balanced'), 89), 'economy')
  assert.equal(autoMode(on('balanced'), 90), 'strict')
  assert.equal(autoMode(on('balanced'), null), 'balanced')
  assert.equal(autoMode(on('strict'), 85), 'strict')
  assert.equal(autoMode(on('balanced', false), 95), 'balanced')
  assert.equal(autoMode(on('quality'), 85), 'economy')
})
