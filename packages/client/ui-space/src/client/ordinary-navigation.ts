/** Ordinary navigation excludes generated verification records while retaining their original locations and direct links. */
import type { SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'

type NavigationSnapshot = Pick<SpaceSnapshot, 'pages' | 'taskMeta' | 'navigationPageIds'>

/**
 * Select currently active ordinary pages from the authorized snapshot.
 * Host navigation identities include classification beneath unreadable parents; legacy snapshots use their readable verification ancestry.
 * @param snapshot - current permission-filtered pages and system-task classification.
 * @returns existing page records in snapshot order, without changing historical pages or their parent relationships.
 */
export function ordinaryNavigationPages(snapshot: NavigationSnapshot | null | undefined): SpaceSnapshot['pages'] {
  return listedPages(snapshot).filter(page => !isInternalRecord(page))
}

// Index records back an agent's persona. No page view opens them, so listing one leads to an error page.
function isInternalRecord(page: SpaceSnapshot['pages'][number]): boolean {
  return page.kind === 'organization' && page.organizationRole === 'index'
}

function listedPages(snapshot: NavigationSnapshot | null | undefined): SpaceSnapshot['pages'] {
  if (snapshot == null) return []
  if (snapshot.navigationPageIds !== undefined) {
    const visible = new Set(snapshot.navigationPageIds)
    return snapshot.pages.filter(page => page.lifecycle === 'active' && visible.has(page.id))
  }
  const hidden = new Set(snapshot.taskMeta.filter(meta => meta.verificationFor != null).map(meta => meta.pageId))
  const descendants = new Map<string, string[]>()
  for (const page of snapshot.pages) {
    if (page.parentId === null) continue
    const children = descendants.get(page.parentId) ?? []
    children.push(page.id)
    descendants.set(page.parentId, children)
  }
  const pending = [...hidden]
  for (let index = 0; index < pending.length; index++) {
    const parent = pending[index]
    if (parent === undefined) continue
    for (const id of descendants.get(parent) ?? []) {
      if (hidden.has(id)) continue
      hidden.add(id); pending.push(id)
    }
  }
  return snapshot.pages.filter(page => page.lifecycle === 'active' && !hidden.has(page.id))
}

/** A record listed by the Space tree and landing. */
export type SpaceDirectoryPage = SpaceSnapshot['pages'][number]

/** Ordinary pages split into the two kinds the Space tree and landing list. */
export interface SpaceDirectory {
  readonly pages: SpaceSnapshot['pages']
  readonly documents: SpaceSnapshot['pages']
  readonly databases: SpaceSnapshot['pages']
}

/**
 * Split ordinary pages into documents and databases, most recently updated first.
 * Database rows belong to their database and are not documents.
 * @param snapshot - current permission-filtered snapshot.
 * @returns all ordinary pages, the documents and the databases.
 */
export function spaceDirectory(snapshot: NavigationSnapshot | null | undefined): SpaceDirectory {
  const pages = [...ordinaryNavigationPages(snapshot)].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
  const databases = pages.filter(page => page.organizationRole === 'database')
  const databaseIds = new Set(databases.map(page => page.id))
  const documents = pages.filter(page =>
    (page.kind === 'content' || (page.kind === 'organization' && page.organizationRole === 'folder'))
    && page.organizationRole !== 'database'
    && (page.parentId === null || !databaseIds.has(page.parentId)))
  return { pages, documents, databases }
}
