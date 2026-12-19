import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import * as previous from '../.bench/previous-013/src/history.mjs'
import { AgentPool as PreviousPool } from '../.bench/previous-013/src/pool.mjs'
import { AgentPool, sessionKey } from '../src/pool.mjs'
import { cursorHistory, portable } from '../src/history.mjs'
import { Origins } from '../src/origins.mjs'

// Isolate the plugin from the CLI startup and network latency. Alternate
// which version goes first and keep the same prompt and tool data for both.
const key = sessionKey('/fixture', 'bench')
const dir = await mkdtemp('.bench/perf-')
const samples = new Map()
function record(name, ms) {
  if (!samples.has(name)) samples.set(name, [])
  samples.get(name).push(ms)
}

async function warm() {
  const prompt = [{ role: 'user', content: 'start' }]
  const arms = [
    ['0.1.3', new PreviousPool(join(dir, 'previous'))],
    ['0.1.4', new AgentPool(join(dir, 'native'))],
  ]
  for (let i = 0; i <= 300; i++) {
    for (const [version, pool] of arms) {
      const start = performance.now()
      const routes = await Array.fromAsync(pool.run({
        key, scope: 'fixture', prompt,
        acquire: async () => ({ agent: { agentId: 'fake' }, release() {} }),
        async *send(agent, route) {
          if (i) record(`${version} before send`, performance.now() - start)
          yield route
        },
      }))
      if (i) record(`${version} incl. checkpoint`, performance.now() - start)
      assert.deepEqual(routes, [i ? 'warm' : 'cold'])
    }
    arms.reverse()
    prompt.push({ role: 'assistant', content: 'a'.repeat(600) }, { role: 'user', content: 'next' })
  }
  for (const [, pool] of arms) pool.dispose()
}

async function switching() {
  const stored = []
  const messages = []
  for (let i = 0; i < 500; i++) {
    const id = `tool${i}`
    stored.push({ id: `msg${i}`, type: 'assistant', model: { providerID: 'cursor' },
      content: [{ type: 'tool', id, name: 'read', state: { status: 'completed' } }] })
    messages.push({ id: `msg${i}`, role: 'assistant', content: [
      { type: 'tool-call', name: 'read', id, input: { path: 'fixture.txt' }, providerExecuted: true },
      { type: 'tool-result', name: 'read', id, result: { type: 'text', value: 'a'.repeat(200) }, providerExecuted: true },
    ] })
  }
  const origins = new Origins(dir)
  const reads = [0, 0]
  const arms = [
    ['0.1.3', () => {
      reads[0]++
      return previous.portable(messages, previous.cursorHistory(stored).ids)
    }],
    ['0.1.4', async () => {
      const history = await origins.lookup(key, messages, () => {
        reads[1]++
        return cursorHistory(stored)
      })
      return portable(messages, history, assert.fail)
    }],
  ]
  for (let i = 0; i < 220; i++) {
    const results = []
    for (const [version, project] of arms) {
      const start = performance.now()
      const output = await project()
      if (i >= 20) record(`${version} project 500 tool pairs`, performance.now() - start)
      results.push(output)
    }
    if (i === 0 || i === 219) assert.deepEqual(...results)
    arms.reverse()
  }
  assert.deepEqual(reads, [220, 1])
  console.log('Context reads including 20 warmups (in-memory only):', reads)
}

try {
  await warm()
  await switching()
  for (const [name, values] of samples) {
    values.sort((a, b) => a - b)
    const percentile = p => values[Math.ceil(values.length * p) - 1].toFixed(3)
    console.log(`${name}: n=${values.length}, median=${percentile(0.5)}ms, p95=${percentile(0.95)}ms`)
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
