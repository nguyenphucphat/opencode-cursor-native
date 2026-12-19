import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

const cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
export const directory = join(cache, 'opencode-cursor-native')
export const sessionKey = (cwd, id) => digest([cwd, id])

// Validate the entire old prefix, then extend the same hash with the new
// messages instead of serializing and hashing the whole history twice.
function continuationHash(saved, scope, prompt) {
  if (!saved || saved.scope !== scope || saved.expires <= Date.now() ||
      !Number.isSafeInteger(saved.length) || saved.length < 1 || prompt.length - saved.length < 2 ||
      prompt.at(-1)?.role !== 'user') return
  for (let i = saved.length; i < prompt.length - 1; i++) {
    if (prompt[i].role !== 'assistant' && prompt[i].role !== 'tool') return
  }
  const hash = createHash('sha256').update(JSON.stringify(prompt.slice(0, saved.length)).slice(0, -1))
  if (hash.copy().update(']').digest('hex') !== saved.prefix) return
  return hash
}

// A checkpoint is a hint, not the source of truth. Never persist API keys or prompts.
export class AgentPool {
  #live = new Map()
  #busy = new Set()
  constructor(dir = directory, ttl = 300_000, limit = 6) {
    this.dir = dir
    this.ttl = ttl
    this.limit = limit
  }

  file(key) {
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid session key')
    return join(this.dir, `${key}.json`)
  }

  async status(key) {
    if (this.#busy.has(key)) return 'running'
    if (this.#live.has(key)) return 'warm'
    return (await this.#read(key)) ? 'checkpoint' : 'cold'
  }

  async #read(key) {
    try {
      const data = JSON.parse(await readFile(this.file(key), 'utf8'))
      if (typeof data.agentId === 'string' && data.agentId && data.expires > Date.now()) return data
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
  }

  #evict(key) {
    const item = this.#live.get(key)
    if (!item) return
    this.#live.delete(key)
    clearTimeout(item.timer)
    item.handle.release()
  }

  async reset(key) {
    if (this.#busy.has(key)) throw new Error('Cursor is running. Interrupt it first.')
    this.#evict(key)
    await this.#invalidate(key)
  }

  async #invalidate(key) {
    try {
      await unlink(this.file(key))
      return true
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return false
    }
  }

  dispose() {
    for (const key of this.#live.keys()) this.#evict(key)
  }

  // No second sender may claim a session while a stream or its cleanup is active.
  async *run({ key, scope, prompt, acquire, send, signal }) {
    if (this.#busy.has(key)) throw new Error('Cursor session already running')
    this.#busy.add(key)
    let handle
    try {
      signal?.throwIfAborted()
      const saved = this.#live.get(key)?.record ?? await this.#read(key)
      // Invalidate before sending; a crash/abort must not resume an uncertain run.
      const continuation = saved && await this.#invalidate(key) && continuationHash(saved, scope, prompt)
      // Expiry or LRU eviction may have run while the filesystem was busy.
      const item = this.#live.get(key)
      let route
      if (continuation && item?.handle.agent.agentId === saved.agentId) {
        this.#live.delete(key)
        clearTimeout(item.timer)
        handle = item.handle
        route = 'warm'
      } else {
        this.#evict(key)
        handle = await acquire(continuation ? saved.agentId : undefined)
        route = handle.resumed ? 'resume' : 'cold'
      }
      signal?.throwIfAborted()
      yield* send(handle.agent, route)
      signal?.throwIfAborted()
      const prefix = continuation
        ? continuation.update(',').update(JSON.stringify(prompt.slice(saved.length)).slice(1)).digest('hex')
        : digest(prompt)
      const record = {
        scope, prefix, length: prompt.length,
        agentId: handle.agent.agentId, expires: Date.now() + 86_400_000,
      }
      const file = this.file(key)
      const tmp = `${file}.${randomUUID()}`
      try {
        if (!saved) await mkdir(this.dir, { recursive: true, mode: 0o700 })
        await writeFile(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
        await rename(tmp, file)
      } catch {
        await rm(tmp, { force: true }).catch(() => {})
        return // never turn an already completed edit into a retryable failure
      }
      while (this.#live.size >= this.limit) this.#evict(this.#live.keys().next().value)
      const timer = setTimeout(() => this.#evict(key), this.ttl)
      timer.unref?.()
      this.#live.set(key, { handle, timer, record })
      handle = undefined
    } finally {
      this.#busy.delete(key)
      handle?.release()
    }
  }
}

export const pool = new AgentPool()
