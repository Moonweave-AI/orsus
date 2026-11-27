/**
 * Input trust of Session messages, and the log-derived record of whether a Session ever took unverified input.
 * @module @moonweaveai/dsh-experimental-autonomy/input-trust
 */

import { z } from 'zod'
import type { UserMessage } from '@moonweaveai/dsh-llm'
import type { ProjectionDefinition } from '@moonweaveai/dsh-session-projection'
import type { InputTrust } from './types.ts'

/** Message sources the Host writes from its own state; they neither lift nor lower input trust. */
const HOST_CONTEXT_SOURCES: ReadonlySet<string> = new Set([
  'runtime-context', 'system-prompt', 'agent-instructions', 'skill-catalog', 'skill-invocation', 'plan-mode',
  'model-selection', 'tool-registry', 'user-approval', 'working-directory', 'time-context', 'tmux-context',
  'repeat-tool-reminder', 'compact-checkpoint',
])

/** Request id prefix of prompts the Host relays on behalf of a recovered child Session. */
const RELAYED_PROMPT_PREFIX = 'canti-ancestor-recovery:'

/** Start of a quoted chat transcript; the quoted text was written by chat participants and agents. */
const QUOTED_CHAT_MARKER = '[CHAT CONTEXT]'

/**
 * Classify one user message. A message is verified only when its source records that the owner submitted it
 * through the session prompt Remote method (`ownerEntry`), names no other principal, and its text holds no
 * chat quotation marker anywhere.
 * @param message - the logged message.
 * @returns `verified` for such a prompt, `internal` for Host context, otherwise `untrusted`.
 */
export function inputTrustOf(message: UserMessage): InputTrust {
  const source: {
    readonly kind: string
    readonly rpcId?: unknown
    readonly principal?: unknown
    readonly ownerEntry?: unknown
  } = message.source
  if (HOST_CONTEXT_SOURCES.has(source.kind)) return 'internal'
  if (source.kind !== 'user' || source.ownerEntry !== true || source.principal !== undefined) return 'untrusted'
  if (typeof source.rpcId !== 'string' || source.rpcId.startsWith(RELAYED_PROMPT_PREFIX)) return 'untrusted'
  // Searching the joined text also finds a marker split across two blocks.
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  return text.includes(QUOTED_CHAT_MARKER) ? 'untrusted' : 'verified'
}

/** Whether a Session has taken unverified input. */
export interface ResidentInputTrustState {
  /** True once any logged user message was unverified; it never returns to false. */
  readonly unverified: boolean
}

declare module '@moonweaveai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    residentInputTrust: ResidentInputTrustState
  }
}

/**
 * Fold of the whole log, including fork-inherited and replaced events, so a resumed Session keeps the
 * answer. It reads user messages only: tool results do not change it.
 */
export const residentInputTrustProjection = {
  key: 'residentInputTrust',
  // Increase whenever `inputTrustOf` classifies any message differently, so stored state is folded again.
  stateVersion: 1,
  stateSchema: z.object({ unverified: z.boolean() }),
  init: () => ({ unverified: false }),
  apply: (state, event) => !state.unverified && event.type === 'user/message' && inputTrustOf(event.data) === 'untrusted'
    ? { unverified: true }
    : state,
} satisfies ProjectionDefinition<'residentInputTrust', ResidentInputTrustState>
