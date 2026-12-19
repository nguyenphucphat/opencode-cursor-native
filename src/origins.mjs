import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest, directory } from './pool.mjs'
import { isTool } from './history.mjs'

const week = 7 * 86400_000
const limit = 2048
const token = id => digest(id).slice(0, 32)

// Cache ownership, never prompts, arguments, outputs or error cards.
// Only a compaction can write a snapshot. Ordinary Cursor turns bypass this.
export class Origins {
  #sessions = new Map()
  constructor(dir = directory) {
    this.dir = dir
  }

  remember(key, origins) {
    this.#sessions.delete(key)
    if (this.#sessions.size >= 8) this.#sessions.delete(this.#sessions.keys().next().value)
    const recent = origins.size > limit ? new Map([...origins].slice(-limit)) : new Map(origins)
    this.#sessions.set(key, { recent, expires: Date.now() + week })
  }

  async snapshot(key, origins) {
    this.remember(key, origins)
    const { recent, expires } = this.#sessions.get(key)
    const hashes = []
    for (const [id, cursor] of recent) if (cursor) hashes.push(token(id))
    if (!hashes.length) return
    const file = join(this.dir, `${key}.origins`)
    const temp = `${file}.${randomUUID()}`
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 })
      await writeFile(temp, JSON.stringify({ expires, hashes }), { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } catch {
      await rm(temp, { force: true }).catch(() => {})
      // The in-memory index remains usable even on read-only filesystems.
    }
  }

  async #restore(key, missing, origins) {
    const file = join(this.dir, `${key}.origins`)
    try {
      const { expires, hashes } = JSON.parse(await readFile(file, 'utf8'))
      if (!(expires > Date.now())) return await rm(file, { force: true })
      if (!Array.isArray(hashes) || hashes.length > limit) return
      const known = new Set(hashes)
      for (const id of missing) {
        if (!origins.has(id) && known.has(token(id))) origins.set(id, true)
      }
    } catch { /* Missing or malformed hints are never authoritative. */ }
  }

  async lookup(key, messages, read) {
    const cached = this.#sessions.get(key)
    const recent = cached?.expires > Date.now() ? cached.recent : undefined
    const missing = new Set()
    let legacy = false
    let tools = false
    for (const m of messages) {
      if (m.role !== 'assistant' && m.role !== 'tool') continue
      if (!Array.isArray(m.content) || !m.content.some(isTool)) continue
      tools = true
      if (!m.id) legacy = true
      else if (m.role === 'assistant' && !recent?.has(m.id)) missing.add(m.id)
    }
    if (!tools) return
    if (!legacy && !missing.size) return { origins: recent }
    const { origins, ids } = await read()
    for (const id of missing) if (origins.has(id)) missing.delete(id)
    if (missing.size) await this.#restore(key, missing, origins)
    if (recent) {
      for (const m of messages) {
        if (!origins.has(m.id) && recent.has(m.id)) origins.set(m.id, recent.get(m.id))
      }
    }
    this.remember(key, origins)
    return { origins, ids }
  }
}
