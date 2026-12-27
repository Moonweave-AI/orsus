/**
 * The worktree a member opens for one Session. Checkouts live in a pool below the Session's project directory, so
 * the Session's file permissions cover them, and a list in the pool records which Sessions work in which checkout.
 * Branches are never deleted, and a checkout is removed only without `--force`.
 * @module @moonweaveai/orsus-experimental-worktree/session
 */

import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import type { WorktreeListEntry } from './types.ts'
import { renameWithRetry } from '@moonweaveai/orsus-atomic-write'

/**
 * Why a Session's worktree was not opened or removed.
 *
 * - `not-a-work-tree`: the project is not in a Git work tree, or the repository is bare.
 * - `invalid-name`: Git rejects the branch name.
 * - `branch-exists` / `branch-missing`: the new or existing branch asked for does not match the repository.
 * - `branch-checked-out`: the branch is checked out outside the pool; `detail` is that folder.
 * - `folder-exists`: the pool folder for the branch holds something else.
 * - `outside-project`: the pool resolves outside the project directory.
 * - `not-open`: the Session works in no worktree.
 */
export type WorktreeRefusalCode =
  | 'not-a-work-tree' | 'invalid-name' | 'branch-exists' | 'branch-missing' | 'branch-checked-out'
  | 'folder-exists' | 'outside-project' | 'not-open'

/** A refused Session worktree operation. */
export class WorktreeRefused extends Error {
  /**
   * @param code - reason of the refusal.
   * @param detail - path or name the reason concerns.
   */
  constructor(readonly code: WorktreeRefusalCode, readonly detail = '') {
    super(`worktree: ${code}${detail === '' ? '' : `: ${detail}`}`)
    this.name = 'WorktreeRefused'
  }
}

/** Branch a Session opens in a worktree. */
export interface SessionWorktreeRequest {
  /** Local branch name. */
  readonly branch: string
  /** Create the branch at the project's HEAD; otherwise it must exist. */
  readonly create: boolean
}

/** Facts {@link removeSessionCheckout} needs about other Sessions. */
export interface SessionWorktreeRemoval {
  /** The member accepted the unpushed commits and ignored files. */
  readonly confirm: boolean
  /** Whether another live Session works inside the folder. */
  readonly usedByAnother: (path: string) => boolean
  /** Whether a recorded Session still exists. */
  readonly sessionExists: (sessionId: string) => Promise<boolean>
}

/** Outcome of removing a Session's worktree. */
export type SessionWorktreeRemoved =
  | { readonly ok: true }
  | {
    readonly ok: false
    /** `uncommitted`, `detached-commits` and `in-use` refuse; `needs-confirmation` asks. */
    readonly code: 'uncommitted' | 'detached-commits' | 'in-use' | 'needs-confirmation'
    readonly detail: string
    readonly unpushed?: number
    readonly ignored?: readonly string[]
  }

/** What a Session's branch menu shows. */
export interface SessionWorktreeState {
  readonly current?: { readonly branch: string; readonly path: string }
  readonly branches: readonly { readonly name: string; readonly checkedOutElsewhere?: boolean }[]
}

/** Git and listing access of the owning service. */
export interface SessionWorktreeGit {
  /**
   * @param cwd - directory the command runs in.
   * @param args - literal Git arguments.
   * @param allowed - successful exit codes; default only 0.
   * @returns stdout and the exit code.
   */
  run(cwd: string, args: readonly string[], allowed?: readonly number[]): Promise<{ stdout: string; exitCode: number }>
  /** @returns the registered worktrees of the repository at `cwd`. */
  list(cwd: string): Promise<readonly WorktreeListEntry[]>
  /**
   * Add a checkout without running configured filters or hooks, then write its files.
   * @param repositoryRoot - work tree the command runs in.
   * @param path - new checkout folder.
   * @param branch - branch to check out, created at `base` when given.
   * @param base - start commit of a new branch.
   */
  add(repositoryRoot: string, path: string, branch: string, base: string | undefined): Promise<void>
}

const BINDINGS = '.sessions.json'
const FOLDER = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/u

const trimmed = (text: string): string => text.replace(/\r?\n$/u, '')

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch (_absent) {
    return false
  }
}

/** The checkout folder of one Session, and the project directory's place inside the repository. */
interface Binding {
  readonly folder: string
  readonly prefix: string
}

const plainPrefix = (prefix: string): boolean => prefix.split('/').every(part => part !== '..')

async function readBindings(pool: string): Promise<Map<string, Binding>> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(join(pool, BINDINGS), 'utf8'))
  } catch (_absentOrDamaged) {
    return new Map()
  }
  if (typeof value !== 'object' || value === null) return new Map()
  return new Map(Object.entries(value).flatMap(([id, held]: [string, unknown]) => {
    if (typeof held !== 'object' || held === null || !('folder' in held) || !('prefix' in held)) return []
    const { folder, prefix } = held
    if (typeof folder !== 'string' || !FOLDER.test(folder) || typeof prefix !== 'string' || !plainPrefix(prefix)) return []
    return [[id, { folder, prefix }] as const]
  }))
}

async function writeBindings(pool: string, bindings: ReadonlyMap<string, Binding>): Promise<void> {
  const temporary = join(pool, `${BINDINGS}.${randomUUID()}`)
  await writeFile(temporary, JSON.stringify(Object.fromEntries(bindings)), { flag: 'wx' })
  await renameWithRetry(temporary, join(pool, BINDINGS))
}

/**
 * Folder name of a branch: its safe characters and a digest that separates names that reduce to the same text.
 * @param branch - valid branch name.
 * @returns a single path segment.
 */
export function sessionFolderName(branch: string): string {
  const readable = branch.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^[.-]+/u, '').slice(0, 48)
  return `${readable === '' ? 'branch' : readable}-${createHash('sha256').update(branch).digest('hex').slice(0, 8)}`
}

/** The directory of a checkout that matches the project directory, or the checkout itself when the branch lacks it. */
async function insideCheckout(path: string, prefix: string): Promise<string> {
  const inside = resolve(path, prefix)
  return await isDirectory(inside) ? inside : path
}

/**
 * The directory a Session was moved to.
 * @param pool - pool folder below the project directory.
 * @param sessionId - product Session.
 * @returns the directory in its checkout while the checkout exists.
 */
export async function sessionCheckout(pool: string, sessionId: string): Promise<string | undefined> {
  const held = (await readBindings(pool)).get(sessionId)
  if (held === undefined) return undefined
  const path = join(pool, held.folder)
  return await isDirectory(path) ? insideCheckout(path, held.prefix) : undefined
}

/** Canonical top level and prefix of the project, or a `not-a-work-tree` refusal. */
async function projectCheckout(git: SessionWorktreeGit, project: string): Promise<{ root: string; prefix: string }> {
  const top = await git.run(project, ['rev-parse', '--show-toplevel'], [0, 128])
  if (top.exitCode !== 0) throw new WorktreeRefused('not-a-work-tree')
  const prefix = trimmed((await git.run(project, ['rev-parse', '--show-prefix'])).stdout)
  return { root: await realpath(trimmed(top.stdout)), prefix }
}

/**
 * Describe the branches and the Session's worktree.
 * @param git - repository access.
 * @param project - project directory of the Session.
 * @param pool - pool folder below the project directory.
 * @param sessionId - product Session.
 * @returns the current checkout and the local branches.
 */
export async function sessionWorktreeState(
  git: SessionWorktreeGit, project: string, pool: string, sessionId: string,
): Promise<SessionWorktreeState> {
  const { root } = await projectCheckout(git, project)
  const path = await sessionCheckout(pool, sessionId)
  const entries = await git.list(root)
  const managed = await isDirectory(pool) ? await realpath(pool) : pool
  const refs = await git.run(root, ['for-each-ref', '--format=%(refname)', 'refs/heads'])
  const branches = refs.stdout.split('\n').filter(line => line !== '').map((ref) => {
    const name = ref.slice('refs/heads/'.length)
    const elsewhere = entries.some(entry => entry.branch === name && dirname(entry.path) !== managed)
    return { name, ...elsewhere ? { checkedOutElsewhere: true } : {} }
  })
  if (path === undefined) return { branches }
  const head = await git.run(path, ['rev-parse', '--abbrev-ref', 'HEAD'], [0, 128])
  return { current: { path, branch: head.exitCode === 0 ? trimmed(head.stdout) : basename(path) }, branches }
}

/**
 * Open a branch in its own checkout for a Session. A branch that already has a checkout in the pool is joined.
 * @param git - repository access.
 * @param project - project directory of the Session.
 * @param pool - pool folder below the project directory.
 * @param sessionId - product Session.
 * @param request - branch and whether to create it.
 * @returns the checkout and the directory in it that matches the project directory.
 */
export async function openSessionCheckout(
  git: SessionWorktreeGit, project: string, pool: string, sessionId: string, request: SessionWorktreeRequest,
): Promise<{ readonly path: string; readonly directory: string }> {
  const { branch, create } = request
  const { root, prefix } = await projectCheckout(git, project)
  if (branch.startsWith('-') || (await git.run(root, ['check-ref-format', `refs/heads/${branch}`], [0, 1])).exitCode !== 0) {
    throw new WorktreeRefused('invalid-name', branch)
  }
  if (await mkdir(pool, { recursive: true }) !== undefined) await writeFile(join(pool, '.gitignore'), '*\n', { flag: 'wx' })
  const managed = await realpath(pool)
  if (relative(await realpath(project), managed).split(sep)[0] === '..') throw new WorktreeRefused('outside-project', managed)
  const existing = (await git.run(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])).exitCode === 0
  if (create && existing) throw new WorktreeRefused('branch-exists', branch)
  if (!create && !existing) throw new WorktreeRefused('branch-missing', branch)
  const holder = (await git.list(root)).find(entry => entry.branch === branch)
  let path = join(managed, sessionFolderName(branch))
  if (holder !== undefined) {
    if (dirname(holder.path) !== managed) throw new WorktreeRefused('branch-checked-out', holder.path)
    path = holder.path
    // A registration whose folder was deleted is dropped so the folder can be made again.
    if (!await isDirectory(path)) await git.run(root, ['worktree', 'remove', '--', path])
  }
  if (!await isDirectory(path)) {
    const base = create ? trimmed((await git.run(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout) : undefined
    await git.add(root, path, branch, base)
  } else if (holder === undefined) {
    throw new WorktreeRefused('folder-exists', path)
  }
  await writeBindings(pool, (await readBindings(pool)).set(sessionId, { folder: basename(path), prefix }))
  return { path, directory: await insideCheckout(path, prefix) }
}

/**
 * Forget the Session's checkout; the folder stays.
 * @param pool - pool folder below the project directory.
 * @param sessionId - product Session.
 */
export async function leaveSessionCheckout(pool: string, sessionId: string): Promise<void> {
  const bindings = await readBindings(pool)
  if (bindings.delete(sessionId)) await writeBindings(pool, bindings)
}

/**
 * Remove the Session's checkout without losing work. The branch stays.
 * @param git - repository access.
 * @param project - project directory of the Session.
 * @param pool - pool folder below the project directory.
 * @param sessionId - product Session.
 * @param removal - confirmation and facts about other Sessions.
 * @returns success, a refusal, or a request to confirm.
 */
export async function removeSessionCheckout(
  git: SessionWorktreeGit, project: string, pool: string, sessionId: string, removal: SessionWorktreeRemoval,
): Promise<SessionWorktreeRemoved> {
  const { root } = await projectCheckout(git, project)
  const bindings = await readBindings(pool)
  const folder = bindings.get(sessionId)?.folder
  if (folder === undefined) throw new WorktreeRefused('not-open')
  const path = join(await realpath(pool), folder)
  const forget = async (): Promise<SessionWorktreeRemoved> => {
    const latest = await readBindings(pool)
    for (const [id, held] of latest) if (held.folder === folder) latest.delete(id)
    await writeBindings(pool, latest)
    return { ok: true }
  }
  if (removal.usedByAnother(path)) return { ok: false, code: 'in-use', detail: path }
  for (const [id, held] of bindings) {
    if (id !== sessionId && held.folder === folder && await removal.sessionExists(id)) return { ok: false, code: 'in-use', detail: path }
  }
  const registered = (await git.list(root)).find(entry => entry.path === path)
  if (!await isDirectory(path)) {
    if (registered !== undefined) await git.run(root, ['worktree', 'remove', '--', path])
    return forget()
  }
  if (registered === undefined) return forget()
  const status = await git.run(path, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching'])
  const lines = status.stdout.split('\n').filter(line => line !== '')
  const changed = lines.filter(line => !line.startsWith('!! '))
  if (changed.length > 0) return { ok: false, code: 'uncommitted', detail: changed.slice(0, 5).map(line => line.slice(3)).join(', ') }
  const branch = registered.branch
  const elsewhere = branch === undefined ? ['--branches'] : [`--exclude=${branch}`, '--branches']
  const counted = await git.run(path, ['rev-list', '--count', 'HEAD', '--not', ...elsewhere, '--remotes'])
  const unpushed = Number(trimmed(counted.stdout))
  // A detached HEAD keeps its commits reachable only through this checkout.
  if (branch === undefined && unpushed > 0) return { ok: false, code: 'detached-commits', detail: String(unpushed) }
  const ignored = lines.filter(line => line.startsWith('!! ')).map(line => line.slice(3))
  if (!removal.confirm && (unpushed > 0 || ignored.length > 0)) {
    return { ok: false, code: 'needs-confirmation', detail: path, unpushed, ignored: ignored.slice(0, 5) }
  }
  // Without `--force`, Git refuses a checkout that changed since the check above, or that holds submodules.
  await git.run(root, ['worktree', 'remove', '--', path])
  return forget()
}
