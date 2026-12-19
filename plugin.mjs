import { register } from './src/register.mjs'
import { cursorHistory, portable } from './src/history.mjs'
import { pool, sessionKey } from './src/pool.mjs'

export default {
  id: 'opencode-cursor-native',
  async setup(ctx) {
    const cleanup = await register(ctx, new URL('./src/provider.mjs', import.meta.url).href)
    const key = id => sessionKey(ctx.location.directory, id)
    const read = async sessionID => cursorHistory(await ctx.session.context({ sessionID }))
    const repairs = new Map()
    const hooks = []
    for (const kind of ['context', 'compaction', 'generate', 'title']) {
      hooks.push(await ctx.session.hook(kind, async event => {
        const { sessionID, messages, model } = event
        if (model.providerID === 'cursor') {
          if (kind !== 'context') event.options.ephemeral = true
          return
        }
        if (kind === 'context') {
          const id = key(sessionID)
          if (await pool.status(id) !== 'cold') await pool.reset(id)
        }
        if (!messages.some(m => ['assistant', 'tool'].includes(m.role) &&
          m.content.some(p => p.type === 'tool-call' || p.type === 'tool-result'))) return
        const ids = repairs.get(sessionID) ?? (await read(sessionID)).ids
        event.messages = portable(messages, ids)
        if (kind === 'context') repairs.delete(sessionID)
      }))
    }
    hooks.push(await ctx.session.hook('retry', event => {
      if (event.model.providerID === 'cursor') event.decision = { retry: false }
    }))
    hooks.push(await ctx.command.transform(editor => {
      for (const [action, description] of Object.entries({
        status: 'Show Cursor runtime state',
        reset: 'Forget the Cursor checkpoint without deleting OpenCode history',
        doctor: 'Inspect active Cursor tool history without calling a model',
        repair: 'Rebuild Cursor history projection for the next provider switch',
      })) {
        editor.add({
          name: `cursor-${action}`, description,
          async execute({ sessionID }) {
            const id = key(sessionID)
            let text
            if (action === 'reset') {
              await pool.reset(id)
              repairs.delete(sessionID)
              text = 'Cursor checkpoint cleared. OpenCode history retained.'
            } else if (action === 'status') {
              text = `Cursor runtime: ${await pool.status(id)}`
            } else {
              const { ids, unfinished } = await read(sessionID)
              text = `Cursor: ${ids.size} tool IDs, ${unfinished} unfinished.`
              if (action === 'repair') {
                await pool.reset(id)
                repairs.set(sessionID, ids)
                text += ' Projection ready. Select the destination model and continue.'
              }
            }
            await ctx.session.synthetic({ sessionID, text, description: text, resume: false })
          },
        })
      }
    }))
    return async () => {
      for (const hook of hooks) await hook.dispose()
      pool.dispose()
      await cleanup()
    }
  },
}
