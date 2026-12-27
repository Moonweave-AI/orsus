/**
 * The work session of one conversation: one per conversation, agent, and person, continued when it is asked for
 * again. Starting a new one is a separate, deliberate choice, and the newest is the one continued afterwards.
 * @module @moonweaveai/orsus-experimental-client-ui-comms/client/conversation-session
 */

import { kit } from '@moonweaveai/orsus-client-ui-primitives'

/** What the person asked for. */
export interface ConversationSessionRequest {
  /** Conversation the session is about. */
  readonly conversation: string
  readonly agent: string
  /** The person asking; another person's session is not continued. */
  readonly self: string
  readonly title: string
  /** Start another session although one exists. */
  readonly fresh?: boolean | undefined
}

/** A listed Session, as far as its work identity is needed. */
export interface ListedWork {
  readonly projectionValues?: { readonly sessionWork?: { readonly kind: string; readonly ref: string } | null | undefined } | undefined
}

/** Client services and records the start uses. */
export interface ConversationSessionHost {
  /** Reads a client service by name. */
  readonly get: Parameters<typeof kit.openSessionWithPrompt>[0]['get']
  /** Listed Sessions, to find the newest one of this conversation. */
  readonly listed: () => Readonly<Record<string, ListedWork | undefined>>
  /** The agent a Session's product record names, when it has one. */
  readonly agentOf: (sessionId: string) => string | undefined
  /** Record the agent on a new Session. */
  readonly bind: (sessionId: string, agent: string, title: string) => Promise<void>
  readonly closePanel: () => void
}

/** The parts of a stored work identity; the opener prefixes the item's Space when there is one. */
function partsOf(ref: string): readonly unknown[] {
  try {
    let parsed: unknown = JSON.parse(ref)
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[1] === 'string') parsed = JSON.parse(parsed[1])
    return Array.isArray(parsed) ? parsed : []
  } catch (_notOurs: unknown) {
    return []
  }
}

/**
 * The number of the newest session of one conversation, agent, and person.
 * @param listed - listed Sessions.
 * @param request - conversation, agent, and person.
 * @returns the newest number, or -1 when there is none.
 */
export function newestConversationSession(
  listed: Readonly<Record<string, ListedWork | undefined>>,
  request: Pick<ConversationSessionRequest, 'conversation' | 'agent' | 'self'>,
): number {
  let newest = -1
  for (const summary of Object.values(listed)) {
    const work = summary?.projectionValues?.sessionWork
    if (work?.kind !== 'message') continue
    const [conversation, agent, self, number] = partsOf(work.ref)
    if (conversation === request.conversation && agent === request.agent && self === request.self && typeof number === 'number') {
      newest = Math.max(newest, number)
    }
  }
  return newest
}

/**
 * Open the conversation's work session, creating it when there is none or a new one was asked for.
 * @param host - client services and records.
 * @param request - what the person asked for.
 * @returns false when no session could be opened.
 */
export async function openConversationSession(host: ConversationSessionHost, request: ConversationSessionRequest): Promise<boolean> {
  const newest = newestConversationSession(host.listed(), request)
  const number = request.fresh === true ? newest + 1 : Math.max(newest, 0)
  const ref = JSON.stringify([request.conversation, request.agent, request.self, number])
  const opened = await kit.openSessionWithPrompt({
    get: host.get,
    // A Session the person has since given to another agent is left to that agent.
    work: {
      kind: 'message', ref, variant: request.agent,
      accepts: sessionId => (host.agentOf(sessionId) ?? request.agent) === request.agent,
    },
    title: request.title,
    prompt: '',
    bindAgent: sessionId => host.bind(sessionId, request.agent, request.title),
    closePanel: host.closePanel,
  })
  return opened !== undefined
}
