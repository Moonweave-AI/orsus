/** Acknowledge scheduled triggers only after their messages reach durable Session storage. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/dsh-session'
import type { Message } from '@moonweaveai/dsh-llm'
import type { TriggerEventId } from './types.ts'

/**
 * Wait for a scheduled trigger's logged message and flush its Session.
 * A failed flush leaves delivery unacknowledged; unload cancels the wait without settling the occurrence.
 * @param ctx - Session store and event subscriptions owned by the schedule plugin.
 * @param id - Session that received the trigger.
 * @param eventId - Stable identity recorded on the trigger message source.
 * @param signal - Dispatch registration lifetime.
 * @returns Completion after persistence acknowledges the logged trigger.
 */
export async function flushScheduledTrigger(ctx: Context, id: SessionId, eventId: TriggerEventId, signal: AbortSignal): Promise<void> {
  const session = ctx.sessions.get(id)
  if (session === undefined) throw new Error(`Duty Session ${id} is unavailable for persistence`)
  const matches = (message: Message): boolean => message.source.kind === 'duty-trigger' && message.source.eventId === eventId
  if (!session.deriveMessages().some(matches)) {
    const ready = Promise.withResolvers<undefined>()
    const stopEvent = ctx.on('session/event', (changed, event) => {
      if (changed === session && event.type === 'user/message' && matches(event.data)) ready.resolve(undefined)
    })
    const stopDisposed = ctx.on('session/disposed', (disposed) => {
      if (disposed === session) ready.reject(new Error(`Duty Session ${id} closed before logging its trigger`))
    })
    const abort = () => { ready.reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      await ready.promise
    } finally {
      signal.removeEventListener('abort', abort)
      stopDisposed()
      stopEvent()
    }
  }
  signal.throwIfAborted()
  if (!await ctx.sessions.flush(session)) throw new Error('Session persistence did not acknowledge the duty trigger')
}
