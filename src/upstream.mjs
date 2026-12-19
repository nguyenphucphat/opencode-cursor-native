import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Resolve from the installed plugin, not from the user's project or OpenCode cache.
// Explicit overrides let developers reproduce the original 0.10.4 benchmark.
const name = '@stablekernel/opencode-cursor'
const chunks = new Map([
  ['0.10.0', 'chunk-RBCMF63D.js'],
  ['0.10.4', 'chunk-DOZ3VJ64.js'],
])
export const root = process.env.CURSOR_NATIVE_BASE
  ? resolve(process.env.CURSOR_NATIVE_BASE)
  : fileURLToPath(new URL('../../', import.meta.resolve(name)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const chunk = chunks.get(pkg.version)
if (pkg.name !== name || !chunk) throw new Error(`Unsupported ${name} installation: ${pkg.version}`)
const url = file => pathToFileURL(join(root, 'dist', file)).href
export const serverURL = url('plugin/index.js')
export const providerURL = url('provider/index.js')
export const chunkURL = url(chunk)
