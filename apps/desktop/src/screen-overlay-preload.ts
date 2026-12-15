/** Sandboxed preload bridge exposing only read-only overlay state and activity updates. */

import { contextBridge, ipcRenderer } from 'electron'
import {
  SCREEN_OVERLAY_HOST,
  SCREEN_OVERLAY_IPC,
  type ScreenOverlayPreloadApi,
  type ScreenOverlayUpdatePayload,
} from './screen-ipc.ts'

/** Minimal `ipcRenderer` surface used by {@link createScreenOverlayPreloadApi}. */
export interface ScreenOverlayIpcRenderer {
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
  off(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
}

/**
 * Construct the narrow overlay renderer subscription bridge.
 * @param ipc - Electron `ipcRenderer` implementation.
 * @returns Strictly read-only `{ subscribe }` bridge for canvas rendering.
 */
export function createScreenOverlayPreloadApi(ipc: ScreenOverlayIpcRenderer = ipcRenderer): ScreenOverlayPreloadApi {
  return {
    subscribe: (listener) => {
      const handle = (_event: unknown, payload: unknown): void => {
        listener(payload as ScreenOverlayUpdatePayload)
      }
      ipc.on(SCREEN_OVERLAY_IPC.update, handle)
      return () => { ipc.off(SCREEN_OVERLAY_IPC.update, handle) }
    },
  }
}

if (typeof location !== 'undefined'
  && location.protocol === 'orsus-app:'
  && location.hostname === SCREEN_OVERLAY_HOST
  && process.isMainFrame) {
  contextBridge.exposeInMainWorld('orsusScreenOverlay', createScreenOverlayPreloadApi())
}
