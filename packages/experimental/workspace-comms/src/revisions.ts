/**
 * Revision book: the monotonic `rev` of every entity this package serves. The services that own groups, messages,
 * Inbox items, and allowances keep no revision, so the book counts each change observed on their storage domains and
 * each action. Counters live in memory and are written behind to the `rev` table; a Host restart reloads them.
 * @module @moonweaveai/orsus-experimental-workspace-comms/revisions
 */

import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { workspaceCommsSpec } from './schema.ts'

type CommsDomain = Domain<typeof workspaceCommsSpec>

const keyOf = (kind: string, id: string): string => `${kind}:${id}`

/** Counts entity revisions: one rising counter per entity, whichever Space announces the change. */
export class RevisionBook {
  private readonly revs = new Map<string, number>()
  private readonly pending = new Map<string, Promise<void>>()

  /**
   * @param domain - open communication storage domain; its stored counters seed the book.
   * @param report - receives a failed write-behind.
   */
  constructor(private readonly domain: CommsDomain, private readonly report: (error: unknown) => void) {
    // Stores written by earlier versions also hold per-Space rows, `<spaceId>\0<kind>:<id>`; the highest one wins.
    for (const [stored, rev] of domain.table('rev').entries()) {
      const key = stored.slice(stored.indexOf('\0') + 1)
      this.revs.set(key, Math.max(rev, this.revs.get(key) ?? 1))
    }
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
   * Count one change and serialize its persistence per key so stored revisions stay monotonic.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the revision after the change.
   */
  bump(kind: string, id: string): number {
    const key = keyOf(kind, id)
    const next = this.current(kind, id) + 1
    this.revs.set(key, next)
    const prev = this.pending.get(key) ?? Promise.resolve()
    const write = prev
      .then(() => this.domain.table('rev').put(key, next))
      .catch(this.report)
      .finally(() => {
        if (this.pending.get(key) === write) this.pending.delete(key)
      })
    this.pending.set(key, write)
    return next
  }

  /**
   * Resolve once every in-flight revision write has settled.
   * @returns a promise that resolves when no writes remain pending.
   */
  async flush(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending.values()])
  }
}
