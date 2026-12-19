import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPool, digest, sessionKey } from '../src/pool.mjs'

const first = [{ role: 'user', content: 'private prompt' }]
const second = [...first, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'next' }]
const key = sessionKey('/sample', 'session')
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cursor-native-'))
  const pool = new AgentPool(dir)
  t.after(async () => {
    pool.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const stats = { opens: 0, closes: 0 }
  const args = {
    key, scope: 'account/model/cwd',
    async acquire(agentId) {
      stats.opens++
      return {
        resumed: !!agentId, agent: { agentId: agentId ?? 'new-agent' },
        release() { stats.closes++ },
      }
    },
    async *send(agent, route) { yield route },
  }
  const turn = (prompt, extra) => Array.fromAsync(pool.run({ ...args, prompt, ...extra }))
  return { pool, stats, args, turn }
}

test('keep one agent for follow-up, release on reset, never persist prompt', async t => {
  const { pool, stats, turn } = await fixture(t)
  assert.deepEqual(await turn(first), ['cold'])
  assert.deepEqual(await turn(second), ['warm'])
  assert.equal(stats.opens, 1)
  assert.doesNotMatch(await readFile(pool.file(key), 'utf8'), /private prompt/)
  await pool.reset(key)
  assert.equal(stats.closes, 1)
  assert.equal(await pool.status(key), 'cold')
})

test('restart resumes a matching conversation', async t => {
  const { pool, turn } = await fixture(t)
  await turn(first)
  pool.dispose()
  assert.deepEqual(await turn(second), ['resume'])
})

test('warm hash remains compatible with full JSON checkpoints, including unicode and tool turns', async t => {
  const { pool, turn } = await fixture(t)
  await turn(first)
  const prompt = [...first]
  for (let i = 0; i < 8; i++) {
    prompt.push({ role: 'assistant', content: [{ type: 'text', text: 'đã xong 🔧' }] },
      { role: 'tool', content: [{ id: `tool${i}`, result: ['a', '"', { ok: true }] }] },
      { role: 'user', content: `tiếp ${i}` })
    if (i === 4) pool.dispose()
    assert.deepEqual(await turn(prompt), [i === 4 ? 'resume' : 'warm'])
    const record = JSON.parse(await readFile(pool.file(key), 'utf8'))
    assert.equal(record.prefix, digest(prompt))
  }
})

test('deleted disk checkpoint cannot be revived by a warm handle', async t => {
  const { pool, turn } = await fixture(t)
  await turn(first)
  await rm(pool.file(key))
  assert.deepEqual(await turn(second), ['cold'])
})

test('changed history, model, or additional foreign turns force replay', async t => {
  const { turn } = await fixture(t)
  await turn(first)
  assert.deepEqual(await turn(second, { scope: 'different' }), ['cold'])
  await turn(first)
  assert.deepEqual(await turn([{ ...first[0], content: 'changed' }, ...second.slice(1)]), ['cold'])
  await turn(first)
  assert.deepEqual(await turn([...second, ...second.slice(1)]), ['cold'])
})

test('failed run invalidates the lease and cannot be resumed', async t => {
  const { pool, stats, turn } = await fixture(t)
  await turn(first)
  await assert.rejects(turn(second, { async *send() { throw new Error('quota') } }), /quota/)
  assert.equal(await pool.status(key), 'cold')
  assert.equal(stats.closes, 1)
  assert.deepEqual(await turn(second), ['cold'])
})

test('reject overlapping turns and discard an abandoned generator', async t => {
  const { pool, stats, args, turn } = await fixture(t)
  const active = pool.run({ ...args, prompt: first })
  await active.next()
  await assert.rejects(turn(first), /already running/)
  await active.return()
  assert.equal(stats.closes, 1)
  assert.equal(await pool.status(key), 'cold')
})

test('aborting a warm stream never commits a checkpoint', async t => {
  const { pool, stats, turn } = await fixture(t)
  await turn(first)
  const controller = new AbortController()
  await assert.rejects(turn(second, {
    signal: controller.signal,
    async *send() { yield 'partial'; controller.abort() },
  }), { name: 'AbortError' })
  assert.equal(await pool.status(key), 'cold')
  assert.equal(stats.closes, 1)
})

test('evicted agents release their handles and keep only resumable checkpoints', async t => {
  const { pool, stats, turn } = await fixture(t)
  pool.limit = 1
  await turn(first)
  await turn(first, { key: sessionKey('/sample', 'another') })
  assert.equal(stats.closes, 1)
  assert.equal(await pool.status(key), 'checkpoint')
  assert.deepEqual(await turn(second), ['resume'])
})
