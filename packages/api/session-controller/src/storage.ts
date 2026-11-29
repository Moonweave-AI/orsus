/** Session log storage usage and age-based pruning for the Settings storage page. */

import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/dsh-session'
import { SessionAlreadyOwnedError } from '@moonweaveai/dsh-session-persistence'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type {} from '@moonweaveai/dsh-workspace'
import type {
  SessionPruneRequest, SessionPruneValue, SessionStorageUsageValue, SessionSummary,
} from './types.ts'

const DAY_MS = 24 * 60 * 60 * 1000

/** Narrows a set of Session ids to the ones the calling account may see. */
export type VisibleSessionIds = (ids: readonly string[]) => Promise<ReadonlySet<string>>

/**
 * Reads how much disk the stored Session logs use and removes stored Sessions that have been idle for a number of
 * days. A removal takes whole lineages: a Session and the subagent Sessions it started go together, and none of
 * them may be live, running, or pinned.
 */
export class SessionStorage {
  /**
   * @param ctx - Host context carrying the Workspace registry and the optional Session persistence service.
   * @param summaries - reads every Session summary, with its last activity and lineage, without activating an Agent.
   * @param visible - narrows Session ids to the calling account's visible ones.
   */
  constructor(
    private readonly ctx: Context,
    private readonly summaries: (signal: AbortSignal) => Promise<readonly SessionSummary[]>,
    private readonly visible: VisibleSessionIds,
  ) {}

  /**
   * Total the stored Sessions the caller can see.
   * @param signal - cancels the persistence listing.
   * @returns counts and bytes; all zero when no persistence backend is mounted.
   */
  async usage(signal: AbortSignal): Promise<SessionStorageUsageValue> {
    const stored = await this.ctx.get('sessionPersistence')?.list({ signal }) ?? []
    const visible = await this.visible(stored.map(snapshot => snapshot.header.id))
    let events = 0
    let bytes = 0
    let oldestCreatedAt: number | undefined
    let sessions = 0
    for (const snapshot of stored) {
      if (!visible.has(snapshot.header.id)) continue
      sessions++
      events += snapshot.eventCount ?? 0
      bytes += snapshot.sizeBytes ?? 0
      oldestCreatedAt = Math.min(oldestCreatedAt ?? snapshot.header.createdAt, snapshot.header.createdAt)
    }
    return { sessions, events, bytes, ...(oldestCreatedAt === undefined ? {} : { oldestCreatedAt }) }
  }

  /**
   * Preview or perform the removal of Sessions whose last activity is older than the cutoff.
   * @param request - idle days, whether to only preview, and for a removal the previewed Session count.
   * @param calledByOwner - whether an unrestricted owner Peer made the call; only the owner may remove.
   * @param signal - cancels the selection and stops a removal between Sessions.
   * @returns the selection and, for a removal, how many Sessions were removed.
   * @throws RemoteError when the days are not a positive integer, a removal is not made by the owner, no
   *   persistence backend is mounted, the selection no longer matches `expectedSessions`, or a removal fails.
   */
  async prune(request: SessionPruneRequest, calledByOwner: boolean, signal: AbortSignal): Promise<SessionPruneValue> {
    const { olderThanDays, dryRun } = request
    if (!Number.isSafeInteger(olderThanDays) || olderThanDays < 1) {
      throw new RemoteError('gateway/bad-request', 'olderThanDays must be a positive integer', {})
    }
    if (!dryRun) {
      if (!calledByOwner) throw new RemoteError('session/prune-refused', 'only the owner may remove stored sessions', { reason: 'owner-only' })
      if (request.expectedSessions === undefined) {
        throw new RemoteError('gateway/bad-request', 'expectedSessions is required to remove sessions', {})
      }
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) throw new RemoteError('gateway/internal', 'session storage is unavailable: no persistence backend is mounted', {})
    const cutoff = Date.now() - olderThanDays * DAY_MS
    const selected = await this.select(cutoff, signal)
    const sizes = new Map((await persistence.list({ signal })).map(snapshot => [snapshot.header.id, snapshot.sizeBytes ?? 0]))
    const bytes = selected.reduce((total, id) => total + (sizes.get(id) ?? 0), 0)
    if (dryRun) return { dryRun, cutoff, sessions: selected.length, bytes, removed: 0 }
    if (selected.length !== request.expectedSessions) {
      throw new RemoteError('session/prune-refused', `the selection changed from ${String(request.expectedSessions)} to ${String(selected.length)} sessions`, {
        reason: 'selection-changed', sessions: selected.length,
      })
    }
    let removed = 0
    for (const id of selected) {
      signal.throwIfAborted()
      try {
        if (await persistence.discard(id, { signal })) removed++
      } catch (error: unknown) {
        // A writer took the Session after the selection: it is in use again, so it stays.
        if (error instanceof SessionAlreadyOwnedError) continue
        throw new RemoteError('gateway/internal', `removed ${String(removed)} of ${String(selected.length)} sessions before "${id}" failed: ${String(error)}`, {})
      }
      await this.ctx.workspaceRegistry.unarchiveSession(id)
    }
    return { dryRun, cutoff, sessions: selected.length, bytes, removed }
  }

  /** Ids of every Session in a removable lineage, idle since before the cutoff. */
  private async select(cutoff: number, signal: AbortSignal): Promise<SessionId[]> {
    const items = await this.summaries(signal)
    const visible = await this.visible(items.map(item => item.sessionId))
    const known = new Set(items.map(item => item.sessionId))
    const children = new Map<SessionId, SessionSummary[]>()
    for (const item of items) {
      if (item.origin !== 'subagent' || item.parentSessionId === undefined || !known.has(item.parentSessionId)) continue
      children.set(item.parentSessionId, [...children.get(item.parentSessionId) ?? [], item])
    }
    const pinned = new Set(this.ctx.workspaceRegistry.pinnedSessionIds)
    const selected: SessionId[] = []
    for (const root of items) {
      const isChild = root.origin === 'subagent' && root.parentSessionId !== undefined && known.has(root.parentSessionId)
      if (isChild) continue
      const lineage = descendants(root, children)
      const removable = !pinned.has(root.sessionId) && lineage.every(member => this.removable(member, visible))
      if (removable && Math.max(...lineage.map(member => member.updatedAt)) < cutoff) {
        selected.push(...lineage.map(member => member.sessionId))
      }
    }
    return selected
  }

  /** Whether one Session may be removed: stored in the current format, visible, and in no live use. */
  private removable(item: SessionSummary, visible: ReadonlySet<string>): boolean {
    return visible.has(item.sessionId) && item.formatStatus !== 'migration-required'
      && !item.agentAvailable && !item.running && this.ctx.sessions.get(item.sessionId) === undefined
  }
}

/** The Session and every subagent Session below it. */
function descendants(root: SessionSummary, children: ReadonlyMap<SessionId, readonly SessionSummary[]>): SessionSummary[] {
  const lineage = [root]
  for (const member of lineage) lineage.push(...children.get(member.sessionId) ?? [])
  return lineage
}
