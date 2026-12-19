import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { chunkURL } from '../src/upstream.mjs'

// Exercise the real provider and StableKernel option mapping, stopping at the SDK.
process.env.OPENCODE_CURSOR_TRANSPORT = 'http1'
const { Agent } = await (await import(chunkURL)).loadCursorSdk()
const { createCursor } = await import('../src/provider.mjs')
const { pool } = await import('../src/pool.mjs')

for (const sandbox of [undefined, true, false]) {
  test(`SDK create and resume preserve sandbox=${sandbox}`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'cursor-sandbox-'))
    const previous = pool.dir
    pool.dir = dir
    t.after(async () => {
      pool.dispose()
      pool.dir = previous
      await rm(dir, { recursive: true, force: true })
    })
    const agent = {
      agentId: 'fixture',
      close() {},
      async send() {
        return { wait: async () => ({ status: 'finished', result: 'ok' }) }
      },
    }
    const create = t.mock.method(Agent, 'create', async () => agent)
    const resume = t.mock.method(Agent, 'resume', async () => agent)
    const model = createCursor({ apiKey: 'fixture-only', cwd: dir, sandbox }).languageModel('composer-2.5')
    const prompt = [{ role: 'user', content: [{ type: 'text', text: 'first' }] }]
    const turn = () => Array.fromAsync(model.agentRun({
      prompt, providerOptions: { cursor: { sessionID: 'test' } },
    }))
    await turn()
    pool.dispose()
    prompt.push({ role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
      { role: 'user', content: [{ type: 'text', text: 'next' }] })
    await turn()
    assert.equal(create.mock.callCount(), 1)
    assert.equal(resume.mock.callCount(), 1)
    for (const options of [create.mock.calls[0].arguments[0], resume.mock.calls[0].arguments[1]]) {
      if (sandbox === undefined) assert.equal(Object.hasOwn(options.local, 'sandboxOptions'), false)
      else assert.deepEqual(options.local.sandboxOptions, { enabled: sandbox })
    }
  })
}
