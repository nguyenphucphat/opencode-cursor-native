const isTool = part => part.type === 'tool-call' || part.type === 'tool-result'
const marked = part => part.providerMetadata?.cursor?.native === true

export function cursorHistory(context) {
  const messages = Array.isArray(context) ? context : context.data ?? context.messages ?? []
  const ids = new Set()
  const foreign = new Set()
  const failures = []
  let unfinished = 0
  for (const msg of messages) {
    if (msg.type !== 'assistant') continue
    const cursor = msg.model?.providerID === 'cursor'
    for (const part of msg.content) {
      if (part.type !== 'tool') continue
      if (!cursor) foreign.add(part.id)
      else {
        ids.add(part.id)
        if (['running', 'streaming'].includes(part.state?.status)) unfinished++
        if (part.state?.status === 'error') failures.push(part)
      }
    }
  }
  for (const id of foreign) ids.delete(id)
  return { ids, unfinished, failures }
}

// Project Cursor-only actions to historical notes. Never replay one as a new
// request to execute a tool, or forge a result for a write that may have failed.
export function portable(messages, stored = new Set()) {
  const ids = new Set(stored)
  const results = new Set()
  for (const message of messages) {
    if (!['assistant', 'tool'].includes(message.role)) continue
    for (const part of message.content) {
      if (!isTool(part)) continue
      if (marked(part)) ids.add(part.id)
      if (part.type === 'tool-result') results.add(part.id)
    }
  }
  if (!ids.size) return messages
  return messages.flatMap(message => {
    if (!['assistant', 'tool'].includes(message.role)) return [message]
    if (!message.content.some(p => isTool(p) && ids.has(p.id))) return [message]
    const remaining = []
    const notes = []
    for (const part of message.content) {
      if (!isTool(part) || !ids.has(part.id)) {
        if (part.type !== 'reasoning') remaining.push(part)
        continue
      }
      const call = part.type === 'tool-call'
      const detail = JSON.stringify(call ? part.input : part.result) ?? ''
      const cap = call ? 600 : 3000
      const status = call && !results.has(part.id) ? 'interrupted; outcome unknown, check before retry' : part.type
      const note = {
        type: 'text',
        text: `[Cursor history: ${part.name}, ${status}] ${detail.slice(0, cap)}${detail.length > cap ? '…' : ''}`,
      }
      if (message.role === 'assistant') remaining.push(note)
      else notes.push(note)
    }
    const output = remaining.length ? [{ ...message, content: remaining }] : []
    if (notes.length) output.push({ role: 'assistant', content: notes })
    return output
  })
}
