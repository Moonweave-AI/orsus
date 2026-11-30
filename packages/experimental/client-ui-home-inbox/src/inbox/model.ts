/** Home's reading of an item's decision authority. */

import type { InboxDecisionAuthority } from './types.ts'

/**
 * Dictionary key explaining why a decision button is disabled.
 * @param authority - the item's projected authority.
 * @returns the key, or undefined when nothing is refused.
 */
export function authorityKey(
  authority: InboxDecisionAuthority | undefined,
): 'authority.owner' | 'authority.authorizer' | 'authority.authorizerReject' | undefined {
  if (authority?.limit === undefined) return undefined
  if (authority.limit === 'owner') return 'authority.owner'
  return authority.canReject ? 'authority.authorizerReject' : 'authority.authorizer'
}
