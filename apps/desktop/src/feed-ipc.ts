/** Electron handlers for the application's feed browser. */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { DesktopFeedBrowser } from './feed-browser.ts'
import { DESKTOP_IPC } from './ipc.ts'

/**
 * Register feed operations behind the owning renderer's admission check.
 * @param ipc - Main process IPC registry.
 * @param browser - Desktop account browser and retained feeds.
 * @param authorize - Application sender and lifecycle check; throws on rejection.
 */
export function registerDesktopFeedIpc(ipc: Pick<IpcMain, 'handle'>, browser: DesktopFeedBrowser,
  authorize: (event: IpcMainInvokeEvent) => void): void {
  ipc.handle(DESKTOP_IPC.feedCatalog, (event) => { authorize(event); return browser.catalog() })
  ipc.handle(DESKTOP_IPC.feedOpen, (event, source: unknown, instance: unknown, purpose: unknown, flow: unknown) => {
    authorize(event)
    return browser.open(event.sender, source, instance, purpose, flow)
  })
  ipc.handle(DESKTOP_IPC.feedConnection, (event, source: unknown, instance: unknown, flow: unknown) => {
    authorize(event)
    return browser.connection(event.sender, source, instance, flow)
  })
  ipc.handle(DESKTOP_IPC.feedRead, (event, source: unknown, flow: unknown, input: unknown) => {
    authorize(event)
    return browser.read(event.sender, source, flow, input)
  })
  ipc.handle(DESKTOP_IPC.feedSearch, (event, request: unknown) => {
    authorize(event)
    return browser.search(event.sender, request)
  })
  ipc.handle(DESKTOP_IPC.feedReadItem, (event, ref: unknown) => {
    authorize(event)
    return browser.readItem(event.sender, ref)
  })
  ipc.handle(DESKTOP_IPC.feedDisconnect, (event, source: unknown, instance: unknown) => {
    authorize(event)
    return browser.disconnect(event.sender, source, instance)
  })
}
