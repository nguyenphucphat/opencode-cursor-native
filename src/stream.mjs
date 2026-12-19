// The OpenCode v2 bridge stops on the first error. StableKernel emits cleanup
// parts *after* its error, so delay only the terminal event, never text deltas.
export function ordered(stream) {
  let failure
  return stream.pipeThrough(new TransformStream({
    transform(part, controller) {
      if (part.type === 'error') {
        failure ??= part
        return
      }
      if (failure && part.type === 'finish') return
      if (['tool-call', 'tool-result', 'tool-input-start'].includes(part.type)) {
        part = { ...part, providerMetadata: { ...part.providerMetadata, cursor: { native: true } } }
      }
      controller.enqueue(part)
    },
    flush(controller) {
      if (failure) controller.enqueue(failure)
    },
  }))
}

// The upstream delta mapper can request a forced resend on stalls/busy.
// It must never run a second command after a possibly successful write.
export function singleSend(agent) {
  let started = false
  return {
    async send(message, options) {
      if (started) throw new Error('Cursor retry suppressed; verify workspace state before retrying.')
      started = true
      try {
        const run = await agent.send(message, options)
        return {
          cancel: () => run.cancel(),
          async wait() {
            const result = await run.wait()
            if (result.status === 'cancelled') throw new Error('Cursor run cancelled')
            return result
          },
        }
      } catch (cause) {
        // Do not classify this as a retryable SDK startup failure.
        throw new Error(`Cursor send failed: ${cause.message}`, { cause })
      }
    },
  }
}
