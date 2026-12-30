/**
 * Workspace file service: environment-scoped file reads, directory listings,
 * live metadata watches, and sandbox-enforced CRUD mutations exposed as
 * `workspaceFiles`.
 *
 * When a Session's live Agent is bound to an isolated SSH or container
 * environment, operations resolve that Agent's active `fs` and `sandboxPolicy`
 * via `agentPresets.serviceFor(agent, 'fs')`, falling back cleanly to Host
 * `ctx.fs` when unbound. File previews follow the active filesystem's read
 * authority; directory listings, watches, downloads, and all mutations stay
 * strictly confined to the Session's workspace root and active sandbox policy.
 */

import { link, lstat, mkdir, rename, rm, unlink, writeFile as fsWriteFile } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type { FileSystem, FsDirEntry, FsInfo, FsPathInfo, FsTarget, FsVersion, FsWriteIntent } from '@moonweaveai/orsus-fs'
import type { SandboxExecutionPolicy } from '@moonweaveai/orsus-sandbox'
import type {} from '@moonweaveai/orsus-sandbox-policy'
import type {} from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session-persistence'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { WorkspaceLocation } from '@moonweaveai/orsus-workspace'
import { Remote, RemoteError, TypertRemoteService, type TypertLookup } from '@moonweaveai/orsus-typert-protocol'
import { WorkspaceChangeFeed } from './changes.ts'
import type {
  WorkspaceByteRange,
  WorkspaceByteReadOptions,
  WorkspaceCreateDirectoryOptions,
  WorkspaceCreateDirectoryResult,
  WorkspaceDeleteEntryOptions,
  WorkspaceDeleteEntryResult,
  WorkspaceDirectoryEntry,
  WorkspaceDirectoryListing,
  WorkspaceDownloadBytesOptions,
  WorkspaceFileBytes,
  WorkspaceFileRange,
  WorkspaceFileStat,
  WorkspaceFileText,
  WorkspaceFileWatchFrame,
  WorkspaceListDirectoryOptions,
  WorkspaceRenameEntryOptions,
  WorkspaceRenameEntryResult,
  WorkspaceUploadBytesPayload,
  WorkspaceUploadBytesResult,
  WorkspaceWriteFileOptions,
  WorkspaceWriteFileResult,
} from './types.ts'

export type * from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Host owner of the `workspaceFiles` Remote namespace. */
    workspaceFiles: WorkspaceFiles
  }
}

type DirectoryListingResolver = NonNullable<Context['workspaceLocationResolver']> & {
  listDirectory: NonNullable<NonNullable<Context['workspaceLocationResolver']>['listDirectory']>
}

function hasDirectoryListingResolver(
  resolver: Context['workspaceLocationResolver'],
): resolver is DirectoryListingResolver {
  return typeof resolver?.listDirectory === 'function'
}

/** Header-derived file resolution context for one Session identity. */
export interface WorkspaceFileScope {
  /** Session identity received on the wire. */
  readonly sessionId: SessionId
  /** Session workspace root, or the deployment fallback when its header has no cwd. */
  readonly workspaceRoot: string
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface TypertLookupMap {
    /** Resolve a Session id to its workspace root without loading its event body or activating an Agent. */
    workspaceFileScope: TypertLookup<WorkspaceFileScope, SessionId>
  }
}

/** Deployment caps on one page, listing, or complete-file transfer. */
export interface Config {
  /**
   * Inclusive byte cap on one page's text and on one byte window.
   *
   * A page above this fails; it is not shortened, because a silently cut page
   * reads as the whole page. A byte window asking for more is refused the same
   * way. The file itself has no size cap: a caller pages through it.
   */
  readonly maxBytes: number
  /** Inclusive byte cap on a complete-file read or upload; larger files are refused, never truncated. */
  readonly maxFileBytes: number
  /** Default and largest page size in lines; a request asking for more is refused. */
  readonly maxLines: number
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
}

/** One page cut from a decoded text stream. */
interface Page {
  readonly text: string
  /** Lines in `text`; `0` for a page past the last line. */
  readonly lines: number
  readonly eof: boolean
}

/** Active execution services resolved for one Session scope. */
interface ExecutionWorld {
  readonly fs: FileSystem
  readonly sandboxPolicy: Context['sandboxPolicy']
  readonly workspaceRoot: string
  readonly sessionId: SessionId
  readonly location: WorkspaceLocation
  readonly isRemoteFs: boolean
  readonly release?: (() => Promise<void>) | undefined
}

/** Optional extended remote-filesystem mutation hooks implemented by remote-helper providers. */
interface ExtendedFsMutations {
  writeBytes?(
    target: FsTarget,
    data: Uint8Array,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<{ readonly operation: 'create' | 'update'; readonly version: string; readonly bytes: number }>
  createDirectory?(
    target: FsTarget,
    opts?: { recursive?: boolean; signal?: AbortSignal; sandboxPolicy?: SandboxExecutionPolicy },
  ): Promise<FsTarget>
  renameEntry?(
    from: FsTarget,
    to: FsTarget,
    signal?: AbortSignal,
    sandboxPolicy?: SandboxExecutionPolicy,
  ): Promise<FsTarget>
  deleteEntry?(
    target: FsTarget,
    opts?: { recursive?: boolean; signal?: AbortSignal; sandboxPolicy?: SandboxExecutionPolicy },
  ): Promise<boolean>
}

/** Link refusals that mean the filesystem cannot hard-link this file, so a plain rename has to move it. */
const LINK_UNSUPPORTED: ReadonlySet<string> = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK'])

function destinationExists(path: string, cause?: unknown): RemoteError<'workspace-file/already-exists'> {
  return new RemoteError('workspace-file/already-exists', `"${path}" already exists`, { path }, { cause })
}

/** A name as a case-insensitive disk compares it. */
function foldedName(path: string): string {
  return basename(path).normalize('NFC').toLowerCase()
}

/**
 * Move a Host entry without replacing another one. A file is linked to its new name and then unlinked, which the
 * filesystem refuses atomically for a taken name. A directory, or a file on a filesystem without hard links, is
 * renamed after the check, so an empty directory or a file created at the destination in between is replaced.
 * @returns the path the entry has now.
 */
async function moveWithoutReplacing(from: string, to: string, requestedName: string, requestedPath: string): Promise<string> {
  const moving = await lstat(from, { bigint: true })
  const occupant = await lstat(to, { bigint: true }).catch((error: unknown) => {
    if (errorCodeOf(error) === 'ENOENT') return undefined
    throw error
  })
  if (occupant !== undefined) {
    // The source found under a name that differs only in letter case is a change of case, not another entry.
    const target = join(dirname(to), requestedName)
    if (occupant.dev !== moving.dev || occupant.ino !== moving.ino || dirname(from) !== dirname(to)
      || foldedName(from) !== foldedName(target)) throw destinationExists(requestedPath)
    await rename(from, target)
    return target
  }
  if (moving.isFile()) {
    const linked = await link(from, to).then(() => true, (error: unknown) => {
      if (LINK_UNSUPPORTED.has(errorCodeOf(error) ?? '')) return false
      throw error
    })
    if (linked) {
      await unlink(from).catch(async (error: unknown) => {
        await unlink(to)
        throw error
      })
      return to
    }
  }
  await rename(from, to)
  return to
}

/** The byte text never carries: its presence marks a page as binary. */
const NUL = String.fromCharCode(0)
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** Refuse anything the wire schema admits as a number but a window cannot use: only safe integers index a file. */
function integerAtLeast(value: number, min: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new RemoteError('gateway/bad-request', `${name} must be a safe integer of at least ${min}`, {})
  }
  return value
}

/**
 * Cut lines `offset` through `offset + limit - 1` from decoded chunks, stopping
 * at the first character past the page so the rest of the file is never read.
 */
async function cutPage(
  chunks: AsyncIterable<string>,
  offset: number,
  limit: number,
  maxBytes: number,
  path: string,
): Promise<Page> {
  const last = offset + limit - 1
  const lines: string[] = []
  let current = ''
  let bytes = 0
  let lineNumber = 1
  const admit = (size: number): void => {
    bytes += size
    if (bytes > maxBytes) {
      throw new RemoteError(
        'workspace-file/too-large',
        `lines ${offset}-${last} of "${path}" exceed the ${maxBytes} byte cap`,
        { path, limit: maxBytes },
      )
    }
  }
  const complete = (): void => {
    if (lines.length > 0) admit(1)
    lines.push(current)
    current = ''
  }
  for await (const chunk of chunks) {
    let position = 0
    while (position < chunk.length) {
      if (lineNumber > last) return { text: lines.join('\n'), lines: lines.length, eof: false }
      const newline = chunk.indexOf('\n', position)
      const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline)
      if (lineNumber >= offset) {
        admit(Buffer.byteLength(segment, 'utf8'))
        current += segment
      }
      if (newline === -1) break
      if (lineNumber >= offset) complete()
      lineNumber += 1
      position = newline + 1
    }
  }
  if (current.length > 0) complete()
  return { text: lines.join('\n'), lines: lines.length, eof: true }
}

/**
 * Workspace path of `target` relative to `root`, derived from the two canonical
 * `file:` URIs so the answer is `/`-joined on every platform. Empty for the root.
 */
function workspacePathOf(rootUrl: string, targetUrl: string): string {
  const root = new URL(rootUrl).pathname.replace(/\/+$/, '')
  const target = new URL(targetUrl).pathname
  if (target === root) return ''
  return target.slice(root.length + 1).split('/').map(decodeURIComponent).join('/')
}

/** Strip the resolved child target: the wire carries names and metadata only. */
function directoryEntry(child: FsDirEntry): WorkspaceDirectoryEntry {
  return {
    name: child.name,
    type: child.type,
    ...child.size === undefined ? {} : { size: child.size },
  }
}

function errorCodeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function mapFsMutationError(error: unknown, path: string, limit?: number): never {
  const code = errorCodeOf(error)
  if (code === 'FS_SANDBOX_DENIED') {
    throw new RemoteError('workspace-file/sandbox-denied', `Mutation denied by sandbox policy for "${path}"`, { path }, { cause: error })
  }
  if (code === 'FS_STALE_VERSION') {
    throw new RemoteError('workspace-file/stale-version', `"${path}" changed since it was last read`, { path }, { cause: error })
  }
  if (code === 'FS_NOT_OBSERVED') {
    throw new RemoteError('workspace-file/already-exists', `"${path}" already exists`, { path }, { cause: error })
  }
  if (code === 'FS_NOT_FOUND' || code === 'ENOENT') {
    throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path }, { cause: error })
  }
  if (code === 'FS_NOT_REGULAR_FILE' || code === 'EISDIR') {
    throw new RemoteError('workspace-file/not-regular-file', `"${path}" is not a regular file`, { path, kind: 'directory' }, { cause: error })
  }
  if (code === 'FS_TOO_LARGE' && limit !== undefined) {
    throw new RemoteError('workspace-file/too-large', `"${path}" exceeds the ${limit} byte cap`, { path, limit }, { cause: error })
  }
  throw error
}

function decodeUploadBytes(payload: WorkspaceUploadBytesPayload): Uint8Array {
  const normalized = payload.base64.replace(/\s+/gu, '')
  if (!BASE64_PATTERN.test(normalized)) {
    throw new RemoteError('gateway/bad-request', 'uploadBytes base64 payload is malformed', {})
  }
  return Buffer.from(normalized, 'base64')
}

/** Host Remote file reads, directory observations, and sandbox-enforced CRUD over the active filesystem. */
export class WorkspaceFiles extends TypertRemoteService {
  static inject = ['fs', 'sandboxPolicy', 'sessions', 'typert']

  static Config: z<Config> = z.object({
    maxBytes: z.number().step(1).min(1).default(2 * 1024 * 1024),
    maxFileBytes: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER - 1).default(32 * 1024 * 1024),
    maxLines: z.number().step(1).min(1).default(5000),
    maxEntries: z.number().step(1).min(1).default(2000),
  })

  private readonly feed: WorkspaceChangeFeed

  /**
   * @param ctx - Host context carrying the filesystem and the sandbox policy.
   * @param config - deployment caps on one page, listing, or complete-file transfer.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'workspaceFiles')
    this.feed = new WorkspaceChangeFeed(ctx)
    ctx.inject(['sessions', 'typert'], (scope) => {
      scope.typert.lookups.register('workspaceFileScope', {
        parameter: 'workspaceFileScope',
        wire: 'workspaceFileScopeId',
        resource: 'session',
        hostTypeSymbol: '@moonweaveai/orsus-api-workspace-files#WorkspaceFileScope',
        wireTypeSymbol: '@moonweaveai/orsus-session/types#SessionId',
        resolve: async (sessionId) => {
          const liveSession = scope.sessions.get(sessionId)
          const live = liveSession?.header
          const stored = live === undefined
            ? await scope.get('sessionPersistence')?.stat(sessionId)
            : undefined
          const header = live ?? stored?.header
          if (header === undefined) return undefined
          let projectedRoot: string | undefined
          if (liveSession !== undefined) {
            const workingDirectory = (scope as Context & { get(key: string): unknown }).get('workingDirectory') as
              | { get?(session: typeof liveSession): string }
              | undefined
            if (typeof workingDirectory?.get === 'function') {
              projectedRoot = workingDirectory.get(liveSession)
            } else {
              const rawProjected = (scope as Context & { get(key: string): unknown }).get('sessionProjections') as
                | { stateOf?(session: typeof liveSession, key: string): unknown }
                | undefined
              const state = rawProjected?.stateOf?.(liveSession, 'workingDirectory')
              if (typeof state === 'string' && state.length > 0) {
                projectedRoot = state
              } else if (typeof state === 'object' && state !== null && 'cwd' in state && typeof state.cwd === 'string' && state.cwd.length > 0) {
                projectedRoot = state.cwd
              }
            }
          }
          return {
            sessionId,
            workspaceRoot: projectedRoot ?? header.cwd ?? scope.sandboxPolicy.workspaceRoot,
          }
        },
      })
    })
  }

  /**
   * Read one page of lines from a UTF-8 file readable by the Session's active filesystem backend.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
   * @param range - the line window and optional session override; omitted fields take the page defaults.
   * @param signal - caller cancellation.
   * @returns the page, the file's version at the stat before it, and whether it reaches the last line.
   */
  @Remote
  async read(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    range: WorkspaceFileRange,
    signal: AbortSignal,
  ): Promise<WorkspaceFileText> {
    const world = await this.resolveExecution(workspaceFileScope, range.sessionId, signal)
    try {
      const { offset, limit } = this.resolvePage(range)
      const { target, info } = await this.locateFile(world, path, signal)
      const page = await this.cutPage(world.fs, target, offset, limit, signal, path)
      if (page.text.includes(NUL)) {
        throw new RemoteError('workspace-file/not-text', `"${path}" contains NUL bytes`, { path })
      }
      return { ...this.statOf(world.fs, target, info), offset, text: page.text, lines: page.lines, eof: page.eof }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Read a complete regular file or one byte range without text decoding.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - target path, absolute or workspace-relative; relative to the base file's directory when provided.
   * @param options - optional base file, range, and session override; without a range the complete-file cap applies.
   * @param signal - caller cancellation.
   * @returns native bytes with the file's version and size at the preceding stat, byte offset, and EOF marker.
   */
  @Remote
  async readBytes(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    options: WorkspaceByteReadOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceFileBytes> {
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    try {
      const window = options.range === undefined ? undefined : this.resolveWindow(options.range, path)
      const resolved = options.baseFile === undefined ? path : await this.relativePath(world, options.baseFile, path, signal)
      const { target, info } = await this.locateFile(world, resolved, signal)
      return await this.readTargetBytes(world.fs, target, info, path, window, signal)
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Report one regular file's identity, version, and size without its content.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - absolute path or path relative to the workspace root; files outside it are allowed.
   * @param signal - caller cancellation.
   * @returns the file's absolute path, current version, and byte size.
   */
  @Remote
  async stat(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): Promise<WorkspaceFileStat> {
    const world = await this.resolveExecution(workspaceFileScope, undefined, signal)
    try {
      const { target, info } = await this.locateFile(world, path, signal)
      return this.statOf(world.fs, target, info)
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * List the direct children of one directory inside the Session's workspace.
   * Remote locations answer from `ctx.workspaceLocationResolver.listDirectory` when mounted,
   * returning kept memory listings immediately and passing through `stale`, `fetchedAt`, and `offline`.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - workspace path, absolute or relative to the workspace root.
   * @param options - optional `{ fresh?: boolean }` flag bypassing kept listings when `fresh === true`.
   * @param signal - caller cancellation.
   * @returns the directory's children in the backend's stable name order, bounded by the entry cap.
   */
  @Remote
  async list(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    options: WorkspaceListDirectoryOptions | undefined,
    signal: AbortSignal,
  ): Promise<WorkspaceDirectoryListing> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'path is required', {})
    const remoteLocation = this.remoteLocationOf(workspaceFileScope.sessionId, workspaceFileScope.workspaceRoot)
    const resolver = this.ctx.get('workspaceLocationResolver')
    if (remoteLocation !== undefined && hasDirectoryListingResolver(resolver)) {
      return await this.listRemoteCached(remoteLocation, resolver, workspaceFileScope.workspaceRoot, path, options, signal)
    }
    const world = await this.resolveExecution(workspaceFileScope, undefined, signal)
    try {
      const { root, workspaceRoot, entry } = await this.inspect(world, path, signal)
      // A final link — a Windows junction or a symlink — is listed through the
      // directory it resolves to, matching the child type `listDir` reports for
      // that entry; `read` keeps its own no-follow gate on the final component.
      if (entry.type !== 'directory' && entry.type !== 'symlink') {
        throw new RemoteError(
          'workspace-file/not-directory',
          `"${path}" is a ${entry.type}`,
          { path, kind: entry.type },
        )
      }
      const target = await this.confine(world.fs, root, workspaceRoot, path, signal)
      if (entry.type === 'symlink') {
        const info = await world.fs.stat(target, signal)
        if (info?.type !== 'directory') {
          throw new RemoteError('workspace-file/not-directory', `"${path}" does not resolve to a directory`, { path, kind: 'symlink' })
        }
      }
      const children = await world.fs.listDir(target, signal)
      return {
        path: workspacePathOf(world.fs.fileUrl(root), world.fs.fileUrl(target)),
        entries: children.slice(0, this.config.maxEntries).map(directoryEntry),
        truncated: children.length > this.config.maxEntries,
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  private async listRemoteCached(
    location: WorkspaceLocation,
    resolver: DirectoryListingResolver,
    rawWorkspaceRoot: string,
    path: string,
    options: WorkspaceListDirectoryOptions | undefined,
    signal: AbortSignal,
  ): Promise<WorkspaceDirectoryListing> {
    signal.throwIfAborted()
    const workspaceRoot = posix.normalize(rawWorkspaceRoot || '/')
    const targetPath = posix.isAbsolute(path) ? posix.normalize(path) : posix.resolve(workspaceRoot, path)
    const relativeCandidate = posix.relative(workspaceRoot, targetPath)
    if (relativeCandidate !== '' && (relativeCandidate.startsWith('../') || relativeCandidate === '..' || posix.isAbsolute(relativeCandidate))) {
      throw new RemoteError('workspace-file/outside-workspace', `"${path}" is outside the workspace`, { path })
    }
    try {
      const listed = await resolver.listDirectory(location, targetPath, {
        fresh: options?.fresh,
        signal,
      })
      const listedNormalized = posix.normalize(listed.path)
      const relativeListed = posix.relative(workspaceRoot, listedNormalized)
      if (relativeListed !== '' && (relativeListed.startsWith('../') || relativeListed === '..' || posix.isAbsolute(relativeListed))) {
        throw new RemoteError('workspace-file/outside-workspace', `"${path}" is outside the workspace`, { path })
      }
      const truncated = listed.truncated === true || listed.entries.length > this.config.maxEntries
      const entries: WorkspaceDirectoryEntry[] = listed.entries
        .slice(0, this.config.maxEntries)
        .map(child => ({
          name: child.name,
          type: child.type,
          ...(child.size === undefined ? {} : { size: child.size }),
        }))
      return {
        path: relativeListed === '.' ? '' : relativeListed,
        entries,
        truncated,
        stale: listed.stale,
        fetchedAt: listed.fetchedAt,
        ...(listed.offline === true ? { offline: true } : {}),
      }
    } catch (error: unknown) {
      if (error instanceof RemoteError) throw error
      const code = errorCodeOf(error)
      if (code === 'FS_NOT_FOUND' || code === 'ENOENT') {
        throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path }, { cause: error })
      }
      if (code === 'FS_NOT_DIRECTORY' || code === 'ENOTDIR') {
        throw new RemoteError('workspace-file/not-directory', `"${path}" is a file`, { path, kind: 'file' }, { cause: error })
      }
      throw error
    }
  }

  /**
   * Watch one file or a directory's direct entries in the Session's active filesystem.
   * Files use the backend's read authority; directories remain workspace-scoped.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - target path; the Host determines its type and confines directories to the workspace.
   * @param signal - generation cancellation.
   * @returns `ready` once the target watch is active, then current metadata for queued and live invalidations.
   * @throws RemoteError when watching is unavailable or a directory is outside the workspace.
   */
  @Remote({ mode: 'stream' })
  async *changes(workspaceFileScope: WorkspaceFileScope, path: string, signal: AbortSignal): AsyncIterable<WorkspaceFileWatchFrame> {
    const world = await this.resolveExecution(workspaceFileScope, undefined, signal)
    try {
      yield* this.feed.follow(world.workspaceRoot, path, signal, world.fs)
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Create or replace a UTF-8 text file inside the Session's workspace under the active sandbox policy.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - target file path inside the workspace.
   * @param content - complete UTF-8 file text.
   * @param options - optional version guard, create-only flag, and session override.
   * @param signal - caller cancellation.
   * @returns file identity, freshness version, byte size, and create/update operation tag.
   */
  @Remote
  async writeFile(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    content: string,
    options: WorkspaceWriteFileOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceWriteFileResult> {
    signal.throwIfAborted()
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    const byteLength = Buffer.byteLength(content, 'utf8')
    if (byteLength > this.config.maxFileBytes) {
      await world.release?.().catch(() => undefined)
      throw new RemoteError(
        'workspace-file/too-large',
        `"${path}" exceeds the ${this.config.maxFileBytes} byte write cap`,
        { path, limit: this.config.maxFileBytes },
      )
    }
    try {
      const { target, policy } = await this.prepareMutationTarget(world, path, signal, false)
      const expected: FsWriteIntent | undefined = options.createIfAbsent === true
        ? { kind: 'createIfAbsent' }
        : options.expectedVersion !== undefined
          ? { kind: 'replaceIfVersion', version: options.expectedVersion as FsVersion }
          : undefined
      try {
        const written = await world.fs.writeText(target, content, expected, signal, policy)
        const info = await world.fs.stat(target, signal)
        const absolutePath = world.fs.processPath(target)
        this.invalidateCachedDirectories(world.location, [absolutePath])
        return {
          absolutePath,
          version: written.version,
          ...(info?.size === undefined ? { bytes: byteLength } : { bytes: info.size }),
          operation: written.operation,
        }
      } catch (error) {
        return mapFsMutationError(error, path, this.config.maxFileBytes)
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Create a directory inside the Session's workspace under the active sandbox policy.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - directory path inside the workspace.
   * @param options - optional recursion flag (default `true`) and session override.
   * @param signal - caller cancellation.
   * @returns canonical absolute path and workspace-relative path of the created directory.
   */
  @Remote
  async createDirectory(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    options: WorkspaceCreateDirectoryOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceCreateDirectoryResult> {
    signal.throwIfAborted()
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    try {
      const { root, target, policy } = await this.prepareMutationTarget(world, path, signal, false)
      const recursive = options.recursive ?? true
      const extended = world.fs as FileSystem & ExtendedFsMutations
      try {
        let created: FsTarget
        if (typeof extended.createDirectory === 'function') {
          created = await extended.createDirectory(target, { recursive, signal, sandboxPolicy: policy })
        } else if (this.isHostLocalFs(world)) {
          await mkdir(world.fs.processPath(target), { recursive })
          created = await world.fs.resolve(world.fs.processPath(target), { signal })
        } else {
          throw new RemoteError('workspace-file/unsupported', 'Active filesystem does not support createDirectory', {
            path, operation: 'createDirectory',
          })
        }
        const absolutePath = world.fs.processPath(created)
        this.invalidateCachedDirectories(world.location, [absolutePath])
        return {
          absolutePath,
          path: workspacePathOf(world.fs.fileUrl(root), world.fs.fileUrl(created)),
        }
      } catch (error) {
        if (error instanceof RemoteError) throw error
        return mapFsMutationError(error, path)
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Rename or move an entry within the Session's workspace under the active sandbox policy.
   * Both source and destination paths must remain strictly inside the workspace root. An existing destination other
   * than the source under another letter case is refused with `workspace-file/already-exists`.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param fromPath - existing source path inside the workspace.
   * @param toPath - destination path inside the workspace.
   * @param options - optional session override.
   * @param signal - caller cancellation.
   * @returns canonical source/destination paths and the workspace-relative destination path.
   */
  @Remote
  async renameEntry(
    workspaceFileScope: WorkspaceFileScope,
    fromPath: string,
    toPath: string,
    options: WorkspaceRenameEntryOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceRenameEntryResult> {
    signal.throwIfAborted()
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    try {
      const source = await this.prepareMutationTarget(world, fromPath, signal, true)
      const destination = await this.prepareMutationTarget(world, toPath, signal, true)
      const existing = await world.fs.lstat(fromPath, { cwd: world.workspaceRoot }, signal)
      if (existing === undefined) {
        throw new RemoteError('workspace-file/not-found', `no entry at "${fromPath}"`, { path: fromPath })
      }
      const extended = world.fs as FileSystem & ExtendedFsMutations
      try {
        let renamed: FsTarget
        if (typeof extended.renameEntry === 'function') {
          const occupied = await world.fs.lstat(toPath, { cwd: world.workspaceRoot }, signal)
          if (occupied !== undefined
            && (source.target.targetKey !== destination.target.targetKey || foldedName(fromPath) !== foldedName(toPath))) {
            throw destinationExists(toPath)
          }
          renamed = await extended.renameEntry(source.target, destination.target, signal, source.policy)
        } else if (this.isHostLocalFs(world)) {
          const destProcessPath = world.fs.processPath(destination.target)
          await mkdir(dirname(destProcessPath), { recursive: true })
          const moved = await moveWithoutReplacing(
            world.fs.processPath(source.target), destProcessPath, basename(toPath), toPath,
          )
          renamed = await world.fs.resolve(moved, { signal })
        } else {
          throw new RemoteError('workspace-file/unsupported', 'Active filesystem does not support renameEntry', {
            path: fromPath, operation: 'renameEntry',
          })
        }
        const fromAbsolutePath = world.fs.processPath(source.target)
        const toAbsolutePath = world.fs.processPath(renamed)
        this.invalidateCachedDirectories(world.location, [fromAbsolutePath, toAbsolutePath])
        return {
          fromAbsolutePath,
          toAbsolutePath,
          path: workspacePathOf(world.fs.fileUrl(source.root), world.fs.fileUrl(renamed)),
        }
      } catch (error) {
        if (error instanceof RemoteError) throw error
        const code = errorCodeOf(error)
        if (code === 'EEXIST' || code === 'ENOTEMPTY') throw destinationExists(toPath, error)
        return mapFsMutationError(error, fromPath)
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Delete a file or directory inside the Session's workspace under the active sandbox policy.
   * Refuses deleting the workspace root itself or any path resolving outside the workspace.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - target entry path inside the workspace.
   * @param options - optional recursive directory removal flag and session override.
   * @param signal - caller cancellation.
   * @returns canonical absolute path and deletion flag.
   */
  @Remote
  async deleteEntry(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    options: WorkspaceDeleteEntryOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceDeleteEntryResult> {
    signal.throwIfAborted()
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    try {
      const { target, policy } = await this.prepareMutationTarget(world, path, signal, true)
      const existing = await world.fs.lstat(path, { cwd: world.workspaceRoot }, signal)
      if (existing === undefined) {
        throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
      }
      const recursive = options.recursive ?? false
      const extended = world.fs as FileSystem & ExtendedFsMutations
      try {
        let deleted: boolean
        if (typeof extended.deleteEntry === 'function') {
          deleted = await extended.deleteEntry(target, { recursive, signal, sandboxPolicy: policy })
        } else if (this.isHostLocalFs(world)) {
          await rm(world.fs.processPath(target), { recursive, force: false })
          deleted = true
        } else {
          throw new RemoteError('workspace-file/unsupported', 'Active filesystem does not support deleteEntry', {
            path, operation: 'deleteEntry',
          })
        }
        const absolutePath = world.fs.processPath(target)
        if (deleted) this.invalidateCachedDirectories(world.location, [absolutePath])
        return { absolutePath, deleted }
      } catch (error) {
        if (error instanceof RemoteError) throw error
        return mapFsMutationError(error, path)
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Upload binary bytes (base64-encoded over the Typert wire) into a file inside the Session's workspace.
   * Enforces the configured `maxFileBytes` cap, sandbox policy, and workspace containment. An existing file is refused
   * with `workspace-file/already-exists` unless the payload says to replace it.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - destination file path inside the workspace.
   * @param payload - base64-encoded bytes, optional replace consent, and optional session override.
   * @param signal - caller cancellation.
   * @returns file stat, create/update tag, and exact written byte count.
   */
  @Remote
  async uploadBytes(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    payload: WorkspaceUploadBytesPayload,
    signal: AbortSignal,
  ): Promise<WorkspaceUploadBytesResult> {
    signal.throwIfAborted()
    const bytes = decodeUploadBytes(payload)
    if (bytes.byteLength > this.config.maxFileBytes) {
      throw new RemoteError(
        'workspace-file/too-large',
        `"${path}" exceeds the ${this.config.maxFileBytes} byte upload cap`,
        { path, limit: this.config.maxFileBytes },
      )
    }
    const world = await this.resolveExecution(workspaceFileScope, payload.sessionId, signal)
    try {
      const { target, policy } = await this.prepareMutationTarget(world, path, signal, false)
      const existing = await world.fs.stat(target, signal)
      if (existing !== undefined && existing.type !== 'file') {
        throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${existing.type}`, { path, kind: existing.type })
      }
      if (existing !== undefined && payload.replace !== true) throw destinationExists(path)
      const extended = world.fs as FileSystem & ExtendedFsMutations
      try {
        if (typeof extended.writeBytes === 'function') {
          const result = await extended.writeBytes(target, bytes, signal, policy)
          const absolutePath = world.fs.processPath(target)
          this.invalidateCachedDirectories(world.location, [absolutePath])
          return {
            absolutePath,
            version: result.version,
            bytes: result.bytes,
            operation: result.operation,
          }
        }
        if (this.isHostLocalFs(world)) {
          const targetPath = world.fs.processPath(target)
          await mkdir(dirname(targetPath), { recursive: true })
          // Exclusive creation also refuses a file that appeared after the check above.
          await fsWriteFile(targetPath, bytes, { flag: payload.replace === true ? 'w' : 'wx' })
          const after = await world.fs.stat(target, signal)
          this.invalidateCachedDirectories(world.location, [targetPath])
          return {
            absolutePath: targetPath,
            version: after?.version ?? `bytes:${bytes.byteLength}`,
            bytes: after?.size ?? bytes.byteLength,
            operation: existing === undefined ? 'create' : 'update',
          }
        }
        throw new RemoteError('workspace-file/unsupported', 'Active filesystem does not support uploadBytes', {
          path, operation: 'uploadBytes',
        })
      } catch (error) {
        if (error instanceof RemoteError) throw error
        if (errorCodeOf(error) === 'EEXIST') throw destinationExists(path, error)
        return mapFsMutationError(error, path, this.config.maxFileBytes)
      }
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Download raw bytes of a workspace-confined regular file under `maxFileBytes` (or a bounded byte range).
   * Unlike preview `readBytes`, this endpoint strictly enforces workspace containment.
   * @param workspaceFileScope - header-derived workspace root for the Session identity on the wire.
   * @param path - regular file path inside the workspace.
   * @param options - optional byte window and session override.
   * @param signal - caller cancellation.
   * @returns native file bytes with stat metadata, byte offset, and EOF marker.
   */
  @Remote
  async downloadBytes(
    workspaceFileScope: WorkspaceFileScope,
    path: string,
    options: WorkspaceDownloadBytesOptions,
    signal: AbortSignal,
  ): Promise<WorkspaceFileBytes> {
    signal.throwIfAborted()
    const world = await this.resolveExecution(workspaceFileScope, options.sessionId, signal)
    try {
      const window = options.range === undefined ? undefined : this.resolveWindow(options.range, path)
      const { root, workspaceRoot, entry } = await this.inspect(world, path, signal)
      this.requireFileKind(path, entry.type)
      const target = await this.confine(world.fs, root, workspaceRoot, path, signal)
      const info = await this.statFile(world.fs, target, path, signal)
      return await this.readTargetBytes(world.fs, target, info, path, window, signal)
    } finally {
      await world.release?.().catch(() => undefined)
    }
  }

  /**
   * Resolve the active `fs`, `sandboxPolicy`, and `workspaceRoot` for a Session.
   * Uses `agentPresets.serviceFor(agent, 'fs')` when the Session's Agent runs inside an
   * isolated SSH or container environment. When a Session is cold (no live Agent), resolves
   * its remote Workspace location via `ctx.workspaceLocationResolver` and NEVER falls back
   * to Host `ctx.fs` for a remote workspace.
   */
  private async resolveExecution(
    scope: WorkspaceFileScope,
    overrideSessionId?: SessionId,
    signal?: AbortSignal,
  ): Promise<ExecutionWorld> {
    if (overrideSessionId !== undefined && overrideSessionId !== scope.sessionId) {
      throw new RemoteError('gateway/bad-request', 'sessionId must match the authorized workspaceFileScope session', {})
    }
    const sessionId = overrideSessionId ?? scope.sessionId
    const agent = this.ctx.get('agents')?.get(sessionId)
    const presets = this.ctx.get('agentPresets') ?? agent?.ctx.get('agentPresets')
    const isolatedFs = agent === undefined ? undefined : presets?.serviceFor(agent, 'fs')
    const isolatedPolicy = agent === undefined ? undefined : presets?.serviceFor(agent, 'sandboxPolicy')
    const remoteLocation = this.remoteLocationOf(sessionId, scope.workspaceRoot)
    if (isolatedFs !== undefined) {
      return {
        fs: isolatedFs,
        sandboxPolicy: isolatedPolicy ?? this.ctx.sandboxPolicy,
        workspaceRoot: isolatedPolicy?.workspaceRoot ?? scope.workspaceRoot,
        sessionId,
        location: remoteLocation ?? { kind: 'host' },
        isRemoteFs: true,
      }
    }
    if (remoteLocation !== undefined) {
      const resolver = this.ctx.get('workspaceLocationResolver')
      if (resolver === undefined) {
        throw new RemoteError(
          'workspace-file/unsupported',
          'Cannot access remote workspace files without workspaceLocationResolver mounted',
          { path: scope.workspaceRoot, operation: 'resolveExecution' },
        )
      }
      const resolved = await resolver.resolve(remoteLocation, signal)
      return {
        fs: resolved.fs,
        sandboxPolicy: this.ctx.sandboxPolicy,
        workspaceRoot: scope.workspaceRoot || resolved.defaultRootPath,
        sessionId,
        location: remoteLocation,
        isRemoteFs: true,
        release: resolved.release,
      }
    }
    return {
      fs: this.ctx.fs,
      sandboxPolicy: this.ctx.sandboxPolicy,
      workspaceRoot: scope.workspaceRoot,
      sessionId,
      location: { kind: 'host' },
      isRemoteFs: false,
    }
  }

  private invalidateCachedDirectories(location: WorkspaceLocation, paths: readonly string[]): void {
    this.ctx.get('workspaceLocationResolver')?.invalidateDirectory?.(location, paths)
  }

  private remoteLocationOf(sessionId: SessionId, workspaceRoot: string): WorkspaceLocation | undefined {
    const liveSession = this.ctx.get('sessions')?.get(sessionId)
    if (liveSession !== undefined) {
      const workingDirectory = (this.ctx as Context & { get(key: string): unknown }).get('workingDirectory') as
        | { location?(session: typeof liveSession): WorkspaceLocation | undefined }
        | undefined
      if (typeof workingDirectory?.location === 'function') {
        const projected = workingDirectory.location(liveSession)
        if (projected !== undefined) {
          return projected.kind === 'host' ? undefined : projected
        }
      }
      const projections = (this.ctx as Context & { get(key: string): unknown }).get('sessionProjections') as
        | { stateOf?(session: typeof liveSession, key: string): unknown }
        | undefined
      const projectedState = projections?.stateOf?.(liveSession, 'workspaceLocation') as
        | { readonly location?: WorkspaceLocation }
        | null
        | undefined
      if (projectedState !== undefined && projectedState !== null && projectedState.location !== undefined) {
        return projectedState.location.kind === 'host' ? undefined : projectedState.location
      }
    }
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined) return undefined
    const workspaces = registry.list()
    const bySession = workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    if (bySession !== undefined) {
      return bySession.location.kind === 'host' ? undefined : bySession.location
    }
    const byPath = workspaces.find(workspace => workspace.location.kind !== 'host' && workspace.path === workspaceRoot)
    return byPath?.location
  }

  private isHostLocalFs(world: ExecutionWorld): boolean {
    return !world.isRemoteFs || world.fs.processPathFromHostPath(world.workspaceRoot) !== undefined
  }

  private async prepareMutationTarget(
    world: ExecutionWorld,
    path: string,
    signal: AbortSignal,
    refuseWorkspaceRoot: boolean,
  ): Promise<{ root: FsTarget; target: FsTarget; policy: SandboxExecutionPolicy }> {
    if (path.length === 0 || path.includes(NUL)) {
      throw new RemoteError('gateway/bad-request', 'path is required and must not contain NUL bytes', {})
    }
    const session = this.ctx.get('sessions')?.get(world.sessionId)
    const basePolicy = world.sandboxPolicy.resolve(session === undefined ? undefined : { session })
    const policy: SandboxExecutionPolicy = {
      ...basePolicy,
      workspaceRoot: world.workspaceRoot,
    }
    if (policy.mode === 'read-only') {
      throw new RemoteError('workspace-file/sandbox-denied', `Mutations are denied under read-only mode for "${path}"`, { path })
    }
    const root = await world.fs.resolve(world.workspaceRoot, { signal })
    const target = await this.confine(world.fs, root, world.workspaceRoot, path, signal)
    if (refuseWorkspaceRoot && target.targetKey === root.targetKey) {
      throw new RemoteError('workspace-file/outside-workspace', `"${path}" cannot target the workspace root itself`, { path })
    }
    return { root, target, policy }
  }

  private async readTargetBytes(
    fs: FileSystem,
    target: FsTarget,
    info: FsInfo,
    path: string,
    window: { offset: number; length: number } | undefined,
    signal: AbortSignal,
  ): Promise<WorkspaceFileBytes> {
    if (window !== undefined) {
      const { offset, length } = window
      const data = await fs.readByteRange(target, window, signal)
      const eof = info.size === undefined ? data.length < length : offset + data.length >= info.size
      return { ...this.statOf(fs, target, info), offset, data, eof }
    }
    const limit = this.config.maxFileBytes
    const data = await fs.readBytes(target, signal, limit).catch((cause: unknown) => {
      if (errorCodeOf(cause) === 'FS_TOO_LARGE') {
        throw new RemoteError('workspace-file/too-large', `"${path}" exceeds the ${limit} byte full-file cap`, { path, limit }, { cause })
      }
      throw cause
    })
    return { ...this.statOf(fs, target, info), offset: 0, data, eof: true }
  }

  private async relativePath(world: ExecutionWorld, baseFile: string, path: string, signal: AbortSignal): Promise<string> {
    const relative = path.replace(/\\/g, '/')
    if (relative.length === 0 || relative.startsWith('/') || /^[a-z][a-z\d+.-]*:/iu.test(relative) || relative.includes(NUL)) {
      throw new RemoteError('gateway/bad-request', 'path must be relative when baseFile is provided', {})
    }
    const { target } = await this.locateFile(world, baseFile, signal)
    const absolute = world.fs.processPath(target)
    const paths = absolute.startsWith('/') ? posix : win32
    return paths.resolve(paths.dirname(absolute), relative)
  }

  /** Apply the page defaults and caps here, so the request never carries them implicitly. */
  private resolvePage(range: WorkspaceFileRange): { offset: number; limit: number } {
    const offset = range.offset === undefined ? 1 : integerAtLeast(range.offset, 1, 'offset')
    const limit = range.limit === undefined ? this.config.maxLines : integerAtLeast(range.limit, 1, 'limit')
    if (limit > this.config.maxLines) {
      throw new RemoteError('gateway/bad-request', `limit must be at most ${this.config.maxLines}`, {})
    }
    return { offset, limit }
  }

  /** Apply the byte-window defaults and cap; a window above the cap is refused, not shortened. */
  private resolveWindow(range: WorkspaceByteRange, path: string): { offset: number; length: number } {
    const offset = range.offset === undefined ? 0 : integerAtLeast(range.offset, 0, 'offset')
    const length = range.length === undefined ? this.config.maxBytes : integerAtLeast(range.length, 1, 'length')
    if (offset + length > Number.MAX_SAFE_INTEGER) {
      throw new RemoteError('gateway/bad-request', 'offset plus length must stay a safe integer', {})
    }
    if (length > this.config.maxBytes) {
      throw new RemoteError(
        'workspace-file/too-large',
        `${length} bytes of "${path}" exceed the ${this.config.maxBytes} byte cap`,
        { path, limit: this.config.maxBytes },
      )
    }
    return { offset, length }
  }

  /**
   * Inspect the requested path itself before resolution follows its final
   * component. Directory containment is checked separately by `list` and mutations.
   */
  private async inspect(
    world: ExecutionWorld,
    path: string,
    signal: AbortSignal,
  ): Promise<{ root: FsTarget; workspaceRoot: string; entry: FsPathInfo }> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'path is required', {})
    const { workspaceRoot, fs } = world
    const root = await fs.resolve(workspaceRoot, { signal })
    // Gate on the path itself before anything follows it.
    const entry = await fs.lstat(path, { cwd: workspaceRoot }, signal)
    if (entry === undefined) {
      throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    }
    return { root, workspaceRoot, entry }
  }

  /** Resolve an inspected path and refuse it unless the workspace contains it. */
  private async confine(fs: FileSystem, root: FsTarget, workspaceRoot: string, path: string, signal: AbortSignal): Promise<FsTarget> {
    const target = await fs.resolve(path, { cwd: workspaceRoot, signal })
    if (!fs.contains(root, target)) {
      throw new RemoteError('workspace-file/outside-workspace', `"${path}" is outside the workspace`, { path })
    }
    return target
  }

  /**
   * All gates for a regular file, ending in the one stat that names its version
   * and size. The stat re-checks what `lstat` saw: the file may have gone or
   * changed kind in between.
   */
  private async locateFile(
    world: ExecutionWorld,
    path: string,
    signal: AbortSignal,
  ): Promise<{ target: FsTarget; info: FsInfo }> {
    const { workspaceRoot, entry } = await this.inspect(world, path, signal)
    this.requireFileKind(path, entry.type)
    const target = await world.fs.resolve(path, { cwd: workspaceRoot, signal })
    const info = await this.statFile(world.fs, target, path, signal)
    return { target, info }
  }

  private requireFileKind(path: string, kind: FsPathInfo['type']): void {
    if (kind !== 'file') {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${kind}`, { path, kind })
    }
  }

  private async statFile(fs: FileSystem, target: FsTarget, path: string, signal: AbortSignal): Promise<FsInfo> {
    const info = await fs.stat(target, signal)
    if (info === undefined) {
      throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    }
    this.requireFileKind(path, info.type)
    return info
  }

  private statOf(fs: FileSystem, target: FsTarget, info: FsInfo): WorkspaceFileStat {
    return {
      absolutePath: fs.processPath(target),
      version: info.version,
      ...info.size === undefined ? {} : { bytes: info.size },
    }
  }

  /** Stream the file as text and cut the page, classifying the backend's non-text refusal. */
  private async cutPage(fs: FileSystem, target: FsTarget, offset: number, limit: number, signal: AbortSignal, path: string): Promise<Page> {
    try {
      return await cutPage(await fs.streamText(target, signal), offset, limit, this.config.maxBytes, path)
    } catch (error: unknown) {
      if (isNotTextRefusal(error)) {
        throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path }, { cause: error })
      }
      throw error
    }
  }
}

/**
 * The backend's non-text refusal, recognized by its code alone: the error class
 * belongs to whichever `orsus-fs` instance the provider loaded, so no class
 * identity is shared across the package boundary.
 */
function isNotTextRefusal(error: unknown): boolean {
  return errorCodeOf(error) === 'FS_NOT_TEXT'
}

export default WorkspaceFiles
