import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { chunkURL } from './upstream.mjs'

const manifest = file => JSON.parse(readFileSync(file, 'utf8'))
export const { version } = manifest(new URL('../package.json', import.meta.url))
export const platform = `${process.platform}-${process.arch}`
const exe = name => process.platform === 'win32' ? `${name}.exe` : name

// Resolve from the actual provider dependency, never from an open project,
// the OpenCode executable, or a search of unrelated versions in the cache.
export function discover() {
  const entry = createRequire(chunkURL).resolve('@cursor/sdk')
  const sdk = manifest(resolve(dirname(entry), '../../package.json'))
  const name = `@cursor/sdk-${platform}`
  try {
    const file = createRequire(entry).resolve(`${name}/package.json`)
    const pkg = manifest(file)
    if (pkg.name === name && pkg.version === sdk.version) {
      const root = dirname(file)
      return {
        sdk: sdk.version, root, rg: join(root, 'bin', exe('rg')),
        vendor: join(root, 'vendor'), sandbox: join(root, 'bin', exe('cursorsandbox')),
      }
    }
  } catch {
    // Optional native dependencies can be missing on unsupported targets.
  }
  return { sdk: sdk.version }
}

export function executable(file) {
  try {
    if (!file || !isAbsolute(file) || !statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function hasParser(dir) {
  return !!dir && isAbsolute(dir) && ['tree-sitter', 'tree-sitter-bash'].every(name =>
    statSync(join(dir, name, 'index.js'), { throwIfNoEntry: false })?.isFile())
}

export function configureHelpers(env, assets) {
  if (!env.CURSOR_RIPGREP_PATH && executable(assets.rg)) env.CURSOR_RIPGREP_PATH = assets.rg
  if (!env.CURSOR_TREE_SITTER_VENDOR_DIR && hasParser(assets.vendor)) {
    env.CURSOR_TREE_SITTER_VENDOR_DIR = assets.vendor
  }
}

// Both server and AI SDK factory can load independently. Initialize before
// either imports StableKernel, including before a sidecar inherits the env.
export function bootstrap() {
  let assets
  try {
    assets = discover()
    configureHelpers(process.env, assets)
  } catch {
    // Keep the other tools usable; doctor reports unavailable components.
  }
  return assets ?? {}
}

bootstrap()
