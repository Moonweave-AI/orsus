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
import type { WorkspaceLocation } from '@moonweaveai/orsus-api-remotes/client'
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

  const injected = (): BrowseFlowInjected => ({
    listTargets: typeof ctx.uiWorkspace.listDirectoryTargets === 'function'
      ? signal => ctx.uiWorkspace.listDirectoryTargets(signal)
      : undefined,
    listDirectory: (path, signal, location) => location === undefined
      ? ctx.uiWorkspace.listDirectory(path, signal)
      : ctx.uiWorkspace.listDirectory(path, signal, location),
    createDirectory: (path, name, location) => location === undefined
      ? ctx.uiWorkspace.createDirectory(path, name)
      : ctx.uiWorkspace.createDirectory(path, name, location),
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
