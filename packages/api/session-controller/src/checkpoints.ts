/** Restore points and the artifact index of one Session: the log's announcements joined with the Host's live snapshots. */
import type { Context } from '@moonweaveai/cordis'
import type { SessionEvent, SessionId } from '@moonweaveai/cantilune-session'
import { SessionQueryError } from '@moonweaveai/cantilune-session-query'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-tool-present/types'
import type {} from '@moonweaveai/cantilune-workspace-changes/types'
import { apiSessionUseError } from './agent.ts'
import type {
  SessionArtifact,
  SessionArtifactsRequest,
  SessionArtifactsValue,
  SessionRestorePoint,
  SessionRestorePointsRequest,
  SessionRestorePointsValue,
  SessionRestoreRequest,
  SessionRestoreValue,
} from './types.ts'

/** Ordered log events of one Session read without activating its Agent. */
async function readEvents(ctx: Context, sessionId: SessionId): Promise<readonly SessionEvent[]> {
  try {
    using observed = await ctx.sessionQuery.observeSession(sessionId)
    return observed.events
  } catch (error) {
    if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
    throw new RemoteError('gateway/internal', `session "${sessionId}" is unavailable: ${String(error)}`, {})
  }
}

function isCount(value: unknown, least: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= least
}

/** Restore points, the approval-gated restore, and the artifact index of Sessions. */
export class SessionCheckpointController {
  /** @param ctx - Host context carrying Session reads and, when composed, `workspaceChanges`. */
  constructor(private readonly ctx: Context) {}

  /**
   * The restore points a Session's log announces.
   * @param request - Session identity.
   * @returns the points in log order; a point this Host no longer holds is not `restorable`.
   * @throws RemoteError when the Session does not exist or cannot be read.
   */
  async restorePoints(request: SessionRestorePointsRequest): Promise<SessionRestorePointsValue> {
    const events = await readEvents(this.ctx, request.sessionId)
    const live = new Set(this.ctx.get('workspaceChanges')?.restorePoints(request.sessionId)?.map(point => point.seq))
    const points: SessionRestorePoint[] = []
    for (const event of events) {
      if (event.type !== 'workspace/restore-point') continue
      const { turn, kind, cutSeq } = event.data
      // The record is ignorable, so a newer build may have written another form; only this form is listed.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The log may hold a form a newer build wrote.
      if (!isCount(turn, 1) || (kind !== 'turn-start' && kind !== 'before-restore')) continue
      points.push({
        seq: event.seq, turn, kind, ...isCount(cutSeq, 0) ? { cutSeq } : {}, restorable: live.has(event.seq),
      })
    }
    return { points }
  }

  /**
   * Return the Session's workspace to a restore point. The call is sensitive: the owner's own call is its
   * approval, any other caller needs an allowed approval request for exactly this point.
   * @param request - Session, point, and optional approval request id.
   * @param calledByOwner - whether an unrestricted owner Peer made the call.
   * @param signal - cancels the restore between files.
   * @returns the saved point, the audit event, and the file counts.
   * @throws RemoteError when the Session is protected, the restore is refused, or a file cannot be written.
   */
  async restore(request: SessionRestoreRequest, calledByOwner: boolean, signal: AbortSignal): Promise<SessionRestoreValue> {
    const { sessionId } = request
    const denied = this.ctx.sessions.checkUse(sessionId, 'open')
    if (denied !== undefined) throw apiSessionUseError(denied)
    const service = this.ctx.get('workspaceChanges')
    if (service === undefined) {
      throw new RemoteError('session/restore-refused', 'this Host records no workspace restore points', { sessionId, reason: 'unavailable' })
    }
    let result
    try {
      result = await service.restore(
        sessionId, request.point, calledByOwner ? { kind: 'owner' } : { kind: 'approval', id: request.approval ?? '' }, signal,
      )
    } catch (error) {
      if (signal.aborted) throw new RemoteError('gateway/cancelled', 'restore was aborted', {})
      throw new RemoteError('gateway/internal', `failed to restore session "${sessionId}": ${String(error)}`, {})
    }
    if (result.kind === 'refused') {
      throw new RemoteError('session/restore-refused', `restore refused: ${result.reason}`, { sessionId, reason: result.reason })
    }
    return { saved: result.saved, seq: result.seq, files: result.files, unrestorable: result.unrestorable }
  }

  /**
   * The files a Session's turns handed to the user: presented files and each turn's latest observed changes.
   * @param request - Session identity.
   * @returns the artifacts in turn order and the turns whose changes this Host can no longer list.
   * @throws RemoteError when the Session does not exist or cannot be read.
   */
  async artifacts(request: SessionArtifactsRequest): Promise<SessionArtifactsValue> {
    const events = await readEvents(this.ctx, request.sessionId)
    const presented: SessionArtifact[] = []
    // A later announcement for one turn replaces the earlier one.
    const latestChanges = new Map<number, number>()
    for (const event of events) {
      if (event.type === 'workspace/changes') {
        if (isCount(event.data.turn, 1)) latestChanges.set(event.data.turn, event.seq)
        continue
      }
      if (event.type !== 'deliverables/presented' || !isCount(event.data.turn, 1) || !Array.isArray(event.data.files)) continue
      for (const file of event.data.files) {
        if (typeof file.path !== 'string' || file.path === '') continue
        presented.push({
          kind: 'presented', seq: event.seq, turn: event.data.turn, path: file.path,
          ...typeof file.description === 'string' ? { description: file.description } : {},
        })
      }
    }
    const changed: SessionArtifact[] = []
    const expiredTurns: number[] = []
    for (const [turn, seq] of latestChanges) {
      const summary = this.ctx.get('workspaceChanges')?.summary(request.sessionId, seq)
      if (summary === undefined) { expiredTurns.push(turn); continue }
      for (const file of summary.files) {
        changed.push({ kind: 'changed', seq, turn, path: file.path, display: file.display, added: file.added, deleted: file.deleted })
      }
    }
    const kindRank = (artifact: SessionArtifact): number => artifact.kind === 'presented' ? 0 : 1
    const artifacts = [...presented, ...changed].sort((a, b) => a.turn - b.turn || kindRank(a) - kindRank(b) || a.seq - b.seq)
    return { artifacts, expiredTurns: expiredTurns.sort((a, b) => a - b) }
  }
}
