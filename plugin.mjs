import { register } from './src/register.mjs'
import { cursorHistory, portable } from './src/history.mjs'
import { pool, sessionKey } from './src/pool.mjs'
import { bootstrap } from './src/runtime.mjs'
import { doctor } from './src/doctor.mjs'
import { errorReport, historyReport, recordError } from './src/errors.mjs'

export default {
  id: 'opencode-cursor-native',
  async setup(ctx) {
    const cwd = ctx.location.directory
    const cleanup = await register(ctx, new URL('./src/provider.mjs', import.meta.url).href)
      .catch(error => {
        recordError({ cwd, phase: 'startup', error })
        throw error
      })
    const key = id => sessionKey(cwd, id)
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
        try {
          if (kind === 'context') {
            const id = key(sessionID)
            if (await pool.status(id) !== 'cold') await pool.reset(id)
          }
          if (!messages.some(m => ['assistant', 'tool'].includes(m.role) &&
            m.content.some(p => p.type === 'tool-call' || p.type === 'tool-result'))) return
          const ids = repairs.get(sessionID) ?? (await read(sessionID)).ids
          event.messages = portable(messages, ids)
          if (kind === 'context') repairs.delete(sessionID)
        } catch (error) {
          recordError({ cwd, sessionID, phase: 'switch', error })
          throw error
        }
      }))
    }
    hooks.push(await ctx.session.hook('retry', event => {
      if (event.model.providerID === 'cursor') event.decision = { retry: false }
    }))
    const commands = {
      status: ['Show Cursor runtime state', async id => `Cursor runtime: ${await pool.status(key(id))}`],
      reset: ['Forget the Cursor checkpoint without deleting OpenCode history', async id => {
        await pool.reset(key(id))
        repairs.delete(id)
        return 'Cursor checkpoint cleared. OpenCode history retained.'
      }],
      doctor: ['Check native helpers and session health offline', id => doctor(ctx, id, read)],
      errors: ['Search errors by code, reference, date, this or history', async (id, text) => {
        const history = /^history(?:\s+|$)/i
        if (history.test(text)) return historyReport((await read(id)).failures, text.replace(history, ''))
        return errorReport(cwd, id, text)
      }],
      repair: ['Recheck helpers and prepare history for the next provider switch', async id => {
        const { ids, unfinished } = await read(id)
        await pool.reset(key(id))
        repairs.set(id, ids)
        bootstrap()
        return `Cursor: ${ids.size} tool IDs, ${unfinished} unfinished. Projection ready. ` +
          'Helpers rechecked. Run /cursor-doctor to verify. No tools replayed.'
      }],
    }
    hooks.push(await ctx.command.transform(editor => {
      for (const [action, [description, run]] of Object.entries(commands)) {
        editor.add({
          name: `cursor-${action}`, description,
          async execute({ sessionID, prompt }) {
            try {
              const output = await run(sessionID, prompt?.text?.trim() ?? '')
              await ctx.session.synthetic({ sessionID, text: output, description: output, resume: false })
            } catch (error) {
              recordError({ cwd, sessionID, phase: 'command', error })
              throw error
            }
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
