/** Per-turn workspace change summaries, the Session event announcing them, and the Host service serving them with their comparisons. */
import type { SessionId } from '@moonweaveai/orsus-session/types'

/** One file changed during a turn, with line counts from git or from the whole-file captures around its file-tool edits. */
export interface WorkspaceChangedFile {
  /** Path relative to the Session working directory, or an absolute Host path outside it. */
  path: string
  /**
   * Sort key and label: the relative path inside the working directory, a
   * `../` path for repository files above it, a `~` path under the home
   * directory, otherwise the absolute path. Always slash-separated.
   */
  display: string
  /** Lines added; zero for a binary or oversized file. */
  added: number
  /** Lines deleted; zero for a binary or oversized file. */
  deleted: number
  /** Present when git reported the file as binary, or when a captured side holds a NUL byte. */
  binary?: true
  /** Present when a captured side exceeded the plugin's `maxFileBytes`; the file is listed without counts or comparison. */
  oversized?: true
}

/** Files changed during one top-level turn, kept on the Host until its Session is disposed. */
export interface WorkspaceChangesSummary {
  /** The turn whose file changes this summary describes. */
  turn: number
  /** The Session working directory `path` values are relative to. */
  cwd: string
  /** Changed files in `display` order, capped at the plugin's `maxFiles`. */
  files: WorkspaceChangedFile[]
  /** Complete changed-file count, including files omitted by the cap. */
  total: number
  /** Lines added over every changed file, including files omitted by the cap. */
  added: number
  /** Lines deleted over every changed file, including files omitted by the cap. */
  deleted: number
  /** Git tree ids of the turn-start and turn-end snapshots; absent when no snapshot was taken. */
  snapshot?: { before: string; after: string }
  /** The turn's latest test run, when a tool result published one; absent otherwise. */
  tests?: WorkspaceTestRun
}

/**
 * One test run a tool result published for its turn, read from the result's
 * `meta.testRun`. Every count is a non-negative safe integer; a `meta.testRun`
 * that lacks `passed` or `failed`, or carries another value type, is ignored.
 */
export interface WorkspaceTestRun {
  /** Tests that passed. */
  passed: number
  /** Tests that failed. */
  failed: number
  /** Tests that were skipped; zero when the run did not report any. */
  skipped: number
  /** Command line the run executed, when the result named it. */
  command?: string
  /** Sequence of the `tool/result` event that published the run, so a client can open the run's output in its Session. */
  seq: number
}

/** One unified-diff hunk with three context lines; every line keeps its `+`, `-`, or space prefix. */
export interface WorkspaceDiffHunk {
  /** First line of the hunk in the turn-start content, 1-based; a side without lines starts at 1 with zero lines. */
  oldStart: number
  /** Lines of the hunk taken from the turn-start content. */
  oldLines: number
  /** First line of the hunk in the turn-end content, 1-based; a side without lines starts at 1 with zero lines. */
  newStart: number
  /** Lines of the hunk taken from the turn-end content. */
  newLines: number
  /** Hunk body in order, each line prefixed with `+`, `-`, or a space. */
  lines: string[]
}

/** The comparison of one listed file's turn-start and turn-end contents, computed when asked for. */
export type WorkspaceFileDiff =
  | {
    kind: 'text'
    /** The listed file's `path`. */
    path: string
    /** The listed file's `display`. */
    display: string
    /** Whether the file existed at turn start. */
    before: boolean
    /** Whether the file existed at turn end. */
    after: boolean
    /** Hunks in file order; empty when both sides hold the same lines. */
    hunks: WorkspaceDiffHunk[]
    /** True when the line comparison exceeded the plugin's `diffTimeoutMs` and every line is shown as replaced. */
    coarse: boolean
  }
  /** A side git reported as binary or that holds a NUL byte; no lines are served. */
  | { kind: 'binary'; path: string; display: string }
  /** A side larger than the plugin's `maxFileBytes`; no lines are served. */
  | { kind: 'oversized'; path: string; display: string }

/** One restorable workspace state of a live Session, as announced by a `workspace/restore-point` event. */
export interface WorkspaceRestorePoint {
  /** Sequence of the announcing `workspace/restore-point` event; the point's identity. */
  seq: number
  /** The turn whose start the point captured; for `before-restore`, the latest turn when the restore ran. */
  turn: number
  /** `turn-start` was taken when a turn began; `before-restore` was saved by a restore, so that restore can itself be reverted. */
  kind: WorkspaceRestorePointKind
  /** Last log event the captured state includes; a fork cut here branches from the same point. Absent when no event precedes it. */
  cutSeq?: number
}

/** How a restore point came to exist. */
export type WorkspaceRestorePointKind = 'turn-start' | 'before-restore'

/** Who authorizes a restore, which overwrites and deletes workspace files. */
export type WorkspaceRestoreAuthority =
  /** The Session's owner chose it in person; the owner's confirmation is the approval. */
  | { kind: 'owner' }
  /** A one-shot approval decided in this Session's log for exactly this restore point; it cannot authorize a second restore. */
  | { kind: 'approval'; id: string }

/**
 * The `reason` an approval request carries to authorize restoring one point. The request names the tool
 * `workspace/restore`; the Session log must hold its `approval/asked` with this reason and an
 * `approval/decided` of `allowed-once`.
 * @param point - sequence of the `workspace/restore-point` event to return to.
 * @returns the reason text the asker passes and the restore checks.
 */
export function restoreApprovalReason(point: number): string {
  return `workspace-restore:${point}`
}

/** Why a restore changed nothing. */
export type WorkspaceRestoreRefusal =
  /** The point is not a restore point of this live Session on this Host. */
  | 'unknown-point'
  /** A turn is running; a restore would race its edits. */
  | 'busy'
  /** The authority names no allowed, unused approval of this restore point. */
  | 'unapproved'
  /** The point takes an earlier restore back, and files were edited after that restore. */
  | 'changed'

/** The outcome of one restore request. */
export type WorkspaceRestoreResult =
  | {
    kind: 'restored'
    /** Sequence of the `before-restore` point saved first. */
    saved: number
    /** Sequence of the `workspace/restored` event that recorded the restore. */
    seq: number
    /** Files rewritten or deleted. */
    files: number
    /** Files whose earlier content is unavailable, because it exceeded `maxFileBytes`, so they stay as they are. */
    unrestorable: number
  }
  | { kind: 'refused'; reason: WorkspaceRestoreRefusal }

/** Serves the summaries and file comparisons the recorder keeps for live Sessions. */
export interface WorkspaceChanges {
  /**
   * The summary announced by one `workspace/changes` event.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined once its Session was disposed or when this Host never recorded it.
   */
  summary(sessionId: SessionId, seq: number): WorkspaceChangesSummary | undefined
  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param sessionId - the Session that appended the event.
   * @param seq - the event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined once its Session was disposed, when this Host never recorded it, or when no file has that index.
   * @throws when a snapshot read fails for a live Session.
   */
  diff(sessionId: SessionId, seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined>
  /**
   * The restore points of one live Session.
   * @param sessionId - the Session whose points are listed.
   * @returns the points in log order, or undefined once the Session was disposed or when this Host never recorded it.
   */
  restorePoints(sessionId: SessionId): readonly WorkspaceRestorePoint[] | undefined
  /**
   * Return the workspace to a restore point: every file the Session's turns changed since then is rewritten to
   * its earlier content or deleted. The current state is saved first as a `before-restore` point. Only changes
   * the recorder can see are reverted, so files changed by shell commands outside the snapshot coverage stay.
   * Tool effects are never re-run.
   * @param sessionId - the Session whose workspace is restored.
   * @param point - sequence of the `workspace/restore-point` event to return to.
   * @param authority - who authorizes the restore.
   * @param signal - cancels the restore between files; files already rewritten stay rewritten.
   * @returns the restore, or the reason it was refused.
   * @throws when git or a file write fails; the log then holds no `workspace/restored` event, and the saved
   *   `before-restore` point can restore the earlier state.
   */
  restore(sessionId: SessionId, point: number, authority: WorkspaceRestoreAuthority, signal: AbortSignal): Promise<WorkspaceRestoreResult>
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * A completed top-level turn's changed files were summarized; the summary itself stays on the
     * Host and is served by `workspaceChanges.summary` for the event's sequence while the Session
     * lives. The latest event for one turn replaces earlier ones.
     */
    'workspace/changes': { turn: number }
    /**
     * A restorable workspace state was recorded: the baseline snapshot of a top-level turn, appended when
     * that turn stops, or the state saved before a restore. The first turn of a live Session takes one; a later
     * turn takes one only when something in it may change files. Ignorable log-only event; the snapshot stays on
     * the Host and is served by `workspaceChanges.restorePoints` while the Session lives. The event's own
     * sequence names the point; `cutSeq` is the last event the captured state includes.
     */
    'workspace/restore-point': { turn: number; kind: WorkspaceRestorePointKind; cutSeq?: number }
    /**
     * A restore returned the workspace to an earlier point. Ignorable log-only audit: `point` and `saved` are
     * `workspace/restore-point` sequences, `approval` the approval request that authorized it when the owner
     * did not, `files` the files rewritten or deleted, and `unrestorable` the files left as they were.
     */
    'workspace/restored': { point: number; saved: number; files: number; unrestorable: number; approval?: string }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Per-turn changed-file summaries and comparisons of live Sessions. */
    workspaceChanges: WorkspaceChanges
  }
}
