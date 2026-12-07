/**
 * Input trust of Session messages, and the log-derived record of whether a Session ever took unverified input.
 * @module @moonweaveai/cantilune-experimental-autonomy/input-trust
 */

import { z } from 'zod'
import type { UserMessage } from '@moonweaveai/cantilune-llm'
import type { ProjectionDefinition } from '@moonweaveai/cantilune-session-projection'
import type { InputTrust } from './types.ts'

/** Message sources the Host writes from its own state; they neither lift nor lower input trust. */
const HOST_CONTEXT_SOURCES: ReadonlySet<string> = new Set([
  'runtime-context', 'system-prompt', 'agent-instructions', 'skill-catalog', 'skill-invocation', 'plan-mode',
  'model-selection', 'tool-registry', 'user-approval', 'working-directory', 'time-context', 'tmux-context',
  'repeat-tool-reminder', 'compact-checkpoint', 'inbox_decision',
])

/** Request id prefix of prompts the Host relays on behalf of a recovered child Session. */
const RELAYED_PROMPT_PREFIX = 'canti-ancestor-recovery:'

/** Start of a quoted chat transcript; the quoted text was written by chat participants and agents. */
const QUOTED_CHAT_MARKER = '[CHAT CONTEXT]'

/** External ingress prefixes on `duty-trigger` sources that stay untrusted unless explicitly verified. */
const EXTERNAL_TRIGGER_SOURCE = /^(?:web|webhook|external|email|http|https):/iu

/**
 * Classify one user message. Owner prompts, first-party user-initiated space-chat messages, work-run prompts,
 * workspace-configured duty triggers, and workspace schedule reminders are `verified` unless the trigger says
 * `internal` or `untrusted`; Host context is `internal`; external untrusted ingress
 * (external webhooks, third-party pages, unattributed deliveries, or quoted chat transcripts) stays `untrusted`.
 * @param message - the logged message.
 * @returns `verified` for trusted first-party input, `internal` for Host context, otherwise `untrusted`.
 */
export function inputTrustOf(message: UserMessage): InputTrust {
  const source: {
    readonly kind: string
    readonly rpcId?: unknown
    readonly principal?: unknown
    readonly ownerEntry?: unknown
    readonly author?: unknown
    readonly channelId?: unknown
    readonly source?: unknown
    readonly trust?: unknown
  } = message.source
  if (HOST_CONTEXT_SOURCES.has(source.kind)) return 'internal'
  if (source.kind === 'space-chat') {
    return source.trust === 'untrusted' ? 'untrusted' : 'verified'
  }
  if (source.kind === 'work') {
    return source.trust === 'untrusted' ? 'untrusted' : 'verified'
  }
  if (source.kind === 'chat') {
    // The delivering service stamps `trust`; an unstamped or unverified chat author never lifts input trust.
    if (typeof source.author === 'string' && source.author.startsWith('human:')) {
      return source.trust === 'verified' ? 'verified' : 'untrusted'
    }
    if (typeof source.author === 'string' && source.author.startsWith('agent:')
      && typeof source.channelId === 'string' && source.channelId.length > 0) {
      if (source.trust === 'verified') return 'verified'
      return source.trust === 'internal' ? 'internal' : 'untrusted'
    }
    return 'untrusted'
  }
  if (source.kind === 'memory-recall') return source.trust === 'untrusted' ? 'untrusted' : 'internal'
  if (source.kind === 'duty-trigger') {
    if (source.trust === 'untrusted') return 'untrusted'
    if (typeof source.source === 'string' && EXTERNAL_TRIGGER_SOURCE.test(source.source) && source.trust !== 'verified') {
      return 'untrusted'
    }
    return source.trust === 'internal' ? 'internal' : 'verified'
  }
  if (source.kind === 'schedule') {
    return source.trust === 'untrusted' ? 'untrusted' : 'verified'
  }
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

declare module '@moonweaveai/cantilune-session-projection/types' {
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
  stateVersion: 7,
  stateSchema: z.object({ unverified: z.boolean() }),
  init: () => ({ unverified: false }),
  apply: (state, event) => !state.unverified && event.type === 'user/message' && inputTrustOf(event.data) === 'untrusted'
    ? { unverified: true }
    : state,
} satisfies ProjectionDefinition<'residentInputTrust', ResidentInputTrustState>
