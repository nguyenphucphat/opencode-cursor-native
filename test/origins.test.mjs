import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cursorHistory, portable } from '../src/history.mjs'
import { Origins } from '../src/origins.mjs'
import { sessionKey } from '../src/pool.mjs'

const call = { type: 'tool-call', id: 'same', name: 'read', providerExecuted: true, input: { path: 'secret' } }
const result = { type: 'tool-result', id: 'same', name: 'read', result: { value: 'private output' } }
const assistant = (id, ...content) => ({ id, role: 'assistant', content })
const tool = (...content) => ({ role: 'tool', content, id: 'result' })
const stored = (id, providerID) => ({ id, type: 'assistant', model: { providerID },
  content: [{ type: 'tool', id: 'same', name: 'read', executed: true }] })
const mixed = cursorHistory([stored('cursor-msg', 'cursor'), stored('foreign-msg', 'openai')])
const key = sessionKey('fixture', 'test')

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cursor-origins-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('same call ID and name in two providers: convert only the Cursor message and its paired result', () => {
  const original = [assistant('cursor-msg', call), tool(result), assistant('foreign-msg', call), tool(result)]
  const out = portable(original, mixed, assert.fail)
  assert.match(out[0].content[0].text, /read, tool-call/)
  assert.match(out[1].content[0].text, /private output/)
  assert.equal(out[2], original[2])
  assert.equal(out[3], original[3])
  assert.equal(original[0].content[0].type, 'tool-call')
  assert.equal(portable(out, mixed, assert.fail), out)
})

test('later foreign result never marks an interrupted Cursor write successful', () => {
  const marked = { ...call, providerMetadata: { cursor: { native: true } } }
  const foreign = assistant('foreign-msg', call, result)
  let warnings = 0
  const out = portable([assistant('old', marked), foreign], {}, () => warnings++)
  assert.match(out[0].content[0].text, /outcome unknown/)
  assert.equal(out[1], foreign)
  assert.equal(warnings, 1)
})

test('orphan, conflicting and duplicate parts trigger one warning without replaying Cursor calls', () => {
  const foreign = assistant('foreign-msg', result)
  const messages = [assistant('cursor-msg', result, call, { ...call }, result), foreign]
  let warnings = 0
  const out = portable(messages, mixed, () => warnings++)
  assert.ok(out[0].content.every(p => p.type === 'text'))
  assert.match(out[0].content[0].text, /orphan/)
  assert.match(out[0].content[1].text, /outcome unknown/)
  assert.equal(out[1], foreign)
  assert.equal(warnings, 1)
})

test('explicitly local tools and unknown provider identities are not claimed by ID', () => {
  const local = assistant('cursor-msg', { ...call, providerExecuted: false }, { ...result, providerExecuted: false })
  const unknown = assistant('unknown', call, result)
  const messages = [local, unknown]
  assert.equal(portable(messages, cursorHistory([stored('cursor-msg', 'cursor')])), messages)
})

test('a legacy ID hint cannot claim two different calls without message IDs', () => {
  const messages = [assistant(undefined, call, result), assistant(undefined, call, result)]
  let warnings = 0
  assert.equal(portable(messages, new Set([call.id]), () => warnings++), messages)
  assert.equal(warnings, 1)
})

test('no registry writes on ordinary lookup; repeated switches reuse cached origins', async t => {
  const dir = await fixture(t)
  const cache = new Origins(dir)
  const messages = [assistant('cursor-msg', call, result)]
  await cache.lookup(key, [{ role: 'user', content: 'hello' }], assert.fail)
  await cache.lookup(key, messages, async () => mixed)
  const history = await cache.lookup(key, messages, assert.fail)
  assert.equal(history.origins.get('cursor-msg'), true)
  assert.deepEqual(await readdir(dir), [])
})

test('restore after compaction and restart with no tool ID or metadata, scoped to session', async t => {
  const dir = await fixture(t)
  await new Origins(dir).snapshot(key, mixed.origins)
  const data = await readFile(join(dir, `${key}.origins`), 'utf8')
  assert.doesNotMatch(data, /cursor-msg|foreign-msg|secret|same|private output/)
  const messages = [assistant('cursor-msg', { ...call, id: undefined }, { ...result, id: undefined })]
  const cache = new Origins(dir)
  const read = async () => cursorHistory([])
  const history = await cache.lookup(key, messages, read)
  assert.ok(portable(messages, history)[0].content.every(p => p.type === 'text'))
  const other = await cache.lookup(sessionKey('fixture', 'other'), messages, read)
  assert.equal(portable(messages, other), messages)
  const fresh = await new Origins(dir).lookup(key, messages, async () => cursorHistory([stored('cursor-msg', 'anthropic')]))
  assert.equal(portable(messages, fresh), messages)
})

test('unusable, expired and oversized snapshots cannot provide provenance', async t => {
  const dir = await fixture(t)
  const file = join(dir, `${key}.origins`)
  const records = new Map(Array.from({ length: 3000 }, (_, i) => [`msg${i}`, true]))
  await new Origins(dir).snapshot(key, records)
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(data.hashes.length, 2048)
  const messages = [assistant('msg2999', call, result)]
  for (const invalid of ['{', JSON.stringify({ ...data, hashes: data.hashes.concat('extra') }), JSON.stringify({ ...data, expires: 1 })]) {
    await writeFile(file, invalid)
    const history = await new Origins(dir).lookup(key, messages, async () => cursorHistory([]))
    assert.equal(portable(messages, history), messages)
  }
  assert.deepEqual(await readdir(dir), [])
})
