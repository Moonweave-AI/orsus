/**
 * What the `session-tools` tab type IS: one right-Sidebar tab per Session and view, listing the Session's restore
 * points, its artifacts, or a side chat about it. The address carries the Session and the view; the views read the
 * Host's session Remotes when the tab opens.
 */
import type { SidebarRightTabDefinition } from '@moonweaveai/cantilune-client-ui-sidebar-right/client'
import type { TranslateNS } from '@moonweaveai/cantilune-client-locale/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { NS } from './locales.ts'

/** The tab kind this module owns. */
export const SESSION_TOOLS_KIND = 'session-tools'

/** This implementation's identity in the tab system, and the key its body registers under. */
export const SESSION_TOOLS_ID = '@moonweaveai/cantilune-client-ui-deliverables/session-tools'

/** Resource-address prefix of a Session tool tab. */
export const SESSION_TOOLS_ADDRESS = 'dsh-resource://session-tools/session/'

/** What a Session tool tab shows. */
export type SessionToolsView = 'restore' | 'artifacts' | 'chat'

const VIEWS: readonly SessionToolsView[] = ['restore', 'artifacts', 'chat']

/**
 * The right-Sidebar address of one Session view.
 * @param sessionId - the viewed Session.
 * @param view - which list the tab shows.
 * @returns a `dsh-resource://session-tools/session/…` address.
 */
export function sessionToolsAddress(sessionId: SessionId, view: SessionToolsView): string {
  return `${SESSION_TOOLS_ADDRESS}${encodeURIComponent(sessionId)}/${view}`
}

/**
 * Read the Session and view back out of an address.
 * @param address - a resource address.
 * @returns the Session and view, or undefined for any other address.
 */
export function parseSessionToolsAddress(address: string): { sessionId: SessionId; view: SessionToolsView } | undefined {
  if (!address.startsWith(SESSION_TOOLS_ADDRESS)) return undefined
  const parts = address.slice(SESSION_TOOLS_ADDRESS.length).split('/')
  const [sessionId, view] = parts as [string, string | undefined]
  if (parts.length !== 2 || sessionId === '' || !VIEWS.includes(view as SessionToolsView)) return undefined
  try {
    return { sessionId: decodeURIComponent(sessionId) as SessionId, view: view as SessionToolsView }
  } catch {
    // A malformed percent sequence is not an address this module minted.
    return undefined
  }
}

/**
 * The tab type's registry definition.
 * @param t - namespace-bound translate, read fresh on every title call.
 * @returns the definition to register.
 */
export function sessionToolsDefinition(t: TranslateNS<typeof NS>): SidebarRightTabDefinition {
  return {
    id: SESSION_TOOLS_ID,
    kind: SESSION_TOOLS_KIND,
    patterns: [`${SESSION_TOOLS_ADDRESS}**`],
    priority: 'builtin',
    canOpen: address => parseSessionToolsAddress(address) !== undefined,
    title: (address) => {
      const parsed = parseSessionToolsAddress(address)
      return parsed === undefined ? address : t(`tools.${parsed.view}.title`)
    },
  }
}
