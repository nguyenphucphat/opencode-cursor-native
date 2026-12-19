import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { checkHelpers } from '../src/doctor.mjs'
import { configureHelpers, discover, executable, hasParser } from '../src/runtime.mjs'

test('bundled search and shell parsing work without PATH or a model', async () => {
  const assets = discover()
  const env = {}
  configureHelpers(env, assets)
  assert.ok(executable(env.CURSOR_RIPGREP_PATH))
  assert.ok(hasParser(env.CURSOR_TREE_SITTER_VENDOR_DIR))
  const checks = await checkHelpers(assets, env)
  assert.deepEqual(checks.slice(0, 2).map(([level]) => level), ['OK', 'OK'], JSON.stringify(checks))
})

test('missing optional package is diagnosed without inventing paths or weakening sandbox policy', async () => {
  const env = {}
  configureHelpers(env, {})
  assert.deepEqual(env, {})
  const checks = await checkHelpers({}, env)
  assert.deepEqual(checks.map(c => c[0]), ['FAIL', 'WARN', 'WARN'])
  assert.deepEqual(checks.slice(0, 2).map(c => c[2]), ['RIPGREP', 'PARSER'])
})

test('preserve invalid explicit overrides, flag them, and repair missing values only', async () => {
  const assets = discover()
  const env = { CURSOR_RIPGREP_PATH: './rg', CURSOR_TREE_SITTER_VENDOR_DIR: join(assets.root, 'missing') }
  configureHelpers(env, assets)
  assert.equal(env.CURSOR_RIPGREP_PATH, './rg')
  assert.equal(env.CURSOR_TREE_SITTER_VENDOR_DIR, join(assets.root, 'missing'))
  const checks = await checkHelpers(assets, env)
  assert.deepEqual(checks.slice(0, 2).map(c => c[2]), ['RIPGREP', 'PARSER'])
  delete env.CURSOR_RIPGREP_PATH
  configureHelpers(env, assets)
  assert.equal(env.CURSOR_RIPGREP_PATH, assets.rg)
})

test('doctor never runs external executables or loads external native bindings', async () => {
  const assets = discover()
  const checks = await checkHelpers({}, {
    CURSOR_RIPGREP_PATH: process.execPath, CURSOR_TREE_SITTER_VENDOR_DIR: assets.vendor,
  })
  assert.match(checks[0][1], /not run/)
  assert.match(checks[1][1], /not loaded/)
})
