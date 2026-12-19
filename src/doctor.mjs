import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { bootstrap, executable, hasParser, platform, version } from './runtime.mjs'
import { errorReport, recordError } from './errors.mjs'
import { pool, sessionKey } from './pool.mjs'

const run = promisify(execFile)
const require = createRequire(import.meta.url)

export async function checkHelpers(assets, env = process.env) {
  const checks = []
  const rg = env.CURSOR_RIPGREP_PATH
  const vendor = env.CURSOR_TREE_SITTER_VENDOR_DIR
  if (!executable(rg)) {
    checks.push(['FAIL', 'Search: check CURSOR_RIPGREP_PATH (absolute executable) or reinstall SDK optional dependencies.', 'RIPGREP'])
  } else if (rg !== assets.rg) {
    checks.push(['WARN', 'Search: external ripgrep override is executable; not run.'])
  } else {
    // Use a known, small input outside the user's files. Never execute a
    // project binary or evaluate a command string supplied by the caller.
    try {
      const probe = async args => (await run(rg, ['--no-config', ...args], {
        cwd: assets.root, timeout: 3000, maxBuffer: 8192, windowsHide: true,
      })).stdout.trim()
      const [info, search, files] = await Promise.all([
        probe(['--version']),
        probe(['--count', '--fixed-strings', `@cursor/sdk-${platform}`, 'package.json']),
        probe(['--files', '--max-depth', '1', '--glob', 'package.json', '.']),
      ])
      if (!/^ripgrep [\w.-]+/.test(info) || !Number(search) || !files.endsWith('package.json')) {
        throw new Error('Unexpected ripgrep probe output')
      }
      checks.push(['OK', `${info.split(/\s+/)[1]} ripgrep: text search + file glob passed.`])
    } catch {
      checks.push(['FAIL', 'Bundled ripgrep search or file glob failed. Check native package permissions.', 'RIPGREP'])
    }
  }
  try {
    if (!hasParser(vendor)) throw new Error('Missing parser')
    if (vendor !== assets.vendor) {
      checks.push(['WARN', 'External Tree-sitter override present; not loaded.'])
    } else {
      const Parser = require(join(vendor, 'tree-sitter'))
      const parser = new Parser()
      parser.setLanguage(require(join(vendor, 'tree-sitter-bash')))
      const root = parser.parse('echo ok').rootNode
      if (root.hasError || root.type !== 'program') throw new Error('Parse failed')
      checks.push(['OK', 'Tree-sitter: Bash sample parsed (not executed).'])
    }
  } catch {
    checks.push(['WARN', 'Shell analysis: check CURSOR_TREE_SITTER_VENDOR_DIR and native bindings.', 'PARSER'])
  }
  checks.push(executable(assets.sandbox)
    ? ['INFO', 'Sandbox helper executable; SDK sandbox support and policy not tested.']
    : ['WARN', 'Bundled sandbox helper unavailable. Check host support if sandboxing is required.'])
  return checks
}

export async function doctor(ctx, sessionID, read) {
  const cwd = ctx.location.directory
  const assets = bootstrap()
  const lines = [
    `Cursor Doctor v${version} · ${platform} · SDK ${assets.sdk ?? 'unknown'}`,
    assets.root ? 'OK Native SDK package matches.' : 'WARN Matching native SDK package not found.',
  ]
  const connected = !!process.env.CURSOR_API_KEY || await ctx.integration.connection.active('cursor')
    .then(Boolean).catch(() => false)
  lines.push(connected ? 'INFO Cursor connection or key present (not validated).' : 'WARN No active connection or environment key detected.')
  for (const [level, label, code] of await checkHelpers(assets)) {
    lines.push(`${level} ${label}`)
    if (code) recordError({ cwd, sessionID, phase: 'doctor', code })
  }
  try {
    const state = await pool.status(sessionKey(cwd, sessionID))
    const { ids, unfinished, failures } = await read(sessionID)
    lines.push(`Session: ${state}, ${ids.size} Cursor tool IDs, ${unfinished} unfinished, ${failures.length} failed.`)
    if (failures.length) lines.push('See /cursor-errors history for failed tools in this session.')
    if (unfinished) lines.push('WARN Wait for the turn to stop and check side effects before /cursor-repair.')
  } catch (error) {
    recordError({ cwd, sessionID, phase: 'doctor', error })
    lines.push('WARN Session history or checkpoint unreadable.')
  }
  lines.push('Recent project errors · /cursor-errors [code, ref, date or this]', errorReport(cwd, sessionID, '', 3))
  return lines.join('\n')
}
