import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { sessionKey } from '../src/pool.mjs'
import { environment } from './environment.mjs'

const options = environment('native')
options.env.OPENCODE_SERVER_PASSWORD = randomUUID()
const server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], options)
server.stderr.resume()
const timeout = setTimeout(() => server.kill(), 40_000)
try {
  let url
  for await (const line of createInterface({ input: server.stdout })) {
    url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (url) break
  }
  assert.ok(url, 'Fixture server did not start')
  const cli = async (...args) => (await promisify(execFile)('opencode', [...args, '--server', url], {
    ...options, timeout: 15_000,
  })).stdout
  const events = await cli('run', '--format', 'json', '-m', 'cursor/composer-2.5', '--title', 'Fixture', 'Read fixture.txt')
  const id = JSON.parse(events.split('\n')[0]).sessionID
  assert.ok(events.includes('ALPACA-8492') && id)
  const file = join(options.env.XDG_CACHE_HOME, 'opencode-cursor-native', `${sessionKey(options.cwd, id)}.origins`)
  await assert.rejects(readFile(file), { code: 'ENOENT' })
  await cli('api', 'POST', `/api/session/${id}/compact`, '-d', '{}')
  await cli('api', 'POST', `/api/experimental/session/${id}/wait`)
  const snapshot = await readFile(file, 'utf8')
  assert.equal(JSON.parse(snapshot).hashes.length, 1)
  assert.doesNotMatch(snapshot, /ALPACA|fixture|msg_|ses_|call_/)
  console.log('Compaction saved one hashed Cursor origin; no sidecar file on the regular turn.')
} finally {
  clearTimeout(timeout)
  server.kill()
}
