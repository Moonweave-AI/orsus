/** Addresses of the Automations page: the list, one rule, and a new rule. */

/** Where the page is. */
export type AutomationsRoute =
  | { readonly view: 'list' }
  | { readonly view: 'new' }
  | { readonly view: 'rule'; readonly id: string }

const PREFIX = /^#\/automations(?:\/([^?]*))?(?:\?.*)?$/i

/**
 * Read the page position from a URL fragment.
 * @param hash - value of `window.location.hash`.
 * @returns the position; any other fragment is the list.
 */
export function parseAutomationsHash(hash: string): AutomationsRoute {
  const rest = PREFIX.exec(hash)?.[1]?.replace(/\/+$/, '') ?? ''
  if (rest === '') return { view: 'list' }
  if (rest === 'new') return { view: 'new' }
  try {
    return { view: 'rule', id: decodeURIComponent(rest) }
  } catch (_error) {
    // A hand-typed address with a broken escape names no rule; the raw text then finds nothing.
    return { view: 'rule', id: rest }
  }
}

/**
 * The URL fragment of a page position.
 * @param route - position.
 * @returns the fragment.
 */
export function automationsHash(route: AutomationsRoute): string {
  if (route.view === 'list') return '#/automations'
  return route.view === 'new' ? '#/automations/new' : `#/automations/${encodeURIComponent(route.id)}`
}
