/** Exact reference navigation preserves typed anchors without interpreting opaque legacy locations. */
import type { ReferenceView } from '@moonweaveai/cantilune-space/types'
import { contentReferenceLink, spaceContentAnchor } from '@moonweaveai/cantilune-space/references'

/**
 * Build an authorized relation target; an opaque or head-relative location opens the whole selected page.
 * @param relation - Server-owned scoped relation and its anchor encoding.
 * @returns typed content-reference URL; malformed structured anchors reject before opening.
 */
export function relationTargetLink(relation: ReferenceView): string {
  const anchor = relation.pin === 'head' || relation.anchor === null ? undefined
    : relation.anchorKind === 'block' ? { unit: 'block' as const, blockId: relation.anchor }
      : relation.anchorKind === 'content' ? spaceContentAnchor.parse(JSON.parse(relation.anchor)) : undefined
  return contentReferenceLink({ type: 'page', spaceId: relation.toSpaceId, pageId: relation.toPageId,
    ...(relation.pin === 'head' ? {} : { revisionId: relation.pin }), ...(anchor === undefined ? {} : { anchor }) })
}
