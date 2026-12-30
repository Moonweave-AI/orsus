/**
 * Browser half of the browse directory-picker backend: fills ui-workspace's
 * two directory-flow holes and a global `shell.overlay` picker modal with the
 * in-app Select Workspace Directory dialog (figma `Harness` 813-23126 family),
 * driving the node half's `directoryPicker/list`/`directoryPicker/createDirectory`
 * primitives. Mounting this package composes both sides of the browse
 * interaction with one cordis.yml row and exposes `ctx.directoryBrowserPicker`
 * for surfaces such as Files and Space folder settings.
 */
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type { DirectoryListing, WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: pulls the SlotMap merge declaring the directory-flow holes and shell.overlay.
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { BrowseFlowInjected, DirectoryBrowserOverlayInjected, DirectoryBrowserOverlayState } from './flow.ts'
import { BrowseDirectoryFlow, DirectoryBrowserOverlay } from './flow.ts'

/** Options accepted by {@link DirectoryBrowserPicker.pick}. */
export interface DirectoryBrowserPickOptions {
  /** Initial target location to browse (defaults to `{ kind: 'host' }`). */
  readonly initialLocation?: WorkspaceLocation | undefined
  /** Initial absolute directory path to open on the target (defaults to the target's home/root). */
  readonly initialPath?: string | undefined
}

/** Confirmed selection returned by {@link DirectoryBrowserPicker.pick}. */
export interface DirectoryBrowserPickResult {
  /** Selected absolute directory path on {@link location}. */
  readonly path: string
  /** Target computer where {@link path} lives. */
  readonly location: WorkspaceLocation
}

/** Imperative service opening the in-app directory browser modal from any client surface. */
export interface DirectoryBrowserPicker {
  /**
   * Open the in-app directory browser modal and wait for the user's selection.
   * @param options - optional starting target location and directory path.
   * @returns chosen absolute directory path and target location, or `null` when cancelled or disposed.
   */
  pick(options?: DirectoryBrowserPickOptions): Promise<DirectoryBrowserPickResult | null>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Imperative in-app directory browser modal service provided when `shell.overlay` is active. */
    directoryBrowserPicker: DirectoryBrowserPicker
  }
}

/** Locale namespace owning the browser dialog's copy. */
const LOCALE_NS = 'directory-browser'

/** Required services (cordis fiber inject): the slot registry, workspace UI service, and locale. */
export const inject = ['slots', 'uiWorkspace', 'locale']

/**
 * Client plugin body: register the dialog's dictionaries, fill both
 * directory-flow holes through `slots.inject()`, and mount the global
 * `shell.overlay` modal backing `ctx.directoryBrowserPicker`.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    // The two dictionaries land as a unit: if the second registration hits a
    // rival owner of the namespace, the first rolls back before the throw —
    // a failed activation must not squat the namespace's other locale.
    const disposers: (() => void)[] = []
    const dictionaries: [locale: string, dict: Record<string, string>][] = [
      ['zh', {
        'browser.title': '选择工作区目录',
        'browser.home': '主目录',
        'browser.newFolder': '新建文件夹',
        'browser.folderName': '文件夹名称',
        'browser.createIn': '在"{name}"中新建文件夹',
        'browser.untitledFolder': '未命名文件夹',
        'browser.create': '创建',
        'browser.cancel': '取消',
        'browser.open': '使用此文件夹',
        'browser.editPath': '编辑路径',
        'browser.pathPlaceholder': '输入路径，按 Enter 跳转',
        'browser.parentFolder': '上一级目录',
        'browser.nativePicker': '系统文件夹选择器…',
        'browser.loading': '加载中…',
        'browser.truncated': '文件夹过多，仅显示开头部分。',
        'browser.empty': '这里没有文件夹',
        'browser.emptyBody': '此文件夹中没有可显示的子文件夹。',
        'browser.noMatches': '没有匹配的文件夹',
        'browser.noMatchesBody': '这里没有以所输入内容开头的文件夹。',
        'browser.showHidden': '显示隐藏文件',
        'browser.target.label': '目标计算机',
        'browser.target.host': '本机',
        'browser.target.ssh': 'SSH 主机',
        'browser.target.environment': '智能体电脑',
        'browser.overlay.tailscale': 'Tailscale',
        'browser.overlay.netbird': 'NetBird',
        'browser.refreshing': '正在刷新',
        'browser.offline': '离线，上次读取于 {time}',
        'browser.offlineNoTime': '离线，显示上次读取内容',
        'browser.retry': '重试',
        'browser.recentFolders': '此设备的文件夹',
        'browser.error.unreadable': '无法读取这个文件夹，请检查路径和权限后重试',
        'browser.error.exists': '这里已经有同名的文件夹',
        'browser.error.createFailed': '无法新建这个文件夹，请检查权限后重试',
        'browser.error.unavailable': '无法读取此设备上的文件夹，请检查连接后重试',
      }],
      ['en', {
        'browser.title': 'Select Workspace Directory',
        'browser.home': 'Home',
        'browser.newFolder': 'New folder',
        'browser.folderName': 'Folder name',
        'browser.createIn': 'New folder in "{name}"',
        'browser.untitledFolder': 'Untitled folder',
        'browser.create': 'Create',
        'browser.cancel': 'Cancel',
        'browser.open': 'Use this folder',
        'browser.editPath': 'Edit path',
        'browser.pathPlaceholder': 'Enter a path and press Enter',
        'browser.parentFolder': 'Parent folder',
        'browser.nativePicker': 'System folder picker…',
        'browser.loading': 'Loading…',
        'browser.truncated': 'Too many folders to list; only the beginning is shown.',
        'browser.empty': 'No folders here',
        'browser.emptyBody': 'There are no folders to show inside this folder.',
        'browser.noMatches': 'No matching folders',
        'browser.noMatchesBody': 'No folder name here starts with what you typed.',
        'browser.showHidden': 'Show hidden files',
        'browser.target.label': 'Target computer',
        'browser.target.host': 'This Computer',
        'browser.target.ssh': 'SSH Host',
        'browser.target.environment': 'Agent Computer',
        'browser.overlay.tailscale': 'Tailscale',
        'browser.overlay.netbird': 'NetBird',
        'browser.refreshing': 'Refreshing',
        'browser.offline': 'Offline, last read {time}',
        'browser.offlineNoTime': 'Offline, showing last read',
        'browser.retry': 'Retry',
        'browser.recentFolders': 'Folders on this device',
        'browser.error.unreadable': 'Could not read this folder. Check the path and permissions, then try again.',
        'browser.error.exists': 'A folder with that name already exists here.',
        'browser.error.createFailed': 'Could not create this folder. Check permissions and try again.',
        'browser.error.unavailable': 'Could not read folders on this device. Check the connection and try again.',
      }],
    ]
    try {
      for (const [locale, dict] of dictionaries) disposers.push(ctx.locale.register(LOCALE_NS, locale, dict))
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      throw error
    }
    return () => { for (const dispose of disposers) dispose() }
  }, 'directory-picker-browse: dialog dictionaries')

  const MAX_KEPT_LISTINGS = 256
  const keptListings = new Map<string, { readonly listing: DirectoryListing; readonly fetchedAt: number }>()
  const locationKey = (loc?: WorkspaceLocation): string => {
    if (loc === undefined || loc.kind === 'host') return 'host'
    if (loc.kind === 'ssh') return `ssh:${loc.profileId}`
    return `environment:${loc.environmentId}`
  }
  const sameLocation = (a?: WorkspaceLocation, b?: WorkspaceLocation): boolean => locationKey(a) === locationKey(b)
  const cacheKey = (path: string | undefined, loc?: WorkspaceLocation): string => `${locationKey(loc)}\0${path ?? '__home__'}`
  const rememberListing = (requestedPath: string | undefined, loc: WorkspaceLocation | undefined, listing: DirectoryListing): void => {
    const stampedAt = listing.fetchedAt ?? Date.now()
    const record = { listing, fetchedAt: stampedAt }
    for (const key of [cacheKey(requestedPath, loc), cacheKey(listing.path, loc)]) {
      keptListings.delete(key)
      keptListings.set(key, record)
    }
    while (keptListings.size > MAX_KEPT_LISTINGS) {
      const oldest = keptListings.keys().next().value
      if (oldest === undefined) break
      keptListings.delete(oldest)
    }
  }
  const peekListing: NonNullable<BrowseFlowInjected['peekListing']> = (path, loc) => {
    const hit = keptListings.get(cacheKey(path, loc))
    if (hit === undefined) return undefined
    return hit.listing.fetchedAt === undefined
      ? { ...hit.listing, stale: true, fetchedAt: hit.fetchedAt }
      : { ...hit.listing, stale: true }
  }

  const injected = (): BrowseFlowInjected => ({
    listTargets: typeof ctx.uiWorkspace.listDirectoryTargets === 'function'
      ? signal => ctx.uiWorkspace.listDirectoryTargets(signal)
      : undefined,
    listDirectory: async (path, signal, location, options) => {
      const listing = options !== undefined
        ? await ctx.uiWorkspace.listDirectory(path, signal, location, options)
        : location === undefined
          ? await ctx.uiWorkspace.listDirectory(path, signal)
          : await ctx.uiWorkspace.listDirectory(path, signal, location)
      rememberListing(path, location, listing)
      return listing
    },
    createDirectory: async (path, name, location) => {
      const created = location === undefined
        ? await ctx.uiWorkspace.createDirectory(path, name)
        : await ctx.uiWorkspace.createDirectory(path, name, location)
      keptListings.delete(cacheKey(path, location))
      return created
    },
    peekListing,
    foldersOf: (location) => {
      const listFn = (ctx.uiWorkspace as {
        readonly foldersOf?: (loc: WorkspaceLocation) => readonly { readonly location: WorkspaceLocation; readonly path: string }[]
      }).foldersOf
      if (typeof listFn !== 'function') return []
      return listFn.call(ctx.uiWorkspace, location).filter(item => sameLocation(item.location, location))
    },
    currentLocation: () => {
      const current = (ctx.uiWorkspace as {
        readonly currentFolder?: { getSnapshot(): { readonly location: WorkspaceLocation } | undefined }
      }).currentFolder
      return current?.getSnapshot()?.location
    },
    t: ctx.locale.bind(LOCALE_NS),
  })
  // Both declaration lifetimes must be live before the pair installs; the
  // generator makes the two registrations one transactional effect. The
  // outer/inner nesting order is arbitrary; neither hole has precedence.
  ctx.slots.inject('conversation.hero.workspace.directoryFlow', () =>
    ctx.slots.inject('sidebar.workspaces.directoryFlow', function* () {
      yield ctx.slots.register({
        name: 'conversation.hero.workspace.directoryFlow', inject: injected,
      }, BrowseDirectoryFlow)
      yield ctx.slots.register({
        name: 'sidebar.workspaces.directoryFlow', inject: injected,
      }, BrowseDirectoryFlow)
    }))

  // Mount the global shell overlay and provide `ctx.directoryBrowserPicker`
  // atomically whenever `shell.overlay` is active.
  ctx.slots.inject('shell.overlay', function* () {
    let state: DirectoryBrowserOverlayState = { open: false }
    let pending: ((result: DirectoryBrowserPickResult | null) => void) | null = null
    const listeners = new Set<() => void>()
    const setState = (next: DirectoryBrowserOverlayState): void => {
      state = next
      for (const listener of listeners) listener()
    }
    const settle = (result: DirectoryBrowserPickResult | null): void => {
      const resolve = pending
      pending = null
      if (state.open) setState({ open: false })
      resolve?.(result)
    }
    const pickerOpen: HostObservable<DirectoryBrowserOverlayState> = {
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    const picker: DirectoryBrowserPicker = {
      pick: options => new Promise<DirectoryBrowserPickResult | null>((resolve) => {
        if (pending !== null) pending(null)
        pending = resolve
        setState({
          open: true,
          ...(options?.initialLocation === undefined ? {} : { initialLocation: options.initialLocation }),
          ...(options?.initialPath === undefined ? {} : { initialPath: options.initialPath }),
        })
      }),
    }
    const overlayInjected = (): DirectoryBrowserOverlayInjected => ({
      ...injected(),
      hooks: { pickerOpen },
      onPicked: (path, location) => { settle({ path, location: location ?? { kind: 'host' } }) },
      onCancel: () => { settle(null) },
    })

    yield ctx.slots.register({
      name: 'shell.overlay',
      id: 'directory-browser-picker',
      inject: overlayInjected,
    }, DirectoryBrowserOverlay)
    yield ctx.provide('directoryBrowserPicker', picker)
    yield () => { settle(null) }
  })
}
