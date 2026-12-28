/**
 * The permission a producer chose for the work it starts, such as the one a person chose for an automation rule. The
 * delivered trigger message carries it, so the Session log holds it across turns and restarts.
 * @module @moonweaveai/orsus-experimental-autonomy/trigger-permission
 */

import { SessionSeq, type Session } from '@moonweaveai/orsus-session'
import type { PermissionMode } from './risk-policy.ts'

/** The permission preset of each permission mode. */
export const PRESET_OF_PERMISSION: Readonly<Record<PermissionMode, string>> = {
  ask: 'read-only', auto: 'workspace-write', full: 'danger-full-access',
}

/** Message sources that start work or continue it on someone's behalf; every other message is context of the running work. */
const WORK_SOURCES: ReadonlySet<string> = new Set(['duty-trigger', 'chat', 'space-chat', 'user', 'work', 'agent-message'])

/** The message that started the Session's latest work, as far as this module reads it. */
interface WorkStart {
  readonly seq: number
  readonly source: { readonly kind: string; readonly permission?: unknown; readonly tokenLimit?: unknown }
}

function eventOf(session: Session, seq: number): { readonly type?: string; readonly data?: unknown } | undefined {
  // oxlint-disable-next-line typescript/no-deprecated -- Session history read, as the permission readers of this package do.
  return session.eventAt(SessionSeq(seq))
}

function workStartOf(session: Session): WorkStart | undefined {
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    const event = eventOf(session, seq)
    if (event?.type !== 'user/message' || typeof event.data !== 'object' || event.data === null) continue
    const { source } = event.data as { readonly source?: WorkStart['source'] }
    if (typeof source?.kind === 'string' && WORK_SOURCES.has(source.kind)) return { seq, source }
  }
  return undefined
}

/**
 * The permission that governs the Session's current work.
 * @param session - the Session.
 * @returns the permission of the trigger that started the latest work; undefined when a person or an agent asked for it,
 * or the trigger stated none.
 */
export function triggerPermissionOf(session: Session): PermissionMode | undefined {
  const source = workStartOf(session)?.source
  const permission = source?.kind === 'duty-trigger' ? source.permission : undefined
  return permission === 'ask' || permission === 'auto' || permission === 'full' ? permission : undefined
}

/** A run: the work that one trigger started, over every turn that serves it. */
export interface TriggerRun {
  /** Log position of the trigger message, which tells one run from the next. */
  readonly seq: number
  /** Tokens the run may use, when the trigger states a limit. */
  readonly tokenLimit: number | undefined
}

/**
 * The run that the Session is serving.
 * @param session - the Session.
 * @returns the run; undefined when a person or an agent asked for the latest work.
 */
export function triggerRunOf(session: Session): TriggerRun | undefined {
  const start = workStartOf(session)
  if (start?.source.kind !== 'duty-trigger') return undefined
  const { tokenLimit } = start.source
  return { seq: start.seq, tokenLimit: typeof tokenLimit === 'number' ? tokenLimit : undefined }
}

/**
 * The assistant messages of a run so far.
 * @param session - the Session.
 * @param run - the run that {@link triggerRunOf} read.
 * @returns their event data, newest first.
 */
export function runMessagesOf(session: Session, run: TriggerRun): readonly unknown[] {
  const messages: unknown[] = []
  for (let seq = session.seq - 1; seq > run.seq; seq -= 1) {
    const event = eventOf(session, seq)
    if (event?.type === 'assistant/message') messages.push(event.data)
  }
  return messages
}
