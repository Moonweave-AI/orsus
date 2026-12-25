/** Revisions and announcements of the per-member aggregates `home` and `proactive`. @module */

import type { Context } from '@moonweaveai/cordis'
import { EntityId, type WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'

/** Strictly increasing revisions of an aggregate, derived from content. */
export class AggregateRevisions {
  private readonly seen = new Map<string, { readonly rev: number; readonly print: string }>()

  /**
   * Read the revision of one member's aggregate.
   * @param actor - member whose aggregate was built.
   * @param print - its content without the time of the read.
   * @returns the last revision while the content is the same, else a higher one.
   */
  stamp(actor: WorkspaceActor, print: string): number {
    const key = `${actor.spaceId}\0${actor.id}`
    const known = this.seen.get(key)
    if (known?.print === print) return known.rev
    const rev = Math.max(Date.now(), (known?.rev ?? 0) + 1)
    this.seen.set(key, { rev, print })
    return rev
  }
}

/**
 * Announces an aggregate after its sources change. Building one reads the whole Space, so changes in the same turn of
 * the event loop share one build, which runs after the turn: a write is answered before its aggregates are rebuilt.
 * Only members whose revision differs from the last announced one are announced.
 */
export class AggregateAnnouncer {
  private readonly stale = new Set<string>()
  private readonly announced = new Map<string, number>()
  private turn: NodeJS.Immediate | undefined

  /**
   * @param ctx - Host context with `spaceRegistry`, `workspaceDomain`, and the logger that receives failed builds.
   * @param kind - entity kind of the aggregate; entity ids are member principal ids.
   * @param revisionOf - builds one member's aggregate and returns its revision.
   */
  constructor(
    private readonly ctx: Context,
    private readonly kind: string,
    private readonly revisionOf: (actor: WorkspaceActor) => number,
  ) {}

  /**
   * Rebuild and announce the aggregates of a Space after the current turn.
   * @param spaceId - Space whose sources changed.
   */
  mark(spaceId: string): void {
    this.stale.add(spaceId)
    this.turn ??= setImmediate(() => {
      this.turn = undefined
      const spaces = [...this.stale]
      this.stale.clear()
      for (const id of spaces) {
        try {
          this.announce(id)
        } catch (error) {
          this.ctx.logger.error(`The ${this.kind} aggregates of a Space could not be rebuilt; open pages keep the last ones.`, error)
        }
      }
    })
  }

  /** Drop the announcements that have not run. */
  dispose(): void {
    clearImmediate(this.turn)
    this.turn = undefined
    this.stale.clear()
  }

  private announce(spaceId: string): void {
    const patches = this.ctx.spaceRegistry.listMembers(spaceId).filter(row => row.status === 'active').flatMap((row) => {
      const rev = this.revisionOf({ kind: 'human', id: row.principalId, spaceId })
      const key = `${spaceId}\0${row.principalId}`
      if (this.announced.get(key) === rev) return []
      this.announced.set(key, rev)
      return [{ kind: this.kind, id: EntityId(row.principalId), rev, op: 'put' as const }]
    })
    if (patches.length > 0) this.ctx.workspaceDomain.announce(spaceId, patches)
  }
}
