/**
 * The tree's asynchronous half: listing directories into the store.
 *
 * The component never awaits anything. It calls `start` / `refresh` / `toggle`, and
 * this face performs the listing and writes the outcome through the store's own
 * actions — the Slot-standard `inject` shape, so the session id is resolved by
 * the framework and the write set stays the store's.
 *
 * The listing itself is bound here to the Client Remote face: the tree keys
 * every level by absolute path and hands the endpoint that same absolute path;
 * the endpoint answers with the directory's workspace-relative path as well,
 * which the tree has no use for and drops.
 *
 * One level has one listing in force: asking for a level again — the reload
 * gesture, a directory reopened after a reset — retires the listing still in
 * flight for it, whose settlement then writes nothing. Cleanup rides the owner's
 * `signal`: a request is not made for a record that already ended, and when the
 * record goes away the bucket and the tab's listing bookkeeping are forgotten,
 * so no later settlement writes to it.
 */
import type { ClientRemote, DirectoryListing, RemoteFailure, RemoteResult, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { BoundActions } from '@moonweaveai/orsus-client-store'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { DirLevel, createFilesStore } from './store.ts'
import type {
  WorkspaceFileWatchFrame,
  WorkspaceListDirectoryOptions,
} from '@moonweaveai/orsus-api-workspace-files/types'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { DirectoryNode } from './directory-node.ts'

/** Working folder snapshot of a Session as observed from `uiWorkspace`. */
export interface SidebarSessionFolder {
  /** Target execution location owning the folder. */
  readonly location: WorkspaceLocation
  /** Working directory path on that location; absent while choosing a folder. */
  readonly path?: string | undefined
  /** Connection or selection readiness of the working folder. */
  readonly phase: 'ready' | 'pending' | 'failed'
  /** Localized failure sentence when `phase` is `'failed'`. */
  readonly failure?: string | undefined
  /** Whether the conversation has started. */
  readonly started: boolean
}

/**
 * Stable string identity for a {@link WorkspaceLocation}.
 * @param location - execution location; absent means local Host.
 * @returns canonical device key.
 */
export function locationKeyOf(location: WorkspaceLocation | undefined): string {
  if (location === undefined || location.kind === 'host') return 'host'
  if (location.kind === 'ssh') return `ssh:${location.profileId}`
  return `environment:${location.environmentId}`
}

/**
 * Observe one directory without recursively watching its descendants.
 * @param sessionId - Session owning the directory tree.
 * @param path - absolute directory path.
 * @param signal - node lifetime.
 * @returns readiness and invalidation notifications.
 */
export type WatchWorkspaceDirectory = (sessionId: SessionId, path: string, signal: AbortSignal) => AsyncIterable<'ready' | 'change'>

/**
 * Bind directory observation to the Remote stream supervisor.
 * @param remote - Client Remote with workspace file streams.
 * @returns a watcher that awaits stream disposal when its node ends.
 */
export function createWatch(remote: ClientRemote): WatchWorkspaceDirectory {
  return async function* (sessionId, path, signal) {
    const aborted = (): boolean => signal.aborted
    if (aborted()) return
    const stream = remote.$stream<WorkspaceFileWatchFrame>({
      name: `directory ${path}`,
      open: lifetime => remote.workspaceFiles.changes(sessionId, path, lifetime),
      ended: () => new Error(`Directory watch ended: ${path}`),
    })
    const abort = (): void => { void stream.dispose() }
    signal.addEventListener('abort', abort, { once: true })
    try {
      for await (const item of stream) {
        if (aborted()) return
        if (item.value.kind === 'ready') item.accept()
        yield item.value.kind
      }
    } finally {
      signal.removeEventListener('abort', abort)
      await stream.dispose()
    }
  }
}

/**
 * One directory listing, bound to a Remote face.
 *
 * The session travels with the call because the endpoint resolves the workspace
 * root from it: the same path means different directories in different sessions.
 * A Remote call does not reject — the result carries the failure.
 */
export type ListWorkspaceDirectory = (
  sessionId: SessionId,
  path: string,
  signal: AbortSignal,
  options?: WorkspaceListDirectoryOptions,
) => Promise<RemoteResult<DirLevel>>

/**
 * The slice of the Client Remote face this package calls: the `workspaceFiles`
 * namespace's `list`, exactly as the Host's generated client declares it.
 */
export type WorkspaceFilesListRemote = {
  readonly workspaceFiles: Pick<ClientRemote['workspaceFiles'], 'list'>
}

/**
 * Bind the listing to one Remote face, keeping entries, truncation, and kept-listing metadata.
 * @param remote - the Client Remote face carrying the `workspaceFiles` namespace.
 * @returns the listing the tree's face performs.
 */
export function createList(remote: WorkspaceFilesListRemote): ListWorkspaceDirectory {
  return async (sessionId, path, signal, options) => {
    const result = await remote.workspaceFiles.list(sessionId, path, options, signal)
    if (!result.ok) return result
    return {
      ok: true,
      value: {
        entries: result.value.entries,
        truncated: result.value.truncated,
        ...(result.value.stale === undefined ? {} : { stale: result.value.stale }),
        ...(result.value.fetchedAt === undefined ? {} : { fetchedAt: result.value.fetchedAt }),
        ...(result.value.offline === undefined ? {} : { offline: result.value.offline }),
      },
    }
  }
}

/**
 * The absolute path of one child entry.
 *
 * Joined with `/` whatever the parent's separators: the Host resolves mixed
 * separators, and the tree only needs a stable key.
 * @param parent - absolute path of the listed directory.
 * @param name - the entry's basename.
 * @returns the child's absolute path.
 */
export function childPath(parent: string, name: string): string {
  return `${parent.replace(/[/\\]+$/, '')}/${name}`
}

/** Optional location-based directory fallback used while a pending location selection is still connecting. */
export type ListPendingLocationDirectory = (
  location: WorkspaceLocation,
  path: string,
  signal: AbortSignal,
  options?: WorkspaceListDirectoryOptions,
) => Promise<RemoteResult<DirLevel>>

/**
 * Adapt `uiWorkspace.listDirectory` onto {@link ListPendingLocationDirectory} so kept directory rows
 * can appear while a newly selected remote Session is still connecting.
 * @param listDirectory - `uiWorkspace.listDirectory` callback.
 * @returns adapted directory reader returning `RemoteResult<DirLevel>`.
 */
export function createPendingLocationList(
  listDirectory: (
    path?: string,
    signal?: AbortSignal,
    location?: WorkspaceLocation,
    options?: { readonly fresh?: boolean },
  ) => Promise<DirectoryListing>,
): ListPendingLocationDirectory {
  return async (location, path, signal, options) => {
    try {
      const listing = await listDirectory(
        path,
        signal,
        location,
        { fresh: options?.fresh === true },
      )
      return {
        ok: true,
        value: {
          entries: listing.entries.map(entry => ({ name: entry.name, type: 'directory' as const })),
          truncated: listing.truncated,
          ...(listing.stale === undefined ? {} : { stale: listing.stale }),
          ...(listing.fetchedAt === undefined ? {} : { fetchedAt: listing.fetchedAt }),
          ...(listing.offline === undefined ? {} : { offline: listing.offline }),
        },
      }
    } catch (error: unknown) {
      if (error !== null && typeof error === 'object' && 'rpcError' in error) {
        const rpcError = (error as { readonly rpcError?: unknown }).rpcError
        if (rpcError !== null && typeof rpcError === 'object' && 'code' in rpcError && 'message' in rpcError) {
          return { ok: false, error: rpcError as RemoteFailure }
        }
      }
      return {
        ok: false,
        error: new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {}),
      }
    }
  }
}

const EMPTY_FOLDER_SOURCE: HostObservable<SidebarSessionFolder | undefined> = {
  getSnapshot: () => undefined,
  subscribe: () => () => undefined,
}

const MAX_CLIENT_KEPT_LEVELS = 256

/** The tree's injected business face, as the body receives it. */
export type FilesInjected = {
  readonly hooks: {
    /** Reactive working folder of the Session (including synchronous pending choices). */
    readonly sessionFolder: HostObservable<SidebarSessionFolder | undefined>
  }
  /** Refresh the open directory tree. @param tabId - owning tab. */
  readonly refresh: (tabId: TabId) => void
  /** Control automatic rereads without closing watches. @param tabId - owning tab. @param enabled - automatic-refresh setting. */
  readonly setAutoRefresh: (tabId: TabId, enabled: boolean) => void
  /**
   * Seed or re-root this tab's tree and list its root.
   * @param tabId - the tab being drawn.
   * @param root - absolute path of the workspace root.
   * @param signal - the tab record's lifetime.
   * @param location - optional execution location backing `root`.
   */
  readonly start: (tabId: TabId, root: string, signal: AbortSignal, location?: WorkspaceLocation) => void
  /**
   * List one directory into the store.
   * @param tabId - the tab being drawn.
   * @param path - absolute directory path.
   * @param signal - the tab record's lifetime.
   */
  readonly load: (tabId: TabId, path: string, signal: AbortSignal) => void
  /**
   * Open or collapse one directory, retaining intent during ancestor restoration.
   * @param tabId - the tab being drawn.
   * @param parentPath - the listed parent directory's exact tree key.
   * @param path - absolute directory path.
   * @param expanded - current expansion preferences, including descendants to restore.
   * @param signal - the tab record's lifetime.
   */
  readonly toggle: (tabId: TabId, parentPath: string, path: string, expanded: readonly string[], signal: AbortSignal) => void
  /** Synchronously inspect a client-kept directory level for immediate same-frame paint. */
  readonly peekKept?: ((location: WorkspaceLocation | undefined, path: string) => DirLevel | undefined) | undefined
  /** Optional resolver returning the backing remote execution location for this session/root. */
  readonly resolveLocation?: ((sessionId: SessionId, root: string) => WorkspaceLocation | undefined) | undefined
}

/**
 * Bind the tree's face to one directory listing.
 * @param list - the bound `workspaceFiles.list` call.
 * @param watch - target-scoped directory observation.
 * @param resolveLocation - optional resolver returning the backing remote execution location.
 * @param observeSessionFolder - optional factory returning the Session's reactive folder observable.
 * @param listPendingLocation - optional location-scoped listing used while a pending device/folder switch is still connecting.
 * @returns the Slot `inject` factory: session and bound actions in, face out.
 */
export function filesFace(
  list: ListWorkspaceDirectory,
  watch: WatchWorkspaceDirectory,
  resolveLocation?: (sessionId: SessionId, root: string) => WorkspaceLocation | undefined,
  observeSessionFolder?: (sessionId: SessionId) => HostObservable<SidebarSessionFolder | undefined>,
  listPendingLocation?: ListPendingLocationDirectory,
): (sessionId: SessionId, actions: BoundActions<ReturnType<typeof createFilesStore>>) => FilesInjected {
  const keptCache = new Map<string, DirLevel>()
  const cacheKey = (locKey: string, path: string): string => `${locKey}\0${path}`
  const rememberKept = (locKey: string, path: string, level: DirLevel): void => {
    const key = cacheKey(locKey, path)
    keptCache.delete(key)
    keptCache.set(key, {
      ...level,
      ...(level.fetchedAt === undefined ? { fetchedAt: Date.now() } : {}),
    })
    if (keptCache.size > MAX_CLIENT_KEPT_LEVELS) {
      const oldest = keptCache.keys().next().value
      if (oldest !== undefined) keptCache.delete(oldest)
    }
  }
  const peekKept = (location: WorkspaceLocation | undefined, path: string): DirLevel | undefined =>
    keptCache.get(cacheKey(locationKeyOf(location), path))

  return (
    sessionId: SessionId,
    actions: BoundActions<ReturnType<typeof createFilesStore>>,
  ): FilesInjected => {
    const sessionFolder = observeSessionFolder?.(sessionId) ?? EMPTY_FOLDER_SOURCE
    /** Per tab, per absolute path: the listing generation a settlement must match; the latest request wins. */
    const generations = new Map<TabId, Map<string, number>>()
    const roots = new Map<TabId, DirectoryNode>()
    const tabLocations = new Map<TabId, WorkspaceLocation | undefined>()
    const abortBound = new WeakMap<AbortSignal, Set<TabId>>()

    const nextGeneration = (tabId: TabId, path: string): number => {
      const byPath = generations.get(tabId) ?? new Map<string, number>()
      generations.set(tabId, byPath)
      const generation = (byPath.get(path) ?? 0) + 1
      byPath.set(path, generation)
      return generation
    }

    const readOnce = (
      tabId: TabId,
      path: string,
      signal: AbortSignal,
      options?: WorkspaceListDirectoryOptions,
    ): Promise<RemoteResult<DirLevel>> => {
      const folder = sessionFolder.getSnapshot()
      const activeLocation = tabLocations.get(tabId) ?? folder?.location
      if (folder?.phase === 'pending' && activeLocation !== undefined && listPendingLocation !== undefined) {
        return listPendingLocation(activeLocation, path, signal, options)
      }
      return options === undefined ? list(sessionId, path, signal) : list(sessionId, path, signal, options)
    }

    const load = async (
      tabId: TabId,
      path: string,
      signal: AbortSignal,
      seededFromKept = false,
    ): Promise<DirLevel | undefined> => {
      if (signal.aborted) return
      const generation = nextGeneration(tabId, path)
      const locKey = locationKeyOf(tabLocations.get(tabId))
      actions.loading(tabId, path)
      return readOnce(tabId, path, signal).then((result) => {
        if (signal.aborted || generations.get(tabId)?.get(path) !== generation) return
        if (result.ok) {
          rememberKept(locKey, path, result.value)
          const needsFresh = result.value.stale === true && result.value.offline !== true
          actions.loaded(tabId, path, result.value, needsFresh)
          if (needsFresh) {
            void readOnce(tabId, path, signal, { fresh: true }).then((freshResult) => {
              if (signal.aborted || generations.get(tabId)?.get(path) !== generation) return
              if (freshResult.ok) {
                rememberKept(locKey, path, freshResult.value)
                actions.loaded(tabId, path, freshResult.value, false)
              } else {
                actions.markOffline(tabId, path, result.value.fetchedAt)
              }
            })
          }
          return result.value
        }
        if (seededFromKept) {
          const prior = keptCache.get(cacheKey(locKey, path))
          actions.markOffline(tabId, path, prior?.fetchedAt)
          return prior
        }
        actions.failed(tabId, path, result.error)
        return undefined
      })
    }

    return {
      hooks: { sessionFolder },
      refresh: (tabId) => { void roots.get(tabId)?.refreshTree() },
      setAutoRefresh: (tabId, enabled) => {
        actions.autoRefresh(tabId, enabled)
        roots.get(tabId)?.setAutomatic(enabled)
      },
      start(tabId, root, signal, location) {
        if (signal.aborted) return
        const previous = roots.get(tabId)
        if (previous !== undefined) {
          roots.delete(tabId)
          void previous.close()
        }
        generations.delete(tabId)
        tabLocations.set(tabId, location)
        const locKey = location === undefined ? undefined : locationKeyOf(location)
        const kept = peekKept(location, root)
        actions.start(tabId, root, kept, locKey)

        let boundTabs = abortBound.get(signal)
        if (boundTabs === undefined) {
          boundTabs = new Set<TabId>()
          abortBound.set(signal, boundTabs)
        }
        if (!boundTabs.has(tabId)) {
          boundTabs.add(tabId)
          signal.addEventListener('abort', () => {
            void roots.get(tabId)?.close()
            roots.delete(tabId)
            generations.delete(tabId)
            tabLocations.delete(tabId)
            actions.forget(tabId)
          }, { once: true })
        }

        const isRemoteDevice = location !== undefined && location.kind !== 'host'
        // Remote folders are never watched with the Host filesystem; DirectoryNode lists them directly.
        const watchForLocation = (path: string, lifetime: AbortSignal): AsyncIterable<'ready' | 'change'> => {
          if (isRemoteDevice) {
            return {
              [Symbol.asyncIterator](): AsyncIterator<'ready' | 'change'> {
                return {
                  next: () => Promise.reject(
                    new RemoteError('workspace-file/watch-unsupported', 'remote directory uses kept listings', { path }),
                  ),
                }
              },
            }
          }
          return watch(sessionId, path, lifetime)
        }

        let initialSeedRead = kept !== undefined
        roots.set(tabId, new DirectoryNode(root,
          (path, lifetime) => {
            const useSeed = initialSeedRead && path === root
            initialSeedRead = false
            return load(tabId, path, lifetime, useSeed)
          },
          watchForLocation,
          (path, error) => {
            if (!signal.aborted) {
              actions.failed(
                tabId,
                path,
                new RemoteError('gateway/internal', error instanceof Error ? error.message : String(error), {}),
              )
            }
          },
          signal,
        ).open())
      },
      load: (tabId, path, signal) => { void load(tabId, path, signal) },
      toggle(tabId, parentPath, path, expanded, signal) {
        if (signal.aborted) return
        const root = roots.get(tabId)
        if (root === undefined) return
        const parent = root.find(parentPath)
        if (parent === undefined && !expanded.includes(parentPath)) return
        const collapsing = expanded.includes(path)
        const next = collapsing ? expanded.filter(value => value !== path) : [...expanded, path]
        root.setExpanded(next)
        if (collapsing) void parent?.collapse(path)
        else parent?.expand(path, next)
        actions.toggled(tabId, path)
      },
      peekKept,
      ...(resolveLocation === undefined ? {} : { resolveLocation }),
    }
  }
}
