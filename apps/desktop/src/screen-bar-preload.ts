/** Sandboxed preload bridge exposing only screen state, bar commands, and binary audio frames. */

import { contextBridge, ipcRenderer } from 'electron'
import type { ScreenAudioFrameMetadata, ScreenBarCommand, ScreenBarSnapPosition } from './host-protocol.ts'
import {
  SCREEN_BAR_HOST,
  SCREEN_BAR_IPC,
  type ScreenBarPreloadApi,
  type ScreenBarStateSnapshot,
} from './screen-ipc.ts'

/** Minimal `ipcRenderer` surface used by {@link createScreenBarPreloadApi}. */
export interface ScreenBarIpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
  off(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
}

function toBinaryAudioBytes(frame: ArrayBuffer | Int16Array): Uint8Array {
  if (frame instanceof Int16Array) {
    return new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)
  }
  return new Uint8Array(frame)
}

/**
 * Construct the narrow screen-bar renderer API over an IPC transport.
 * @param ipc - Electron `ipcRenderer` implementation.
 * @returns Strictly scoped `{ screen: { state, command }, audio: { frames } }` bridge.
 */
export function createScreenBarPreloadApi(ipc: ScreenBarIpcRenderer = ipcRenderer): ScreenBarPreloadApi {
  const sendCommand = (command: ScreenBarCommand): Promise<void> =>
    ipc.invoke(SCREEN_BAR_IPC.command, command) as Promise<void>

  return {
    screen: {
      state: {
        get: () => ipc.invoke(SCREEN_BAR_IPC.stateGet) as Promise<ScreenBarStateSnapshot>,
        subscribe: (listener) => {
          const handle = (_event: unknown, snapshot: unknown): void => {
            listener(snapshot as ScreenBarStateSnapshot)
          }
          ipc.on(SCREEN_BAR_IPC.stateChanged, handle)
          return () => { ipc.off(SCREEN_BAR_IPC.stateChanged, handle) }
        },
      },
      command: {
        send: text => sendCommand({ action: 'send', text }),
        stop: () => sendCommand({ action: 'stop' }),
        pin: pinned => sendCommand({ action: 'pin', pinned }),
        hide: () => sendCommand({ action: 'hide' }),
        show: () => sendCommand({ action: 'show' }),
        openConversation: sessionId => sendCommand(sessionId === undefined
          ? { action: 'openConversation' }
          : { action: 'openConversation', sessionId }),
        newTask: () => sendCommand({ action: 'newTask' }),
        approve: approvalId => sendCommand({ action: 'approve', approvalId }),
        deny: approvalId => sendCommand({ action: 'deny', approvalId }),
        snapPosition: (position: ScreenBarSnapPosition) => sendCommand({ action: 'snapPosition', position }),
      },
    },
    audio: {
      frames: {
        send: (frame: ArrayBuffer | Int16Array, metadata: ScreenAudioFrameMetadata) => {
          ipc.send(SCREEN_BAR_IPC.audioFrame, metadata, toBinaryAudioBytes(frame))
        },
      },
    },
  }
}

if (typeof location !== 'undefined'
  && location.protocol === 'orsus-app:'
  && location.hostname === SCREEN_BAR_HOST
  && process.isMainFrame) {
  contextBridge.exposeInMainWorld('orsusScreenBar', createScreenBarPreloadApi())
}
