import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { digest, sessionKey } from './pool.mjs'
import { version } from './runtime.mjs'

const reasons = {
  RIPGREP: 'Search helper missing or failed. Run /cursor-doctor.',
  PARSER: 'Shell parser unavailable. Check the native SDK package.',
  SANDBOX: 'Sandbox initialization failed. Check host support and policy.',
  AUTH: 'Check the Cursor connection or API key.',
  QUOTA: 'Quota or rate limit reached. Check usage before retrying.',
  BUSY: 'Wait for the active run or interrupt it first.',
  NETWORK: 'Connection failed or stalled. Verify side effects before retrying.',
  PERMISSION: 'Access denied. Check permissions and sandbox policy.',
  NOT_FOUND: 'File or executable not found.',
  CANCELLED: 'Run stopped. Verify any pending writes.',
  HISTORY: 'Unpaired or conflicting tool history. Check /cursor-doctor before retrying.',
  TOOL: 'Tool failed. Inspect the corresponding tool card.',
  UNKNOWN: 'Unclassified failure. Check the original error at this time.',
}

export function classify(error) {
  const cause = error?.cause ?? error
  const status = cause?.status ?? cause?.statusCode
  const text = [cause?.name, cause?.code, cause?.message, error?.message,
    typeof error === 'string' ? error : ''].join(' ').slice(0, 4096)
  if (/ripgrep|configureRipgrepPath|spawn rg\b/i.test(text)) return 'RIPGREP'
  if (/tree[- ]sitter|shell-parser/i.test(text)) return 'PARSER'
  if (/sandbox/i.test(text)) return 'SANDBOX'
  if (status === 429 || /\b429\b|quota|rate.?limit|usage limit/i.test(text)) return 'QUOTA'
  if (status === 401 || /\b401\b|authentication|api key|unauthorized/i.test(text)) return 'AUTH'
  if (/already running|agentbusy|cursor is running/i.test(text)) return 'BUSY'
  if (/network|econn|timed? ?out|stalled|fetch failed|enotfound/i.test(text)) return 'NETWORK'
  if (status === 403 || /eacces|eperm|permission denied/i.test(text)) return 'PERMISSION'
  if (/enoent|no such file/i.test(text)) return 'NOT_FOUND'
  if (/cancelled|aborterror/i.test(text)) return 'CANCELLED'
  return 'UNKNOWN'
}

const tools = new Set(['grep', 'glob', 'search', 'read', 'write', 'edit', 'delete', 'shell', 'task', 'mcp', 'ls'])
const toolLabel = tool => tools.has(tool) ? tool : 'other'
const toolCode = error => {
  const code = classify(error)
  return code === 'UNKNOWN' ? 'TOOL' : code
}
const phases = new Set(['startup', 'acquire', 'run', 'tool', 'subagent', 'switch', 'doctor', 'command'])
const maxBytes = 256 * 1024
const disabled = () => process.env.CURSOR_NATIVE_LOG_ERRORS === '0'
const folder = () => {
  const base = process.env.XDG_STATE_HOME
  return join(base && isAbsolute(base) ? base : join(homedir(), '.local', 'state'), 'opencode-cursor-native')
}
const filename = () => join(folder(), 'errors.jsonl')
const session = (cwd, id) => id ? sessionKey(cwd, id).slice(0, 12) : 'none'

// Only allowlisted labels and opaque references reach disk. In particular, never
// serialize a thrown object, an MCP name, a command, or the SDK tool result.
export function recordError({ cwd, sessionID, phase, tool, error, code }) {
  if (disabled()) return
  try {
    const reason = Object.hasOwn(reasons, code) ? code : tool ? toolCode(error) : classify(error)
    const row = {
      time: new Date().toISOString(), ref: randomUUID().slice(0, 8), version,
      project: digest(cwd).slice(0, 12), session: session(cwd, sessionID),
      phase: phases.has(phase) ? phase : 'run', code: reason,
      tool: tool ? toolLabel(tool) : undefined,
    }
    const file = filename()
    mkdirSync(folder(), { recursive: true, mode: 0o700 })
    if (statSync(file, { throwIfNoEntry: false })?.size >= maxBytes) renameSync(file, `${file}.1`)
    appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 })
    return row.ref
  } catch {
    // An unavailable disk must never change the outcome of a tool or a turn.
  }
}

// For sessions predating the journal, inspect only failed cards still in
// context. Do not persist them or make them look like fresh incidents.
export function historyReport(failures, query) {
  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = []
  for (const part of failures.toReversed()) {
    const time = new Date(part.time?.completed ?? NaN)
    const code = toolCode(part.state.error)
    const label = `${Number.isFinite(+time) ? time.toISOString() : 'Earlier'} ${code} tool/${toolLabel(part.name)}`
    if (!terms.every(term => label.toLowerCase().includes(term))) continue
    matches.push(`${label} — ${reasons[code]}`)
    if (matches.length === 10) break
  }
  return matches.join('\n') || 'No matching failed Cursor tools in the active context.'
}

export function errorReport(cwd, sessionID, query = '', limit = 10) {
  if (disabled()) return 'Local error logging is disabled (CURSOR_NATIVE_LOG_ERRORS=0).'
  const project = digest(cwd).slice(0, 12)
  const current = session(cwd, sessionID)
  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = []
  const file = filename()
  for (const path of [file, `${file}.1`]) {
    let lines
    try {
      lines = readFileSync(path, 'utf8').split('\n').reverse()
    } catch (error) {
      if (error.code === 'ENOENT') continue
      return 'Local error journal is unreadable. Check state directory permissions.'
    }
    for (const line of lines) {
      if (!line) continue
      try {
        const row = JSON.parse(line)
        if (row.project !== project || !Object.hasOwn(reasons, row.code)) continue
        const label = `${row.time} #${row.ref} ${row.code} ${row.phase}${row.tool ? '/' + row.tool : ''} session:${row.session} v${row.version}`
        if (!/^[a-zA-Z0-9 .:/#-]+$/.test(label) || label.length > 160) continue
        if (terms.every(term => term === 'this' ? row.session === current : label.toLowerCase().includes(term))) {
          matches.push(`${label} — ${reasons[row.code]}`)
          if (matches.length === limit) return matches.join('\n')
        }
      } catch { /* Ignore malformed or interrupted writes. */ }
    }
  }
  return matches.join('\n') || 'No matching Cursor errors recorded for this project.'
}
