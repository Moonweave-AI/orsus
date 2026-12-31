/** Origin-scoped boot, native directory selection, host paths of picked files, and update presentation with native confirmation actions. */

import type { DesktopShortcutInput, ShortcutConfigSnapshot, ShortcutSaveResult } from '@moonweaveai/orsus-client-shortcuts/protocol'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  DESKTOP_IPC,
  SCHEME,
  type DesktopScreenStatus,
  type DesktopUpdatePresentation,
  type OrsusDesktopProductApi,
  type ForegroundWindowState,
} from './ipc.ts'
import { PLATFORM_IPC } from './platform-ipc.ts'
import { markDocumentPlatform, syncWindowFullscreen } from './preload-platform.ts'
import { syncNativeTheme } from './preload-theme.ts'
import { syncWindowsAppearance } from './preload-windows.ts'
import { installMandatoryUpdateOverlay } from './preload-mandatory-overlay.ts'
import { createDesktopBrowserBridge } from './preload-browser.ts'

function createProductApi(): OrsusDesktopProductApi {
  return {
    protocolVersion: 1,
    feeds: {
      catalog: () => ipcRenderer.invoke(DESKTOP_IPC.feedCatalog) as ReturnType<OrsusDesktopProductApi['feeds']['catalog']>,
      open: (source, instance, purpose, flow) => ipcRenderer.invoke(DESKTOP_IPC.feedOpen, source, instance, purpose, flow) as Promise<void>,
      connection: (source, instance, flow) => ipcRenderer.invoke(DESKTOP_IPC.feedConnection, source, instance, flow),
      read: (source, flow, input) => ipcRenderer.invoke(DESKTOP_IPC.feedRead, source, flow, input) as ReturnType<OrsusDesktopProductApi['feeds']['read']>,
      search: request => ipcRenderer.invoke(DESKTOP_IPC.feedSearch, request),
      readItem: ref => ipcRenderer.invoke(DESKTOP_IPC.feedReadItem, ref),
      disconnect: (source, instance) => ipcRenderer.invoke(DESKTOP_IPC.feedDisconnect, source, instance) as Promise<void>,
    },
    browser: createDesktopBrowserBridge(),
    deviceInfo: () => ipcRenderer.invoke(DESKTOP_IPC.deviceInfo) as Promise<string>,
    openStart: () => ipcRenderer.invoke(DESKTOP_IPC.openStart) as Promise<void>,
    getSystemIdleTime: () => ipcRenderer.invoke(DESKTOP_IPC.systemIdleTime) as Promise<number>,
    getForegroundWindowState: () => ipcRenderer.invoke(DESKTOP_IPC.foregroundWindowState) as Promise<ForegroundWindowState>,
    keyboard: {
      closeWindow: revision => ipcRenderer.invoke(DESKTOP_IPC.shortcutsCloseWindow, revision) as Promise<void>,
      subscribe: (listener) => {
        const handle = (_event: Electron.IpcRendererEvent, input: DesktopShortcutInput): void => {
          if (input.kind === 'iframe') {
            const element = document.activeElement
            if (!(element instanceof HTMLIFrameElement) || !element.isConnected
              || !element.matches('iframe[data-sidebar-browser-frame], iframe[data-html-preview]')) return
            if (input.frameName === '' || element.name !== input.frameName) return
          }
          if (input.kind === 'webview') {
            const element = document.activeElement
            if (element?.matches('webview[data-sidebar-browser-frame]') !== true || !element.isConnected
              || input.frameName === '' || element.getAttribute('name') !== input.frameName) return
          }
          listener(input)
        }
        ipcRenderer.on(DESKTOP_IPC.shortcutsInput, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsInput, handle) }
      },
    },
    shortcuts: {
      get: definitions => ipcRenderer.invoke(DESKTOP_IPC.shortcutsGet, definitions) as Promise<ShortcutConfigSnapshot>,
      edit: (edit, revision) => ipcRenderer.invoke(DESKTOP_IPC.shortcutsEdit, edit, revision) as Promise<ShortcutSaveResult>,
      recording: active => ipcRenderer.invoke(DESKTOP_IPC.shortcutsRecording, active) as Promise<void>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, snapshot: ShortcutConfigSnapshot): void => { listener(snapshot) }
        ipcRenderer.on(DESKTOP_IPC.shortcutsChanged, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.shortcutsChanged, handle) }
      },
    },
    updates: {
      status: () => ipcRenderer.invoke(DESKTOP_IPC.updatesStatus) as Promise<DesktopUpdatePresentation>,
      open: () => ipcRenderer.invoke(DESKTOP_IPC.updatesOpen) as Promise<void>,
      check: () => ipcRenderer.invoke(DESKTOP_IPC.updatesCheck) as Promise<DesktopUpdatePresentation>,
      updateAndRestart: () => ipcRenderer.invoke(DESKTOP_IPC.updatesUpdateAndRestart) as Promise<DesktopUpdatePresentation>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, state: DesktopUpdatePresentation): void => { listener(state) }
        ipcRenderer.on(DESKTOP_IPC.updatesPresentation, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.updatesPresentation, handle) }
      },
    },
    screen: {
      open: detail => ipcRenderer.invoke(DESKTOP_IPC.screenOpen, detail) as Promise<void>,
      isActive: () => ipcRenderer.invoke(DESKTOP_IPC.screenIsActive) as Promise<boolean>,
      status: () => ipcRenderer.invoke(DESKTOP_IPC.screenStatus) as Promise<DesktopScreenStatus>,
      stop: () => ipcRenderer.invoke(DESKTOP_IPC.screenStop) as Promise<void>,
      subscribe(listener) {
        const handle = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]): void => { listener(state) }
        ipcRenderer.on(DESKTOP_IPC.screenStateChanged, handle)
        return () => { ipcRenderer.off(DESKTOP_IPC.screenStateChanged, handle) }
      },
      openPermissionSettings: kind => ipcRenderer.invoke(DESKTOP_IPC.screenOpenPermissionSettings, kind) as Promise<boolean>,
    },
  }
}

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  contextBridge.exposeInMainWorld('orsusOnboarding', {
    hasApiKey: () => ipcRenderer.invoke(DESKTOP_IPC.onboardingApiKey) as Promise<boolean>,
    setActive: (active: boolean) => { ipcRenderer.send(DESKTOP_IPC.onboardingActive, active) },
  })
  ipcRenderer.on(DESKTOP_IPC.enterWorkspace, () => {
    const body = document.body
    const previous = body.getAttribute('tabindex')
    body.tabIndex = -1
    body.focus({ preventScroll: true })
    if (previous === null) body.removeAttribute('tabindex')
    else body.setAttribute('tabindex', previous)
  })
  syncWindowsAppearance()
  if (process.platform === 'win32') installMandatoryUpdateOverlay()
  contextBridge.exposeInMainWorld('__ORSUS_DIRECTORY_PICKER__', {
    pick: () => ipcRenderer.invoke(DESKTOP_IPC.directoryPick) as Promise<string | null>,
  })
  // The composer cites dropped, picked, and pasted files and folders that
  // have a real path as `@path` references instead of uploading them; a
  // File without one (pasted bytes) answers '' and uploads as before.
  contextBridge.exposeInMainWorld('__ORSUS_HOST_PATHS__', {
    pathFor: (file: File) => webUtils.getPathForFile(file),
  })
  contextBridge.exposeInMainWorld('orsusDesktopBoot', {
    ready: () => ipcRenderer.invoke(DESKTOP_IPC.boot) as Promise<unknown>,
    failed: (message: string) => ipcRenderer.invoke(DESKTOP_IPC.bootFailed, message) as Promise<void>,
  })
  contextBridge.exposeInMainWorld('orsusPlatform', {
    open: (page: 'usage' | 'top-up', bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.open, page, bounds),
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke(PLATFORM_IPC.bounds, bounds),
    close: () => ipcRenderer.invoke(PLATFORM_IPC.close),
  })
}

markDocumentPlatform()
syncWindowFullscreen()
syncNativeTheme()
// Main-process IPC also verifies the owning window and top frame.
contextBridge.exposeInMainWorld('orsusDesktop', location.protocol === `${SCHEME}:` && location.hostname === 'app' && process.isMainFrame ? createProductApi() : { protocolVersion: 1 })

if (location.protocol === `${SCHEME}:` && location.hostname === 'app') {
  contextBridge.exposeInMainWorld('__ORSUS_LOCALE__', {
    read: () => ipcRenderer.invoke(DESKTOP_IPC.localeBootstrap),
    onChange: (locale: string) => { ipcRenderer.send(DESKTOP_IPC.localeChanged, locale) },
  })
}
