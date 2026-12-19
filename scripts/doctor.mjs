import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { environment } from './environment.mjs'

// Each call uses a new OpenCode process, so the journal must survive restarts.
const options = environment('native')
delete options.env.CURSOR_RIPGREP_PATH
delete options.env.CURSOR_TREE_SITTER_VENDOR_DIR
delete options.env.CURSOR_NATIVE_LOG_ERRORS
const cli = (...args) => execFileSync('opencode', [...args, '--standalone'], {
  ...options, encoding: 'utf8', timeout: 20_000,
})
const api = (method, path, body) => {
  const result = cli('api', method, `/api/session${path}`, ...(body ? ['-d', JSON.stringify(body)] : []))
  return result.trim() && JSON.parse(result).data
}
const command = (id, name, text = '') => {
  api('POST', `/${id}/command`, { name: `cursor-${name}`, text })
  return api('GET', `/${id}/inbox`).at(-1).payload.text
}
const output = cli('run', '--title', 'Mock only', '-m', 'cursor/composer-2.5', '--format', 'json', 'SEARCH_ERROR_FIXTURE')
const events = output.trim().split('\n').map(line => JSON.parse(line))
const id = events[0].sessionID
assert.ok(events.some(e => e.part?.text === 'READY'), 'Tool failure should not fail the turn')
const log = readFileSync(join(options.env.XDG_STATE_HOME, 'opencode-cursor-native/errors.jsonl'), 'utf8')
assert.doesNotMatch(log, /PRIVATE|SEARCH_ERROR_FIXTURE|local-test-only|ses_/)
const row = JSON.parse(log.trim())
assert.equal(row.code, 'RIPGREP')
const report = command(id, 'doctor')
console.log(report)
assert.match(report, /text search \+ file glob passed/)
assert.match(report, /Bash sample parsed/)
assert.match(report, /1 Cursor tool IDs, 0 unfinished, 1 failed/)
assert.match(command(id, 'errors', 'history grep'), /RIPGREP tool\/grep/)
assert.match(command(id, 'errors', 'this grep'), /RIPGREP tool\/grep/)
assert.match(command(id, 'errors', 'sandbox'), /No matching/)
const other = api('POST', '', { title: 'Fresh', location: { directory: options.cwd } }).id
assert.match(command(other, 'errors', 'this'), /No matching/)
assert.match(command(other, 'errors', row.ref), /RIPGREP tool\/grep/)
assert.match(command(id, 'repair'), /No tools replayed/)
assert.equal(readFileSync(options.env.CURSOR_MOCK_COUNTS, 'utf8'), 'CS')
console.log('Doctor, repair and filtered error history passed with one mock send and no live requests.')
