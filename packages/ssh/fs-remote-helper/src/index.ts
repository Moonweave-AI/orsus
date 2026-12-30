/** Filesystem provider preserving remote identities and helper-owned atomic mutations. */
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { FileSystem, FsError, FsTargetKey } from '@moonweaveai/orsus-fs'
import type { FsDirEntry, FsEditOutcome, FsEditRequest, FsErrorCode, FsInfo, FsPathInfo, FsTarget, FsVersion, FsWriteIntent, FsWriteOutcome } from '@moonweaveai/orsus-fs'
import type { SandboxExecutionPolicy, SandboxMode } from '@moonweaveai/orsus-sandbox'
import type {} from '@moonweaveai/orsus-sandbox-policy'
import {
  RemoteHelperProviderBinding,
  remoteHelperProviderConfigSchema,
  RemoteOperationError,
  deleteResultSchema,
  editResultSchema,
  entriesSchema,
  infoSchema,
  mkdirResultSchema,
  pathInfoSchema,
  renameResultSchema,
  targetSchema,
  textStreamIdSchema,
  writeBytesResultSchema,
  writeResultSchema,
  type RemoteHelperConnection,
  type RemoteHelperProviderConfig,
} from '@moonweaveai/orsus-remote-helper'
import { z } from 'zod'

/** Configuration selecting the remote-helper connection backing this filesystem provider. */
export interface Config extends RemoteHelperProviderConfig {
  /** Logical connection name registered in `ctx.remoteHelper` or provided as a Cordis service (defaults to `'ssh'`). */
  connection?: string
  /** Initial milliseconds between shared per-target remote watch polls while visible; `0` disables polling watches. */
  watchPollMs?: number
  /** Maximum milliseconds between shared per-target remote watch polls after unchanged backoff. */
  watchMaxPollMs?: number
}

interface SharedTargetPoller {
  readonly target: FsTarget
  readonly listeners: Set<(error?: Error) => void>
  timer: ReturnType<typeof setTimeout> | undefined
  delayMs: number
  inFlight: boolean
  stopped: boolean
  kind: 'unknown' | 'file' | 'directory' | 'absent'
  lastFingerprint: string
}

const errorCodes: Record<FsErrorCode, true> = {
  FS_NOT_FOUND: true, FS_NOT_DIRECTORY: true, FS_NOT_TEXT: true, FS_NOT_REGULAR_FILE: true,
  FS_TOO_LARGE: true, FS_PERMISSION_DENIED: true, FS_SANDBOX_DENIED: true, FS_IO_ERROR: true,
  FS_STALE_VERSION: true, FS_NOT_OBSERVED: true, FS_AMBIGUOUS_EDIT: true, FS_EDIT_NOT_FOUND: true, FS_ABORTED: true,
}

/**
 * The helper's policy schema is strict. `hostSecretProtection` names Host paths
 * and is not sent; a `readDeny` is sent unchanged, so the helper refuses it.
 */
function remotePolicy(policy: SandboxExecutionPolicy): SandboxExecutionPolicy {
  const { hostSecretProtection: _hostOnly, ...sent } = policy
  return sent
}

/** Remote filesystem paired with a named remote-helper connection and its subprocess/sandbox providers. */
export class RemoteHelperFileSystem extends FileSystem {
  static inject = ['sandboxPolicy']
  /* jscpd:ignore-start -- each Cordis provider class declares its own Config, constructor, and Service.init. */
  static Config: schema<Config> = schema.intersect([
    remoteHelperProviderConfigSchema,
    schema.object({
      watchPollMs: schema.natural().default(5000),
      watchMaxPollMs: schema.natural().min(100).default(30_000),
    }),
  ])

  private readonly binding: RemoteHelperProviderBinding
  private readonly watchPollMs: number
  private readonly watchMaxPollMs: number
  private readonly pollers = new Map<string, SharedTargetPoller>()
  private disposed = false

  constructor(ctx: Context, config?: Config) {
    super(ctx)
    this.binding = new RemoteHelperProviderBinding(config)
    this.watchPollMs = config?.watchPollMs ?? 5000
    this.watchMaxPollMs = Math.max(this.watchPollMs, config?.watchMaxPollMs ?? 30_000)
    ctx.effect(() => () => {
      this.disposed = true
      for (const poller of this.pollers.values()) {
        poller.stopped = true
        if (poller.timer !== undefined) clearTimeout(poller.timer)
        poller.listeners.clear()
      }
      this.pollers.clear()
    }, 'fs-remote-helper.watch-pollers')
  }

  /** Wait for the configured remote-helper connection to become ready before publishing `ctx.fs`. */
  async [Service.init](): Promise<void> {
    await this.binding.bind(this.ctx)
  }
  /* jscpd:ignore-end */

  override get sandboxMode(): SandboxMode { return this.ctx.sandboxPolicy.defaultMode }

  override async resolve(path: string, opts?: { cwd?: string; signal?: AbortSignal }): Promise<FsTarget> {
    return await this.call('fs.resolve', { path, cwd: opts?.cwd }, targetSchema, opts?.signal) as FsTarget
  }

  override processPath(target: FsTarget): string { return String(target.targetKey) }

  override fileUrl(target: FsTarget): string {
    return pathToFileURL(this.processPath(target)).href
  }

  override contains(parent: FsTarget, child: FsTarget): boolean {
    const path = posix.relative(this.processPath(parent), this.processPath(child))
    return path === '' || (!path.startsWith('../') && path !== '..' && !posix.isAbsolute(path))
  }

  override async stat(target: FsTarget, signal?: AbortSignal): Promise<FsInfo | undefined> {
    return await this.call('fs.stat', { target }, infoSchema.nullable(), signal) as FsInfo | null ?? undefined
  }

  override async lstat(path: string, opts?: { cwd?: string }, signal?: AbortSignal): Promise<FsPathInfo | undefined> {
    return await this.call('fs.lstat', { path, cwd: opts?.cwd }, pathInfoSchema.nullable(), signal) as FsPathInfo | null ?? undefined
  }

  override readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    return this.call('fs.readText', { target }, z.string(), signal)
  }

  override async streamText(target: FsTarget, signal?: AbortSignal): Promise<AsyncIterable<string>> {
    const id = await this.call('fs.stream', { target }, textStreamIdSchema, signal)
    const call = this.call.bind(this)
    return (async function* () {
      let ended = false
      try {
        while (!ended) {
          signal?.throwIfAborted()
          const next = await call('fs.next', { id }, z.object({ done: z.boolean(), value: z.string() }).strict(), signal)
          ended = next.done
          if (next.value.length > 0) yield next.value
        }
      } finally {
        if (!ended) await call('fs.streamClose', { id }, z.null()).catch(() => {})
      }
    })()
  }

  override async readBytes(target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> {
    return Buffer.from(await this.call('fs.readBytes', { target, maxBytes }, z.base64(), signal), 'base64')
  }

  override async readByteRange(target: FsTarget, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array> {
    return Buffer.from(await this.call('fs.readRange', { target, ...range }, z.base64(), signal), 'base64')
  }

  override async listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    return await this.call('fs.list', { target }, entriesSchema, signal) as FsDirEntry[]
  }

  /**
   * List a remote POSIX directory path in one single `fs.list` RPC round trip, returning
   * child names, kinds, resolved targets, byte sizes, and version/mtime tokens together.
   * @param directoryPath - absolute POSIX path on the remote host.
   * @param signal - optional cancellation signal.
   * @returns direct child entries sorted by name.
   */
  async listDirectoryPath(directoryPath: string, signal?: AbortSignal): Promise<FsDirEntry[]> {
    const normalized = posix.normalize(directoryPath)
    const target: FsTarget = { targetKey: FsTargetKey(normalized), displayPath: normalized }
    return await this.listDir(target, signal)
  }

  /**
   * Shared per-target polling watcher with exponential backoff while visible.
   * At most one poll loop runs per `target.targetKey`; directory polls issue a single `fs.list`
   * round trip rather than separate `stat` + `listDir` calls, and polling stops immediately once
   * the last follower detaches or aborts. Setting `watchPollMs: 0` disables polling.
   * @param target - resolved remote file or directory target.
   * @param onChange - callback invoked on change or fatal poll error.
   * @param signal - optional cancellation signal stopping this watcher registration.
   * @returns async disposer that unregisters this follower and stops the shared poller when empty.
   */
  override async watch(
    target: FsTarget,
    onChange: (error?: Error) => void,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>> {
    signal?.throwIfAborted()
    if (this.watchPollMs <= 0) {
      throw new FsError('Filesystem watching is not supported by this provider.', 'FS_IO_ERROR')
    }
    if (this.disposed) {
      throw new FsError('Filesystem provider is disposed.', 'FS_IO_ERROR')
    }
    const key = String(target.targetKey)
    let poller = this.pollers.get(key)
    if (poller === undefined) {
      const initial = await this.sampleWatchTarget(target, 'unknown', signal)
      signal?.throwIfAborted()
      poller = this.pollers.get(key)
      if (poller === undefined) {
        poller = {
          target,
          listeners: new Set(),
          timer: undefined,
          delayMs: this.watchPollMs,
          inFlight: false,
          stopped: false,
          kind: initial.kind,
          lastFingerprint: initial.fingerprint,
        }
        this.pollers.set(key, poller)
      }
    }
    const activePoller = poller
    activePoller.listeners.add(onChange)
    if (activePoller.timer === undefined && !activePoller.inFlight) {
      this.scheduleNextPoll(key, activePoller)
    }
    let detached = false
    const stop = (): Promise<void> => {
      if (detached) return Promise.resolve()
      detached = true
      signal?.removeEventListener('abort', onAbort)
      activePoller.listeners.delete(onChange)
      if (activePoller.listeners.size === 0) {
        activePoller.stopped = true
        if (activePoller.timer !== undefined) {
          clearTimeout(activePoller.timer)
          activePoller.timer = undefined
        }
        if (this.pollers.get(key) === activePoller) {
          this.pollers.delete(key)
        }
      }
      return Promise.resolve()
    }
    const onAbort = (): void => {
      void stop()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    return stop
  }

  private async sampleWatchTarget(
    target: FsTarget,
    knownKind: SharedTargetPoller['kind'],
    signal?: AbortSignal,
  ): Promise<{ readonly kind: SharedTargetPoller['kind']; readonly fingerprint: string }> {
    if (knownKind === 'directory') {
      try {
        const entries = await this.listDir(target, signal)
        return {
          kind: 'directory',
          fingerprint: `dir:${entries.map(entry => `${entry.name}:${entry.type}:${entry.version ?? ''}:${entry.size ?? ''}`).join('\0')}`,
        }
      } catch (error: unknown) {
        if (error instanceof FsError && (error.code === 'FS_NOT_FOUND' || error.code === 'FS_NOT_DIRECTORY')) {
          if (error.code === 'FS_NOT_FOUND') return { kind: 'absent', fingerprint: 'absent' }
          return this.sampleWatchTarget(target, 'file', signal)
        }
        throw error
      }
    }
    if (knownKind === 'file') {
      const info = await this.stat(target, signal)
      if (info === undefined) return { kind: 'absent', fingerprint: 'absent' }
      if (info.type === 'directory') return this.sampleWatchTarget(target, 'directory', signal)
      return { kind: 'file', fingerprint: `file:${info.version}:${info.size ?? ''}` }
    }
    const info = await this.stat(target, signal)
    if (info === undefined) return { kind: 'absent', fingerprint: 'absent' }
    if (info.type === 'directory') {
      return this.sampleWatchTarget(target, 'directory', signal)
    }
    return { kind: 'file', fingerprint: `file:${info.version}:${info.size ?? ''}` }
  }

  private scheduleNextPoll(key: string, poller: SharedTargetPoller): void {
    if (this.disposed || poller.stopped || poller.listeners.size === 0) return
    poller.timer = setTimeout(() => {
      poller.timer = undefined
      if (this.disposed || poller.stopped || poller.listeners.size === 0 || poller.inFlight) return
      poller.inFlight = true
      void this.sampleWatchTarget(poller.target, poller.kind).then(
        (next) => {
          poller.inFlight = false
          if (this.disposed || poller.stopped || poller.listeners.size === 0) return
          poller.kind = next.kind
          if (next.fingerprint !== poller.lastFingerprint) {
            poller.lastFingerprint = next.fingerprint
            poller.delayMs = this.watchPollMs
            for (const listener of [...poller.listeners]) {
              try {
                listener()
              } catch (listenerError: unknown) {
                this.ctx.logger.warn('fs-remote-helper: watch listener threw', listenerError)
              }
            }
          } else {
            poller.delayMs = Math.min(this.watchMaxPollMs, poller.delayMs * 2)
          }
          this.scheduleNextPoll(key, poller)
        },
        (error: unknown) => {
          poller.inFlight = false
          if (this.disposed || poller.stopped || poller.listeners.size === 0) return
          const normalized = error instanceof Error ? error : new Error(String(error))
          for (const listener of [...poller.listeners]) {
            try {
              listener(normalized)
            } catch (listenerError: unknown) {
              this.ctx.logger.warn('fs-remote-helper: watch error listener threw', listenerError)
            }
          }
          poller.delayMs = Math.min(this.watchMaxPollMs, poller.delayMs * 2)
          this.scheduleNextPoll(key, poller)
        },
      )
    }, poller.delayMs)
    poller.timer.unref()
  }

  override async writeText(
    target: FsTarget, content: string, expected?: FsWriteIntent, signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsWriteOutcome> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    return await this.call('fs.write', { target, content, expected, policy: remotePolicy(policy) }, writeResultSchema, signal) as FsWriteOutcome
  }

  override async editText(
    target: FsTarget, edit: FsEditRequest, expected?: { version: FsVersion },
    signal?: AbortSignal, sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsEditOutcome> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    return await this.call('fs.edit', { target, edit, expected, policy: remotePolicy(policy) }, editResultSchema, signal) as FsEditOutcome
  }

  /**
   * Write raw binary bytes to a remote file under the active sandbox policy.
   * @param target - resolved remote file target.
   * @param data - raw bytes to persist.
   * @param signal - optional cancellation signal.
   * @param sandboxPolicy - optional per-call sandbox execution policy.
   * @returns creation/update outcome with the remote version and byte count.
   */
  async writeBytes(
    target: FsTarget,
    data: Uint8Array,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<{ readonly operation: 'create' | 'update'; readonly version: FsVersion; readonly bytes: number }> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const encoded = Buffer.from(data).toString('base64')
    const result = await this.call('fs.writeBytes', { target, data: encoded, policy: remotePolicy(policy) }, writeBytesResultSchema, signal)
    return { operation: result.operation, version: result.version as FsVersion, bytes: result.bytes }
  }

  /**
   * Create a directory on the remote host under the active sandbox policy.
   * @param target - resolved remote directory target.
   * @param opts - optional recursion flag, cancellation signal, and sandbox policy.
   * @returns canonical resolved target of the created directory.
   */
  async createDirectory(
    target: FsTarget,
    opts?: { recursive?: boolean; signal?: AbortSignal; sandboxPolicy?: SandboxExecutionPolicy },
  ): Promise<FsTarget> {
    const policy = opts?.sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const result = await this.call(
      'fs.mkdir',
      { target, ...(opts?.recursive === undefined ? {} : { recursive: opts.recursive }), policy: remotePolicy(policy) },
      mkdirResultSchema,
      opts?.signal,
    )
    return result.target as FsTarget
  }

  /**
   * Rename or move a remote file or directory under the active sandbox policy.
   * @param from - resolved source target.
   * @param to - resolved destination target.
   * @param signal - optional cancellation signal.
   * @param sandboxPolicy - optional per-call sandbox execution policy.
   * @returns canonical resolved target at the destination path.
   */
  async renameEntry(
    from: FsTarget,
    to: FsTarget,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsTarget> {
    const policy = sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const result = await this.call('fs.rename', { from, to, policy: remotePolicy(policy) }, renameResultSchema, signal)
    return result.target as FsTarget
  }

  /**
   * Delete a remote file or directory under the active sandbox policy.
   * @param target - resolved target to delete.
   * @param opts - optional recursion flag, cancellation signal, and sandbox policy.
   * @returns whether the target was removed.
   */
  async deleteEntry(
    target: FsTarget,
    opts?: { recursive?: boolean; signal?: AbortSignal; sandboxPolicy?: SandboxExecutionPolicy },
  ): Promise<boolean> {
    const policy = opts?.sandboxPolicy ?? this.ctx.sandboxPolicy.resolve()
    const result = await this.call(
      'fs.delete',
      { target, ...(opts?.recursive === undefined ? {} : { recursive: opts.recursive }), policy: remotePolicy(policy) },
      deleteResultSchema,
      opts?.signal,
    )
    return result.deleted
  }

  private connection(): RemoteHelperConnection {
    return this.binding.connection(this.ctx)
  }

  private async call<T>(method: string, params: unknown, resultSchema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
    try { return await this.connection().request(method, params, resultSchema, signal) } catch (error) {
      if (error instanceof RemoteOperationError && error.code !== undefined && Object.hasOwn(errorCodes, error.code)) {
        throw new FsError(error.message, error.code as FsErrorCode, { cause: error })
      }
      throw new FsError(error instanceof Error ? error.message : String(error), signal?.aborted ? 'FS_ABORTED' : 'FS_IO_ERROR', { cause: error })
    }
  }
}

export default RemoteHelperFileSystem
