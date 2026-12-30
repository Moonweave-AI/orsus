/** Workspace-level git status for the Session workspace line. */

import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/orsus-subprocess'
import { RemoteError, remoteErrorOf } from '@moonweaveai/orsus-typert-protocol'
import {
  WorkspaceId,
  workspaceLocationKey,
  type WorkspaceLocation,
  type WorkspaceLocationResolver,
} from '@moonweaveai/orsus-workspace'
import { workspaceNotFound } from './commands.ts'
import type { WorkspaceGitStatusRequest, WorkspaceGitStatusValue } from './types.ts'

/** Bytes of `git status` output kept; a larger listing still counts every entry it reached. */
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024
/** Retained stderr tail for diagnostics. */
const STDERR_TAIL_BYTES = 8 * 1024
/** Milliseconds a git child gets to exit after termination starts. */
const TERMINATE_GRACE_MS = 2_000
/**
 * Settings that outrank repository configuration: a repository may name programs in its configuration, so
 * hooks, the filesystem monitor, and implicit bare repositories are off, and no transport may start.
 */
const SAFE_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit']

/**
 * Parse `git status --porcelain=v2 --branch -z` output.
 * @param output - NUL-separated status text.
 * @returns the repository facts the Session workspace line shows.
 */
export function parseGitStatus(output: string): Extract<WorkspaceGitStatusValue, { readonly repository: true }> {
  let branch: string | undefined
  let detached = false
  let ahead = 0
  let behind = 0
  let staged = 0
  let unstaged = 0
  let untracked = 0
  let conflicted = 0
  const fields = output.split('\0')
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] as string
    if (field.startsWith('# branch.head ')) {
      const head = field.slice('# branch.head '.length)
      detached = head === '(detached)'
      branch = detached ? undefined : head
    } else if (field.startsWith('# branch.ab ')) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(field)
      if (match !== null) { ahead = Number(match[1]); behind = Number(match[2]) }
    } else if (field.startsWith('1 ') || field.startsWith('2 ')) {
      // A rename or copy entry carries its original path as the next field.
      if (field.startsWith('2 ')) index++
      const xy = field.slice(2, 4)
      if (xy[0] !== '.') staged++
      if (xy[1] !== '.') unstaged++
    } else if (field.startsWith('u ')) {
      conflicted++
    } else if (field.startsWith('? ')) {
      untracked++
    }
  }
  return {
    repository: true,
    ...branch === undefined ? {} : { branch },
    detached,
    ahead,
    behind,
    staged,
    unstaged,
    untracked,
    conflicted,
  }
}

/** One `git status` in flight and the callers still waiting for it. */
interface SharedRead {
  readonly result: Promise<WorkspaceGitStatusValue>
  readonly abort: AbortController
  callers: number
}

/** The result of a shared read, or this caller's abort reason as soon as it aborts. */
function unlessAborted<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = (): void => { reject(signal.reason as Error) }
    if (signal.aborted) aborted()
    else signal.addEventListener('abort', aborted, { once: true })
    void result.then(resolve, reject).finally(() => { signal.removeEventListener('abort', aborted) })
  })
}

/** Reads the git status of one Workspace directory through the subprocess capability. */
export class WorkspaceGitStatus {
  private readonly reads = new Map<string, SharedRead>()

  /**
   * @param ctx - Host context carrying the Workspace registry and, when composed, the subprocess runtime.
   * @param timeoutMs - milliseconds a status command may run before it is terminated.
   */
  constructor(private readonly ctx: Context, private readonly timeoutMs: number) {}

  /**
   * Read one Workspace's git status. Requests for a directory on the same execution location whose status is
   * being read share that git program; remote Workspaces run on their target location's subprocess runtime.
   * @param request - Workspace to read.
   * @param signal - caller lifetime; the git child is terminated once every caller sharing it has aborted.
   * @returns the status, or `repository: false` when the directory is outside a git work tree or git is not installed.
   * @throws RemoteError when the Workspace is unknown, no subprocess runtime is composed, or the command times out or fails.
   */
  async read(request: WorkspaceGitStatusRequest, signal: AbortSignal): Promise<WorkspaceGitStatusValue> {
    const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(request.workspaceId))
    if (workspace === undefined) throw workspaceNotFound(request.workspaceId)
    signal.throwIfAborted()
    const readKey = workspaceLocationKey(workspace.path, workspace.location)
    if (workspace.location.kind !== 'host') {
      const resolver = this.ctx.get('workspaceLocationResolver')
      if (resolver === undefined) {
        throw new RemoteError('workspace/git-unavailable', 'no workspace location resolver is composed for remote git status', {})
      }
      return this.shared(readKey, runSignal => this.remoteStatus(resolver, workspace.location, workspace.path, runSignal), signal)
    }
    const subprocess = this.ctx.get('subprocess')
    if (subprocess === undefined) {
      throw new RemoteError('workspace/git-unavailable', 'no subprocess runtime is composed for git status', {})
    }
    let executable: string
    try {
      executable = await subprocess.resolveExecutable('git', undefined, signal)
    } catch (_notInstalled) {
      // A host without git has no repository to report; only the caller's own abort is a failure.
      signal.throwIfAborted()
      return { repository: false }
    }
    return this.shared(readKey, runSignal => this.status(subprocess, executable, workspace.path, runSignal), signal)
  }

  private async shared(
    readKey: string,
    run: (signal: AbortSignal) => Promise<WorkspaceGitStatusValue>,
    signal: AbortSignal,
  ): Promise<WorkspaceGitStatusValue> {
    let read = this.reads.get(readKey)
    if (read === undefined) {
      const abort = new AbortController()
      read = { abort, callers: 0, result: run(abort.signal) }
      this.reads.set(readKey, read)
    }
    read.callers++
    const forget = (): void => { if (this.reads.get(readKey) === read) this.reads.delete(readKey) }
    // A later request must see changes made after this status was read.
    void read.result.then(forget, forget)
    try {
      return await unlessAborted(read.result, signal)
    } finally {
      if (--read.callers === 0) {
        forget()
        read.abort.abort()
      }
    }
  }

  private async remoteStatus(
    resolver: WorkspaceLocationResolver,
    location: WorkspaceLocation,
    path: string,
    signal: AbortSignal,
  ): Promise<WorkspaceGitStatusValue> {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const lifetime = AbortSignal.any([signal, timeout])
    let resolved: Awaited<ReturnType<WorkspaceLocationResolver['resolve']>> | undefined
    try {
      resolved = await resolver.resolve(location, lifetime)
    } catch (error) {
      signal.throwIfAborted()
      if (timeout.aborted) {
        throw new RemoteError('workspace/git-unavailable', `git status timed out after ${this.timeoutMs}ms`, {})
      }
      if (remoteErrorOf(error) !== undefined) throw error
      throw new RemoteError(
        'workspace/git-unavailable',
        `remote git status unavailable: ${error instanceof Error ? error.message : String(error)}`,
        {},
        { cause: error },
      )
    }
    try {
      if (resolved.subprocess === undefined) {
        throw new RemoteError('workspace/git-unavailable', 'target location exposes no subprocess runtime for git status', {})
      }
      let executable: string
      try {
        executable = await resolved.subprocess.resolveExecutable('git', undefined, lifetime)
      } catch (_notInstalled) {
        signal.throwIfAborted()
        if (timeout.aborted) {
          throw new RemoteError('workspace/git-unavailable', `git status timed out after ${this.timeoutMs}ms`, {})
        }
        return { repository: false }
      }
      return await this.statusWithLifetime(resolved.subprocess, executable, path, signal, timeout, lifetime)
    } finally {
      await resolved.release?.().catch(() => undefined)
    }
  }

  private status(
    subprocess: SubprocessRuntime, executable: string, path: string, signal: AbortSignal,
  ): Promise<WorkspaceGitStatusValue> {
    const timeout = AbortSignal.timeout(this.timeoutMs)
    const lifetime = AbortSignal.any([signal, timeout])
    return this.statusWithLifetime(subprocess, executable, path, signal, timeout, lifetime)
  }

  private async statusWithLifetime(
    subprocess: SubprocessRuntime,
    executable: string,
    path: string,
    signal: AbortSignal,
    timeout: AbortSignal,
    lifetime: AbortSignal,
  ): Promise<WorkspaceGitStatusValue> {
    const handle = subprocess.spawn({
      argv: [executable, ...SAFE_CONFIG, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal'],
      cwd: path,
      stdio: { stdin: 'ignore', stdout: { maxBytes: OUTPUT_MAX_BYTES }, stderr: { maxBytes: STDERR_TAIL_BYTES } },
      graceMs: TERMINATE_GRACE_MS,
      signal: lifetime,
      env: { GIT_CONFIG_COUNT: '0', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_ALLOW_PROTOCOL: '' },
    })
    const outcome = await handle.done
    signal.throwIfAborted()
    if (timeout.aborted) {
      throw new RemoteError('workspace/git-unavailable', `git status timed out after ${this.timeoutMs}ms`, {})
    }
    if (outcome.exitCode !== 0) return { repository: false }
    /* v8 ignore next -- collect-mode stdio always yields a stdout reader. */
    return parseGitStatus(handle.collected.stdout?.readFrom(0).text ?? '')
  }
}
