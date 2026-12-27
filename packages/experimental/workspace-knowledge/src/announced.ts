/**
 * What a Space change sends to open pages: the docs, comments, and file-access entries that differ from what was last
 * announced, instead of every entity of the Space.
 */

import { EntityId, type EntityPatch } from '@moonweaveai/orsus-experimental-workspace-domain'
import { COMMENT_KIND, commentRev } from './comments.ts'
import { DOC_KIND, docRev, isDoc } from './docs.ts'
import { FILE_ACCESS_KIND } from './files.ts'
import type { KnowledgePorts } from './ports.ts'

/** One announceable entity: its patch, and a value that differs exactly when a reader would take the patch. */
interface Entry {
  readonly patch: EntityPatch
  readonly stamp: string
}

/** What one Space looked like when it was last announced. */
interface Announced {
  /** Space-wide facts that decide who reads what; any difference sends everything again. */
  readonly members: string
  /** The same for each page that existed then, so a new page is not a change of access. */
  readonly pageAccess: ReadonlyMap<string, string>
  readonly stamps: ReadonlyMap<string, string>
}

/**
 * Track the entities announced for each Space. A reader keeps an entity until a patch carries a newer revision, so an
 * unchanged revision is not sent again. A change of members, grants, or page audience can show a reader an entity whose
 * revision did not move, so it sends every entry of that Space.
 */
export class SpaceAnnouncements {
  private readonly spaces = new Map<string, Announced>()

  /** @param ports - Host services the entries are read from. */
  constructor(private readonly ports: KnowledgePorts) {}

  /**
   * Record a Space as already known to its readers, who load complete lists when they connect.
   * @param spaceId - Space to record.
   */
  remember(spaceId: string): void {
    this.read(spaceId, 'startup')
  }

  /**
   * Read what changed in a Space since it was last announced, and record the new state.
   * @param spaceId - changed Space.
   * @param reason - the `space/changed` reason; `public-comment` also reads visitor comments.
   * @returns the patches to announce, none when nothing a reader holds differs.
   */
  changed(spaceId: string, reason: string): EntityPatch[] {
    return this.read(spaceId, reason)
  }

  private read(spaceId: string, reason: string): EntityPatch[] {
    const { space, domain } = this.ports
    const before = this.spaces.get(spaceId)
    const entries = new Map<string, Entry>()
    const pageAccess = new Map<string, string>()
    const add = (patch: EntityPatch, stamp = String(patch.rev)): void => {
      entries.set(`${patch.kind}\0${patch.id}`, { patch, stamp })
    }
    const personas = new Set(this.ports.residents?.list?.().map(resident => resident.charter.personaPage.pageId))
    const pages = space.listPages(spaceId)
    for (const page of pages) {
      pageAccess.set(page.id, JSON.stringify([page.parentId, page.aclMode, space.pageAudience(page.id),
        space.grantsFor(page.id).map(({ id: _id, ...grant }) => grant)]))
      if (isDoc(page) && !personas.has(page.id)) {
        const metaRev = domain.table('doc_meta').get(page.id)?.rev ?? 0
        const dbRev = domain.table('doc_db').get(page.id)?.rev ?? 0
        add({ kind: DOC_KIND, id: EntityId(page.id), rev: Math.max(docRev(page), metaRev, dbRev), op: 'put' })
      }
      if (page.lifecycle === 'purged') continue
      for (const comment of space.listComments(page.id)) {
        if (comment.deletedAt !== null) continue
        const movedRev = domain.table('comment_anchor').get(comment.id)?.rev ?? 0
        add({ kind: COMMENT_KIND, id: EntityId(comment.id), rev: Math.max(commentRev(comment), movedRev), op: 'put' })
      }
    }
    if (reason === 'public-comment') {
      for (const page of pages) {
        for (const comment of space.publicComments(page.id)) {
          add({ kind: COMMENT_KIND, id: EntityId(comment.id), rev: comment.createdAt, op: 'put' })
        }
      }
    }
    const members = space.listMembers(spaceId)
    const requests = space.accessRequests(spaceId).filter(row => row.kind === 'file')
    for (const member of members) {
      const own = requests.filter(row => row.requesterId === member.principalId).map(row => [row.pageId, row.state])
      add({ kind: FILE_ACCESS_KIND, id: EntityId(member.principalId), rev: this.ports.now(), op: 'put' },
        JSON.stringify([member.role, own]))
    }
    const next: Announced = {
      members: JSON.stringify([members.map(member => [member.principalId, member.role, member.status]),
        space.getSpace(spaceId)?.settings]),
      pageAccess,
      // Visitor comments are read for their own reason only, so earlier stamps stay.
      stamps: new Map([...before?.stamps ?? [], ...[...entries].map(([key, entry]) => [key, entry.stamp] as const)]),
    }
    this.spaces.set(spaceId, next)
    const everything = before === undefined || before.members !== next.members
      || [...before.pageAccess].some(([pageId, access]) => pageAccess.has(pageId) && pageAccess.get(pageId) !== access)
    return [...entries].flatMap(([key, entry]) => everything || before.stamps.get(key) !== entry.stamp ? [entry.patch] : [])
  }
}
