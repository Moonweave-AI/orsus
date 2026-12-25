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
import type { HostObservable } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: pulls the SlotMap merge declaring the directory-flow holes and shell.overlay.
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { BrowseFlowInjected, DirectoryBrowserOverlayInjected } from './flow.ts'
import { BrowseDirectoryFlow, DirectoryBrowserOverlay } from './flow.ts'

/** Imperative service opening the in-app directory browser modal from any client surface. */
export interface DirectoryBrowserPicker {
  /**
   * Open the in-app directory browser modal and wait for the user's selection.
   * @returns chosen absolute directory path, or `null` when cancelled or disposed.
   */
  pick(): Promise<string | null>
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
        'browser.open': '打开',
        'browser.editPath': '编辑路径',
        'browser.loading': '加载中…',
        'browser.truncated': '文件夹过多，仅显示开头部分。',
        'browser.empty': '这里没有文件夹',
        'browser.emptyBody': '此文件夹中没有可显示的子文件夹。',
        'browser.noMatches': '没有匹配的文件夹',
        'browser.noMatchesBody': '这里没有以所输入内容开头的文件夹。',
        'browser.showHidden': '显示隐藏文件',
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
        'browser.open': 'Open',
        'browser.editPath': 'Edit path',
        'browser.loading': 'Loading…',
        'browser.truncated': 'Too many folders to list; only the beginning is shown.',
        'browser.empty': 'No folders here',
        'browser.emptyBody': 'There are no folders to show inside this folder.',
        'browser.noMatches': 'No matching folders',
        'browser.noMatchesBody': 'No folder name here starts with what you typed.',
        'browser.showHidden': 'Show hidden files',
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
    listDirectory: (path, signal) => ctx.uiWorkspace.listDirectory(path, signal),
    createDirectory: (path, name) => ctx.uiWorkspace.createDirectory(path, name),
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
    let open = false
    let pending: ((path: string | null) => void) | null = null
    const listeners = new Set<() => void>()
    const setOpen = (next: boolean): void => {
      if (open === next) return
      open = next
      for (const listener of listeners) listener()
    }
    const settle = (path: string | null): void => {
      const resolve = pending
      pending = null
      setOpen(false)
      resolve?.(path)
    }
    const pickerOpen: HostObservable<boolean> = {
      getSnapshot: () => open,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    const picker: DirectoryBrowserPicker = {
      pick: () => new Promise<string | null>((resolve) => {
        if (pending !== null) pending(null)
        pending = resolve
        setOpen(true)
      }),
    }
    const overlayInjected = (): DirectoryBrowserOverlayInjected => ({
      ...injected(),
      hooks: { pickerOpen },
      onPicked: (path) => { settle(path) },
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
