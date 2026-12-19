import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { environment } from './environment.mjs'

const model = 'cursor/composer-2.5'
const live = process.argv.includes('--live')
const previous = process.argv.includes('--previous')
if (previous && live) throw new Error('Version comparison is offline only')
const labels = [previous ? 'previous' : 'baseline', 'native']
const results = []
const tasks = [
  ['cold', 'Do not use any tools. Reply with only the word READY.', 'READY'],
  ['follow', 'Without using any tools, reply with your previous answer followed by -2.', 'READY-2'],
  ['read', 'Read fixture.txt in the current directory with a read tool. Do not modify anything. Reply with its contents only.', 'ALPACA-8492'],
  ['recall', 'Do not use tools. Repeat the value from fixture.txt from the previous answer.', 'ALPACA-8492'],
]
const servers = []
async function start(arm) {
  const options = environment(arm, live)
  options.env.OPENCODE_SERVER_PASSWORD = randomUUID()
  const child = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], options)
  servers.push(child)
  child.stderr.resume()
  const timer = setTimeout(() => child.kill(), 20_000)
  for await (const line of createInterface({ input: child.stdout })) {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!url) continue
    clearTimeout(timer)
    return { arm, url, options, completed: 0, counts: '' }
  }
  throw new Error('Local server did not start')
}

async function run(server, [task, prompt, expected]) {
  const { arm, url, options, session } = server
  const args = ['run', '--server', url, '--format', 'json', '-m', model,
    ...(session ? ['-s', session] : ['--title', 'Cursor benchmark']), prompt]
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const child = spawn('opencode', args, { ...options, timeout: live ? 90_000 : 20_000, killSignal: 'SIGKILL' })
  const closed = once(child, 'close')
  let firstTextMs, error = '', text = '', tools = 0
  child.stderr.on('data', chunk => { error += chunk })
  for await (const line of createInterface({ input: child.stdout })) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.sessionID) {
      if (session && session !== event.sessionID) throw new Error('Unexpected session change')
      server.session = event.sessionID
    }
    if (event.type === 'error') error += event.error?.message ?? 'unknown error'
    if (event.part?.type === 'tool' && event.part.state?.status === 'completed') tools++
    if (event.type === 'text' && event.part?.text) {
      firstTextMs ??= elapsed()
      text += event.part.text
    }
  }
  const [code] = await closed
  const totalMs = elapsed()
  let metrics
  if (arm !== 'baseline') {
    try {
      const entries = readFileSync(options.env.CURSOR_NATIVE_METRICS, 'utf8').trim().split('\n')
        .map(line => JSON.parse(line)).filter(entry => !entry.auxiliary)
      if (entries.length > server.completed) metrics = entries.at(-1)
      server.completed = entries.length
    } catch {}
  }
  let calls
  if (!live) {
    let counts = ''
    try { counts = readFileSync(options.env.CURSOR_MOCK_COUNTS, 'utf8') } catch {}
    calls = counts.slice(server.counts.length)
    server.counts = counts
  }
  const ok = code === 0 && !!server.session && text.trim() === expected && (task !== 'read' || tools > 0)
    && (live || calls.includes('S')) && (arm === 'baseline' || !!metrics)
  const result = { live, arm, task, code, ok, firstTextMs, totalMs, tools, calls, ...metrics }
  if (!ok) {
    result.reason = error.match(/unauthorized|forbidden|quota|rate limit|authentication|invalid (user )?api key|usage limit|TLS|ECONN\w+|timed? ?out|not found|not available|network|certificate|failed to connect|invalid model/i)?.[0] ?? 'unexpected response'
  }
  results.push(result)
  console.log(JSON.stringify(result))
  return ok
}

if (live && !process.env.CURSOR_API_KEY) throw new Error('Set CURSOR_API_KEY for isolated real runs')
try {
  const arms = await Promise.all(labels.map(start))
  const rounds = Number(process.env.BENCH_ROUNDS ?? 1)
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw new Error('Expected 1–5 rounds')
  for (let i = 0; i < rounds; i++) {
    for (const arm of arms) arm.session = undefined
    for (const task of tasks) {
      const outcomes = []
      for (const arm of arms) {
        outcomes.push(await run(arm, task))
        if (live && !outcomes.at(-1)) break
      }
      if (!outcomes.every(Boolean)) { process.exitCode = 1; break }
    }
    if (process.exitCode) break
    arms.reverse()
  }
} finally {
  for (const child of servers) child.kill()
}
if (!process.exitCode && process.argv.includes('--report')) {
  const median = values => {
    const a = [...values].sort((x, y) => x - y)
    return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
  }
  for (const arm of labels) {
    const warm = results.filter(row => row.arm === arm && row.task !== 'cold')
    console.log({
      arm, n: warm.length, medianTotal: median(warm.map(r => r.totalMs)),
      medianFirstText: median(warm.map(r => r.firstTextMs)),
      medianPrepare: arm !== 'baseline' ? median(warm.map(r => r.prepareMs)) : undefined,
      resumes: live ? undefined : warm.filter(r => r.calls.includes('R')).length,
    })
  }
  const report = previous ? 'version-results.json' : live ? 'live-results.json' : 'offline-results.json'
  writeFileSync(report, JSON.stringify(results, null, 2) + '\n')
}
