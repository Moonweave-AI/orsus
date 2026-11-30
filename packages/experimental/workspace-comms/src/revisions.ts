/**
 * Revision book: the monotonic `rev` of every entity this package serves. The services that own groups, messages,
 * Inbox items, and allowances keep no revision, so the book counts each change observed on their storage domains and
 * each action. Counters live in memory and are written behind to the `rev` table; a Host restart reloads them.
 * @module @moonweaveai/dsh-experimental-workspace-comms/revisions
 */

import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { workspaceCommsSpec } from './schema.ts'

type CommsDomain = Domain<typeof workspaceCommsSpec>

const keyOf = (kind: string, id: string): string => `${kind}:${id}`

/** Counts entity revisions. */
export class RevisionBook {
  private readonly revs = new Map<string, number>()

  /**
   * @param domain - open communication storage domain; its stored counters seed the book.
   * @param report - receives a failed write-behind.
   */
  constructor(private readonly domain: CommsDomain, private readonly report: (error: unknown) => void) {
    for (const [key, rev] of domain.table('rev').entries()) this.revs.set(key, rev)
  }

  /**
   * Read the current revision.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the revision; 1 for an entity that never changed since it was first seen.
   */
  current(kind: string, id: string): number {
    return this.revs.get(keyOf(kind, id)) ?? 1
  }

  /**
   * Count one change.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the revision after the change.
   */
  bump(kind: string, id: string): number {
    const key = keyOf(kind, id)
    const next = (this.revs.get(key) ?? 1) + 1
    this.revs.set(key, next)
    this.domain.table('rev').put(key, next).catch(this.report)
    return next
  }
}
