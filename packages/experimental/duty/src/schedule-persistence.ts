/** Flush the current Session state after schedule admission. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { TriggerEventId } from './types.ts'

/**
 * Flush an admitted trigger's Session without waiting for its queued message to be logged.
 * A crash before the agent logs the message can lose the trigger after successful settlement.
 * @param ctx - Session store owned by the schedule plugin.
 * @param id - Session that received the trigger.
 * @param _eventId - Stable identity of the admitted trigger.
 * @param signal - Dispatch registration lifetime.
 * @returns Completion after persistence acknowledges the current Session state.
 */
export async function flushScheduledTrigger(ctx: Context, id: SessionId, _eventId: TriggerEventId, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const session = ctx.sessions.get(id)
  if (session === undefined) throw new Error(`Duty Session ${id} is unavailable for persistence`)
  if (!await ctx.sessions.flush(session)) throw new Error('Session persistence did not acknowledge the duty trigger')
}
