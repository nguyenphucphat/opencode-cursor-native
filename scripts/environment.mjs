import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root } from '../src/upstream.mjs'

export function environment(arm, live = false, providers = {}) {
  mkdirSync('.bench', { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(resolve('.bench', `${arm}-`))
  const cwd = join(dir, 'fixture')
  const config = join(dir, 'config/opencode')
  mkdirSync(config, { recursive: true })
  mkdirSync(cwd)
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
  writeFileSync(join(cwd, 'fixture.txt'), 'ALPACA-8492\n')
  const plugin = fileURLToPath(new URL(arm === 'native' ? '../' : './', import.meta.url))
  const mock = fileURLToPath(new URL('./mock/', import.meta.url))
  writeFileSync(join(config, 'opencode.json'), JSON.stringify({ providers, plugins: live ? [plugin] : [mock, plugin] }))
  const env = {
    ...process.env, PWD: cwd, CURSOR_NATIVE_BASE: root, CURSOR_NATIVE_METRICS: join(dir, 'metrics.jsonl'),
    XDG_CONFIG_HOME: join(dir, 'config'), XDG_STATE_HOME: join(dir, 'state'),
    XDG_DATA_HOME: join(dir, 'data'), XDG_CACHE_HOME: join(dir, 'cache'),
    OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1',
    NO_UPDATE_NOTIFIER: '1',
  }
  for (const k of ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_SERVER_URL']) delete env[k]
  if (!live) {
    delete env.OPENAI_API_KEY
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
    env.CURSOR_API_KEY = 'local-test-only'
    env.OPENCODE_CURSOR_TRANSPORT = 'http1'
    env.CURSOR_MOCK_COUNTS = join(dir, 'counts')
  }
  return { cwd, env }
}
