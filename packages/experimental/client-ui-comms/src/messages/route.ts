/** Sub-route of the Messages page read from the URL fragment. */

/** Parsed `#/messages/<sub>/<id>` fragment. */
export interface MessagesRoute {
  /** First segment after `messages`, or an empty string. */
  readonly sub: string
  /** Second segment, decoded; empty when absent or malformed. */
  readonly id: string
}

/**
 * Parse a URL fragment of the Messages page.
 * @param hash - the fragment with its leading `#`.
 * @returns the sub-route; both parts are empty for any other fragment.
 */
export function parseMessagesRoute(hash: string): MessagesRoute {
  const [area, sub = '', id = ''] = hash.replace(/^#\/?/, '').replace(/\?.*$/, '').split('/')
  if (area !== 'messages') return { sub: '', id: '' }
  try {
    return { sub, id: decodeURIComponent(id) }
  } catch (error) {
    void error // A malformed escape names no conversation, so the raw segment is looked up and not found.
    return { sub, id }
  }
}

/**
 * Put one conversation into the URL while the Messages page owns it.
 * @param id - conversation id.
 */
export function writeConversationHash(id: string): void {
  if (typeof window === 'undefined' || !/^#\/messages(?:\/|$)/.test(window.location.hash)) return
  const next = `#/messages/open/${encodeURIComponent(id)}`
  if (window.location.hash !== next) window.location.hash = next
}

/** The URL fragment as a reactive source for the page's `useHash` hook. */
export const hashSource = {
  getSnapshot: (): string => window.location.hash,
  subscribe: (listener: () => void): (() => void) => {
    window.addEventListener('hashchange', listener)
    return () => { window.removeEventListener('hashchange', listener) }
  },
}
