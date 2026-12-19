import assert from 'node:assert/strict'
import test from 'node:test'
import { cursorHistory, portable } from '../src/history.mjs'
import { ordered, singleSend } from '../src/stream.mjs'

const call = { type: 'tool-call', name: 'edit', id: 'abc', input: { file: 'a.txt' }, providerExecuted: true }
const result = { type: 'tool-result', name: 'edit', id: 'abc', result: { type: 'text', value: 'saved' } }
const assistant = (...content) => ({ role: 'assistant', content })
const stored = id => ({
  type: 'assistant', model: { providerID: 'cursor' },
  content: [{ type: 'tool', id, name: 'edit', state: { status: 'running' } }],
})

test('interrupted legacy Cursor write is not sent as an executable call or a successful result', () => {
  const { ids, unfinished } = cursorHistory({ data: [stored('abc')] })
  const original = [assistant(call)]
  const out = portable(original, ids)
  assert.equal(unfinished, 1)
  assert.match(out[0].content[0].text, /outcome unknown/)
  assert.equal(original[0].content[0].type, 'tool-call')
  assert.deepEqual(portable(out, ids), out)
})

test('clean up separate results while retaining ordinary paired tools', () => {
  const other = { ...call, id: 'def', providerExecuted: false }
  const otherResult = { ...result, id: 'def' }
  const out = portable([assistant(call, other), { role: 'tool', content: [result, otherResult] }], new Set(['abc']))
  assert.deepEqual(out[0].content[1], other)
  assert.deepEqual(out[1].content, [otherResult])
  assert.match(out[2].content[0].text, /saved/)
})

test('leave native tools of other providers and ambiguous IDs alone', () => {
  const original = [assistant(call, result)]
  const other = { ...stored('abc'), model: { providerID: 'openai' } }
  assert.equal(portable(original, cursorHistory([stored('abc'), other]).ids), original)
})

test('error follows dangling tool cleanup; marked results survive as text, not reasoning', async () => {
  const parts = [call, { type: 'error', error: new Error('quota') }, result, { type: 'finish' }]
  const out = await Array.fromAsync(ordered(ReadableStream.from(parts)))
  assert.deepEqual(out.map(part => part.type), ['tool-call', 'tool-result', 'error'])
  const messages = portable([assistant({ type: 'reasoning', text: 'private' }, ...out.slice(0, 2))])
  assert.deepEqual(messages[0].content.map(p => p.type), ['text', 'text'])
  assert.doesNotMatch(JSON.stringify(messages), /private/)
})

test('single-send guard prevents a second send on an uncertain failure', async () => {
  let sends = 0
  const wrapped = singleSend({ send: async () => { sends++; throw new Error('quota') } })
  await assert.rejects(wrapped.send(), /quota/)
  await assert.rejects(wrapped.send(), /suppressed/)
  assert.equal(sends, 1)
})
