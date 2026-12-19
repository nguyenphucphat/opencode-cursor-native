import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chunkURL } from '../../src/upstream.mjs'

// Test process only. No artificial sleep, inference, or remote model requests.
const memory = new Map()
function agent(agentId, options) {
  const counter = process.env.CURSOR_MOCK_COUNTS
  appendFileSync(counter, agentId ? 'R' : 'C')
  const id = agentId ?? randomUUID()
  return {
    agentId: id,
    close() {},
    async send({ text }, { onDelta }) {
      appendFileSync(counter, 'S')
      const last = text.split('\n').at(-1).trim()
      let answer = 'READY'
      if (last.includes('followed by -2')) answer = `${memory.get(id)}-2`
      if (last.includes('Repeat the value')) answer = memory.get(id) ?? 'NO_CONTEXT'
      if (last.includes('SEARCH_ERROR_FIXTURE')) {
        if (!process.env.CURSOR_RIPGREP_PATH || !process.env.CURSOR_TREE_SITTER_VENDOR_DIR) {
          throw new Error('Missing helper configuration at SDK send')
        }
        const callId = `call_${randomUUID()}`
        const toolCall = { type: 'grep', args: { pattern: 'PRIVATE_PATTERN' } }
        onDelta({ update: { type: 'tool-call-started', callId, toolCall } })
        toolCall.result = { status: 'error', error: { message: 'Ripgrep path not configured. PRIVATE_ERROR' } }
        onDelta({ update: { type: 'tool-call-completed', callId, toolCall } })
      }
      const fail = last.includes('INTERRUPT_FIXTURE')
      if (last.includes('Read fixture.txt') || fail) {
        const callId = `call_${randomUUID()}`
        const toolCall = { type: 'read', args: { path: 'fixture.txt' } }
        onDelta({ update: { type: 'tool-call-started', callId, toolCall } })
        if (fail) return { wait: async () => ({ status: 'error', result: 'simulated quota' }) }
        answer = readFileSync(join(options.local.cwd, 'fixture.txt'), 'utf8').trim()
        toolCall.result = { status: 'success', value: { content: answer } }
        onDelta({ update: { type: 'tool-call-completed', callId, toolCall } })
      }
      memory.set(id, answer)
      onDelta({ update: { type: 'text-delta', text: answer } })
      return { wait: async () => ({ status: 'finished', result: answer }), cancel() {} }
    },
  }
}

export default {
  id: 'cursor-fixture-only',
  async setup(ctx) {
    if (process.env.CURSOR_API_KEY !== 'local-test-only' || !process.env.CURSOR_MOCK_COUNTS) {
      throw new Error('The mock is only for isolated benchmarks.')
    }
    const { loadCursorSdk, FALLBACK_MODELS } = await import(chunkURL)
    const { Agent, Cursor } = await loadCursorSdk()
    Cursor.models.list = async () => FALLBACK_MODELS ?? [{ id: 'composer-2.5', displayName: 'Fixture' }]
    Agent.create = async options => agent(null, options)
    Agent.resume = async (id, options) => agent(id, options)
    await ctx.session.hook('title', event => { event.result = 'Fixture' })
  },
}
