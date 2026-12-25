/** Sub-routes of the Org & agents page read from the URL fragment. */

/** A dialog, side peek, or member page addressed by a `#/org/<action>/<target>` fragment. */
export type OrgRoute =
  | { readonly action: 'new-agent' | 'invite' }
  | { readonly action: 'configure' | 'peek' | 'member'; readonly target: string }

/**
 * Parse a URL fragment of the Org & agents page.
 * @param hash - the fragment with its leading `#`.
 * @returns the sub-route, or undefined for the plain page and any other fragment.
 */
export function parseOrgRoute(hash: string): OrgRoute | undefined {
  const [, page, action, target] = hash.replace(/\?.*$/s, '').split('/')
  if (page !== 'org') return undefined
  if (action === 'new-agent' || action === 'invite') return { action }
  if (target === undefined || target === '') return undefined
  if (action === 'configure') return { action, target: decodeURIComponent(target) }
  if (action === 'member') return { action, target: decodeURIComponent(target) }
  if (action === 'peek' || action === 'peek-human') return { action: 'peek', target: decodeURIComponent(target) }
  return undefined
}
