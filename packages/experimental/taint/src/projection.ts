/**
 * The log-derived taint state of a Session: the lowest trust that influenced the model since the last
 * human-verified input.
 * @module @moonweaveai/orsus-experimental-taint/projection
 */

import { z } from 'zod'
import { inputTrustOf } from '@moonweaveai/orsus-experimental-autonomy'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import { pluginRecordOf } from '@moonweaveai/orsus-session'
import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import type { TaintCause, TaintLevel, TaintState } from './types.ts'
import { TAINT_OBSERVED_TYPE } from './vocabulary.ts'

/** The state of a Session that took no input below `verified`. */
export const CLEAN_STATE: TaintState = Object.freeze({ level: 'verified', cause: null })

const RANK: Readonly<Record<TaintLevel, number>> = { verified: 2, internal: 1, untrusted: 0 }

/**
 * Compare two trust levels.
 * @param candidate - level of a new input.
 * @param current - level the Session carries.
 * @returns true when `candidate` is less trusted than `current`.
 */
export function isLower(candidate: TaintLevel, current: TaintLevel): boolean {
  return RANK[candidate] < RANK[current]
}

/**
 * Whether the message source is a person's own input. Autonomy already requires an owner entry for `user`, a
 * `verified` stamp for a human `chat` author, and no `untrusted` stamp for `space-chat` and `work`; taint additionally
 * requires the explicit `verified` stamp on `space-chat` and `work`, and never accepts a `duty-trigger`.
 */
function isHumanInput(message: UserMessage): boolean {
  const source: { readonly kind: string; readonly trust?: unknown } = message.source
  if (source.kind === 'space-chat' || source.kind === 'work') return source.trust === 'verified'
  return source.kind === 'user' || source.kind === 'chat'
}

/**
 * Trust of one admitted message. A bus envelope is `untrusted` unless its producer stamped `trust: 'internal'`
 * from the sender's taint (see `TaintService.envelopeTrust`). A chat message written by an agent and a `space-chat`
 * or `work` message without a `verified` stamp are `untrusted`: the sender's taint is not known where the message is
 * read, so a relay cannot clear or hide it. Only a person's own input is `verified`; other sources the autonomy input
 * trust calls `verified` (scheduled triggers) are `internal`, so they never clear taint.
 * @param message - the logged message.
 * @returns the trust the message carries.
 */
export function messageTrust(message: UserMessage): TaintLevel {
  const source: { readonly kind: string; readonly trust?: unknown; readonly author?: unknown } = message.source
  if (source.kind === 'bus_envelope') return source.trust === 'internal' ? 'internal' : 'untrusted'
  if (source.kind === 'chat' && typeof source.author === 'string' && source.author.startsWith('agent:')) return 'untrusted'
  if ((source.kind === 'space-chat' || source.kind === 'work') && source.trust !== 'verified') return 'untrusted'
  if ((source.kind === 'skill-catalog' || source.kind === 'skill-invocation') && source.trust === 'untrusted') return 'untrusted'
  const trust = inputTrustOf(message)
  return trust === 'verified' && !isHumanInput(message) ? 'internal' : trust
}

/**
 * Lower a state when the new input is less trusted than the current level.
 * @param state - state before the input.
 * @param trust - trust of the input.
 * @param cause - where the input came from.
 * @returns the same state when the input does not lower it, otherwise the lowered state.
 */
function lowered(state: TaintState, trust: 'internal' | 'untrusted', cause: TaintCause): TaintState {
  return isLower(trust, state.level) ? { level: trust, cause } : state
}

const causeSchema = z.object({ kind: z.enum(['message', 'tool-result']), ref: z.string(), seq: z.number() })

const observedSchema = z.object({
  trust: z.enum(['internal', 'untrusted']),
  tool: z.string(),
  callId: z.string(),
  reason: z.string(),
})

/** Marker `ref` of a record that could not be read; it is treated as untrusted input. */
export const UNREADABLE_RECORD = 'unreadable-record'

/**
 * Fold of the whole log, including fork-inherited events. A verified user message clears the state, except the one
 * that opens a job announced by `session/grants-ended`; any other
 * admitted message and every `plugin:taint/observed` record can only lower it. An unreadable record lowers it to
 * `untrusted`, so damage to the log never raises trust.
 */
export const taintProjection = {
  key: 'taint',
  // Increase whenever `messageTrust` or the record fields change what a stored log folds to.
  stateVersion: 5,
  stateSchema: z.union([
    z.object({ level: z.literal('verified'), cause: z.null(), jobStart: z.literal(true).optional() }),
    z.object({ level: z.enum(['internal', 'untrusted']), cause: causeSchema, jobStart: z.literal(true).optional() }),
  ]),
  init: () => CLEAN_STATE,
  apply: (state, event) => {
    if (event.type === 'session/grants-ended') return { ...state, jobStart: true }
    if (event.type === 'user/message') {
      if (event.surfaceOp !== 'append') return state
      const trust = messageTrust(event.data)
      // The message that opens another job clears nothing: what the earlier job read is still in the context.
      if (state.jobStart === true) {
        const { jobStart: _opened, ...held } = state
        return trust === 'verified' ? held : lowered(held, trust, { kind: 'message', ref: event.data.source.kind, seq: event.seq })
      }
      if (trust === 'verified') return state.level === 'verified' ? state : CLEAN_STATE
      return lowered(state, trust, { kind: 'message', ref: event.data.source.kind, seq: event.seq })
    }
    const record = pluginRecordOf(event)
    if (record?.type !== TAINT_OBSERVED_TYPE) return state
    const parsed = observedSchema.safeParse(record.data)
    return parsed.success
      ? lowered(state, parsed.data.trust, { kind: 'tool-result', ref: parsed.data.tool, seq: record.seq })
      : lowered(state, 'untrusted', { kind: 'tool-result', ref: UNREADABLE_RECORD, seq: record.seq })
  },
} satisfies ProjectionDefinition<'taint', TaintState>
