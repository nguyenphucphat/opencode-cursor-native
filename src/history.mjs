export const isTool = part => part.type === 'tool-call' || part.type === 'tool-result'
const marked = part => part.providerMetadata?.cursor?.native === true

export function cursorHistory(context) {
  const messages = Array.isArray(context) ? context : context.data ?? context.messages ?? []
  const ids = new Set()
  const foreign = new Set()
  const origins = new Map()
  const failures = []
  let unfinished = 0
  for (const msg of messages) {
    if (msg.type !== 'assistant') continue
    const provider = msg.model?.providerID
    const cursor = provider === 'cursor'
    for (const part of msg.content) {
      if (part.type !== 'tool') continue
      if (msg.id && provider && (!cursor || part.executed !== false)) origins.set(msg.id, cursor)
      if (!cursor || part.executed === false) foreign.add(part.id)
      else {
        if (part.id) ids.add(part.id)
        if (['running', 'streaming'].includes(part.state?.status)) unfinished++
        if (part.state?.status === 'error') failures.push(part)
      }
    }
  }
  for (const id of foreign) ids.delete(id)
  return { ids, origins, unfinished, failures }
}

// Only needed for old messages without a message ID. Never apply even a
// previously valid ID hint to two different calls in the outgoing history.
function uniqueLegacyIds(messages, ids) {
  const unique = new Set(ids)
  const seen = new Set()
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue
    for (const part of message.content) {
      if (part.type !== 'tool-call' || !unique.has(part.id)) continue
      if (seen.has(part.id)) unique.delete(part.id)
      else seen.add(part.id)
    }
  }
  return unique
}

// Pair within one assistant turn and its immediately following tool messages.
// A reused ID in a later turn must never complete or reclassify an earlier call.
function plan(messages, history, onIssue) {
  let legacy
  const selected = []
  function select(index, offset, status) {
    selected[index] ??= []
    selected[index][offset] = status
  }
  const pending = new Map()
  let issue = false
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (message.role !== 'tool' && pending.size) {
      issue = true
      pending.clear()
    }
    if ((message.role !== 'assistant' && message.role !== 'tool') || !Array.isArray(message.content)) continue
    const owner = message.role === 'assistant' ? history.origins?.get(message.id) : undefined
    for (let j = 0; j < message.content.length; j++) {
      const part = message.content[j]
      if (!isTool(part)) continue
      // An explicit non-Cursor origin wins over stale or ambiguous metadata.
      const source = part.providerExecuted === false ? false : owner ?? (marked(part) ? true : undefined)
      let cursor = source
      if (source === undefined && !message.id && part.id && history.ids?.has(part.id)) {
        legacy ??= uniqueLegacyIds(messages, history.ids)
        cursor = legacy.has(part.id)
        if (!cursor) issue = true
      }
      if (message.role === 'assistant' && message.id && source === undefined && part.providerExecuted) issue = true
      if (part.type === 'tool-call') {
        // The v2 bridge usually keeps both halves next to each other. Avoid
        // allocating a pending entry for that common, unambiguous case.
        const next = message.content[j + 1]
        if (owner && cursor && part.id && !pending.size && next?.type === 'tool-result' &&
            next.providerExecuted !== false && next.id === part.id && next.name === part.name) {
          select(i, j, 'tool-call')
          select(i, ++j, 'tool-result')
          continue
        }
        if (cursor) select(i, j, 'interrupted; outcome unknown, check before retry')
        if (!part.id) issue = true
        else if (pending.has(part.id)) {
          issue = true
          pending.set(part.id, null)
        } else {
          pending.set(part.id, { source, cursor, name: part.name, index: i, offset: j })
        }
        continue
      }
      const pair = pending.get(part.id)
      if (!pair || pair.name !== part.name ||
          (source !== undefined && pair.source !== undefined && source !== pair.source)) {
        issue = true
        if (cursor) select(i, j, 'orphan tool-result')
        continue
      }
      pending.delete(part.id)
      if (pair.source === false || source === false || !(pair.cursor || source)) continue
      select(pair.index, pair.offset, 'tool-call')
      select(i, j, 'tool-result')
    }
  }
  if (issue || pending.size) onIssue()
  return selected
}

export function portable(messages, history = {}, onIssue = () => {}) {
  const selected = plan(messages, history instanceof Set ? { ids: history } : history, onIssue)
  if (!selected.length) return messages
  const output = []
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    const statuses = selected[i]
    if (!statuses) {
      output.push(message)
      continue
    }
    const remaining = []
    const notes = []
    for (let j = 0; j < message.content.length; j++) {
      const part = message.content[j]
      const status = statuses[j]
      if (!status) {
        if (part.type !== 'reasoning') remaining.push(part)
        continue
      }
      const call = part.type === 'tool-call'
      const detail = JSON.stringify(call ? part.input : part.result) ?? ''
      const cap = call ? 600 : 3000
      const note = {
        type: 'text',
        text: `[Cursor history: ${part.name}, ${status}] ${detail.slice(0, cap)}${detail.length > cap ? '…' : ''}`,
      }
      if (message.role === 'assistant') remaining.push(note)
      else notes.push(note)
    }
    if (remaining.length) output.push({ ...message, content: remaining })
    if (notes.length) output.push({ role: 'assistant', content: notes })
  }
  return output
}
