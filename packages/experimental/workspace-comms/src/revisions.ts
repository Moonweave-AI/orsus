/**
 * Revision book: the monotonic `rev` of every entity this package serves. The services that own groups, messages,
 * Inbox items, and allowances keep no revision, so the book counts each change observed on their storage domains and
 * each action. Counters live in memory and are written behind to the `rev` table; a Host restart reloads them.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/revisions
 */

import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import type { workspaceCommsSpec } from './schema.ts'

type CommsDomain = Domain<typeof workspaceCommsSpec>

const legacyKeyOf = (kind: string, id: string): string => `${kind}:${id}`
const keyOf = (kind: string, id: string, spaceId?: string): string =>
  spaceId !== undefined && spaceId !== '' ? `${spaceId}\0${kind}:${id}` : legacyKeyOf(kind, id)

/** Counts entity revisions. */
export class RevisionBook {
  private readonly revs = new Map<string, number>()
  private readonly pending = new Map<string, Promise<void>>()

  /**
   * @param domain - open communication storage domain; its stored counters seed the book.
   * @param report - receives a failed write-behind.
   */
  constructor(private readonly domain: CommsDomain, private readonly report: (error: unknown) => void) {
    for (const [key, rev] of domain.table('rev').entries()) this.revs.set(key, rev)
  }

  /**
   * Read the current revision, falling back to legacy unscoped keys when a Space-scoped counter has not yet been written.
   * @param kind - entity kind.
   * @param id - entity id.
   * @param spaceId - optional owning Space id to scope the revision counter.
   * @returns the revision; 1 for an entity that never changed since it was first seen.
   */
  current(kind: string, id: string, spaceId?: string): number {
    if (spaceId !== undefined && spaceId !== '') {
      const scoped = this.revs.get(keyOf(kind, id, spaceId))
      if (scoped !== undefined) return scoped
    }
    return this.revs.get(legacyKeyOf(kind, id)) ?? 1
  }

  /**
   * Count one change and serialize its persistence per key so stored revisions stay monotonic.
   * @param kind - entity kind.
   * @param id - entity id.
   * @param spaceId - optional owning Space id to scope the revision counter.
   * @returns the revision after the change.
   */
  bump(kind: string, id: string, spaceId?: string): number {
    const key = keyOf(kind, id, spaceId)
    const base = this.revs.get(key)
      ?? (spaceId !== undefined && spaceId !== '' ? this.revs.get(legacyKeyOf(kind, id)) : undefined)
      ?? 1
    const next = base + 1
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
