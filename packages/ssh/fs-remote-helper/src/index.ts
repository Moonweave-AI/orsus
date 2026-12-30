/** Filesystem provider preserving remote identities and helper-owned atomic mutations. */
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, Service } from '@moonweaveai/cordis'
import schema from '@moonweaveai/schemastery'
import { FileSystem, FsError } from '@moonweaveai/orsus-fs'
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
  static Config: schema<Config> = remoteHelperProviderConfigSchema

  private readonly binding: RemoteHelperProviderBinding

  constructor(ctx: Context, config?: Config) {
    super(ctx)
    this.binding = new RemoteHelperProviderBinding(config)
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
   * Lightweight polling watcher fallback for remote-helper filesystems where native `fs.watch`
   * is not exposed over RPC. Polls `stat` (and child names for directories) on a short interval
   * and invokes `onChange()` whenever the observed fingerprint changes.
   * @param target - resolved remote file or directory target.
   * @param onChange - callback invoked on change or fatal poll error.
   * @param signal - optional cancellation signal stopping the watcher.
   * @returns async disposer that stops polling.
   */
  override async watch(
    target: FsTarget,
    onChange: (error?: Error) => void,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>> {
    signal?.throwIfAborted()
    const snapshot = async (): Promise<string> => {
      const info = await this.stat(target, signal)
      if (info === undefined) return 'absent'
      if (info.type === 'directory') {
        const entries = await this.listDir(target, signal)
        return `dir:${info.version}:${entries.map(entry => `${entry.name}:${entry.type}:${entry.size ?? ''}`).join('\0')}`
      }
      return `file:${info.version}:${info.size}`
    }
    let last = await snapshot()
    let stopped = false
    let inFlight = false
    const timer = setInterval(() => {
      if (stopped || inFlight || signal?.aborted === true) return
      inFlight = true
      void snapshot().then(
        (current) => {
          inFlight = false
          if (stopped) return
          if (current !== last) {
            last = current
            onChange()
          }
        },
        (error: unknown) => {
          inFlight = false
          if (stopped || signal?.aborted === true) return
          onChange(error instanceof Error ? error : new Error(String(error)))
        },
      )
    }, 1500)
    timer.unref?.()
    const stop = async (): Promise<void> => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      void stop()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    return stop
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
