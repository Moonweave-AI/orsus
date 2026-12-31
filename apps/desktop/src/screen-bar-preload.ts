/** Sandboxed preload bridge for screen state, commands, permissions, first-use, voice events, and binary/port audio. */

import { contextBridge, ipcRenderer } from 'electron'
import type {
  ScreenAudioFrameMetadata,
  ScreenAudioSampleRate,
  ScreenBarCommand,
  ScreenBarSnapPosition,
  ScreenPermissionKind,
  ScreenPermissionsReport,
  ScreenQuestionItemAnswerWire,
  ScreenReplyWire,
  ScreenReviewScope,
  ScreenSpeechReadinessPhase,
} from './host-protocol.ts'
import {
  SCREEN_BAR_HOST,
  SCREEN_BAR_IPC,
  type ScreenBarPreloadApi,
  type ScreenBarStateSnapshot,
} from './screen-ipc.ts'

/** Extended private IPC channels shared between `screen-bar-preload.ts` and `screen-bar-window.ts`. */
export const SCREEN_BAR_EXTENDED_IPC = {
  permissionsGet: 'orsus-screen-bar:permissions-get',
  permissionsChanged: 'orsus-screen-bar:permissions-changed',
  permissionsAction: 'orsus-screen-bar:permissions-action',
  permissionsPoll: 'orsus-screen-bar:permissions-poll',
  firstUse: 'orsus-screen-bar:first-use',
  firstUseChanged: 'orsus-screen-bar:first-use-changed',
  voiceEvent: 'orsus-screen-bar:voice-event',
  reply: 'orsus-screen-bar:reply',
  answerAction: 'orsus-screen-bar:answer-action',
  audioPort: 'orsus-screen-bar:audio-port',
  focusRequest: 'orsus-screen-bar:focus-request',
  dragMove: 'orsus-screen-bar:drag-move',
  dragEnd: 'orsus-screen-bar:drag-end',
  orbMode: 'orsus-screen-bar:orb-mode',
  dockExpand: 'orsus-screen-bar:dock-expand',
  dockCollapse: 'orsus-screen-bar:dock-collapse',
  dockHold: 'orsus-screen-bar:dock-hold',
} as const

/** First-use onboarding visibility state synchronized between main process, Settings, and bar. */
export interface ScreenBarFirstUseState {
  readonly completed: boolean
  readonly show: boolean
}

/** Public speech provider metadata pushed to the bar for cloud-speech badge display. */
export interface ScreenBarVoiceProviderInfo {
  readonly id: string
  readonly name: string
  readonly location: 'host-local' | 'cloud'
}

/** Live streaming voice transcript, readiness, or provider event pushed from Host to the bar renderer. */
export type ScreenBarVoiceEvent =
  | { readonly kind: 'provider'; readonly provider: ScreenBarVoiceProviderInfo }
  | {
    readonly kind: 'readiness'
    readonly phase: ScreenSpeechReadinessPhase
    readonly completedBytes?: number
    readonly totalBytes?: number
    readonly message?: string
  }
  | { readonly kind: 'speech-start' }
  | { readonly kind: 'partial'; readonly text: string }
  | { readonly kind: 'speech-end' }
  | { readonly kind: 'final'; readonly text: string; readonly startMs: number; readonly endMs: number }
  | {
    readonly kind: 'error'
    readonly code: string
    readonly message: string
    readonly text?: string
    readonly detail?: string
    readonly sessionId?: string
  }

/** Stream defaults transferred alongside an `AudioWorklet` `MessagePort`. */
export interface ScreenBarAudioPortConfig {
  readonly streamId: number
  readonly sampleRate: ScreenAudioSampleRate
  readonly channels: number
}

/** Minimal `ipcRenderer` surface used by {@link createScreenBarPreloadApi}. */
export interface ScreenBarIpcRenderer {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  send(channel: string, ...args: unknown[]): void
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
  off(channel: string, listener: (event: unknown, ...args: unknown[]) => void): void
  postMessage?(channel: string, message: unknown, transfer?: MessagePort[]): void
}

/** Extended sandboxed bridge preserving the exact `{ screen: { state, command }, audio: { frames } }` top-level structure. */
export interface ScreenBarExtendedPreloadApi extends ScreenBarPreloadApi {
  readonly screen: {
    readonly state: ScreenBarPreloadApi['screen']['state'] & {
      setContentHeight(sheetHeight: number): void
      requestFocus(): Promise<boolean>
      getPermissions(): Promise<ScreenPermissionsReport>
      subscribePermissions(listener: (report: ScreenPermissionsReport) => void): () => void
      setPermissionsSheetVisible(visible: boolean): void
      getFirstUse(): Promise<ScreenBarFirstUseState>
      subscribeFirstUse(listener: (state: ScreenBarFirstUseState) => void): () => void
      subscribeVoice(listener: (event: ScreenBarVoiceEvent) => void): () => void
      subscribeReply(listener: (reply: ScreenReplyWire | undefined) => void): () => void
      setOrbMode(orbMode: boolean): void
      /** Open the bar from its icon now. */
      expandDock(): void
      /** Rest the open bar as its icon now when it is already collapsed explicitly. */
      collapseDock(): void
      /** Keep the open bar from resting as its icon while the person types, drags, or speaks. */
      setDockHold(held: boolean): void
    }
    readonly command: ScreenBarPreloadApi['screen']['command'] & {
      openPermissionSettings(kind: ScreenPermissionKind): Promise<ScreenPermissionsReport>
      promptPermission(kind: ScreenPermissionKind): Promise<ScreenPermissionsReport>
      refreshPermissions(): Promise<ScreenPermissionsReport>
      revealApp(): Promise<ScreenPermissionsReport>
      relaunchApp(): Promise<ScreenPermissionsReport>
      /** Copy text through the main process, which needs no keyboard focus in the bar. */
      copyText(text: string): Promise<void>
      /** Open an `http`, `https`, or `mailto` address outside Orsus. */
      openLink(url: string): Promise<void>
      completeFirstUse(): Promise<void>
      showFirstUseAgain(): Promise<void>
      dragMove(screenX: number, grabOffsetX: number): void
      dragEnd(screenX: number, grabOffsetX: number): Promise<ScreenBarSnapPosition>
    }
  }
  readonly audio: {
    readonly frames: ScreenBarPreloadApi['audio']['frames'] & {
      attachPort(port: MessagePort, config?: ScreenBarAudioPortConfig): void
    }
  }
}

function toBinaryAudioBytes(frame: ArrayBuffer | Int16Array): Uint8Array {
  if (frame instanceof Int16Array) {
    return new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)
  }
  return new Uint8Array(frame)
}

interface PortFramePayload {
  readonly metadata: ScreenAudioFrameMetadata
  readonly pcm: ArrayBuffer | Int16Array
}

function isPortFramePayload(value: unknown): value is PortFramePayload {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.metadata === 'object'
    && record.metadata !== null
    && (record.pcm instanceof Int16Array || record.pcm instanceof ArrayBuffer)
}

/**
 * Construct the narrow screen-bar renderer API over an IPC transport.
 * Preserves `{ screen: { state, command }, audio: { frames } }` keys while exposing permissions,
 * first-use onboarding, streaming voice events, and zero-copy `MessagePort` audio transfer.
 * @param ipc - Electron `ipcRenderer` implementation.
 * @returns Strictly scoped {@link ScreenBarExtendedPreloadApi}.
 */
export function createScreenBarPreloadApi(ipc: ScreenBarIpcRenderer = ipcRenderer): ScreenBarExtendedPreloadApi {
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
        setContentHeight: (sheetHeight: number) => {
          ipc.send(SCREEN_BAR_IPC.contentHeight, sheetHeight)
        },
        requestFocus: () => ipc.invoke(SCREEN_BAR_EXTENDED_IPC.focusRequest) as Promise<boolean>,
        getPermissions: () => ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsGet) as Promise<ScreenPermissionsReport>,
        subscribePermissions: (listener) => {
          const handle = (_event: unknown, report: unknown): void => {
            listener(report as ScreenPermissionsReport)
          }
          ipc.on(SCREEN_BAR_EXTENDED_IPC.permissionsChanged, handle)
          return () => { ipc.off(SCREEN_BAR_EXTENDED_IPC.permissionsChanged, handle) }
        },
        setPermissionsSheetVisible: (visible: boolean) => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.permissionsPoll, visible)
        },
        getFirstUse: () => ipc.invoke(SCREEN_BAR_EXTENDED_IPC.firstUse, { action: 'get' }) as Promise<ScreenBarFirstUseState>,
        subscribeFirstUse: (listener) => {
          const handle = (_event: unknown, state: unknown): void => {
            listener(state as ScreenBarFirstUseState)
          }
          ipc.on(SCREEN_BAR_EXTENDED_IPC.firstUseChanged, handle)
          return () => { ipc.off(SCREEN_BAR_EXTENDED_IPC.firstUseChanged, handle) }
        },
        subscribeVoice: (listener) => {
          const handle = (_event: unknown, voiceEvent: unknown): void => {
            listener(voiceEvent as ScreenBarVoiceEvent)
          }
          ipc.on(SCREEN_BAR_EXTENDED_IPC.voiceEvent, handle)
          return () => { ipc.off(SCREEN_BAR_EXTENDED_IPC.voiceEvent, handle) }
        },
        subscribeReply: (listener) => {
          const handle = (_event: unknown, reply: unknown): void => {
            listener((reply ?? undefined) as ScreenReplyWire | undefined)
          }
          ipc.on(SCREEN_BAR_EXTENDED_IPC.reply, handle)
          return () => { ipc.off(SCREEN_BAR_EXTENDED_IPC.reply, handle) }
        },
        setOrbMode: (orbMode: boolean) => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.orbMode, orbMode)
        },
        expandDock: () => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.dockExpand)
        },
        collapseDock: () => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.dockCollapse)
        },
        setDockHold: (held: boolean) => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.dockHold, held)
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
        approve: (approvalId: string, scope?: ScreenReviewScope) => sendCommand(
          scope === undefined ? { action: 'approve', approvalId } : { action: 'approve', approvalId, scope },
        ),
        deny: approvalId => sendCommand({ action: 'deny', approvalId }),
        answerQuestion: (questionId: string, answers: readonly ScreenQuestionItemAnswerWire[]) =>
          sendCommand({ action: 'answerQuestion', questionId, answers }),
        prepareSpeech: () => sendCommand({ action: 'prepareSpeech' }),
        cancelSpeechPreparation: () => sendCommand({ action: 'cancelSpeechPreparation' }),
        continueNow: () => sendCommand({ action: 'continueNow' }),
        askAgain: () => sendCommand({ action: 'askAgain' }),
        snapPosition: (position: ScreenBarSnapPosition) => sendCommand({ action: 'snapPosition', position }),
        openPermissionSettings: kind =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsAction, { action: 'open-settings', kind }) as Promise<ScreenPermissionsReport>,
        promptPermission: kind =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsAction, { action: 'prompt', kind }) as Promise<ScreenPermissionsReport>,
        refreshPermissions: () =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsAction, { action: 'refresh' }) as Promise<ScreenPermissionsReport>,
        revealApp: () =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsAction, { action: 'reveal-app' }) as Promise<ScreenPermissionsReport>,
        relaunchApp: () =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.permissionsAction, { action: 'relaunch' }) as Promise<ScreenPermissionsReport>,
        copyText: async (text: string) => {
          await ipc.invoke(SCREEN_BAR_EXTENDED_IPC.answerAction, { action: 'copy', text })
        },
        openLink: async (url: string) => {
          await ipc.invoke(SCREEN_BAR_EXTENDED_IPC.answerAction, { action: 'open', url })
        },
        completeFirstUse: async () => {
          await ipc.invoke(SCREEN_BAR_EXTENDED_IPC.firstUse, { action: 'complete' })
        },
        showFirstUseAgain: async () => {
          await ipc.invoke(SCREEN_BAR_EXTENDED_IPC.firstUse, { action: 'reset' })
        },
        dragMove: (screenX: number, grabOffsetX: number) => {
          ipc.send(SCREEN_BAR_EXTENDED_IPC.dragMove, { screenX, grabOffsetX })
        },
        dragEnd: (screenX: number, grabOffsetX: number) =>
          ipc.invoke(SCREEN_BAR_EXTENDED_IPC.dragEnd, { screenX, grabOffsetX }) as Promise<ScreenBarSnapPosition>,
      },
    },
    audio: {
      frames: {
        send: (frame: ArrayBuffer | Int16Array, metadata: ScreenAudioFrameMetadata) => {
          ipc.send(SCREEN_BAR_IPC.audioFrame, metadata, toBinaryAudioBytes(frame))
        },
        attachPort: (port: MessagePort, config?: ScreenBarAudioPortConfig) => {
          if (typeof ipc.postMessage === 'function') {
            try {
              ipc.postMessage(SCREEN_BAR_EXTENDED_IPC.audioPort, config ?? {}, [port])
              return
            } catch (error) {
              // Only a live port can deliver frames locally if transfer fails.
              if (typeof (port as Partial<MessagePort>).addEventListener !== 'function') {
                throw error
              }
            }
          }
          port.onmessage = (event: MessageEvent<unknown>) => {
            if (!isPortFramePayload(event.data)) return
            ipc.send(SCREEN_BAR_IPC.audioFrame, event.data.metadata, toBinaryAudioBytes(event.data.pcm))
          }
          if (typeof port.start === 'function') port.start()
        },
      },
    },
  }
}

/**
 * Expose binary IPC to the isolated renderer. Its worklet port belongs to a different JavaScript world.
 * @param ipc - transport owned by the screen bar preload.
 * @returns state, commands and the frame sender used for both audio and end-of-stream packets.
 */
export function createIsolatedScreenBarApi(ipc: ScreenBarIpcRenderer): Pick<ScreenBarExtendedPreloadApi, 'screen'> & Pick<ScreenBarPreloadApi, 'audio'> {
  const { screen, audio } = createScreenBarPreloadApi(ipc)
  return { screen, audio: { frames: { send: audio.frames.send } } }
}

if (typeof location !== 'undefined'
  && location.protocol === 'orsus-app:'
  && location.hostname === SCREEN_BAR_HOST
  && process.isMainFrame) {
  contextBridge.exposeInMainWorld('orsusScreenBar', createIsolatedScreenBarApi(ipcRenderer))
}
