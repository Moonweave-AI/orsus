/**
 * Capture and restore of the files of one Session workspace, kept as Git commits under `refs/orsus/checkpoints/`.
 * Every command runs on a private temporary index: the repository's index, HEAD, branches, stash, config, and hooks
 * are never touched.
 *
 * A snapshot holds the files of the workspace directory that Git tracks or does not ignore. A restore never deletes
 * or overwrites an ignored file that the snapshot does not hold, never writes outside the workspace or through a
 * symlink, and leaves nested repositories as they are.
 * @module @moonweaveai/orsus-experimental-client-ui-session-workbench/snapshots
 */

import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type { SubprocessOutputReader } from '@moonweaveai/orsus-subprocess'
import { resolveRecordedSessionCwd } from './cwd.ts'
import { resolveSessionWorld } from './environment.ts'

declare const SNAPSHOT: unique symbol

/** Identifies one captured state of a workspace. */
export type SessionSnapshotId = string & { readonly [SNAPSHOT]: true }

/**
 * Why a capture or restore did not happen.
 *
 * - `no-workspace`: neither a live nor a stored Session header names a directory.
 * - `environment`: the Session's files belong to an isolated environment, not to this Host.
 * - `not-a-git-repository`: the directory is not in a Git work tree.
 * - `ignored-workspace`: the repository ignores the whole directory, so a snapshot would hold nothing.
 * - `git-failed`: a Git command or file operation failed; files are as before the call.
 * - `snapshot-not-found`: the repository has no such snapshot.
 * - `workspace-changed`: the snapshot was taken at another place inside the repository.
 * - `would-overwrite`: restoring would destroy a file that no snapshot holds; `detail` names it.
 * - `restore-incomplete`: a restore failed and the earlier files could not all be put back; `backup` holds them.
 * - `timed-out`: the capture was cancelled by its time limit before it finished.
 * - `too-large`: the workspace holds more files or bytes than the capture limits allow.
 *
 * A snapshot taken in a linked worktree is `workspace-changed` in any other checkout of the repository.
 */
export type SessionSnapshotFailureCode =
  | 'no-workspace' | 'environment' | 'not-a-git-repository' | 'ignored-workspace' | 'git-failed'
  | 'snapshot-not-found' | 'workspace-changed' | 'would-overwrite' | 'restore-incomplete' | 'timed-out' | 'too-large'

/** A refused or failed snapshot operation. */
export interface SessionSnapshotFailure {
  readonly ok: false
  readonly code: SessionSnapshotFailureCode
  /** Git's message, or the path that blocks a restore; empty when the code says everything. */
  readonly detail: string
  /** The state taken before a restore that ended `restore-incomplete`. */
  readonly backup?: SessionSnapshotId
}

/** Outcome of {@link SessionSnapshots.capture}. */
export type SessionSnapshotCapture = { readonly ok: true; readonly id: SessionSnapshotId } | SessionSnapshotFailure

/** Outcome of {@link SessionSnapshots.restore}. */
export type SessionSnapshotRestore =
  | {
    readonly ok: true
    /** The files as they were before this restore; restoring it undoes the restore. */
    readonly backup: SessionSnapshotId
    /** Whether the files before the restore differed from `expected`; false without `expected`. */
    readonly drifted: boolean
  }
  | SessionSnapshotFailure

/** Outcome of {@link SessionSnapshots.matches}. */
export type SessionSnapshotMatch = { readonly ok: true; readonly matches: boolean } | SessionSnapshotFailure

/** Bounds of one {@link SessionSnapshots.capture}. */
export interface SessionSnapshotLimits {
  /** Cancels the capture; it then ends `timed-out` and writes no snapshot. */
  readonly signal?: AbortSignal
  /** Most files the workspace may hold. */
  readonly maxFiles?: number
  /** Most bytes those files may hold together. */
  readonly maxBytes?: number
}

/** Capture and restore of Session workspace files, provided as `ctx.sessionSnapshots`. */
export interface SessionSnapshots {
  /**
   * Save the current files of a Session's workspace.
   * @param sessionId - product Session whose recorded working directory is captured.
   * @param limits - optional cancellation and size bounds.
   * @returns the new snapshot id, or a typed failure.
   */
  capture(sessionId: string, limits?: SessionSnapshotLimits): Promise<SessionSnapshotCapture>
  /**
   * Delete a snapshot so that Git can reclaim its objects. A snapshot that is already gone is not an error.
   * @param sessionId - product Session whose repository holds the snapshot.
   * @param id - snapshot to delete.
   * @returns a typed failure when the repository cannot be reached.
   */
  release(sessionId: string, id: SessionSnapshotId): Promise<{ readonly ok: true } | SessionSnapshotFailure>
  /**
   * Make the files of a Session's workspace match a snapshot, after saving their current state. The caller keeps
   * agents from writing to the workspace while this runs.
   * @param sessionId - product Session whose workspace is restored.
   * @param id - snapshot to restore.
   * @param options - `expected` names a snapshot to compare the current files with.
   * @returns the backup of the replaced state, or a typed failure.
   */
  restore(sessionId: string, id: SessionSnapshotId, options?: { readonly expected?: SessionSnapshotId }): Promise<SessionSnapshotRestore>
  /**
   * Compare the current files of a Session's workspace with a snapshot, by the rules of {@link restore}.
   * @param sessionId - product Session whose workspace is compared.
   * @param id - snapshot to compare with.
   * @returns whether restoring the snapshot would change no file, or a typed failure.
   */
  matches(sessionId: string, id: SessionSnapshotId): Promise<SessionSnapshotMatch>
  /**
   * Find the Sessions whose working directory a restore of `sessionId` can write to.
   * @param sessionId - product Session whose workspace would be restored.
   * @param others - Sessions to test.
   * @returns the ids from `others` that share files with it, including those whose repository Git could not read.
   */
  sharing(sessionId: string, others: readonly string[]): Promise<readonly string[]>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Session workspace capture and restore, provided by `client-ui-session-workbench`. */
    sessionSnapshots: SessionSnapshots
  }
}

const REF_PREFIX = 'refs/orsus/checkpoints/'
const SNAPSHOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const GITLINK = '160000'
const MAX_STDOUT_BYTES = 64 * 1024 * 1024
const MAX_STDERR_BYTES = 256 * 1024
const GIT_GRACE_MS = 3_000
/** Settings that keep repository or user config from running a program or rewriting file bytes. */
const GIT_SETTINGS = [
  'core.hooksPath=/dev/null', 'core.fsmonitor=false', 'core.splitIndex=false', 'core.autocrlf=false',
  'core.safecrlf=false', 'core.logAllRefUpdates=false', 'core.ignorecase=false',
].flatMap(setting => ['-c', setting])
const IDENTITY = 'Orsus Checkpoint'
const EMAIL = 'checkpoint@orsus.invalid'

class SnapshotFailed extends Error {
  constructor(readonly code: SessionSnapshotFailureCode, readonly detail = '') {
    super(`${code}: ${detail}`)
  }
}

interface Workspace {
  /** Canonical top level of the work tree. */
  readonly root: string
  /** Workspace directory relative to `root`, ending in `/`; empty at the top level. */
  readonly prefix: string
  /** Name of the linked worktree; empty for the main checkout. */
  readonly worktree: string
}

interface Snapshot {
  /** Linked worktree the snapshot was taken in; empty for the main checkout. */
  readonly worktree: string
  readonly commit: string
  readonly prefix: string
  /** Paths Git ignored when the snapshot was taken; a directory ends in `/`. */
  readonly ignored: readonly string[]
}

interface Change {
  readonly path: string
  readonly oldMode: string
  readonly newMode: string
  readonly newHash: string
  /** `A` exists only in the target, `D` only in the current files. */
  readonly status: string
}

interface Plan {
  readonly deletes: readonly string[]
  readonly writes: readonly Change[]
}

interface Git {
  /** Run Git and return its exit code with complete stdout. */
  run(args: readonly string[], options?: { readonly index?: string; readonly input?: string }): Promise<{
    readonly exitCode: number | null
    readonly stdout: string
    readonly stderr: string
  }>
  /** Run Git and return stdout; a non-zero exit throws `git-failed`. */
  read(args: readonly string[], options?: { readonly index?: string; readonly input?: string }): Promise<string>
}

function gitAt(ctx: Context, cwd: string, signal?: AbortSignal): Git {
  const run: Git['run'] = async (args, options = {}) => {
    const executable = await ctx.subprocess.resolveExecutable('git')
    const handle = ctx.subprocess.spawn({
      argv: [executable, ...GIT_SETTINGS, ...args],
      cwd,
      stdio: {
        stdin: options.input === undefined ? 'ignore' : { data: options.input },
        stdout: { maxBytes: MAX_STDOUT_BYTES },
        stderr: { maxBytes: MAX_STDERR_BYTES },
      },
      graceMs: GIT_GRACE_MS,
      ...signal === undefined ? {} : { signal },
      env: {
        GIT_DIR: undefined,
        GIT_WORK_TREE: undefined,
        GIT_COMMON_DIR: undefined,
        GIT_OBJECT_DIRECTORY: undefined,
        GIT_NAMESPACE: undefined,
        GIT_INDEX_FILE: options.index,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_AUTHOR_NAME: IDENTITY,
        GIT_AUTHOR_EMAIL: EMAIL,
        GIT_COMMITTER_NAME: IDENTITY,
        GIT_COMMITTER_EMAIL: EMAIL,
        LC_ALL: 'C',
      },
    })
    const { exitCode } = await handle.done
    signal?.throwIfAborted()
    // Both streams are collected, as `stdio` above asks for each with a byte limit.
    const stdout = (handle.collected.stdout as SubprocessOutputReader).readFrom(0)
    // A truncated path list would turn into wrong deletions.
    if (stdout.lossy) throw new SnapshotFailed('git-failed', 'git output is too large')
    return { exitCode, stdout: stdout.text, stderr: (handle.collected.stderr as SubprocessOutputReader).readFrom(0).text }
  }
  return {
    run,
    read: async (args, options) => {
      const result = await run(args, options)
      if (result.exitCode !== 0) throw new SnapshotFailed('git-failed', result.stderr.trim())
      return result.stdout
    },
  }
}

const withoutNewline = (text: string): string => text.replace(/\n$/u, '')
const pathspec = (prefix: string): string => prefix === '' ? '.' : prefix

async function locate(ctx: Context, sessionId: string, signal?: AbortSignal): Promise<Workspace> {
  if (resolveSessionWorld(ctx, sessionId).kind !== 'host') throw new SnapshotFailed('environment')
  const cwd = await resolveRecordedSessionCwd(ctx, sessionId)
  if (cwd === undefined) throw new SnapshotFailed('no-workspace')
  const git = gitAt(ctx, cwd, signal)
  const top = await git.run(['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) {
    if (/not a git repository|must be run in a work tree/iu.test(top.stderr)) throw new SnapshotFailed('not-a-git-repository')
    throw new SnapshotFailed('git-failed', top.stderr.trim())
  }
  const root = await realpath(withoutNewline(top.stdout))
  const prefix = withoutNewline(await git.read(['rev-parse', '--show-prefix']))
  if (prefix !== '') {
    const ignored = await gitAt(ctx, root, signal).run(['check-ignore', '-q', '--no-index', '--', prefix.slice(0, -1)])
    if (ignored.exitCode === 0) throw new SnapshotFailed('ignored-workspace')
    if (ignored.exitCode !== 1) throw new SnapshotFailed('git-failed', ignored.stderr.trim())
  }
  const gitDir = withoutNewline(await git.read(['rev-parse', '--git-dir']))
  const worktree = /[\\/]worktrees[\\/]([^\\/]+)$/u.exec(gitDir)?.[1] ?? ''
  return { root, prefix, worktree }
}

async function withIndex<T>(run: (index: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-index-'))
  try {
    return await run(join(directory, 'index'))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const UNBORN_NESTED_RE = /error: '(.+)' does not have a commit checked out/u
const MAX_UNBORN_NESTED = 64

/**
 * Add the files that the repository tracks although an ignore rule matches them. An empty index does not know that
 * they are tracked, so `git add` leaves them out.
 */
async function addTrackedIgnored(git: Git, workspace: Workspace, index: string): Promise<void> {
  const listed = await git.read(['--literal-pathspecs', 'ls-files', '-z', '-c', '-i', '--exclude-standard', '--', pathspec(workspace.prefix)])
  const present: string[] = []
  for (const path of listed.split('\0')) {
    if (path === '') continue
    let parent = workspace.root
    let reachable = true
    for (const part of path.split('/').slice(0, -1)) {
      parent = join(parent, part)
      // Git refuses a path below a symbolic link.
      if ((await statOf(parent))?.isDirectory() !== true) { reachable = false; break }
    }
    const stats = reachable ? await statOf(join(workspace.root, path)) : undefined
    if (stats?.isFile() === true || stats?.isSymbolicLink() === true) present.push(`${path}\0`)
  }
  if (present.length > 0) await git.read(['update-index', '--add', '-z', '--stdin'], { index, input: present.join('') })
}

/** Write the current files into a tree object that no ref names; `seed` fills the index before the files are added. */
async function writeCurrentTree(
  git: Git, workspace: Workspace, seed?: string,
): Promise<{ readonly tree: string; readonly ignored: readonly string[] }> {
  return withIndex(async (index) => {
    if (seed !== undefined) await git.read(['read-tree', seed], { index })
    const spec = pathspec(workspace.prefix)
    const excludes: string[] = []
    let added = await git.run(['--literal-pathspecs', 'add', '-A', '--', spec], { index })
    for (let attempt = 0; added.exitCode !== 0 && attempt < MAX_UNBORN_NESTED; attempt += 1) {
      const match = UNBORN_NESTED_RE.exec(added.stderr)
      const rel = match?.[1]?.replace(/\/+$/u, '')
      if (rel === undefined || rel === '') break
      const excluded = `:(exclude,literal)${rel}`
      if (excludes.includes(excluded)) break
      excludes.push(excluded)
      added = await git.run(['add', '-A', '--', `:(literal)${spec}`, ...excludes], { index })
    }
    if (added.exitCode !== 0) {
      throw new SnapshotFailed('git-failed', added.stderr.trim() || `git add exited ${added.exitCode}`)
    }
    await addTrackedIgnored(git, workspace, index)
    const statusArgs = excludes.length === 0
      ? ['--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames', '--', spec]
      : ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=all', '--no-renames', '--', `:(literal)${spec}`, ...excludes]
    const status = await git.read(statusArgs, { index })
    const ignored = status.split('\0').filter(entry => entry.startsWith('!! ')).map(entry => entry.slice(3))
    return { tree: withoutNewline(await git.read(['write-tree'], { index })), ignored }
  })
}

/** Refuse a workspace larger than the limits, counting the files `git add -A` would read. */
async function checkSize(git: Git, workspace: Workspace, limits: SessionSnapshotLimits): Promise<void> {
  const { maxFiles, maxBytes, signal } = limits
  if (maxFiles === undefined && maxBytes === undefined) return
  const listed = await git.read([
    '--literal-pathspecs', 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', pathspec(workspace.prefix),
  ])
  const paths = [...new Set(listed.split('\0').filter(path => path !== ''))]
  if (maxFiles !== undefined && paths.length > maxFiles) throw new SnapshotFailed('too-large', `${String(paths.length)} files`)
  if (maxBytes === undefined) return
  let total = 0
  for (const path of paths) {
    signal?.throwIfAborted()
    const stats = await statOf(join(workspace.root, path))
    if (stats?.isFile() === true) total += stats.size
    if (total > maxBytes) throw new SnapshotFailed('too-large', `more than ${String(maxBytes)} bytes`)
  }
}

async function captureWorkspace(git: Git, workspace: Workspace): Promise<Snapshot & { readonly id: SessionSnapshotId }> {
  const { tree, ignored } = await writeCurrentTree(git, workspace)
  const message = `orsus checkpoint\n\n${JSON.stringify({ prefix: workspace.prefix, ignored, worktree: workspace.worktree })}\n`
  const commit = withoutNewline(await git.read(['commit-tree', '--no-gpg-sign', tree, '-F', '-'], { input: message }))
  const id = randomUUID() as string as SessionSnapshotId
  await git.read(['update-ref', `${REF_PREFIX}${id}`, commit])
  return { id, commit, prefix: workspace.prefix, ignored, worktree: workspace.worktree }
}

async function readSnapshot(git: Git, id: SessionSnapshotId): Promise<Snapshot> {
  if (!SNAPSHOT_ID.test(id)) throw new SnapshotFailed('snapshot-not-found')
  const found = await git.run(['rev-parse', '-q', '--verify', `${REF_PREFIX}${id}^{commit}`])
  if (found.exitCode !== 0) throw new SnapshotFailed('snapshot-not-found')
  const commit = withoutNewline(found.stdout)
  const object = await git.read(['cat-file', 'commit', commit])
  const body = object.slice(object.indexOf('\n\n') + 2)
  let meta: unknown
  try {
    meta = JSON.parse(body.slice(body.indexOf('\n\n') + 2))
  } catch (_notJson) {
    // Only a ref this module did not write lacks the JSON body.
    throw new SnapshotFailed('snapshot-not-found')
  }
  if (typeof meta !== 'object' || meta === null || !('prefix' in meta) || !('ignored' in meta)) {
    throw new SnapshotFailed('snapshot-not-found')
  }
  const { prefix, ignored } = meta
  if (typeof prefix !== 'string' || !Array.isArray(ignored) || !ignored.every(path => typeof path === 'string')) {
    throw new SnapshotFailed('snapshot-not-found')
  }
  const worktree = 'worktree' in meta && typeof meta.worktree === 'string' ? meta.worktree : ''
  return { commit, prefix, ignored, worktree }
}

/** Refuse a snapshot taken at another place inside the repository or in another checkout of it. */
function requireSamePlace(snapshot: Snapshot, workspace: Workspace): void {
  if (snapshot.prefix !== workspace.prefix || snapshot.worktree !== workspace.worktree) throw new SnapshotFailed('workspace-changed')
}

async function diff(git: Git, prefix: string, from: string, to: string): Promise<Change[]> {
  const output = await git.read([
    '--literal-pathspecs', 'diff-tree', '-r', '-z', '--no-renames', '--raw', '--no-abbrev', from, to, '--', pathspec(prefix),
  ])
  const tokens = output.split('\0')
  const changes: Change[] = []
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const [oldMode = '', newMode = '', , newHash = '', status = ''] = (tokens[i] as string).slice(1).split(' ')
    const path = tokens[i + 1] as string
    // A name that is not UTF-8 decodes to another name, which must not be written or deleted.
    if (path.includes('�') || path.split('/').some(part => part === '' || part === '..' || part.toLowerCase() === '.git')) {
      throw new SnapshotFailed('git-failed', `unsupported path: ${path}`)
    }
    changes.push({ path, oldMode, newMode, newHash, status })
  }
  return changes
}

const covers = (entries: readonly string[], path: string): boolean =>
  entries.some(entry => entry.endsWith('/') ? path.startsWith(entry) : path === entry)

/** Whether a tree differs from a snapshot, leaving out files that only the snapshot's ignore rules explain and nested repositories. */
async function differs(git: Git, prefix: string, snapshot: Snapshot, tree: string): Promise<boolean> {
  return (await diff(git, prefix, snapshot.commit, tree))
    .some(change => change.oldMode !== GITLINK && change.newMode !== GITLINK
      && !(change.status === 'A' && covers(snapshot.ignored, change.path)))
}

/** Split a diff into file deletions and writes, leaving out ignored files of the target and nested repositories. */
function planOf(changes: readonly Change[], ignored: readonly string[]): Plan {
  const nested = changes
    .filter(change => change.oldMode === GITLINK || change.newMode === GITLINK)
    .map(change => `${change.path}/`)
  return {
    deletes: changes
      .filter(change => change.status === 'D' && change.oldMode !== GITLINK)
      .map(change => change.path)
      .filter(path => !covers(ignored, path) && !covers(nested, path)),
    writes: changes.filter(change => change.status !== 'D' && change.newMode !== GITLINK && !covers(nested, change.path)),
  }
}

/**
 * Plan the change from one commit to another. On a case-insensitive file system, deleting a path also removes a path
 * of the target that differs only in letter case, so every such path is written again.
 */
async function planBetween(git: Git, prefix: string, from: string, to: Snapshot): Promise<Plan> {
  const plan = planOf(await diff(git, prefix, from, to.commit), to.ignored)
  if (plan.deletes.length === 0) return plan
  const deleted = new Set(plan.deletes.map(path => path.toLowerCase()))
  const written = new Set(plan.writes.map(change => change.path))
  const listing = await git.read(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', to.commit, '--', pathspec(prefix)])
  const twins = listing.split('\0').flatMap((entry): Change[] => {
    const tab = entry.indexOf('\t')
    const [mode = '', , hash = ''] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    if (tab < 0 || mode === GITLINK || written.has(path) || !deleted.has(path.toLowerCase())) return []
    return [{ path, oldMode: mode, newMode: mode, newHash: hash, status: 'M' }]
  })
  return { deletes: plan.deletes, writes: [...plan.writes, ...twins] }
}

async function statOf(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  } catch (error: unknown) {
    const { code } = error as NodeJS.ErrnoException
    // ENOTDIR: an ancestor is a file, which the ancestor walk judges on its own.
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw error
  }
}

const identity = (stats: Stats): string => `${String(stats.dev)}:${String(stats.ino)}`

async function onlyHolds(directory: string, removable: ReadonlySet<string>): Promise<boolean> {
  for (const name of await readdir(directory)) {
    const path = join(directory, name)
    const stats = await lstat(path)
    if (stats.isDirectory() ? !await onlyHolds(path, removable) : !removable.has(identity(stats))) return false
  }
  return true
}

/**
 * Check a plan against the disk before anything changes.
 * @returns the writes still needed.
 * @throws SnapshotFailed `would-overwrite` when a write or delete would destroy something no snapshot holds.
 */
async function preflight(git: Git, workspace: Workspace, plan: Plan): Promise<Plan> {
  const at = (path: string): string => join(workspace.root, path)
  const parentsOf = (path: string): string[] => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))
  // Identity by inode, so that a change of letter case is recognized on a case-insensitive file system.
  const removable = new Set<string>()
  for (const path of plan.deletes) {
    for (const parent of parentsOf(path)) {
      const stats = await statOf(at(parent))
      if (stats !== undefined && !stats.isDirectory()) throw new SnapshotFailed('would-overwrite', parent)
    }
    const stats = await statOf(at(path))
    if (stats !== undefined) removable.add(identity(stats))
  }
  const writes: Change[] = []
  for (const change of plan.writes) {
    // Stat the path itself only below real directories: `lstat` follows a symlinked parent out of the workspace.
    let replacedParent = false
    for (const parent of parentsOf(change.path)) {
      const stats = await statOf(at(parent))
      if (stats === undefined) break
      if (stats.isDirectory()) continue
      if (!removable.has(identity(stats))) throw new SnapshotFailed('would-overwrite', parent)
      replacedParent = true
      break
    }
    const stats = replacedParent ? undefined : await statOf(at(change.path))
    if (stats?.isDirectory() === true) {
      if (!await onlyHolds(at(change.path), removable)) throw new SnapshotFailed('would-overwrite', change.path)
    } else if (stats !== undefined && change.status === 'A' && !removable.has(identity(stats))) {
      // The file exists but the current capture does not hold it, so it is ignored. Equal content needs no write.
      const executable = (stats.mode & 0o100) !== 0
      const same = stats.isFile() && change.newMode === (executable ? '100755' : '100644')
        && withoutNewline(await git.read(['hash-object', `--path=${change.path}`, '--', at(change.path)])) === change.newHash
      if (!same) throw new SnapshotFailed('would-overwrite', change.path)
      continue
    }
    writes.push(change)
  }
  return { deletes: plan.deletes, writes }
}

async function apply(git: Git, workspace: Workspace, commit: string, plan: Plan): Promise<void> {
  for (const path of plan.deletes) {
    try {
      await unlink(join(workspace.root, path))
    } catch (error: unknown) {
      // ENOENT: the file is already gone, which is the wanted state.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parts = path.split('/').slice(0, -1)
    const floor = workspace.prefix.split('/').length - 1
    while (parts.length > floor) {
      try {
        await rmdir(join(workspace.root, ...parts))
      } catch (_notEmpty) {
        // A directory that still holds something stays.
        break
      }
      parts.pop()
    }
  }
  if (plan.writes.length === 0) return
  await withIndex(async (index) => {
    await git.read(['read-tree', commit], { index })
    await git.read(['checkout-index', '-f', '-z', '--stdin'], { index, input: plan.writes.map(change => `${change.path}\0`).join('') })
  })
}

async function restoreWorkspace(
  git: Git, workspace: Workspace, id: SessionSnapshotId, expected: SessionSnapshotId | undefined,
): Promise<SessionSnapshotRestore> {
  const target = await readSnapshot(git, id)
  requireSamePlace(target, workspace)
  const before = expected === undefined ? undefined : await readSnapshot(git, expected)
  const current = await captureWorkspace(git, workspace)
  const drifted = before !== undefined && await differs(git, workspace.prefix, before, current.commit)
  const plan = await preflight(git, workspace, await planBetween(git, workspace.prefix, current.commit, target))
  try {
    await apply(git, workspace, target.commit, plan)
  } catch (error: unknown) {
    const detail = error instanceof SnapshotFailed ? error.detail : error instanceof Error ? error.message : String(error)
    try {
      const partial = await captureWorkspace(git, workspace)
      const back = await planBetween(git, workspace.prefix, partial.commit, current)
      await apply(git, workspace, current.commit, await preflight(git, workspace, back))
    } catch (_rollbackFailed) {
      // The caller is told the files are mixed and which snapshot holds the earlier state.
      return { ok: false, code: 'restore-incomplete', detail, backup: current.id }
    }
    return { ok: false, code: 'git-failed', detail }
  }
  return { ok: true, backup: current.id, drifted }
}

function failureOf(error: unknown): SessionSnapshotFailure {
  if (error instanceof SnapshotFailed) return { ok: false, code: error.code, detail: error.detail }
  return { ok: false, code: 'git-failed', detail: error instanceof Error ? error.message : String(error) }
}

/** The files of a Session's whole work tree and the commit they are changes to. */
export interface SessionFiles {
  readonly head: string
  readonly tree: string
}

/**
 * Read the files of the work tree a Session works in, tracked or not ignored, without changing its folder, index,
 * stash list, or refs.
 * @param ctx - Host Cordis context with `subprocess`.
 * @param sessionId - Session whose files are read.
 * @param signal - cancellation.
 * @returns the commit at HEAD and a tree of the current files.
 */
export async function captureSessionFiles(ctx: Context, sessionId: string, signal: AbortSignal): Promise<SessionFiles> {
  const workspace = await locate(ctx, sessionId, signal)
  const git = gitAt(ctx, workspace.root, signal)
  // Files outside a sparse checkout are absent from the folder and would be copied as deletions.
  if (withoutNewline(await git.read(['config', '--type=bool', '--default=false', '--get', 'core.sparseCheckout'])) === 'true') {
    throw new SnapshotFailed('git-failed', 'the source folder is a sparse checkout')
  }
  const head = withoutNewline(await git.read(['rev-parse', '--verify', 'HEAD^{commit}']))
  // Seeding with HEAD keeps entries with no files on disk, such as a submodule that is not initialized.
  const { tree } = await writeCurrentTree(git, { ...workspace, prefix: '' }, head)
  return { head, tree }
}

/**
 * Give a new worktree the captured files as uncommitted changes on the captured commit.
 * @param ctx - Host Cordis context with `subprocess`.
 * @param checkout - top level of a worktree that holds no work; its branch moves to the captured commit.
 * @param files - result of {@link captureSessionFiles} in the same repository.
 * @param signal - cancellation.
 */
export async function writeSessionFiles(ctx: Context, checkout: string, files: SessionFiles, signal: AbortSignal): Promise<void> {
  const git = gitAt(ctx, checkout, signal)
  await git.read(['read-tree', '-u', '--reset', files.tree])
  await git.read(['reset', '--mixed', '-q', files.head])
}

/**
 * Delete a worktree and the branch that were made for it, with whatever the folder holds.
 * @param ctx - Host Cordis context with `subprocess`.
 * @param project - directory in the repository.
 * @param checkout - worktree folder.
 * @param branch - branch created with the worktree.
 */
export async function discardNewCheckout(ctx: Context, project: string, checkout: string, branch: string): Promise<void> {
  const git = gitAt(ctx, project)
  await git.read(['worktree', 'remove', '--force', '--', checkout])
  await git.read(['branch', '-D', '--', branch])
}

/**
 * Create the snapshot service over `ctx.subprocess`. Operations on one work tree run one at a time.
 * @param ctx - Host Cordis context with `subprocess`.
 * @returns the service.
 */
export function createSessionSnapshots(ctx: Context): SessionSnapshots {
  const queues = new Map<string, Promise<unknown>>()
  const exclusive = async <T>(
    sessionId: string, run: (git: Git, workspace: Workspace) => Promise<T>, signal?: AbortSignal,
  ): Promise<T | SessionSnapshotFailure> => {
    try {
      const workspace = await locate(ctx, sessionId, signal)
      const next = (queues.get(workspace.root) ?? Promise.resolve()).then(() => {
        // A capture that waited past its limit must not record files that changed meanwhile.
        signal?.throwIfAborted()
        return run(gitAt(ctx, workspace.root, signal), workspace)
      })
      const settled: Promise<unknown> = next.catch(() => undefined).then(() => {
        if (queues.get(workspace.root) === settled) queues.delete(workspace.root)
      })
      queues.set(workspace.root, settled)
      return await next
    } catch (error: unknown) {
      return signal?.aborted === true ? { ok: false, code: 'timed-out', detail: '' } : failureOf(error)
    }
  }
  return {
    capture: (sessionId, limits = {}) => exclusive(sessionId, async (git, workspace) => {
      await checkSize(git, workspace, limits)
      return { ok: true as const, id: (await captureWorkspace(git, workspace)).id }
    }, limits.signal),
    release: (sessionId, id) => exclusive(sessionId, async (git) => {
      if (!SNAPSHOT_ID.test(id)) throw new SnapshotFailed('snapshot-not-found')
      await git.read(['update-ref', '-d', `${REF_PREFIX}${id}`])
      return { ok: true as const }
    }),
    restore: (sessionId, id, options) => exclusive(sessionId, (git, workspace) => restoreWorkspace(git, workspace, id, options?.expected)),
    matches: (sessionId, id) => exclusive(sessionId, async (git, workspace) => {
      const snapshot = await readSnapshot(git, id)
      requireSamePlace(snapshot, workspace)
      const { tree } = await writeCurrentTree(git, workspace)
      return { ok: true as const, matches: !await differs(git, workspace.prefix, snapshot, tree) }
    }),
    sharing: async (sessionId, others) => {
      let own: Workspace
      try {
        own = await locate(ctx, sessionId)
      } catch (_unlocated) {
        // A Session without a workspace shares none; capture and restore report why.
        return []
      }
      const shares = await Promise.all(others.map(async (other) => {
        try {
          const { root, prefix } = await locate(ctx, other)
          return root === own.root && (prefix.startsWith(own.prefix) || own.prefix.startsWith(prefix))
        } catch (error: unknown) {
          return error instanceof SnapshotFailed && error.code === 'git-failed'
        }
      }))
      return others.filter((_, index) => shares[index])
    },
  }
}

/**
 * Handle `GET /api/workbench.snapshot.match?sessionId=...&snapshot=...`.
 * @param request - authenticated incoming HTTP request.
 * @param ctx - Host Cordis context with `sessionSnapshots`.
 * @returns the JSON form of {@link SessionSnapshotMatch}.
 */
export async function handleWorkbenchSnapshotMatch(request: Request, ctx: Context): Promise<Response> {
  const params = new URL(request.url).searchParams
  const result = await ctx.sessionSnapshots.matches(params.get('sessionId') ?? '', (params.get('snapshot') ?? '') as SessionSnapshotId)
  return Response.json(result)
}
