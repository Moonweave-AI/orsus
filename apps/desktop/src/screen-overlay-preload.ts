/** Sandboxed preload bridge exposing only read-only overlay state and activity updates. */

import { contextBridge, ipcRenderer } from 'electron'
import type { ScreenOverlayActivityKind, ScreenSessionStateKind } from './host-protocol.ts'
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

const VALID_STATE_KINDS: ReadonlySet<string> = new Set<ScreenSessionStateKind>([
  'idle',
  'ready',
  'teaching',
  'working',
  'paused',
  'review',
  'finished',
])

const VALID_ACTIVITY_KINDS: ReadonlySet<string> = new Set<ScreenOverlayActivityKind>([
  'idle',
  'move',
  'click',
  'type',
  'drag',
  'scroll',
  'annotate',
  'capture',
  'think',
  'read',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidOverlayPayload(payload: unknown): payload is ScreenOverlayUpdatePayload {
  if (!isRecord(payload)) return false
  if (typeof payload['displayId'] !== 'number' || !Number.isFinite(payload['displayId'])) return false
  if (typeof payload['scaleFactor'] !== 'number' || !Number.isFinite(payload['scaleFactor']) || payload['scaleFactor'] <= 0) {
    return false
  }
  const state = payload['state']
  if (!isRecord(state) || typeof state['kind'] !== 'string' || !VALID_STATE_KINDS.has(state['kind'])) {
    return false
  }
  const activity = payload['activity']
  if (!isRecord(activity) || typeof activity['kind'] !== 'string' || !VALID_ACTIVITY_KINDS.has(activity['kind'])) {
    return false
  }
  if (activity['agentName'] !== undefined && typeof activity['agentName'] !== 'string') return false
  if (activity['agentColor'] !== undefined && typeof activity['agentColor'] !== 'string') return false
  return true
}

/**
 * Construct the narrow overlay renderer subscription bridge.
 * Validates incoming IPC payloads at the process boundary and provides an idempotent unsubscribe handle.
 * @param ipc - Electron `ipcRenderer` implementation.
 * @returns Strictly read-only `{ subscribe }` bridge for canvas rendering.
 */
export function createScreenOverlayPreloadApi(ipc: ScreenOverlayIpcRenderer = ipcRenderer): ScreenOverlayPreloadApi {
  return {
    subscribe: (listener) => {
      let active = true
      const handle = (_event: unknown, payload: unknown): void => {
        if (!active || !isValidOverlayPayload(payload)) return
        listener(payload)
      }
      ipc.on(SCREEN_OVERLAY_IPC.update, handle)
      return () => {
        if (!active) return
        active = false
        ipc.off(SCREEN_OVERLAY_IPC.update, handle)
      }
    },
  }
}

if (typeof location !== 'undefined'
  && location.protocol === 'orsus-app:'
  && location.hostname === SCREEN_OVERLAY_HOST
  && process.isMainFrame) {
  contextBridge.exposeInMainWorld('orsusScreenOverlay', createScreenOverlayPreloadApi())
}
