/** URL fragments of the native Conversation: one Session, or a new Session in one Workspace. */

import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'

/** What a Conversation fragment names. The ids are unverified text until matched against the catalogs. */
export type SessionRoute =
  /** The Conversation without a named Session. */
  | { readonly kind: 'conversation' }
  /** One existing Session. */
  | { readonly kind: 'session'; readonly id: string }
  /** The new-Session page of one Workspace; an unknown Workspace means the default one. */
  | { readonly kind: 'new'; readonly workspaceId: string }

/** Fragment of the Conversation without a named Session. */
export const CONVERSATION_HASH = '#/session'

/**
 * Fragment that reopens one Session.
 * @param sessionId - Session to name.
 * @returns the fragment, including its leading `#`.
 */
export function sessionHash(sessionId: SessionId): string {
  return `${CONVERSATION_HASH}/open/${encodeURIComponent(sessionId)}`
}

/**
 * Fragment that opens the new-Session page of one Workspace.
 * @param workspaceId - Workspace to start in.
 * @returns the fragment, including its leading `#`.
 */
export function newSessionHash(workspaceId: WorkspaceId): string {
  return `${CONVERSATION_HASH}/empty/${encodeURIComponent(workspaceId)}`
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch (error: unknown) {
    // A malformed escape names no known id, so the raw text is reported as unavailable.
    if (error instanceof URIError) return segment
    throw error
  }
}

/**
 * Read a URL fragment as a Conversation route.
 * @param hash - fragment, including its leading `#`; a query part is ignored.
 * @returns the route, or undefined when the fragment belongs to another panel.
 */
export function parseSessionRoute(hash: string): SessionRoute | undefined {
  const [root, page, action, id] = hash.replace(/\?.*$/s, '').split('/')
  if (root !== '#' || page?.toLowerCase() !== 'session') return undefined
  if (action?.toLowerCase() === 'open' && id !== undefined && id !== '') return { kind: 'session', id: decoded(id) }
  if (action?.toLowerCase() === 'empty') return { kind: 'new', workspaceId: decoded(id ?? '') }
  return { kind: 'conversation' }
}

/**
 * Tell from the start address whether a page load leads to a new Session, before any catalog arrived.
 * @param hash - fragment the page opened with, when the shell exposes one.
 * @param restores - whether a Session was open before.
 * @returns true when the address names a new Session, or when nothing names a Session to reopen.
 */
export function opensNewSession(hash: string | undefined, restores: boolean): boolean {
  const kind = parseSessionRoute(hash ?? '')?.kind
  return kind === 'new' || (kind !== 'session' && !restores)
}
