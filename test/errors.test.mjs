import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { classify, errorReport, historyReport, recordError } from '../src/errors.mjs'
import { cursorHistory } from '../src/history.mjs'

const cwd = '/private/project'
const id = 'private-session'
const run = { cwd, sessionID: id, phase: 'run', error: new Error('quota') }

function journal(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cursor-errors-'))
  const { XDG_STATE_HOME, CURSOR_NATIVE_LOG_ERRORS } = process.env
  process.env.XDG_STATE_HOME = dir
  delete process.env.CURSOR_NATIVE_LOG_ERRORS
  t.after(() => {
    for (const [key, value] of Object.entries({ XDG_STATE_HOME, CURSOR_NATIVE_LOG_ERRORS })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(dir, { recursive: true, force: true })
  })
  return join(dir, 'opencode-cursor-native', 'errors.jsonl')
}

test('records only allowlisted fields and searches by project, session, date, ref and code', t => {
  const file = journal(t)
  const ref = recordError({ ...run, phase: 'tool', tool: 'private-server/private-tool',
    error: { message: 'Ripgrep path not configured. Bearer SECRET /private/file' } })
  recordError({ ...run, sessionID: 'another' })
  recordError({ ...run, cwd: '/elsewhere', error: 'sandbox' })
  const data = readFileSync(file, 'utf8')
  assert.doesNotMatch(data, /private|SECRET|Bearer|elsewhere|another/)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const report = errorReport(cwd, id)
  assert.doesNotMatch(report, /SANDBOX/)
  assert.ok(report.indexOf('QUOTA') < report.indexOf('RIPGREP'))
  const date = JSON.parse(data.split('\n')[0]).time.slice(0, 10)
  assert.match(errorReport(cwd, id, `this ${date} ${ref} ripgrep`), /RIPGREP tool\/other/)
  assert.match(errorReport(cwd, id, 'this quota'), /No matching/)
})

test('journal rotates, retains one backup, skips partial lines and limits results', t => {
  const file = journal(t)
  const ref = recordError(run)
  appendFileSync(file, 'x'.repeat(256 * 1024))
  for (let i = 0; i < 12; i++) recordError(run)
  assert.ok(existsSync(`${file}.1`))
  assert.equal(errorReport(cwd, id).split('\n').length, 10)
  assert.match(errorReport(cwd, id, ref), /QUOTA/)
  appendFileSync(file, '\n{"broken"')
  assert.match(errorReport(cwd, id), /QUOTA/)
})

test('logging can be disabled and disk errors never break a run', t => {
  const file = journal(t)
  process.env.CURSOR_NATIVE_LOG_ERRORS = '0'
  assert.equal(recordError(run), undefined)
  assert.equal(existsSync(file), false)
  assert.match(errorReport(cwd, id), /disabled/)
  delete process.env.CURSOR_NATIVE_LOG_ERRORS
  writeFileSync(join(process.env.XDG_STATE_HOME, 'opencode-cursor-native'), 'not a directory')
  assert.equal(recordError(run), undefined)
  assert.match(errorReport(cwd, id), /unreadable/)
})

test('older sessions: inspect only Cursor failures, without backfilling the journal', t => {
  const file = journal(t)
  const msg = (providerID, message) => ({ type: 'assistant', model: { providerID },
    content: [{ type: 'tool', name: 'grep', id: providerID, state: { status: 'error', error: { message } } }] })
  const { failures } = cursorHistory([msg('cursor', 'Ripgrep path not configured. SECRET'), msg('openai', 'sandbox')])
  const report = historyReport(failures, '')
  assert.match(report, /RIPGREP tool\/grep/)
  assert.doesNotMatch(report, /SECRET|SANDBOX/)
  assert.equal(existsSync(file), false)
})

test('recognizes wrapped provider errors without persisting their messages', () => {
  assert.equal(classify(new Error('send failed', { cause: { status: 429 } })), 'QUOTA')
  assert.equal(classify(new Error('Local SDK sandboxing was requested')), 'SANDBOX')
  assert.equal(classify({ code: 'ECONNRESET' }), 'NETWORK')
  assert.equal(classify({ status: 401 }), 'AUTH')
  assert.equal(classify(new Error('something else')), 'UNKNOWN')
})
