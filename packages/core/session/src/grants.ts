/**
 * Where a permission given "for this session" ends. A Session that a machine starts again, or that is started for
 * another job, keeps its log but not those permissions; a conversation a person continues keeps them.
 * @module @moonweaveai/orsus-session/grants
 */

import type { SessionEvent } from './types.ts'

/** Message sources through which something other than a person continuing the conversation starts work. */
const JOB_SOURCES: ReadonlySet<string> = new Set(['webhook', 'duty-trigger', 'schedule', 'work', 'bus_envelope'])

/**
 * Whether an event starts another job, delivery, or run, which ends the permissions given "for this session" before it.
 * Owners of such permissions drop them on this event; standing rules a person set are not affected.
 * @param event - a committed Session event.
 * @returns true for a machine's trigger message, an agent's chat message, and `session/grants-ended`.
 */
export function endsSessionGrants(event: SessionEvent): boolean {
  if (event.type === 'session/grants-ended') return true
  if (event.type !== 'user/message' || event.surfaceOp !== 'append') return false
  const source: { readonly kind: string; readonly author?: unknown } = event.data.source
  return JOB_SOURCES.has(source.kind)
    || (source.kind === 'chat' && typeof source.author === 'string' && source.author.startsWith('agent:'))
}
