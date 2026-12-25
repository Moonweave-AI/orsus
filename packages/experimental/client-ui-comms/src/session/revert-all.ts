/** Returning the files of a Session to its start through the restore points the Host records for each turn. */
import type { SessionRestorePointsRequest, SessionRestorePointsValue, SessionRestoreRequest, SessionRestoreValue } from '@moonweaveai/orsus-api-session-controller/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** Failure of a Host call, reduced to what the notice needs. */
interface CallFailure {
  readonly ok: false
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown }
}

/** Restore methods of the Session remote. */
export interface SessionRestoreRemote {
  restorePoints(request: SessionRestorePointsRequest):
  Promise<{ readonly ok: true; readonly value: SessionRestorePointsValue } | CallFailure>
  restore(request: SessionRestoreRequest): Promise<{ readonly ok: true; readonly value: SessionRestoreValue } | CallFailure>
}

/** The open Session, as far as stopping its turn needs it. */
export interface StoppableSession {
  getSnapshot(): { readonly running: boolean }
  subscribe(listener: () => void): () => void
  cancel(): Promise<{ readonly ok: boolean }>
}

/** Milliseconds a stopped turn may take to end before the revert gives up. */
const STOP_TIMEOUT_MS = 20_000

/** Why {@link SessionStart.revert} changed nothing. */
export type RevertFailure = 'busy' | 'no-start' | 'failed'

/** Outcome of undoing a revert; `changed` when files were edited after the revert, so nothing was overwritten. */
export type RevertUndo = 'done' | 'changed' | 'failed'

/** Outcome of {@link SessionStart.revert}; `undo` returns the replaced files. */
export type RevertResult =
  | { readonly ok: true; readonly files: number; readonly undo: () => Promise<RevertUndo> }
  | { readonly ok: false; readonly reason: RevertFailure; readonly detail: string }

/** Access to the state the files of a Session had before its first turn. */
export interface SessionStart {
  /**
   * Whether the Host can still return to the start of the Session. The first turn announces its start when it ends, so a
   * running Session without any restore point counts as available.
   */
  available(sessionId: SessionId): Promise<boolean>
  /**
   * Stop the running turn, run `save`, and return the files that the Session's turns changed to their first state.
   * @param save - stores the current files; false abandons the revert before any file changes.
   */
  revert(sessionId: SessionId, save: () => Promise<boolean>): Promise<RevertResult>
}

function stopped(session: StoppableSession): Promise<boolean> {
  if (!session.getSnapshot().running) return Promise.resolve(true)
  return new Promise((resolve) => {
    const finish = (ended: boolean): void => {
      clearTimeout(timer)
      unsubscribe()
      resolve(ended)
    }
    const timer = setTimeout(() => { finish(false) }, STOP_TIMEOUT_MS)
    const unsubscribe = session.subscribe(() => { if (!session.getSnapshot().running) finish(true) })
  })
}

/**
 * Build the access to Session start states.
 * @param remote - restore methods of the Session remote; undefined while it is not connected.
 * @param sessionOf - open Session by id.
 * @returns the availability check and the revert.
 */
export function createSessionStart(
  remote: () => SessionRestoreRemote | undefined,
  sessionOf: (sessionId: SessionId) => StoppableSession | undefined,
): SessionStart {
  const firstPoint = async (sessionId: SessionId) => {
    const result = await remote()?.restorePoints({ sessionId })
    if (result?.ok !== true) return undefined
    const { points } = result.value
    return { any: points.length > 0, start: points.find(point => point.turn === 1 && point.kind === 'turn-start' && point.restorable)?.seq }
  }
  const failure = (error: CallFailure['error']): RevertResult =>
    ({ ok: false, reason: error.code === 'session/restore-refused' ? 'busy' : 'failed', detail: error.message })
  return {
    available: async (sessionId) => {
      const found = await firstPoint(sessionId)
      return found !== undefined && (found.start !== undefined || (!found.any && sessionOf(sessionId)?.getSnapshot().running === true))
    },
    revert: async (sessionId, save) => {
      const session = sessionOf(sessionId)
      const service = remote()
      if (session === undefined || service === undefined) return { ok: false, reason: 'no-start', detail: '' }
      if (session.getSnapshot().running && (!(await session.cancel()).ok || !await stopped(session))) {
        return { ok: false, reason: 'busy', detail: '' }
      }
      const start = (await firstPoint(sessionId))?.start
      if (start === undefined) return { ok: false, reason: 'no-start', detail: '' }
      if (!await save()) return { ok: false, reason: 'failed', detail: '' }
      const restored = await service.restore({ sessionId, point: start })
      if (!restored.ok) return failure(restored.error)
      const { saved, files } = restored.value
      const undo = async (): Promise<RevertUndo> => {
        const back = await service.restore({ sessionId, point: saved })
        if (back.ok) return 'done'
        const { details } = back.error
        return typeof details === 'object' && details !== null && 'reason' in details && details.reason === 'changed' ? 'changed' : 'failed'
      }
      return { ok: true, files, undo }
    },
  }
}
