/** Check that a Space page inherits Space-wide read access from every active ancestor. */
import type { Context } from '@moonweaveai/cordis'

/**
 * Check that a page and all its active ancestors inherit Space-wide read access.
 * @param registry - ledger containing the page and its ancestors.
 * @param page - page whose inherited grants are inspected.
 * @returns whether ordinary Space members can inherit access without a role-specific grant.
 */
export function canInheritSpaceAccess(registry: Context['spaceRegistry'], page: {
  readonly parentId: string | null
  readonly spaceId: string
  readonly aclMode: string
}): boolean {
  if (page.aclMode !== 'inherit' || registry.getSpace(page.spaceId)?.settings.memberCanReadInherited !== true) return false
  const seen = new Set<string>()
  let parentId = page.parentId
  while (parentId !== null) {
    const parent = registry.getPage(parentId)
    if (parent === undefined || parent.spaceId !== page.spaceId || parent.lifecycle !== 'active' || parent.aclMode !== 'inherit'
      || registry.pageAudience(parentId) !== 'space' || seen.has(parentId)) return false
    seen.add(parentId)
    parentId = parent.parentId
  }
  return true
}
