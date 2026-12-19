import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { environment } from './environment.mjs'

// Exercise the actual OpenCode encoders against loopback, not production APIs.
const seen = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const payload = JSON.parse(body)
  const history = JSON.stringify(payload.input ?? payload.messages)
  const stale = /"type":"(function_call|function_call_output|tool_use|tool_result|server_tool_use)"/.test(history)
  const kept = history.includes('ALPACA-8492')
  const ok = !stale && kept
  seen.push({ path: req.url, stale, kept, notes: history.includes('Cursor history:') })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (type, fields) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
  const text = ok ? 'PORTABLE' : 'INVALID'
  if (req.url.includes('/responses')) {
    const response = { id: 'resp_fixture', model: payload.model, status: 'in_progress', output: [] }
    const item = { id: 'msg_fixture', type: 'message', role: 'assistant', content: [] }
    send('response.created', { response })
    send('response.output_item.added', { output_index: 0, item })
    send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text })
    item.content.push({ type: 'output_text', text, annotations: [] })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { ...response, status: 'completed', output: [item],
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 } } })
  } else {
    send('message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant',
      model: payload.model, content: [], usage: { input_tokens: 10, output_tokens: 0 } } })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
    send('message_stop', {})
  }
  res.end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const baseURL = `http://127.0.0.1:${server.address().port}/v1`
const dest = pkg => ({
  package: `@opencode/ai/providers/${pkg}`,
  settings: { baseURL, apiKey: 'fixture-only' },
  models: { fixture: { name: 'Local fixture', capabilities: { tools: true } } },
})
const providers = { localoa: dest('openai/responses'), localan: dest('anthropic') }
const legacy = process.argv.includes('--legacy')
const options = environment(legacy ? 'baseline' : 'native', false, providers)
let id
async function step(model, prompt, expected) {
  const args = ['run', '--standalone', '--format', 'json', '-m', model,
    ...(id ? ['-s', id] : ['--title', 'Local switch test']), prompt]
  const { stdout, stderr, killed } = await promisify(execFile)('opencode', args, { ...options, timeout: 25_000 })
    .catch(error => error)
  const events = stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const answer = events.filter(e => e.type === 'text').map(e => e.part.text).join('')
  const error = events.find(e => e.type === 'error')?.error?.message
  if (!id) id = events[0]?.sessionID
  assert.ok(id && events.length && events.every(e => e.sessionID === id), stderr || 'Session mismatch')
  if (expected === null) {
    const sends = readFileSync(options.env.CURSOR_MOCK_COUNTS, 'utf8').split('S').length - 2
    console.log('Failed-turn SDK sends:', sends)
    if (legacy && killed && sends > 1) {
      console.log('Legacy request still retrying at 25s cutoff; testing recovery from that session.')
      return
    }
    assert.match(error ?? '', /simulated quota/)
    if (!legacy) assert.equal(sends, 1)
  } else {
    assert.ok(!killed && !error)
    assert.equal(answer.trim(), expected, error || stderr || JSON.stringify(seen))
  }
  console.log(model, expected ?? 'simulated interruption')
}
try {
  await step('cursor/composer-2.5', 'Read fixture.txt', 'ALPACA-8492')
  await step('cursor/composer-2.5', 'INTERRUPT_FIXTURE', null)
  if (legacy) {
    const path = join(options.env.XDG_CONFIG_HOME, 'opencode/opencode.json')
    const config = JSON.parse(readFileSync(path, 'utf8'))
    config.plugins[1] = fileURLToPath(new URL('../', import.meta.url))
    writeFileSync(path, JSON.stringify(config))
  }
  await step('localoa/fixture', 'Continue after the interruption.', 'PORTABLE')
  await step('localan/fixture', 'Continue after the switch.', 'PORTABLE')
  assert.equal(seen.length, 2)
  assert.ok(seen[0].path.includes('/responses') && seen[1].path.includes('/messages'))
  assert.ok(seen.every(request => request.notes && !request.stale && request.kept))
  await step('cursor/composer-2.5', 'Return to Cursor.', 'READY')
  console.log(seen)
} finally {
  server.close()
}
