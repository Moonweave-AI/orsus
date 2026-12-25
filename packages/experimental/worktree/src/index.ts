/** Creates, inspects, merges, and disposes isolated Git worktrees under the mounted filesystem and sandbox providers. */

import { randomUUID } from 'node:crypto'
import { join, normalize } from 'node:path'
import { Context, Service } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-fs'
import type { SandboxExecutionPolicy } from '@moonweaveai/orsus-sandbox'
import type {} from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-working-directory'
import { MAX_TIMER_DELAY_MS } from '@moonweaveai/orsus-timeout'
import { parseGitDiffStat } from '@moonweaveai/orsus-subagent/git-diff-stat'
import { PREPARE_DIRECTORY } from './directory.ts'
import { runCommand } from './process.ts'
import {
  leaveSessionCheckout, openSessionCheckout, removeSessionCheckout, sessionCheckout, sessionWorktreeState,
  type SessionWorktreeGit, type SessionWorktreeRemoval, type SessionWorktreeRemoved, type SessionWorktreeRequest,
  type SessionWorktreeState,
} from './session.ts'
import type { ProcessConfig } from './process.ts'
import type {
  CreatedWorktree,
  CreateWorktreeRequest,
  WorktreeDiffOptions,
  WorktreeDiffSummary,
  WorktreeListEntry,
  WorktreeMergeRequest,
  WorktreeMergeResult,
  WorktreeRemoveOptions,
  WorktreeTarget,
} from './types.ts'

export type {
  CreatedWorktree,
  CreateWorktreeRequest,
  WorktreeDiffFile,
  WorktreeDiffOptions,
  WorktreeDiffSummary,
  WorktreeListEntry,
  WorktreeMergeRequest,
  WorktreeMergeResult,
  WorktreeRemoveOptions,
  WorktreeTarget,
} from './types.ts'

export {
  sessionFolderName, WorktreeRefused,
  type SessionWorktreeRemoval, type SessionWorktreeRemoved, type SessionWorktreeRequest, type SessionWorktreeState,
  type WorktreeRefusalCode,
} from './session.ts'

/** Worktree location, generated names, executables, and subprocess resource limits. */
export interface Config {
  /** Relative checkout pool inside the source repository. */
  directory?: string
  /** Prefix for automatically generated branch and checkout names. */
  namePrefix?: string
  /** Executable name or absolute execution-world path of a Git release that honors `GIT_NO_LAZY_FETCH`. */
  gitCommand?: string
  /** Node executable used for sandboxed directory allocation. */
  nodeCommand?: string
  /** Deadline in milliseconds for one command. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /** Maximum captured bytes per subprocess output stream. */
  maxOutputBytes?: number
}

type ResolvedConfig = Required<Config> & ProcessConfig

interface WorktreeSpec {
  readonly branch: string
  readonly revision: string
}

declare module '@moonweaveai/cordis' {
  interface Context {
    worktrees: WorktreeService
  }
}

const MAX_UNTRACKED_FILE_BYTES = 32_768

/** Reject path traversal independently of Git's branch-name grammar. */
function relativePath(value: string): boolean {
  return value.length > 0 && !value.includes('\\') && !value.includes(':')
    && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

function isAgentTarget(value: Agent | WorktreeTarget): value is Agent {
  return 'session' in value && 'id' in value
}

/**
 * Read `git worktree list --porcelain`.
 * @param output - standard output of the command.
 * @param toPlatform - writes a path in the platform's own notation; Git prints forward slashes on Windows too.
 * @returns the registered checkouts in their listed order.
 */
export function parsePorcelainWorktreeList(output: string, toPlatform: (path: string) => string = normalize): WorktreeListEntry[] {
  const entries: WorktreeListEntry[] = []
  let current: {
    path?: string
    head?: string
    branch?: string
    detached: boolean
    bare: boolean
  } | undefined

  const flush = (): void => {
    if (current?.path === undefined) return
    entries.push({
      path: current.path,
      ...current.head === undefined ? {} : { head: current.head },
      ...current.branch === undefined ? {} : { branch: current.branch },
      detached: current.detached,
      bare: current.bare,
    })
    current = undefined
  }

  for (const line of output.split(/\r?\n/u)) {
    if (line.trim().length === 0) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current = { path: toPlatform(line.slice('worktree '.length).trim()), detached: false, bare: false }
      continue
    }
    if (current === undefined) continue
    if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length).trim()
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim()
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    } else if (line === 'detached') {
      current.detached = true
    } else if (line === 'bare') {
      current.bare = true
    }
  }
  flush()
  return entries
}

/** Creates and manages isolated Git worktrees under the mounted filesystem and sandbox providers. */
export class WorktreeService extends Service {
  static inject = ['workingDirectory', 'fs', 'subprocess', 'sandbox', 'sandboxPolicy']

  static Config: z<Config> = z.object({
    directory: z.string().default('.agents/worktrees'),
    namePrefix: z.string().default('worktree-'),
    gitCommand: z.string().default('git'),
    nodeCommand: z.string().default('node'),
    timeoutMs: z.number().default(60_000),
    graceMs: z.number().default(3_000),
    maxOutputBytes: z.number().default(65_536),
  })

  private readonly config: ResolvedConfig
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<unknown>>()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(ctx: Context, config: Config) {
    super(ctx, 'worktrees')
    this.config = config as ResolvedConfig
    if (!relativePath(this.config.directory)) throw new Error('worktree: directory must be a relative directory without dot segments')
    if (!relativePath(`${this.config.namePrefix}name`) || this.config.namePrefix.startsWith('-')) {
      throw new Error('worktree: namePrefix must produce a relative branch name')
    }
    for (const key of ['gitCommand', 'nodeCommand'] as const) {
      if (this.config[key].trim().length === 0) throw new Error(`worktree: ${key} must not be empty`)
    }
    for (const key of ['timeoutMs', 'graceMs', 'maxOutputBytes'] as const) {
      const value = this.config[key]
      if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_DELAY_MS) {
        throw new Error(`worktree: ${key} must be a positive integer no greater than ${MAX_TIMER_DELAY_MS}`)
      }
    }
    ctx.effect(() => async () => {
      this.lifetime.abort(new Error('worktree service disposed'))
      await Promise.allSettled(this.pending)
    })
  }

  /**
   * Create a fresh branch and checkout at a pinned local revision, then enter it.
   * Existing branches or checkout paths fail. Uncommitted files stay in the source checkout.
   * Checkout disables configured clean, smudge, and process filters without changing Git config.
   * Repository-local replacement refs still apply; baseCommit reports the resolved object name.
   * The new checkout becomes current only after Git setup succeeds. Failures may retain newly
   * allocated Git/filesystem artifacts; no branch or checkout is removed automatically.
   * @param agent - caller whose current directory selects the source repository and file policy.
   * @param request - optional new name and local revision; defaults are generated name and HEAD.
   * @param signal - cancellation of lookup, creation, and working-directory publication.
   * @returns canonical checkout path, branch name, pinned commit, and source repository root.
   */
  async create(agent: Agent, request: CreateWorktreeRequest = {}, signal?: AbortSignal): Promise<CreatedWorktree> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<CreatedWorktree> => {
      const cwd = await this.ctx.workingDirectory.ensure(agent, operationSignal)
      const policy = this.ctx.sandboxPolicy.resolve({ session: agent.session })
      return this.createCheckout(cwd, policy, this.resolve(request), operationSignal, agent)
    })()
    return this.track(operation)
  }

  /**
   * Create an isolated Git branch and worktree checkout for a worker or fan-out run
   * WITHOUT altering any Session's current working directory.
   * @param target - Calling Agent or explicit source directory + sandbox policy.
   * @param request - Optional branch name and base Git revision.
   * @param signal - Optional cancellation signal.
   * @returns Created isolated worktree coordinates.
   */
  async createDetached(
    target: Agent | WorktreeTarget,
    request: CreateWorktreeRequest = {},
    signal?: AbortSignal,
  ): Promise<CreatedWorktree> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<CreatedWorktree> => {
      const { cwd, policy } = await this.resolveTarget(target, operationSignal)
      return this.createCheckout(cwd, policy, this.resolve(request), operationSignal)
    })()
    return this.track(operation)
  }

  /**
   * Capture a structured diff summary (`filesChanged`, `insertions`, `deletions`, per-file stats,
   * and bounded unified patch) for tracked and untracked changes in an isolated worktree.
   * @param worktreePath - Absolute path of the worktree checkout.
   * @param options - Optional base commit, branch label, and calling Agent policy.
   * @param signal - Optional cancellation signal.
   * @returns Structured diff summary.
   */
  async diff(
    worktreePath: string,
    options: WorktreeDiffOptions = {},
    signal?: AbortSignal,
  ): Promise<WorktreeDiffSummary> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<WorktreeDiffSummary> => {
      const policy = this.resolvePolicy(options.agent, undefined, worktreePath)
      const baseRef = options.baseCommit?.trim() || 'HEAD'
      const git = (args: string[], allowedExitCodes?: number[]) => this.runGit(
        policy, worktreePath, args, operationSignal, allowedExitCodes,
      )
      const [numstatOut, statusOut, patchOut, untrackedOut, branchOut] = await Promise.all([
        git(['diff', '--numstat', baseRef]),
        git(['diff', '--name-status', baseRef]),
        git(['diff', baseRef]),
        git(['ls-files', '--others', '--exclude-standard']),
        options.branch === undefined
          ? git(['rev-parse', '--abbrev-ref', 'HEAD'], [0, 1])
          : Promise.resolve({ stdout: options.branch, exitCode: 0 }),
      ])
      const parsed = parseGitDiffStat(numstatOut.stdout, statusOut.stdout)
      const files = [...parsed.files]
      let insertions = parsed.insertions
      let patch = patchOut.stdout
      const untracked = untrackedOut.stdout
        .split(/\r?\n/u)
        .map(entry => entry.trim())
        .filter(entry => entry.length > 0)

      for (const rel of untracked) {
        let addedLines = 0
        let content = ''
        try {
          const resolved = await this.ctx.fs.resolve(rel, { cwd: worktreePath, signal: operationSignal })
          const absPath = this.ctx.fs.processPath(resolved)
          const stat = await this.ctx.fs.lstat(absPath, undefined, operationSignal)
          if (stat !== undefined && stat.type === 'file' && (stat.size ?? 0) <= MAX_UNTRACKED_FILE_BYTES) {
            content = await this.ctx.fs.readText(resolved, operationSignal)
            addedLines = content.length === 0 ? 0 : content.split(/\r?\n/u).length
          }
        } catch {
          // Keep file listed even if body read fails or exceeds capture size.
        }
        insertions += addedLines
        files.push({ path: rel, insertions: addedLines, deletions: 0, status: 'untracked' })
        if (content.length > 0 && patch.length < this.config.maxOutputBytes) {
          const body = content.split(/\r?\n/u).map(line => `+${line}`).join('\n')
          patch += `\ndiff --git a/${rel} b/${rel}\nnew file\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${String(addedLines)} @@\n${body}\n`
        }
      }

      const branch = options.branch ?? (branchOut.exitCode === 0 ? branchOut.stdout.trim() : undefined)
      return {
        filesChanged: files.length,
        insertions,
        deletions: parsed.deletions,
        files,
        patch,
        ...branch === undefined || branch.length === 0 ? {} : { branch },
        ...options.baseCommit === undefined ? {} : { baseCommit: options.baseCommit },
        worktreePath,
        clean: files.length === 0,
      }
    })()
    return this.track(operation)
  }

  /**
   * Commit pending edits on a winning worktree branch (when `autoCommit !== false`) and
   * cleanly merge that branch into the source repository with `--no-ff`. On merge conflicts,
   * automatically aborts the merge so the source repository stays clean.
   * @param request - Source repository root, worktree checkout path, branch name, and commit options.
   * @param signal - Optional cancellation signal.
   * @returns Merged branch name and resulting merge commit SHA.
   */
  async merge(request: WorktreeMergeRequest, signal?: AbortSignal): Promise<WorktreeMergeResult> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<WorktreeMergeResult> => {
      const policy = this.resolvePolicy(request.agent, undefined, request.repositoryRoot)
      if (request.autoCommit !== false) {
        const status = await this.runGit(policy, request.worktreePath, ['status', '--porcelain'], operationSignal)
        if (status.stdout.trim().length > 0) {
          await this.runGit(policy, request.worktreePath, ['add', '-A'], operationSignal)
          const commitMessage = request.commitMessage?.trim() || `Accept worktree branch ${request.branch}`
          await this.runGit(
            policy,
            request.worktreePath,
            ['-c', 'user.name=Orsus Worktree', '-c', 'user.email=worktree@orsus.local', 'commit', '-m', commitMessage],
            operationSignal,
          )
        }
      }

      try {
        await this.runGit(
          policy,
          request.repositoryRoot,
          [
            '-c', 'user.name=Orsus Worktree',
            '-c', 'user.email=worktree@orsus.local',
            'merge', '--no-ff', '--no-edit', '--', request.branch,
          ],
          operationSignal,
        )
      } catch (error: unknown) {
        const conflicts = await this.runGit(
          policy,
          request.repositoryRoot,
          ['diff', '--name-only', '--diff-filter=U'],
          operationSignal,
          [0, 1],
        ).catch(() => ({ stdout: '', exitCode: 1 }))
        await this.runGit(policy, request.repositoryRoot, ['merge', '--abort'], operationSignal, [0, 1, 128])
          .catch(() => undefined)
        const conflictFiles = conflicts.stdout.split(/\r?\n/u).map(s => s.trim()).filter(s => s.length > 0)
        const detail = conflictFiles.length > 0
          ? `Merge conflicts in: ${conflictFiles.join(', ')}`
          : (error instanceof Error ? error.message : String(error))
        throw new Error(`worktree: failed to merge branch ${request.branch}; merge aborted cleanly. ${detail}`, { cause: error })
      }

      const head = await this.runGit(policy, request.repositoryRoot, ['rev-parse', 'HEAD'], operationSignal)
      return { mergedBranch: request.branch, mergeCommit: head.stdout.trim() }
    })()
    return this.track(operation)
  }

  /**
   * Safely remove an isolated worktree checkout (`git worktree remove --force`) and
   * optionally delete its branch (`git branch -D`).
   * @param worktreePath - Absolute path of the worktree checkout to dispose.
   * @param options - Repository root, branch name, deleteBranch flag, and optional Agent policy.
   * @param signal - Optional cancellation signal.
   */
  async remove(
    worktreePath: string,
    options: WorktreeRemoveOptions = {},
    signal?: AbortSignal,
  ): Promise<void> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<void> => {
      const policy = this.resolvePolicy(options.agent, undefined, options.repositoryRoot ?? worktreePath)
      let repositoryRoot = options.repositoryRoot
      if (repositoryRoot === undefined) {
        const commonDir = await this.runGit(
          policy, worktreePath, ['rev-parse', '--path-format=absolute', '--git-common-dir'], operationSignal, [0, 128],
        )
        if (commonDir.exitCode === 0 && commonDir.stdout.trim().endsWith('/.git')) {
          repositoryRoot = commonDir.stdout.trim().slice(0, -'/.git'.length)
        } else {
          const top = await this.runGit(policy, worktreePath, ['rev-parse', '--show-toplevel'], operationSignal)
          repositoryRoot = top.stdout.trim()
        }
      }
      await this.runGit(
        policy,
        repositoryRoot,
        ['worktree', 'remove', '--force', '--', worktreePath],
        operationSignal,
      )
      if (options.deleteBranch !== false && options.branch !== undefined && options.branch.trim().length > 0) {
        await this.runGit(
          policy,
          repositoryRoot,
          ['branch', '-D', '--', options.branch.trim()],
          operationSignal,
          [0, 1],
        )
      }
    })()
    return this.track(operation)
  }

  /**
   * List active Git worktrees registered in the source repository.
   * @param target - Calling Agent or explicit directory inside the repository.
   * @param signal - Optional cancellation signal.
   * @returns Parsed worktree entries in Git's registration order.
   */
  async list(target: Agent | WorktreeTarget, signal?: AbortSignal): Promise<readonly WorktreeListEntry[]> {
    const operationSignal = this.bindSignal(signal)
    const operation = (async (): Promise<readonly WorktreeListEntry[]> => {
      const { cwd, policy } = await this.resolveTarget(target, operationSignal)
      const output = await this.runGit(policy, cwd, ['worktree', 'list', '--porcelain'], operationSignal)
      return parsePorcelainWorktreeList(output.stdout)
    })()
    return this.track(operation)
  }

  /**
   * The checkout a Session was moved to by {@link openForSession}.
   * @param project - project directory of the Session.
   * @param sessionId - product Session.
   * @returns the checkout folder while it exists.
   */
  sessionDirectory(project: string, sessionId: string): Promise<string | undefined> {
    return sessionCheckout(this.sessionPool(project), sessionId)
  }

  /**
   * Describe the branches of a project and the Session's worktree.
   * @param project - project directory of the Session.
   * @param sessionId - product Session.
   * @returns the current checkout and the local branches.
   */
  sessionState(project: string, sessionId: string): Promise<SessionWorktreeState> {
    return this.track(sessionWorktreeState(this.sessionGit(project), project, this.sessionPool(project), sessionId))
  }

  /**
   * Open a branch in its own checkout for a Session. The caller moves the Session to the returned directory.
   * @param project - project directory of the Session.
   * @param sessionId - product Session.
   * @param request - branch and whether to create it.
   * @param signal - cancellation.
   * @returns the checkout and the directory in it that matches the project directory.
   */
  openForSession(
    project: string, sessionId: string, request: SessionWorktreeRequest, signal?: AbortSignal,
  ): Promise<{ readonly path: string; readonly directory: string }> {
    return this.serialized(() => openSessionCheckout(
      this.sessionGit(project, signal), project, this.sessionPool(project), sessionId, request,
    ))
  }

  /**
   * Forget the Session's checkout; the folder stays.
   * @param project - project directory of the Session.
   * @param sessionId - product Session.
   */
  leaveSession(project: string, sessionId: string): Promise<void> {
    return this.serialized(() => leaveSessionCheckout(this.sessionPool(project), sessionId))
  }

  /**
   * Remove the Session's checkout without losing work. The branch stays.
   * @param project - project directory of the Session.
   * @param sessionId - product Session.
   * @param removal - confirmation and facts about other Sessions.
   * @param signal - cancellation.
   * @returns success, a refusal, or a request to confirm.
   */
  removeForSession(
    project: string, sessionId: string, removal: SessionWorktreeRemoval, signal?: AbortSignal,
  ): Promise<SessionWorktreeRemoved> {
    return this.serialized(() => removeSessionCheckout(
      this.sessionGit(project, signal), project, this.sessionPool(project), sessionId, removal,
    ))
  }

  private sessionPool(project: string): string {
    return join(project, this.config.directory)
  }

  /** Run changes to Session checkouts one at a time. */
  private serialized<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run)
    this.tail = next.then(() => undefined, () => undefined)
    return this.track(next)
  }

  /** Git access for a member's own action, which runs outside the Agent's sandbox like the workbench Git actions. */
  private sessionGit(project: string, signal?: AbortSignal): SessionWorktreeGit {
    const operationSignal = this.bindSignal(signal)
    const policy: SandboxExecutionPolicy = { mode: 'danger-full-access', workspaceRoot: project }
    const run: SessionWorktreeGit['run'] = (cwd, args, allowed) => this.runGit(policy, cwd, args, operationSignal, allowed)
    return {
      run,
      list: async cwd => parsePorcelainWorktreeList((await run(cwd, ['worktree', 'list', '--porcelain'])).stdout),
      add: async (repositoryRoot, path, branch, base) => {
        const source = base === undefined ? [path, branch] : ['-b', branch, path, base]
        await this.runGit(
          policy, repositoryRoot, ['worktree', 'add', '--no-checkout', ...source], operationSignal, undefined,
          await this.disablePrograms(policy, repositoryRoot, operationSignal),
        )
        try {
          await this.runGit(
            policy, path, ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules'], operationSignal, undefined,
            await this.disablePrograms(policy, path, operationSignal),
          )
        } catch (error: unknown) {
          // The checkout was made just now and holds no work.
          await run(repositoryRoot, ['worktree', 'remove', '--force', '--', path])
          throw error
        }
      },
    }
  }

  /** Hooks named in configuration run despite `core.hooksPath`, including the ref hooks of `worktree add`. */
  private async disablePrograms(
    policy: SandboxExecutionPolicy, directory: string, signal: AbortSignal,
  ): Promise<NodeJS.ProcessEnv> {
    const configured = await this.runGit(
      policy, directory, ['config', '--null', '--name-only', '--get-regexp', '^(filter|hook)\\.'], signal, [0, 1],
    )
    const settings = new Map<string, string>()
    for (const key of configured.stdout.split('\0')) {
      const separator = key.lastIndexOf('.')
      const section = key.slice(0, key.indexOf('.'))
      const subsection = key.slice(section.length + 1, separator)
      if (separator <= section.length) continue
      if (section === 'hook') settings.set(`hook.${subsection}.enabled`, 'false')
      else if (['clean', 'smudge', 'process', 'required'].includes(key.slice(separator + 1))) {
        for (const attribute of ['clean', 'smudge', 'process', 'required']) {
          settings.set(`filter.${subsection}.${attribute}`, attribute === 'required' ? 'false' : '')
        }
      }
    }
    const overrides: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(settings.size) }
    let index = 0
    for (const [key, value] of settings) {
      overrides[`GIT_CONFIG_KEY_${index}`] = key
      overrides[`GIT_CONFIG_VALUE_${index}`] = value
      index++
    }
    return overrides
  }

  private bindSignal(signal: AbortSignal | undefined): AbortSignal {
    const bound = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal])
    bound.throwIfAborted()
    return bound
  }

  private async track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }

  private resolvePolicy(
    agent: Agent | undefined,
    explicit: SandboxExecutionPolicy | undefined,
    workspaceRoot: string,
  ): SandboxExecutionPolicy {
    if (explicit !== undefined) return explicit
    if (agent !== undefined) return this.ctx.sandboxPolicy.resolve({ session: agent.session })
    return { mode: 'danger-full-access', workspaceRoot }
  }

  private async resolveTarget(
    target: Agent | WorktreeTarget,
    signal: AbortSignal,
  ): Promise<{ readonly cwd: string; readonly policy: SandboxExecutionPolicy }> {
    if (isAgentTarget(target)) {
      const cwd = await this.ctx.workingDirectory.ensure(target, signal)
      return { cwd, policy: this.resolvePolicy(target, undefined, cwd) }
    }
    return {
      cwd: target.cwd,
      policy: this.resolvePolicy(target.agent, target.policy, target.cwd),
    }
  }

  private runGit(
    policy: SandboxExecutionPolicy,
    directory: string,
    args: readonly string[],
    signal: AbortSignal,
    allowedExitCodes?: readonly number[],
    env?: NodeJS.ProcessEnv,
  ): Promise<{ stdout: string; exitCode: number }> {
    return runCommand(
      this.ctx,
      this.config,
      policy,
      directory,
      [this.config.gitCommand, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      signal,
      allowedExitCodes,
      env,
    )
  }

  private resolve(request: CreateWorktreeRequest): WorktreeSpec {
    const branch = request.name ?? `${this.config.namePrefix}${randomUUID()}`
    if (!relativePath(branch) || branch.startsWith('-')) throw new Error('worktree name must be a relative Git branch name')
    const revision = request.from ?? 'HEAD'
    if (revision.length === 0) throw new Error('worktree from must name a local commit, branch, or tag')
    return { branch, revision }
  }

  private async createCheckout(
    cwd: string,
    policy: SandboxExecutionPolicy,
    { branch, revision }: WorktreeSpec,
    signal: AbortSignal,
    publishAgent?: Agent,
  ): Promise<CreatedWorktree> {
    const run = (directory: string, args: string[], allowedExitCodes?: number[], env?: NodeJS.ProcessEnv) => this.runGit(
      policy, directory, args, signal, allowedExitCodes, env,
    )
    await run(cwd, ['check-ref-format', `refs/heads/${branch}`])
    const rootOutput = await run(cwd, ['rev-parse', '--show-toplevel'])
    const rootTarget = await this.ctx.fs.resolve(rootOutput.stdout.replace(/\r?\n$/, ''), { cwd, signal })
    const repositoryRoot = this.ctx.fs.processPath(rootTarget)
    const base = await run(repositoryRoot, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`])
    const baseCommit = base.stdout.trim()
    const existing = await run(repositoryRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], [0, 1])
    if (existing.exitCode === 0) throw new Error(`worktree branch already exists: ${branch}`)
    const pool = await this.ctx.fs.resolve(this.config.directory, { cwd: repositoryRoot, signal })
    const poolPath = this.ctx.fs.processPath(pool)
    const destination = await this.ctx.fs.resolve(branch, { cwd: poolPath, signal })
    const path = this.ctx.fs.processPath(destination)
    if (await this.ctx.fs.lstat(path, undefined, signal) !== undefined) throw new Error(`worktree path already exists: ${path}`)
    try {
      await runCommand(
        this.ctx, this.config, policy, repositoryRoot,
        [this.config.nodeCommand, '--input-type=module', '-e', PREPARE_DIRECTORY, poolPath, path], signal,
      )
      await run(
        repositoryRoot,
        ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '-b', branch, '--', path, baseCommit],
        undefined,
        await this.disablePrograms(policy, repositoryRoot, signal),
      )
      await run(
        path,
        ['--work-tree', path, 'reset', '--hard', '--no-recurse-submodules', baseCommit],
        undefined,
        await this.disablePrograms(policy, path, signal),
      )
      const finalPath = publishAgent === undefined
        ? path
        : await this.ctx.workingDirectory.set(publishAgent, path, signal)
      return { path: finalPath, branch, baseCommit, repositoryRoot }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`Could not finish worktree ${branch} at ${path}. Any created checkout and branch are retained. ${detail}`, {
        cause: error,
      })
    }
  }
}

export default WorktreeService
