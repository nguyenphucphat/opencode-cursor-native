import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Use the user's existing installation. Never invoke a package manager at startup.
export const version = '0.10.4'
const name = '@stablekernel/opencode-cursor'
function locate() {
  if (process.env.CURSOR_NATIVE_BASE) return resolve(process.env.CURSOR_NATIVE_BASE)
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const dir = join(cache, 'opencode/npm', `${name}@${version}`)
  const stamp = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^\d+$/.test(entry.name))
    .map(entry => entry.name).sort().pop()
  if (!stamp) throw new Error('Set CURSOR_NATIVE_BASE to an existing StableKernel 0.10.4 package directory.')
  return join(dir, stamp, 'node_modules', name)
}

export const root = locate()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (pkg.name !== name || pkg.version !== version) throw new Error(`Expected ${name}@${version}`)
const url = file => pathToFileURL(join(root, 'dist', file)).href
export const serverURL = url('plugin/index.js')
export const providerURL = url('provider/index.js')
export const chunkURL = url('chunk-DOZ3VJ64.js')
