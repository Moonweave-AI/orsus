/** Per-Session turn recorder: snapshots, captures around file-tool edits, the turn-end diff, and the records kept until disposal. */
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import type {} from '@moonweaveai/orsus-user-approval/types'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import { captureFile, sameCapture, type Capture } from './capture.ts'
import { compareText } from './compare.ts'
import {
  blobText, changedPaths, checkoutTreePaths, diffTrees, gitlinkPaths, ignoredPaths, locateGitWorkspace, snapshotTree, treeBlob,
  type GitRunner, type GitWorkspace,
} from './git.ts'
import { canonicalPath, compareDisplay, displayPathOf, durablePathOf, isInside, isTemporaryPath, temporaryRoots, toPosix } from './paths.ts'
import { testRunOf } from './test-run.ts'
import {
  restoreApprovalReason, type WorkspaceChangedFile, type WorkspaceChangesSummary, type WorkspaceFileDiff, type WorkspaceRestoreAuthority,
  type WorkspaceRestorePoint, type WorkspaceRestorePointKind, type WorkspaceRestoreResult, type WorkspaceTestRun,
} from './types.ts'

/** Facts shared by every recorder of one plugin instance. */
export interface RecorderEnvironment {
  /** Resolves to the runner, or null when git is unavailable and no snapshot is taken. */
  git: Promise<GitRunner | null>
  /** Directory that receives each Session's temporary directory. */
  tempRoot: string
  /** Maximum files carried by one summary. */
  maxFiles: number
  /** Inclusive byte cap on a captured copy and on a snapshot blob read for a comparison. */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
  /** Failure reporter; a failed turn records nothing and the next turn retries. */
  warn: (message: string) => void
}

/** Canonical paths every comparison and display uses, resolved once per Session. */
interface Paths {
  /** Canonical original project directory for repository discovery and display paths. */
  cwd: string
  /** Canonical home directory abbreviated as `~` in display paths. */
  home: string
  /** Temporary roots whose files outside the workspace never enter a summary. */
  temporaryRoots: readonly string[]
}

/** The repository enclosing the working directory and the runner that snapshots it. */
interface Repository {
  git: GitRunner
  workspace: GitWorkspace
}

/** The turn-start snapshot of a located repository. */
interface Baseline extends Repository { tree: string }

/** Where one readable side of a listed file's content lives. */
type ContentSource =
  /** A path in a snapshot tree; absence, size, and text are read from git when asked for. */
  | { kind: 'snapshot'; repository: Repository; tree: string; path: string }
  | Exclude<Capture, { kind: 'oversized' }>

/**
 * What a listed file's comparison is served from: a refusal decided when the
 * turn was recorded, or the two sides to read and compare when asked for.
 */
type FileSources =
  | { refusal: 'binary' | 'oversized' }
  | { refusal?: undefined; before: ContentSource; after: ContentSource }

/** A served summary with the content sources of its listed files, index-aligned with `summary.files`. */
interface TurnRecord {
  summary: WorkspaceChangesSummary
  sources: FileSources[]
}

/** Everything one turn accumulates; a new turn gets a new object so queued work for an older turn keeps its own. */
interface TurnState {
  readonly turn: number
  /** Sequence of the event before this turn's `turn/start`, or undefined when it opened the log. */
  readonly cutSeq: number | undefined
  /** Whether this turn's restore point is in the log; it is announced when the turn stops, so its position is deterministic. */
  announced: boolean
  /**
   * The turn's baseline snapshot once it exists. `null` means none was taken: nothing in the turn could change files,
   * or there is no repository or no git, so the turn summarizes file-tool captures only. `'failed'` means the
   * repository exists but its snapshot failed, so the turn records nothing.
   */
  baseline: Baseline | null | 'failed'
  /** Whether the baseline snapshot is queued or done. */
  baselineRequested: boolean
  /** Content of each file-tool-mutated path before the turn's first mutation of it, by canonical absolute path. */
  readonly captures: Map<string, Capture>
  lastToolResultSeq: number
  /** The latest test run a tool result of this turn published. */
  tests: WorkspaceTestRun | undefined
  /** Log length when the latest record attempt started; `end()` skips a turn already attempted after its last tool result. */
  attemptedAfterSeq: number
  /** Sequence of the latest appended event, or -1. */
  recordedAfterSeq: number
}

function freshState(turn: number, cutSeq: number | undefined): TurnState {
  return {
    turn, cutSeq, announced: false, baseline: null, baselineRequested: false, captures: new Map(), lastToolResultSeq: -1,
    tests: undefined,
    attemptedAfterSeq: -1, recordedAfterSeq: -1,
  }
}

/** A restorable state: the snapshot tree to return to and the pre-edit copies of the paths it does not cover. */
interface RestorePointRecord {
  point: WorkspaceRestorePoint
  baseline: Baseline
  /**
   * Content of snapshot-uncovered paths to return to, by canonical absolute path. `undefined` for a turn-start
   * point, which takes the earliest capture of each path from its own turn and every later one.
   */
  captures: ReadonlyMap<string, Capture> | undefined
  /**
   * For a `before-restore` point, the state its restore left behind. Restoring the point takes that restore back, so it
   * is refused once the workspace holds something else. Absent for a turn-start point, for an interrupted restore,
   * and for a restore whose end state could not be recorded.
   */
  left?: { readonly tree: string; readonly captures: ReadonlyMap<string, Capture> }
}

/** A listed file with the sources of its two sides. */
interface Listed { file: WorkspaceChangedFile; sources: FileSources }

/** A snapshot side larger than the byte cap. */
const OVERSIZED = Symbol('oversized')

/**
 * Serializes one Session's recording work: the turn-start snapshot, the
 * whole-file capture before each file-tool mutation, the turn-end snapshot
 * with its diff, and the appended `workspace/changes` event whose summary and
 * comparisons this recorder keeps. Snapshot objects and captured copies live in
 * a temporary directory owned by the recorder; disposal removes it together
 * with the summaries. Tool execution waits for pending work so a snapshot or
 * capture never races a mutation. A working directory outside any repository,
 * or a Host without git, gets no snapshot; its summary lists the files the file
 * tools changed.
 */
export class TurnRecorder {
  private chain: Promise<void> = Promise.resolve()
  /** The open turn; before the first `turn/start` it is an empty placeholder no event can match. */
  private state = freshState(0, undefined)
  /** Canonical paths, resolved by the first turn. */
  private paths: Paths | undefined
  /** The located repository, reused across turns once found; null keeps retrying each turn. */
  private repository: Repository | null = null
  /** Temporary directory holding this Session's snapshot objects, scratch indexes, and captured copies. */
  private scratch: Promise<string> | undefined
  /** Records by the sequence of the event that announced them. */
  private readonly records = new Map<number, TurnRecord>()
  /** Restore points by the sequence of the event that announced them, in log order. */
  private readonly points = new Map<number, RestorePointRecord>()
  /** Every turn's state in turn order, kept for the captures a restore replays. */
  private readonly turns: TurnState[] = []
  /** Reasons of the `workspace/restore` approvals asked in this Session, by approval id. */
  private readonly restoreAsks = new Map<string, string | undefined>()
  /** Approvals decided `allowed-once`, by approval id. */
  private readonly allowedOnce = new Set<string>()
  /** Approvals that already authorized a restore, by approval id. */
  private readonly usedApprovals = new Set<string>()
  /** Whether a top-level turn is running; a restore waits for it to end. */
  private running = false
  private readonly lifetime = new AbortController()

  constructor(
    private readonly session: Session,
    private readonly cwd: string,
    private readonly env: RecorderEnvironment,
  ) {}

  /**
   * Open a turn with fresh per-turn state. The first turn takes its baseline snapshot at once, so the Session's
   * initial workspace can be restored; a later turn takes one when {@link beforeMutation} announces a change.
   * @param turn - the turn number from `turn/start`.
   * @param cutSeq - sequence of the event before `turn/start`, or undefined when it opens the log.
   */
  start(turn: number, cutSeq: number | undefined): void {
    const state = freshState(turn, cutSeq)
    this.state = state
    this.turns.push(state)
    this.running = true
    void this.enqueue(async () => {
      try {
        this.paths ??= { cwd: await realpath(this.cwd), home: await canonicalPath(homedir()), temporaryRoots: await temporaryRoots() }
      } catch (error: unknown) {
        state.baseline = 'failed'
        throw error
      }
    })
    if (this.turns.length === 1) this.requestBaseline(state)
  }

  /**
   * Note that something in the running turn may change files. Queues the turn's baseline snapshot if it has none;
   * await {@link settled} afterwards so the change cannot overtake it.
   */
  beforeMutation(): void {
    if (this.running) this.requestBaseline(this.state)
  }

  private requestBaseline(state: TurnState): void {
    if (state.baselineRequested) return
    state.baselineRequested = true
    void this.enqueue(async (signal) => {
      const paths = this.paths
      if (paths === undefined || state.baseline === 'failed') return
      try {
        const repository = await this.locate(paths.cwd, signal)
        if (repository === null) return
        const tree = await snapshotTree(repository.git, repository.workspace, signal)
        state.baseline = { ...repository, tree }
      } catch (error: unknown) {
        // A repository whose snapshot failed must not be summarized as if it had none.
        state.baseline = 'failed'
        throw error
      }
    })
  }

  /**
   * Queue the capture of the path a file tool is about to mutate, before the
   * tool runs; only the turn's first mutation of a path captures it. Await
   * {@link settled} afterwards so the tool cannot overtake the capture.
   * @param path - absolute process path of the filesystem provider's resolved mutation target.
   */
  capture(path: string): void {
    const state = this.state
    this.beforeMutation()
    void this.enqueue(async () => {
      const paths = this.paths
      if (paths === undefined) return
      const absolute = await canonicalPath(path)
      if (state.captures.has(absolute)) return
      const capture = await captureFile(absolute, join(await this.scratchDir(), 'captures'), this.env.maxFileBytes)
      if (capture !== undefined) state.captures.set(absolute, capture)
    })
  }

  /**
   * Remember a settled tool result, so a record after `turn/end` covers it.
   * @param event - the appended `tool/result` event.
   */
  observe(event: SessionEvent<'tool/result'>): void {
    const state = this.state
    if (event.data.turn !== state.turn) return
    state.lastToolResultSeq = event.seq
    state.tests = testRunOf(event) ?? state.tests
  }

  /**
   * Project the approval and restore events a restore authorization depends on.
   * @param event - an appended `approval/asked`, `approval/decided` or `workspace/restored` event.
   */
  observeApproval(event: SessionEvent<'approval/asked'> | SessionEvent<'approval/decided'> | SessionEvent<'workspace/restored'>): void {
    switch (event.type) {
      case 'approval/asked':
        if (event.data.toolName === 'workspace/restore') this.restoreAsks.set(event.data.id, event.data.reason)
        break
      case 'approval/decided':
        if (event.data.outcome === 'allowed-once') this.allowedOnce.add(event.data.id)
        break
      case 'workspace/restored':
        if (event.data.approval !== undefined) this.usedApprovals.add(event.data.approval)
        break
    }
  }

  /**
   * Announce the turn's restore point and record its changes inside the turn, before `turn/end` commits.
   * @param turn - the stopping turn.
   * @returns after the event is appended or the attempt failed.
   */
  stopping(turn: number): Promise<void> {
    const state = this.state
    if (turn !== state.turn) return Promise.resolve()
    return this.enqueue(async (signal) => {
      this.announceStart(state)
      await this.record(state, signal)
    })
  }

  /**
   * After `turn/end`, announce the restore point if it is not yet in the log, and record unless a record was
   * already attempted after the turn's last tool result.
   * @param turn - the turn number from `turn/end`.
   */
  end(turn: number): void {
    const state = this.state
    if (turn !== state.turn) return
    this.running = false
    void this.enqueue(async (signal) => {
      this.announceStart(state)
      if (state.attemptedAfterSeq < state.lastToolResultSeq) await this.record(state, signal)
    })
  }

  /** Resolves once every queued snapshot, capture, and record has settled. */
  settled(): Promise<void> {
    return this.chain
  }

  /**
   * The summary announced by one `workspace/changes` event of this Session.
   * @param seq - the event's sequence number.
   * @returns the summary, or undefined for a sequence this recorder did not announce.
   */
  summary(seq: number): WorkspaceChangesSummary | undefined {
    return this.records.get(seq)?.summary
  }

  /**
   * Compare one listed file's contents at turn start and turn end.
   * @param seq - the announcing event's sequence number.
   * @param index - the file's index in the summary's `files`.
   * @param signal - cancels the reads.
   * @returns the comparison, or undefined for an unknown sequence or index, or once disposed.
   * @throws when a read fails while the recorder lives.
   */
  async diff(seq: number, index: number, signal: AbortSignal): Promise<WorkspaceFileDiff | undefined> {
    const record = this.records.get(seq)
    const file = record?.summary.files[index]
    const sources = record?.sources[index]
    if (file === undefined || sources === undefined) return undefined
    const { path, display } = file
    if (sources.refusal !== undefined) return { kind: sources.refusal, path, display }
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    try {
      const [before, after] = await Promise.all([this.readSide(sources.before, combined), this.readSide(sources.after, combined)])
      if (before === OVERSIZED || after === OVERSIZED) return { kind: 'oversized', path, display }
      const { hunks, coarse } = compareText(before, after, this.env.diffTimeoutMs)
      return { kind: 'text', path, display, before: before !== null, after: after !== null, hunks, coarse }
    } catch (error: unknown) {
      // Disposal removes the temporary directory under a running read; the Session is gone either way.
      if (this.lifetime.signal.aborted) return undefined
      throw error
    }
  }

  /**
   * The restore points of this Session.
   * @returns the points in log order.
   */
  restorePoints(): readonly WorkspaceRestorePoint[] {
    return [...this.points.values()].map(({ point }) => point)
  }

  /**
   * Return the workspace to a restore point, after saving the current state as a `before-restore` point.
   * @param pointSeq - sequence of the `workspace/restore-point` event.
   * @param authority - who authorizes the restore.
   * @param signal - cancels the restore between files.
   * @returns the restore, or the reason it was refused.
   * @throws when git or a file write fails.
   */
  async restore(pointSeq: number, authority: WorkspaceRestoreAuthority, signal: AbortSignal): Promise<WorkspaceRestoreResult> {
    const target = this.points.get(pointSeq)
    if (target === undefined) return { kind: 'refused', reason: 'unknown-point' }
    if (this.running) return { kind: 'refused', reason: 'busy' }
    if (!this.authorized(pointSeq, authority)) return { kind: 'refused', reason: 'unapproved' }
    return this.run(lifetime => this.applyRestore(target, authority, AbortSignal.any([signal, lifetime])))
  }

  /**
   * Abort queued work, forget every record, and remove the temporary directory.
   * @returns once the temporary directory is gone.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    this.records.clear()
    this.points.clear()
    this.turns.length = 0
    await this.chain
    if (this.scratch !== undefined) await rm(await this.scratch, { recursive: true, force: true })
  }

  /** Queue one task behind the recording work and return its outcome; a failure rejects here and leaves the queue running. */
  private run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const result = this.chain.then(() => task(this.lifetime.signal))
    this.chain = result.then(() => undefined, () => undefined)
    return result
  }

  private enqueue(task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const run = this.chain.then(async () => {
      if (this.lifetime.signal.aborted) return
      try {
        await task(this.lifetime.signal)
      } catch (error: unknown) {
        this.warnUnlessDisposed(error)
      }
    })
    this.chain = run
    return run
  }

  /** A failure after disposal is expected cancellation and stays silent. */
  private warnUnlessDisposed(error: unknown): void {
    if (!this.lifetime.signal.aborted) this.env.warn(`workspace-changes: ${String(error)}`)
  }

  /** This Session's temporary directory, created on first use. */
  private scratchDir(): Promise<string> {
    this.scratch ??= mkdtemp(join(this.env.tempRoot, 'orsus-workspace-changes-'))
    return this.scratch
  }

  /** The repository enclosing the working directory, located once; null keeps retrying each turn. */
  private async locate(cwd: string, signal: AbortSignal): Promise<Repository | null> {
    if (this.repository !== null) return this.repository
    const git = await this.env.git
    if (git === null) return null
    const workspace = await locateGitWorkspace(git, cwd, () => this.scratchDir(), signal)
    if (workspace === null) return null
    this.repository = { git, workspace }
    return this.repository
  }

  /** One side's text, null for an absent file, or {@link OVERSIZED} for a snapshot side beyond the byte cap. */
  private async readSide(source: ContentSource, signal: AbortSignal): Promise<string | null | typeof OVERSIZED> {
    switch (source.kind) {
      case 'absent': return null
      case 'file': return readFile(source.file, { encoding: 'utf8', signal })
      case 'snapshot': {
        const { git, workspace } = source.repository
        const blob = await treeBlob(git, workspace, source.tree, source.path, signal)
        if (blob === null) return null
        if (blob.size > this.env.maxFileBytes) return OVERSIZED
        return blobText(git, workspace, blob.oid, this.env.maxFileBytes, signal)
      }
    }
  }

  private async record(state: TurnState, signal: AbortSignal): Promise<void> {
    const paths = this.paths
    const { baseline } = state
    if (paths === undefined || baseline === 'failed' || state.lastToolResultSeq < 0) return
    state.attemptedAfterSeq = state.lastToolResultSeq
    // Without a snapshot the working directory itself bounds the workspace.
    const root = baseline?.workspace.root ?? paths.cwd
    const listed = new Map<string, Listed>()
    let snapshot: WorkspaceChangesSummary['snapshot']
    if (baseline !== null) {
      const after = await snapshotTree(baseline.git, baseline.workspace, signal)
      snapshot = { before: baseline.tree, after }
      const repository: Repository = { git: baseline.git, workspace: baseline.workspace }
      for (const entry of await diffTrees(baseline.git, baseline.workspace, baseline.tree, after, signal)) {
        const absolute = resolve(root, entry.path)
        listed.set(absolute, {
          file: changedFile(paths, root, absolute, entry),
          sources: entry.binary ? { refusal: 'binary' } : {
            before: { kind: 'snapshot', repository, tree: baseline.tree, path: entry.oldPath ?? entry.path },
            after: { kind: 'snapshot', repository, tree: after, path: entry.path },
          },
        })
      }
    }
    // Captured paths the snapshots do not cover are compared from their copies.
    const captured = [...state.captures.keys()].filter(absolute => !listed.has(absolute))
    const uncovered = await this.uncoveredPaths(paths, root, baseline, captured, signal)
    for (const absolute of captured) {
      if (!uncovered.has(absolute)) continue
      const before = state.captures.get(absolute) as Capture
      const after = await captureFile(absolute, join(await this.scratchDir(), 'captures'), this.env.maxFileBytes)
      if (after === undefined || sameCapture(before, after)) continue
      listed.set(absolute, await this.compared(paths, root, absolute, before, after))
    }
    const sorted = [...listed.values()].sort((a, b) => compareDisplay(a.file, b.file))
    // An empty list after an earlier in-turn record supersedes that record.
    if (sorted.length === 0 && state.recordedAfterSeq < 0) return
    const event = this.session.append('workspace/changes', { turn: state.turn })
    const kept = sorted.slice(0, this.env.maxFiles)
    this.records.set(event.seq, {
      summary: {
        turn: state.turn,
        cwd: this.cwd,
        files: kept.map(entry => entry.file),
        total: sorted.length,
        added: sorted.reduce((sum, entry) => sum + entry.file.added, 0),
        deleted: sorted.reduce((sum, entry) => sum + entry.file.deleted, 0),
        ...snapshot === undefined ? {} : { snapshot },
        ...state.tests === undefined ? {} : { tests: state.tests },
      },
      sources: kept.map(entry => entry.sources),
    })
    state.recordedAfterSeq = event.seq
  }

  /** Whether the workspace holds something else than a restore left. A file too large to capture is not compared. */
  private async changedSince(
    { git, workspace }: Baseline, left: NonNullable<RestorePointRecord['left']>, currentTree: string, directory: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if ((await changedPaths(git, workspace, left.tree, currentTree, signal)).length > 0) return true
    for (const [absolute, after] of left.captures) {
      if (after.kind === 'oversized') continue
      const now = await captureFile(absolute, directory, this.env.maxFileBytes) ?? { kind: 'absent' }
      if (!sameCapture(after, now)) return true
    }
    return false
  }

  /**
   * The captured paths that snapshots do not cover and so are served from their copies: ignored workspace
   * files, and files outside the workspace unless they sit under a temporary root. Without a snapshot every
   * workspace file counts.
   */
  private async uncoveredPaths(
    paths: Paths, root: string, baseline: Baseline | null, captured: readonly string[], signal: AbortSignal,
  ): Promise<Set<string>> {
    const workTreePath = (absolute: string): string => toPosix(relative(root, absolute))
    let inWorkspace = captured.filter(absolute => isInside(root, absolute))
    if (baseline !== null && inWorkspace.length > 0) {
      // Nested repositories and submodules are gitlinks: their contents never enter the summary.
      const gitlinks = await gitlinkPaths(baseline.git, baseline.workspace, signal)
      inWorkspace = inWorkspace.filter(absolute => ![...gitlinks].some(link => isInside(resolve(root, link), absolute)))
    }
    // A snapshot covers every workspace file except the ignored ones; without one, every file-tool edit counts.
    const uncoveredInWorkspace = baseline === null
      ? new Set(inWorkspace.map(workTreePath))
      : await ignoredPaths(baseline.git, baseline.workspace, inWorkspace.map(workTreePath), signal)
    return new Set(captured.filter(absolute => isInside(root, absolute)
      // Outside the workspace, scratch files under a temporary root stay out.
      ? uncoveredInWorkspace.has(workTreePath(absolute))
      : !isTemporaryPath(absolute, paths.temporaryRoots)))
  }

  /** Announce the turn-start restore point once, when the turn has a snapshot. */
  private announceStart(state: TurnState): void {
    const { baseline } = state
    if (state.announced || baseline === null || baseline === 'failed') return
    state.announced = true
    this.announce(state.turn, 'turn-start', baseline, undefined, state.cutSeq)
  }

  /** Append one restore point event and remember the state it names. */
  private announce(
    turn: number, kind: WorkspaceRestorePointKind, baseline: Baseline,
    captures: ReadonlyMap<string, Capture> | undefined, cutSeq: number | undefined,
  ): number {
    const event = this.session.append('workspace/restore-point', { turn, kind, ...cutSeq === undefined ? {} : { cutSeq } }, { ignorable: true })
    this.points.set(event.seq, { point: { seq: event.seq, turn, kind, ...cutSeq === undefined ? {} : { cutSeq } }, baseline, captures })
    return event.seq
  }

  /**
   * Whether the authority permits restoring one point. An approval must be allowed once for exactly this
   * point's restore request in this Session's log and must not have authorized an earlier restore.
   */
  private authorized(pointSeq: number, authority: WorkspaceRestoreAuthority): boolean {
    if (authority.kind === 'owner') return true
    const asked = this.restoreAsks.get(authority.id) === restoreApprovalReason(pointSeq)
    const allowed = this.allowedOnce.has(authority.id)
    const used = this.usedApprovals.has(authority.id)
    return asked && allowed && !used
  }

  /** The content each snapshot-uncovered path returns to, earliest capture winning. */
  private capturesFor(target: RestorePointRecord): ReadonlyMap<string, Capture> {
    if (target.captures !== undefined) return target.captures
    const merged = new Map<string, Capture>()
    for (const state of this.turns) {
      if (state.turn < target.point.turn) continue
      for (const [path, capture] of state.captures) if (!merged.has(path)) merged.set(path, capture)
    }
    return merged
  }

  private async applyRestore(
    target: RestorePointRecord, authority: WorkspaceRestoreAuthority, signal: AbortSignal,
  ): Promise<WorkspaceRestoreResult> {
    const paths = this.paths as Paths
    const { git, workspace } = target.baseline
    const root = workspace.root
    // The state about to be overwritten is saved first, so the restore can itself be reverted.
    const currentTree = await snapshotTree(git, workspace, signal)
    const captures = this.capturesFor(target)
    const uncovered = await this.uncoveredPaths(paths, root, target.baseline, [...captures.keys()], signal)
    const directory = join(await this.scratchDir(), 'captures')
    const saved = new Map<string, Capture>()
    for (const absolute of uncovered) saved.set(absolute, await captureFile(absolute, directory, this.env.maxFileBytes) ?? { kind: 'absent' })
    if (target.left !== undefined && await this.changedSince(target.baseline, target.left, currentTree, directory, signal)) {
      return { kind: 'refused', reason: 'changed' }
    }
    const savedSeq = this.announce(this.state.turn, 'before-restore', { git, workspace, tree: currentTree }, saved, this.session.seq - 1)

    let files = 0
    const present: string[] = []
    for (const change of await changedPaths(git, workspace, target.baseline.tree, currentTree, signal)) {
      if (change.status === 'present') present.push(change.path)
      else { await rm(resolve(root, change.path), { recursive: true, force: true }); files++ }
    }
    signal.throwIfAborted()
    await checkoutTreePaths(git, workspace, target.baseline.tree, present, signal)
    files += present.length
    let unrestorable = 0
    for (const absolute of uncovered) {
      signal.throwIfAborted()
      const earlier = captures.get(absolute) as Capture
      if (earlier.kind === 'oversized') { unrestorable++; continue }
      if (sameCapture(earlier, saved.get(absolute) as Capture)) continue
      if (earlier.kind === 'absent') await rm(absolute, { recursive: true, force: true })
      else {
        await mkdir(dirname(absolute), { recursive: true })
        await copyFile(earlier.file, absolute)
      }
      files++
    }
    // The files are rewritten, so neither a cancelled request nor a failure here may keep the restore out of the log.
    try {
      const left = new Map<string, Capture>()
      for (const absolute of uncovered) {
        left.set(absolute, await captureFile(absolute, directory, this.env.maxFileBytes) ?? { kind: 'absent' })
      }
      const record = this.points.get(savedSeq) as RestorePointRecord
      record.left = { tree: await snapshotTree(git, workspace, this.lifetime.signal), captures: left }
    } catch (error: unknown) {
      this.env.warn(`workspace-changes: restore result was not recorded: ${String(error)}`)
    }
    const event = this.session.append('workspace/restored', {
      point: target.point.seq, saved: savedSeq, files, unrestorable,
      ...authority.kind === 'approval' ? { approval: authority.id } : {},
    }, { ignorable: true })
    return { kind: 'restored', saved: savedSeq, seq: event.seq, files, unrestorable }
  }

  /**
   * The listing of a captured pair: an oversized side lists the file without
   * counts and refuses its comparison, a binary side likewise, and two text
   * sides carry the counts of their line comparison.
   */
  private async compared(paths: Paths, root: string, absolute: string, before: Capture, after: Capture): Promise<Listed> {
    const list = (counts: Counts, sources: FileSources): Listed => ({ file: changedFile(paths, root, absolute, counts), sources })
    if (before.kind === 'oversized' || after.kind === 'oversized') {
      return list({ added: 0, deleted: 0, binary: false, oversized: true }, { refusal: 'oversized' })
    }
    if (isBinary(before) || isBinary(after)) return list({ added: 0, deleted: 0, binary: true }, { refusal: 'binary' })
    const text = async (side: typeof before): Promise<string | null> => side.kind === 'file' ? readFile(side.file, 'utf8') : null
    const { added, deleted } = compareText(await text(before), await text(after), this.env.diffTimeoutMs)
    return list({ added, deleted, binary: false }, { before, after })
  }
}

/** Whether a captured side holds binary content. */
function isBinary(capture: Capture): boolean {
  return capture.kind === 'file' && capture.binary
}

interface Counts { added: number; deleted: number; binary: boolean; oversized?: boolean }

function changedFile({ cwd, home }: Paths, root: string, absolute: string, counts: Counts): WorkspaceChangedFile {
  return {
    path: durablePathOf(absolute, cwd),
    display: displayPathOf(absolute, cwd, root, home),
    added: counts.added,
    deleted: counts.deleted,
    ...counts.binary ? { binary: true as const } : {},
    ...counts.oversized === true ? { oversized: true as const } : {},
  }
}
