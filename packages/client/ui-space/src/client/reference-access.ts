/** Stable authorization inputs for previews of original workspace content. */
import type { SpaceSnapshot } from '@moonweaveai/cantilune-space/types'

const accessReasons: ReadonlySet<string> = new Set([
  'grant', 'grant-revoked', 'member', 'member-role', 'settings', 'audience',
  'space-archived', 'space-restored', 'page-trashed', 'page-restored', 'page-purged', 'page-deleted',
  // Page metadata includes inherited permission ancestry and aclMode.
  'page-updated', 'mount-attached', 'mount-detached', 'mount-changed',
  'agent-saved', 'agent-deleted', 'agent-session', 'work-set', 'run-work-set-created', 'record-execution-prepared', 'run-session',
])

/**
 * Select host changes that can alter access to a referenced page, project, or conversation in any space.
 * @param reason - the space/changed notification reason.
 * @returns whether cached previews must recheck authorization; body saves and cursor updates retain them.
 */
export function contentReferenceAccessChanged(reason: string): boolean {
  return accessReasons.has(reason)
}

/**
 * Identify permission changes without treating ordinary document saves as access changes.
 * @param snapshot - the current caller's authorized workspace projection.
 * @returns a comparable key used to invalidate resolved preview contents, including fixed revisions.
 */
export function contentReferenceAccessKey(snapshot: SpaceSnapshot | null): string {
  if (snapshot === null) return ''
  return JSON.stringify([
    snapshot.space.settings,
    snapshot.grants,
    snapshot.members.map(member => [member.principalId, member.status, member.role]),
    snapshot.pages.map(page => [page.id, page.parentId, page.aclMode, page.lifecycle]),
    snapshot.mounts.map(mount => mount.id),
    snapshot.workSets.map(workSet => [workSet.id, workSet.authorizedBy, workSet.sessionId,
      workSet.readablePageIds, workSet.writablePageIds, workSet.searchRootIds]),
  ])
}
