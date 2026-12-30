/**
 * Single authoritative Space filesystem root resolver (`ctx.spaceRoot`) and bi-directional filesystem touch bus
 * (`space-fs/touched`). Unifies directory resolution across workspace-knowledge, workspace-work, tool-fs, and shell tools.
 * @module @moonweaveai/orsus-space/space-root
 */

import { mkdirSync, realpathSync } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'
import { isIgnoredProjectPath, watchProjectDirectory, type ProjectWatch } from './project-watch.ts'
import { workspaceRecordId, workspaceRecordPath, type WorkspaceRecordFields } from './workspace-record.ts'

/** Resolved host directory binding for one Space. */
export interface ResolvedSpaceRoot {
  /** Owning Space identifier. */
  readonly spaceId: string
  /** Canonical absolute host directory path. */
  readonly rootDir: string
  /** Mounted Workspace entity identifier when bound through `ctx.workspaceRegistry`. */
  readonly workspaceId?: string | undefined
  /** Whether this resolution newly created or mounted the Space directory. */
  readonly created: boolean
}

/** Filesystem change notification emitted on `space-fs/touched` whenever files under a Space root change. */
export interface SpaceFsTouchedEvent {
  /** Space whose root directory was modified. */
  readonly spaceId: string
  /** Canonical absolute root directory of the Space. */
  readonly rootDir: string
  /** Space-root-relative posix paths touched, or empty when callers should perform a full directory sync. */
  readonly paths: readonly string[]
  /** Origin of the filesystem observation. */
  readonly source: 'watch' | 'fs-tool' | 'bash' | 'manual'
}

/** Location of an absolute host path inside one Space root. */
export interface SpaceRootPathMatch {
  /** Owning Space identifier. */
  readonly spaceId: string
  /** Canonical absolute root directory of the Space. */
  readonly rootDir: string
  /** Posix-normalized path relative to `rootDir` (empty string for the root itself). */
  readonly relativePath: string
}

/** Options controlling synchronous Space directory resolution. */
export interface ResolveSpaceDirSyncOptions {
  /** When true, synchronously create `$ORSUS_HOME/workspaces/<spaceId>` if the Space has no mount yet. */
  readonly createIfMissing?: boolean
}

/** Structural subset of `SpaceRegistry` read and updated by {@link SpaceRootService}. */
export interface SpaceRootSpacePort {
  getSpace(spaceId: string): { readonly id: string; readonly title: string; readonly mountWorkspaceId: string | null } | undefined
  listSpaces(): readonly {
    readonly id: string
    readonly title: string
    readonly mountWorkspaceId: string | null
    readonly deleted?: unknown
  }[]
  setMount(spaceId: string, mountWorkspaceId: string | null): Promise<unknown>
  /** Every folder added to a Space, the primary one included. */
  listMounts?(spaceId: string): readonly { readonly directoryWorkspaceId: string; readonly status: string }[]
}

interface OptionalWorkspaceRegistry {
  get?(id: string): (WorkspaceRecordFields & { readonly location?: { readonly kind?: unknown } | undefined }) | undefined
  list?(): readonly (WorkspaceRecordFields & { readonly location?: { readonly kind?: unknown } | undefined })[]
  create?(path: string, title?: string): Promise<WorkspaceRecordFields>
  locationOfSession?(sessionId: string, headerCwd?: string): { readonly kind?: unknown } | undefined
}

interface OptionalFsService {
  processPath?(target: unknown): string
}

interface OptionalWorkingDirectoryService {
  get?(session: unknown): string | null | undefined
  location?(session: unknown): { readonly kind?: unknown } | undefined
}

interface SpaceRootEventBus {
  on(event: 'fs/observed', listener: (target: unknown) => void): () => void
  on(event: 'tools/result', listener: (exec: unknown, result: unknown) => void): () => void
  on(event: 'space/changed', listener: (payload: { readonly spaceId: string; readonly reason: string }) => void): () => void
  on(event: 'session/created', listener: (session: unknown) => void): () => void
  on(event: 'agent/created', listener: (payload: unknown) => void): () => void
  emit(event: 'space-fs/touched', payload: SpaceFsTouchedEvent): void
}

const sessionSpaceRecord = z.object({
  spaceId: z.string().min(1),
  boundAt: z.number().int(),
  /** Principal id of the member whose request created the Session; absent for one started on the Host itself. */
  startedBy: z.string().min(1).optional(),
})

const spaceSessionScopeDomainSpec = defineDomain({
  name: 'space_session_scope',
  version: 1,
  tables: {
    session_space: domainTable(sessionSpaceRecord),
  },
})

type SpaceSessionScopeDomain = Domain<typeof spaceSessionScopeDomainSpec>

interface OptionalStorageDomainService {
  open?(spec: typeof spaceSessionScopeDomainSpec): Promise<SpaceSessionScopeDomain>
}

function eventBusOf(ctx: Context): SpaceRootEventBus {
  return ctx
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Authoritative Space root directory resolver and filesystem touch bus. */
    spaceRoot: SpaceRootService
  }

  interface Events {
    /**
     * One or more paths under a Space's root directory changed via `fs.watch`, filesystem tools, or shell commands.
     * @param payload - Space id, canonical root directory, relative paths (empty for full sync), and source.
     * @mode emit
     */
    'space-fs/touched'(payload: SpaceFsTouchedEvent): void
  }
}

const WATCH_DEBOUNCE_MS = 120
const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh', 'shell', 'run_command'])

/**
 * Sanitize a Space identifier into one safe directory segment under `$ORSUS_HOME/workspaces`.
 * @param spaceId - raw Space identifier.
 * @returns normalized single-segment directory name.
 */
export function sanitizeSpaceRootSegment(spaceId: string): string {
  const cleaned = spaceId.replace(/[^a-zA-Z0-9._-]+/gu, '_').replace(/^\.+|\.+$/gu, '')
  return cleaned.length > 0 ? cleaned : 'default'
}

function defaultOrsusHome(): string {
  const envHome = process.env['ORSUS_HOME']?.trim() || process.env['DSH_HOME']?.trim()
  return envHome !== undefined && envHome !== '' ? envHome : join(homedir(), '.orsus')
}

function readContextService(ctx: Context, key: string): unknown {
  return (ctx as { get(serviceKey: string): unknown }).get(key)
}

function readWorkspaceRegistry(ctx: Context): OptionalWorkspaceRegistry | undefined {
  const raw = readContextService(ctx, 'workspaceRegistry')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function isNonHostLocation(location: unknown): boolean {
  if (typeof location !== 'object' || location === null) return false
  const kind = (location as { readonly kind?: unknown }).kind
  return typeof kind === 'string' && kind !== 'host'
}

function isRemoteWorkspaceRecord(record: unknown): boolean {
  if (typeof record !== 'object' || record === null) return false
  return isNonHostLocation((record as { readonly location?: unknown }).location)
}

function isNonHostSession(ctx: Context, session: unknown): boolean {
  if (typeof session !== 'object' || session === null) return false
  const wdLocation = readWorkingDirectory(ctx)?.location?.(session)
  if (isNonHostLocation(wdLocation)) return true
  const projections = readContextService(ctx, 'sessionProjections') as {
    readonly stateOf?: (target: unknown, key: string) => unknown
  } | undefined
  const projected = projections?.stateOf?.(session, 'workspaceLocation') as {
    readonly location?: unknown
  } | null | undefined
  if (projected !== null && projected !== undefined && isNonHostLocation(projected.location)) return true
  const rec = session as { readonly id?: unknown; readonly header?: { readonly id?: unknown; readonly cwd?: unknown } }
  const sessionId = typeof rec.id === 'string' ? rec.id : typeof rec.header?.id === 'string' ? rec.header.id : undefined
  if (sessionId !== undefined) {
    const headerCwd = typeof rec.header?.cwd === 'string' ? rec.header.cwd : undefined
    const registryLoc = readWorkspaceRegistry(ctx)?.locationOfSession?.(sessionId, headerCwd)
    if (isNonHostLocation(registryLoc)) return true
  }
  return false
}

/**
 * Strip Windows Win32 extended-length (`\\?\`, `\\?\UNC\`) device namespace prefixes before path comparison.
 * @param rawPath - Windows path that may begin with `\\?\` or `\\?\UNC\`.
 * @returns standard drive or UNC path string.
 */
export function stripWin32NamespacePrefix(rawPath: string): string {
  const unc = /^(?:\\\\\?\\|\/\/\?\/)UNC[\\/](.+)$/iu.exec(rawPath)
  if (unc?.[1] !== undefined) return `\\\\${unc[1].replace(/\//gu, '\\')}`
  const drive = /^(?:\\\\\?\\|\/\/\?\/)([A-Za-z]:[\\/].*)$/u.exec(rawPath)
  if (drive?.[1] !== undefined) return drive[1].replace(/\//gu, '\\')
  return rawPath
}

/**
 * Compare two resolved host directory paths using platform-appropriate normalization.
 * Handles Windows drive-letter and segment casing, `/` vs `\`, trailing separators, and `\\?\` / `\\?\UNC\` prefixes.
 * @param left - first directory path.
 * @param right - second directory path.
 * @param platform - target OS (`'win32'`, `'darwin'`, `'linux'`, ...).
 * @returns true when both name the same normalized directory path on `platform`.
 */
export function sameHostPath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    return win32.resolve(stripWin32NamespacePrefix(left)).toLowerCase()
      === win32.resolve(stripWin32NamespacePrefix(right)).toLowerCase()
  }
  return posix.resolve(left) === posix.resolve(right)
}

/**
 * Check the local directory reserved for this Space before assigning an unclaimed writer.
 * @param ctx - Host with the directory registry.
 * @param spaceId - Space whose default directory must match.
 * @param workspaceId - Registered primary workspace.
 * @param platform - Operating system whose path comparison applies; defaults to `process.platform`.
 * @returns Whether this installation owns the exact directory, without redirection beneath its home.
 */
export async function isManagedSpaceDirectory(
  ctx: Context,
  spaceId: string,
  workspaceId: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const mounted = readWorkspaceRegistry(ctx)?.get?.(workspaceId)
  if (isRemoteWorkspaceRecord(mounted)) return false
  const path = workspaceRecordPath(mounted)
  if (path === undefined || sanitizeSpaceRootSegment(spaceId) !== spaceId) return false
  try {
    const home = defaultOrsusHome()
    const expected = join(await realpath(home), 'workspaces', spaceId)
    if (!sameHostPath(path, expected, platform) && !sameHostPath(path, join(home, 'workspaces', spaceId), platform)) {
      return false
    }
    return sameHostPath(await realpath(path), expected, platform) && (await stat(path)).isDirectory()
  } catch (error) {
    if (error instanceof Error && 'code' in error) return false
    throw error
  }
}

function readFsService(ctx: Context): OptionalFsService | undefined {
  const raw = readContextService(ctx, 'fs')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function readWorkingDirectory(ctx: Context): OptionalWorkingDirectoryService | undefined {
  const raw = readContextService(ctx, 'workingDirectory')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function readStorageDomain(ctx: Context): OptionalStorageDomainService | undefined {
  const raw = readContextService(ctx, 'storageDomain')
  return typeof raw === 'object' && raw !== null ? raw : undefined
}

function canonicalSyncBestEffort(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return resolve(dir)
  }
}

function toPosixRelative(raw: string): string {
  return raw.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
}

function extractTargetPath(ctx: Context, target: unknown): string | undefined {
  const fsService = readFsService(ctx)
  if (typeof fsService?.processPath === 'function') {
    try {
      const processed = fsService.processPath(target)
      if (typeof processed === 'string' && processed.trim() !== '') return processed.trim()
    } catch {
      // Fall through to structural path extraction when target is not a host FsTarget.
    }
  }
  if (typeof target === 'string' && target.trim() !== '') return target.trim()
  if (typeof target === 'object' && target !== null) {
    const obj = target as { readonly path?: unknown; readonly resolvedPath?: unknown; readonly canonicalPath?: unknown }
    for (const candidate of [obj.canonicalPath, obj.resolvedPath, obj.path]) {
      if (typeof candidate === 'string' && candidate.trim() !== '') return candidate.trim()
    }
  }
  return undefined
}

/**
 * Authoritative Space root resolver and filesystem synchronization service (`ctx.spaceRoot`).
 * Eliminates split-brain directory fallbacks across knowledge, work, fs, and shell plugins by maintaining one
 * canonical root per Space and broadcasting debounced `space-fs/touched` events for external and tool-driven mutations.
 */
export class SpaceRootService {
  private readonly ensuredRoots = new Map<string, ResolvedSpaceRoot>()
  private readonly inFlight = new Map<string, Promise<ResolvedSpaceRoot>>()
  private readonly watchers = new Map<string, { readonly rootDir: string; readonly watcher: ProjectWatch }>()
  private readonly pendingPaths = new Map<string, { readonly rootDir: string; readonly paths: Set<string>; full: boolean; source: SpaceFsTouchedEvent['source'] }>()
  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly sessionSpaces = new Map<string, string>()
  private readonly sessionStarters = new Map<string, string>()
  private readonly inheritedStarters = new Set<string>()
  private sessionScopeDomain: SpaceSessionScopeDomain | undefined
  private sessionScopeOpening: Promise<SpaceSessionScopeDomain | undefined> | undefined
  private disposed = false

  /**
   * @param ctx - Host Cordis context.
   * @param spaces - Owning Space registry.
   */
  constructor(
    private readonly ctx: Context,
    private readonly spaces: SpaceRootSpacePort,
  ) {}

  /**
   * Provide this instance on `ctx.spaceRoot` and return the Cordis disposer.
   * @returns disposer registered in a `ctx.effect` scope.
   */
  ctxProvide(): () => void {
    return this.ctx.provide('spaceRoot', this)
  }

  /**
   * Attach filesystem and session observation listeners (`fs/observed`, `tools/result`, `space/changed`,
   * `session/created`, `agent/created`), hydrate persisted session-to-Space bindings, and return the disposer.
   * @returns async disposer closing all watchers, timers, event subscriptions, and the companion storage domain.
   */
  start(): () => Promise<void> {
    const bus = eventBusOf(this.ctx)
    const unsubs: (() => void)[] = []

    void this.openSessionScopeDomain()

    unsubs.push(bus.on('fs/observed', (target) => {
      if (this.disposed) return
      const absPath = extractTargetPath(this.ctx, target)
      if (absPath === undefined) return
      const match = this.locatePath(absPath)
      if (match === undefined) return
      this.scheduleTouch(match.spaceId, match.rootDir, match.relativePath === '' ? [] : [match.relativePath], 'fs-tool')
    }))

    unsubs.push(bus.on('tools/result', (exec, result) => {
      if (this.disposed) return
      if (typeof exec !== 'object' || exec === null) return
      const execRec = exec as {
        readonly toolName?: unknown
        readonly agent?: { readonly session?: { readonly header?: { readonly cwd?: unknown } } }
      }
      const resRec = typeof result === 'object' && result !== null ? result as { readonly isError?: unknown } : undefined
      if (resRec?.isError === true) return
      if (typeof execRec.toolName !== 'string' || !SHELL_TOOL_NAMES.has(execRec.toolName)) return
      const session = execRec.agent?.session
      if (session !== undefined && isNonHostSession(this.ctx, session)) return
      const wd = session === undefined ? undefined : readWorkingDirectory(this.ctx)?.get?.(session)
      const headerCwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : undefined
      const cwd = typeof wd === 'string' && wd.trim() !== '' ? wd.trim() : headerCwd
      if (cwd === undefined || cwd.trim() === '') return
      const match = this.locatePath(cwd)
      if (match === undefined) return
      this.scheduleTouch(match.spaceId, match.rootDir, [], 'bash')
    }))

    unsubs.push(bus.on('space/changed', ({ spaceId, reason }) => {
      if (this.disposed) return
      if (reason === 'mount-changed' || reason === 'mount-attached' || reason === 'mount-detached') {
        this.refreshWatcher(spaceId)
      }
    }))

    unsubs.push(bus.on('session/created', (session) => {
      if (this.disposed) return
      this.observeSessionCreated(session)
    }))

    unsubs.push(bus.on('agent/created', (payload) => {
      if (this.disposed) return
      if (typeof payload !== 'object' || payload === null) return
      const agent = (payload as { readonly agent?: unknown }).agent
      if (typeof agent !== 'object' || agent === null) return
      const session = (agent as { readonly session?: unknown }).session
      this.observeSessionCreated(session)
    }))

    return async () => {
      this.disposed = true
      for (const unsub of unsubs) unsub()
      for (const timer of this.debounceTimers.values()) clearTimeout(timer)
      this.debounceTimers.clear()
      this.pendingPaths.clear()
      for (const entry of this.watchers.values()) {
        closeWatcherQuietly(entry.watcher)
      }
      this.watchers.clear()
      const domain = this.sessionScopeDomain
      const pending = this.sessionScopeOpening
      this.sessionScopeDomain = undefined
      this.sessionScopeOpening = undefined
      if (domain !== undefined) {
        await closeDomainQuietly(domain)
      } else if (pending !== undefined) {
        const opened = await pending.catch(() => undefined)
        if (opened !== undefined) await closeDomainQuietly(opened)
      }
    }
  }

  /**
   * Bind a Session to an owning Space in the in-memory ledger and persist it in the `space_session_scope`
   * companion storage domain when `ctx.storageDomain` is mounted. Idempotent when already bound to the same Space.
   * @param spaceId - owning Space identifier.
   * @param sessionId - Session identifier to bind.
   * @returns resolves once any durable write finishes.
   */
  async bindSession(spaceId: string, sessionId: string): Promise<void> {
    if (spaceId.trim() === '' || sessionId.trim() === '') return
    const alreadyCached = this.sessionSpaces.get(sessionId) === spaceId
    if (alreadyCached && (this.sessionScopeDomain === undefined
      || this.sessionScopeDomain.table('session_space').get(sessionId)?.spaceId === spaceId)) {
      return
    }
    this.sessionSpaces.set(sessionId, spaceId)
    const domain = await this.openSessionScopeDomain()
    if (domain === undefined || this.disposed) return
    if (this.sessionSpaces.get(sessionId) !== spaceId) return
    const existing = domain.table('session_space').get(sessionId)
    if (existing?.spaceId === spaceId) return
    const startedBy = this.sessionStarters.get(sessionId) ?? existing?.startedBy
    await domain.table('session_space').put(sessionId, {
      spaceId, boundAt: Date.now(), ...startedBy === undefined ? {} : { startedBy },
    })
  }

  /**
   * Record the member whose request created a Session. The first record stays.
   * @param spaceId - owning Space identifier.
   * @param sessionId - the created Session.
   * @param principalId - the member who asked for it.
   * @returns resolves once any durable write finishes.
   */
  async noteSessionStarter(spaceId: string, sessionId: string, principalId: string): Promise<void> {
    const overridingInherited = this.inheritedStarters.delete(sessionId)
    if (this.sessionStarters.has(sessionId) && !overridingInherited) return
    this.sessionStarters.set(sessionId, principalId)
    await this.bindSession(spaceId, sessionId)
    const domain = await this.openSessionScopeDomain()
    const existing = domain?.table('session_space').get(sessionId)
    if (domain === undefined || this.disposed || existing === undefined
      || (existing.startedBy !== undefined && !overridingInherited)) return
    await domain.table('session_space').put(sessionId, { ...existing, startedBy: principalId })
  }

  /**
   * Look up the member whose request created a Session.
   * @param sessionId - Session identifier.
   * @returns that member's principal id, or undefined for a Session started on the Host itself.
   */
  starterOfSession(sessionId: string): string | undefined {
    return this.sessionStarters.get(sessionId)
  }

  /**
   * Look up the Space bound to a Session synchronously from the ledger cache.
   * @param sessionId - Session identifier.
   * @returns owning Space identifier, or undefined when unbound.
   */
  spaceOfSession(sessionId: string): string | undefined {
    return this.sessionSpaces.get(sessionId)
  }

  /**
   * List all Session identifiers currently bound to one Space.
   * @param spaceId - Space identifier.
   * @returns immutable list of Session identifiers bound to `spaceId`.
   */
  sessionsOfSpace(spaceId: string): readonly string[] {
    const out: string[] = []
    for (const [sessionId, boundSpaceId] of this.sessionSpaces.entries()) {
      if (boundSpaceId === spaceId) out.push(sessionId)
    }
    return out
  }

  /**
   * Snapshot every Space-to-Sessions binding across all Spaces.
   * @returns map from Space identifier to its bound Session identifiers.
   */
  allSessionSpaces(): Readonly<Record<string, readonly string[]>> {
    const grouped: Record<string, string[]> = {}
    for (const [sessionId, spaceId] of this.sessionSpaces.entries()) {
      const bucket = grouped[spaceId]
      if (bucket === undefined) grouped[spaceId] = [sessionId]
      else bucket.push(sessionId)
    }
    return grouped
  }

  /**
   * Whether the host mounts a full `WorkspaceRegistry` capable of durable auto-mounting.
   * @returns true when `ctx.workspaceRegistry.create` is available.
   */
  canAutoMount(): boolean {
    const registry = readWorkspaceRegistry(this.ctx)
    return typeof registry?.create === 'function'
  }

  /**
   * Inspect a Space's currently bound root directory without creating directories or mutating mounts.
   * @param spaceId - Space identifier.
   * @returns resolved root information, or undefined when the Space has no mounted or ensured root.
   */
  peek(spaceId: string): ResolvedSpaceRoot | undefined {
    const space = this.spaces.getSpace(spaceId)
    const mountId = space?.mountWorkspaceId
    if (typeof mountId === 'string' && mountId.trim() !== '') {
      const registry = readWorkspaceRegistry(this.ctx)
      const mounted = registry?.get?.(mountId) ?? registry?.list?.().find(item => workspaceRecordId(item) === mountId)
      if (isRemoteWorkspaceRecord(mounted)) {
        return this.ensuredRoots.get(spaceId)
      }
      const mountedPath = workspaceRecordPath(mounted)
      if (mountedPath !== undefined) {
        const rootDir = canonicalSyncBestEffort(mountedPath)
        const resolved: ResolvedSpaceRoot = {
          spaceId,
          rootDir,
          workspaceId: workspaceRecordId(mounted) ?? mountId,
          created: false,
        }
        this.ensuredRoots.set(spaceId, resolved)
        return resolved
      }
    }
    return this.ensuredRoots.get(spaceId)
  }

  /**
   * Synchronously resolve a Space's root directory.
   * Returns the mounted or ensured root when available; optionally creates the deterministic fallback directory under
   * `$ORSUS_HOME/workspaces/<spaceId>` when `createIfMissing` is true.
   * @param spaceId - Space identifier.
   * @param options - optional fallback creation flag.
   * @returns canonical absolute directory path, or undefined when unmounted and `createIfMissing` is not set.
   */
  resolveDirSync(spaceId: string, options: ResolveSpaceDirSyncOptions = {}): string | undefined {
    const existing = this.peek(spaceId)
    if (existing !== undefined) {
      this.ensureWatcher(spaceId, existing.rootDir)
      return existing.rootDir
    }
    if (options.createIfMissing !== true) return undefined
    const fallbackDir = join(defaultOrsusHome(), 'workspaces', sanitizeSpaceRootSegment(spaceId))
    mkdirSync(fallbackDir, { recursive: true })
    const rootDir = canonicalSyncBestEffort(fallbackDir)
    this.ensuredRoots.set(spaceId, { spaceId, rootDir, created: true })
    this.ensureWatcher(spaceId, rootDir)
    if (this.canAutoMount() && this.spaces.getSpace(spaceId) !== undefined) {
      void this.ensure(spaceId).catch(() => {
        // Best-effort durable mount upgrade; the directory is already usable synchronously.
      })
    }
    return rootDir
  }

  /**
   * Ensure a Space has a real host directory on disk and, whenever `ctx.workspaceRegistry` supports creation,
   * durably register and mount that directory onto the Space. Concurrent calls for the same Space serialize.
   * @param spaceId - Space identifier.
   * @returns canonical Space root binding.
   */
  ensure(spaceId: string): Promise<ResolvedSpaceRoot> {
    const existing = this.inFlight.get(spaceId)
    if (existing !== undefined) return existing
    const run = this.ensureInner(spaceId).finally(() => {
      if (this.inFlight.get(spaceId) === run) this.inFlight.delete(spaceId)
    })
    this.inFlight.set(spaceId, run)
    return run
  }

  /**
   * Emit an immediate `space-fs/touched` notification for a Space when its root directory is known.
   * @param spaceId - Space identifier.
   * @param paths - Space-root-relative paths touched, or empty for a full sync.
   * @param source - origin label for diagnostics.
   */
  notifyTouched(
    spaceId: string,
    paths: readonly string[] = [],
    source: SpaceFsTouchedEvent['source'] = 'manual',
  ): void {
    const resolved = this.peek(spaceId)
    if (resolved === undefined) return
    const normalized = paths.map(toPosixRelative).filter(path => path !== '' && !isIgnoredProjectPath(path))
    this.ctx.emit('space-fs/touched', {
      spaceId,
      rootDir: resolved.rootDir,
      paths: normalized,
      source,
    })
  }

  /**
   * Map an absolute host filesystem path back to its owning Space root, if any Space mounts or owns a parent directory.
   * @param absPath - absolute host path.
   * @param platform - host platform rules to apply; defaults to `process.platform`.
   * @returns Space match with posix-normalized relative path, or undefined if outside all Space roots.
   */
  locatePath(absPath: string, platform: NodeJS.Platform = process.platform): SpaceRootPathMatch | undefined {
    const isWin = platform === 'win32'
    const normalizedInput = isWin ? stripWin32NamespacePrefix(absPath) : absPath
    if (!(isWin ? win32.isAbsolute(normalizedInput) : isAbsolute(normalizedInput))) return undefined
    const target = isWin
      ? win32.resolve(process.platform === 'win32' ? stripWin32NamespacePrefix(canonicalSyncBestEffort(absPath)) : normalizedInput)
      : canonicalSyncBestEffort(absPath)
    const candidates = new Map<string, string>()
    for (const space of this.spaces.listSpaces()) {
      if (space.deleted !== undefined && space.deleted !== null && space.deleted !== false) continue
      const root = this.peek(space.id)
      if (root !== undefined) candidates.set(space.id, root.rootDir)
    }
    for (const [spaceId, root] of this.ensuredRoots.entries()) {
      if (!candidates.has(spaceId)) candidates.set(spaceId, root.rootDir)
    }
    let best: { readonly match: SpaceRootPathMatch; readonly depthLen: number } | undefined
    for (const [spaceId, rootDir] of [...candidates.entries(), ...this.addedFolders(platform)]) {
      const cleanRoot = isWin ? win32.resolve(stripWin32NamespacePrefix(rootDir)) : rootDir
      const rel = isWin ? win32.relative(cleanRoot, target) : relative(cleanRoot, target)
      const sepChar = isWin ? win32.sep : sep
      const absRel = isWin ? win32.isAbsolute(rel) : isAbsolute(rel)
      if (rel === '' || (rel !== '..' && !rel.startsWith(`..${sepChar}`) && !absRel)) {
        if (best === undefined || cleanRoot.length > best.depthLen) {
          best = {
            match: { spaceId, rootDir, relativePath: toPosixRelative(rel) },
            depthLen: cleanRoot.length,
          }
        }
      }
    }
    return best?.match
  }

  /** Folders of each Space beside its primary one, so work started in one belongs to that Space. */
  private addedFolders(platform: NodeJS.Platform = process.platform): (readonly [spaceId: string, rootDir: string])[] {
    const registry = readWorkspaceRegistry(this.ctx)
    const isWin = platform === 'win32'
    return this.spaces.listSpaces().flatMap((space) => {
      if (space.deleted !== undefined && space.deleted !== null && space.deleted !== false) return []
      return (this.spaces.listMounts?.(space.id) ?? []).flatMap((mount) => {
        if (mount.status !== 'active') return []
        const id = mount.directoryWorkspaceId
        const record = registry?.get?.(id) ?? registry?.list?.().find(item => workspaceRecordId(item) === id)
        if (isRemoteWorkspaceRecord(record)) return []
        const path = workspaceRecordPath(record)
        if (path === undefined) return []
        const resolved = isWin && process.platform !== 'win32'
          ? win32.resolve(stripWin32NamespacePrefix(path))
          : canonicalSyncBestEffort(path)
        return [[space.id, resolved] as const]
      })
    })
  }

  private async ensureInner(spaceId: string): Promise<ResolvedSpaceRoot> {
    const existing = this.peek(spaceId)
    if (existing !== undefined && (existing.workspaceId !== undefined || !this.canAutoMount())) {
      this.ensureWatcher(spaceId, existing.rootDir)
      return existing
    }

    const dir = existing?.rootDir ?? join(defaultOrsusHome(), 'workspaces', sanitizeSpaceRootSegment(spaceId))
    await mkdir(dir, { recursive: true })
    const rootDir = await realpath(dir).catch(() => resolve(dir))
    const registry = readWorkspaceRegistry(this.ctx)
    const space = this.spaces.getSpace(spaceId)
    let workspaceId = existing?.workspaceId
    let created = existing === undefined

    if (workspaceId === undefined && typeof registry?.create === 'function') {
      const workspace = await registry.create(rootDir, space?.title ?? spaceId)
      const createdId = workspaceRecordId(workspace)
      if (createdId !== undefined) {
        workspaceId = createdId
        if (space !== undefined && space.mountWorkspaceId === null) {
          try {
            await this.spaces.setMount(spaceId, createdId)
            created = true
          } catch {
            const afterRace = this.peek(spaceId)
            if (afterRace !== undefined) {
              this.ensureWatcher(spaceId, afterRace.rootDir)
              return afterRace
            }
          }
        }
      }
    }

    const resolved: ResolvedSpaceRoot = {
      spaceId,
      rootDir,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      created,
    }
    this.ensuredRoots.set(spaceId, resolved)
    this.ensureWatcher(spaceId, rootDir)
    return resolved
  }

  private refreshWatcher(spaceId: string): void {
    const existingWatch = this.watchers.get(spaceId)
    const space = this.spaces.getSpace(spaceId)
    if (space === undefined || space.mountWorkspaceId === null) {
      this.ensuredRoots.delete(spaceId)
      if (existingWatch !== undefined) {
        closeWatcherQuietly(existingWatch.watcher)
        this.watchers.delete(spaceId)
      }
      return
    }
    const prevRootDir = existingWatch?.rootDir ?? this.ensuredRoots.get(spaceId)?.rootDir
    const next = this.peek(spaceId)
    if (next === undefined) return
    this.ensureWatcher(spaceId, next.rootDir)
    if (prevRootDir !== next.rootDir) {
      this.scheduleTouch(spaceId, next.rootDir, [], 'watch')
    }
  }

  private ensureWatcher(spaceId: string, rootDir: string): void {
    if (this.disposed) return
    const current = this.watchers.get(spaceId)
    if (current !== undefined && current.rootDir === rootDir) return
    if (current !== undefined) {
      closeWatcherQuietly(current.watcher)
      this.watchers.delete(spaceId)
    }
    try {
      const watcher = watchProjectDirectory(rootDir, {
        changed: (path) => {
          if (!this.disposed) this.scheduleTouch(spaceId, rootDir, path === '' ? [] : [path], 'watch')
        },
        failed: (error) => {
          this.ctx.logger.warn('observation of the folder of Space %s was interrupted and is retried: %o', spaceId, error)
        },
      })
      this.watchers.set(spaceId, { rootDir, watcher })
    } catch (_watchError: unknown) {
      // A directory that cannot be observed still syncs through the explicit hooks.
    }
  }

  private scheduleTouch(
    spaceId: string,
    rootDir: string,
    paths: readonly string[],
    source: SpaceFsTouchedEvent['source'],
  ): void {
    if (this.disposed) return
    let entry = this.pendingPaths.get(spaceId)
    if (entry === undefined || entry.rootDir !== rootDir) {
      entry = { rootDir, paths: new Set<string>(), full: false, source }
      this.pendingPaths.set(spaceId, entry)
    }
    if (paths.length === 0) {
      entry.full = true
    } else {
      for (const path of paths) {
        const normalized = toPosixRelative(path)
        if (normalized !== '' && !isIgnoredProjectPath(normalized)) entry.paths.add(normalized)
      }
    }
    if (source !== 'watch') entry.source = source

    const existingTimer = this.debounceTimers.get(spaceId)
    if (existingTimer !== undefined) clearTimeout(existingTimer)
    const timer = setTimeout(() => {
      this.debounceTimers.delete(spaceId)
      const batch = this.pendingPaths.get(spaceId)
      this.pendingPaths.delete(spaceId)
      if (this.disposed || batch === undefined) return
      this.ctx.emit('space-fs/touched', {
        spaceId,
        rootDir: batch.rootDir,
        paths: batch.full ? [] : [...batch.paths].sort(),
        source: batch.source,
      })
    }, WATCH_DEBOUNCE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    this.debounceTimers.set(spaceId, timer)
  }

  private openSessionScopeDomain(): Promise<SpaceSessionScopeDomain | undefined> {
    if (this.disposed) return Promise.resolve(undefined)
    if (this.sessionScopeDomain !== undefined) return Promise.resolve(this.sessionScopeDomain)
    if (this.sessionScopeOpening !== undefined) return this.sessionScopeOpening
    const storageDomain = readStorageDomain(this.ctx)
    if (typeof storageDomain?.open !== 'function') return Promise.resolve(undefined)
    const opening = storageDomain.open(spaceSessionScopeDomainSpec).then(async (domain) => {
      if (this.disposed) {
        await closeDomainQuietly(domain)
        return undefined
      }
      for (const [sessionId, record] of domain.table('session_space').entries()) {
        if (!this.sessionSpaces.has(sessionId)) {
          this.sessionSpaces.set(sessionId, record.spaceId)
        }
        if (record.startedBy !== undefined && !this.sessionStarters.has(sessionId)) {
          this.sessionStarters.set(sessionId, record.startedBy)
        }
      }
      this.sessionScopeDomain = domain
      return domain
    }).catch((_openError: unknown) => {
      // Companion storage domain is optional in minimal test harnesses; in-memory ledger remains authoritative.
      if (this.sessionScopeOpening === opening) this.sessionScopeOpening = undefined
      return undefined
    })
    this.sessionScopeOpening = opening
    return opening
  }

  private observeSessionCreated(session: unknown): void {
    if (typeof session !== 'object' || session === null) return
    const record = session as {
      readonly id?: unknown
      readonly header?: {
        readonly parentSession?: unknown
        readonly cwd?: unknown
      }
    }
    const sessionId = typeof record.id === 'string' && record.id.trim() !== '' ? record.id : undefined
    if (sessionId === undefined) return
    const parentSession = typeof record.header?.parentSession === 'string' && record.header.parentSession.trim() !== ''
      ? record.header.parentSession
      : undefined
    if (parentSession !== undefined) {
      // A child Session belongs to whoever its parent belongs to unless an explicit starter overrides inheritance.
      const starter = this.sessionStarters.get(parentSession)
      if (starter !== undefined && !this.sessionStarters.has(sessionId)) {
        this.sessionStarters.set(sessionId, starter)
        this.inheritedStarters.add(sessionId)
      }
      const parentSpaceId = this.spaceOfSession(parentSession)
      if (parentSpaceId !== undefined) {
        void this.bindSession(parentSpaceId, sessionId).catch((_bindError: unknown) => {
          // Best-effort durable persistence; in-memory binding is already recorded synchronously.
        })
        return
      }
    }
    if (isNonHostSession(this.ctx, session)) return
    const cwd = typeof record.header?.cwd === 'string' && record.header.cwd.trim() !== ''
      ? record.header.cwd
      : undefined
    if (cwd !== undefined) {
      const match = this.locatePath(cwd)
      if (match !== undefined) {
        void this.bindSession(match.spaceId, sessionId).catch((_bindError: unknown) => {
          // Best-effort durable persistence; in-memory binding is already recorded synchronously.
        })
      }
    }
  }
}

function closeWatcherQuietly(watcher: ProjectWatch): void {
  try {
    watcher.close()
  } catch (_closeError: unknown) {
    // Watcher may already be closed during teardown or mount switch.
  }
}

async function closeDomainQuietly(domain: SpaceSessionScopeDomain): Promise<void> {
  try {
    await domain.close()
  } catch (_closeError: unknown) {
    // Domain may already be closed during host teardown.
  }
}
