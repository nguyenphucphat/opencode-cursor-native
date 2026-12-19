import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { providerURL, chunkURL } from './upstream.mjs'
import { digest, sessionKey, pool } from './pool.mjs'
import { ordered, singleSend } from './stream.mjs'
import { recordError } from './errors.mjs'

const { createCursor: baseProvider } = await import(providerURL)
const { acquireAgent, streamAgentTurn, resolveControls } = await import(chunkURL)

function render(message) {
  if (typeof message.content === 'string') return message.content
  return message.content.map(part => {
    if (part.type === 'text') return part.text
    if (part.type === 'file') return `[Attachment not forwarded: ${part.filename ?? part.mediaType}]`
    if (part.type === 'tool-call') return `[Past call ${part.toolName}: ${JSON.stringify(part.input ?? {}).slice(0, 800)}]`
    if (part.type === 'tool-result') return `[Past result ${part.toolName}: ${JSON.stringify(part.output ?? null).slice(0, 4000)}]`
    return ''
  }).filter(Boolean).join('\n')
}

function promptText(prompt, route) {
  if (route !== 'cold') return render(prompt.at(-1))
  return prompt.map(m => `# ${m.role}\n${render(m)}`).join('\n\n')
}

async function* nativeRun(options) {
  const sessionID = options.providerOptions?.[this.provider]?.sessionID
  const context = { cwd: this.config.cwd, sessionID, phase: 'acquire' }
  try {
    yield* runTurn.call(this, options, context)
  } catch (error) {
    recordError({ ...context, error })
    throw error
  }
}

async function* runTurn(options, context) {
  const start = performance.now()
  const settings = options.providerOptions?.[this.provider] ?? {}
  const { mode, modelSelection, warnings = [] } = resolveControls(this.modelId, {
    mode: this.config.mode, params: this.config.params, parameters: this.modelParameters?.(),
    defaults: this.config.modelParamDefaults?.[this.modelId],
  }, settings)
  for (const warning of warnings) this.warnOnce(warning)
  // Leave sandbox unset by default so the SDK can apply its own policy.
  const { cwd, sandbox, autoReview, agents, settingSources } = this.config
  const mcpServers = settings.mcpServers ?? this.config.mcpServers
  const apiKey = this.requireApiKey()
  const config = { cwd, modelSelection, mode, sandbox, autoReview, agents, mcpServers, settingSources }
  const { prompt, abortSignal: signal } = options
  const acquire = resumeAgentId => acquireAgent({ ...config, apiKey, resumeAgentId })
  const send = async function* (agent, route) {
    context.phase = 'run'
    const message = { text: promptText(prompt, route) }
    const prepareMs = performance.now() - start
    if (process.env.CURSOR_NATIVE_METRICS) {
      try {
        appendFileSync(process.env.CURSOR_NATIVE_METRICS,
          JSON.stringify({ route, prepareMs, auxiliary: !!settings.ephemeral }) + '\n', { mode: 0o600 })
      } catch {
        this.warnOnce('Cannot write Cursor Native timing metrics.')
      }
    }
    const events = streamAgentTurn(singleSend(agent), message, {
      mode, abortSignal: signal, idempotencyKey: randomUUID().replaceAll('-', ''),
    })
    for await (const event of events) {
      // A failed search can be followed by a successful answer. Observe it
      // before the UI adapter folds or suppresses the original tool result.
      const nested = event.type === 'subagent-event'
      const part = nested ? event.event : event
      if (part?.type === 'tool-result' && part.isError) {
        recordError({ ...context, phase: nested ? 'subagent' : 'tool',
          tool: part.name, error: part.result?.error ?? part.result })
      }
      yield event
    }
  }.bind(this)
  if (!settings.sessionID || settings.ephemeral || prompt.at(-1)?.role !== 'user') {
    const handle = await acquire()
    try {
      yield* send(handle.agent, 'cold')
    } finally {
      handle.release()
    }
    return
  }
  yield* pool.run({
    key: sessionKey(cwd, settings.sessionID), scope: digest([config, apiKey]),
    prompt, signal, acquire, send,
  })
}

export function createCursor(options = {}) {
  const provider = baseProvider(options)
  return {
    ...provider,
    languageModel(id) {
      const model = provider.languageModel(id)
      // Keep the upstream v3 tool/card adapters, replace only the agent lifecycle.
      model.agentRun = nativeRun
      const stream = model.doStream.bind(model)
      model.doStream = async input => {
        const result = await stream(input)
        return { ...result, stream: ordered(result.stream) }
      }
      return model
    },
  }
}
