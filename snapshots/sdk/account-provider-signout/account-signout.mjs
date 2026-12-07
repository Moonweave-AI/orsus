/** Deterministic transport boundary; cancellation belongs to the shipped account provider. */
export const inject = ['llm', 'agents']
export function apply(ctx) {
  ctx.on('llm/stream', async function* (request, next) {
    if (request.provider !== 'orsus-account') { yield* next(); return }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Before sign-out' }
    ctx.emit('orsus-account/signed-out')
    request.signal.throwIfAborted()
  })
}
