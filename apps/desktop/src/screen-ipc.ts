/** Private IPC channel names and sandboxed preload interfaces for the screen bar and overlay windows. */

import type {
  ScreenAudioFrameMetadata,
  ScreenBarSnapPosition,
  ScreenLiveActivityWire,
  ScreenReplyWire,
  ScreenOverlayActivity,
  ScreenQuestionItemAnswerWire,
  ScreenReviewScope,
  ScreenState,
  ScreenVoiceProviderWire,
  ScreenVoiceReadinessEventWire,
} from './host-protocol.ts'

/** Origin hostname serving the screen bar document over `orsus-app://`. */
export const SCREEN_BAR_HOST = 'screen-bar'

/** Origin hostname serving the click-through overlay canvas over `orsus-app://`. */
export const SCREEN_OVERLAY_HOST = 'screen-overlay'

/** Canonical screen bar document URL served by the Electron shell protocol handler. */
export const SCREEN_BAR_URL = `orsus-app://${SCREEN_BAR_HOST}/index.html`

/** Canonical screen overlay document URL served by the Electron shell protocol handler. */
export const SCREEN_OVERLAY_URL = `orsus-app://${SCREEN_OVERLAY_HOST}/index.html`

/** Private IPC channels dedicated exclusively to the screen bar window. */
export const SCREEN_BAR_IPC = {
  stateGet: 'orsus-screen-bar:state-get',
  stateChanged: 'orsus-screen-bar:state-changed',
  command: 'orsus-screen-bar:command',
  audioFrame: 'orsus-screen-bar:audio-frame',
  contentHeight: 'orsus-screen-bar:content-height',
} as const

/** Private IPC channels dedicated exclusively to the screen overlay windows. */
export const SCREEN_OVERLAY_IPC = {
  update: 'orsus-screen-overlay:update',
} as const

/** Snapshot delivered to the screen bar renderer. */
export interface ScreenBarStateSnapshot {
  /** UI dictionary selected by Desktop, including changes made while the bar is open. */
  readonly locale?: 'en' | 'zh'
  readonly sessionId?: string
  readonly displayId?: number
  readonly visible: boolean
  readonly snapPosition: ScreenBarSnapPosition
  readonly state: ScreenState
  readonly orbMode?: boolean
  /** Whether the bar rests as its icon, collapsed explicitly or because the pointer is elsewhere. */
  readonly docked: boolean
  readonly agentName?: string
  readonly stopHint?: boolean
  readonly shortcutLabel?: string
  readonly voiceProvider?: ScreenVoiceProviderWire
  readonly speechReadiness?: ScreenVoiceReadinessEventWire
  /** Latest task, thought, and operation of the bound work Session. */
  readonly live?: ScreenLiveActivityWire
  /** What the agent says in the current turn; it stays after the turn ended. */
  readonly reply?: ScreenReplyWire
}

/** Narrow sandboxed API exposed by `screen-bar-preload.ts` to the bar renderer. */
export interface ScreenBarPreloadApi {
  readonly screen: {
    readonly state: {
      get(): Promise<ScreenBarStateSnapshot>
      subscribe(listener: (snapshot: ScreenBarStateSnapshot) => void): () => void
    }
    readonly command: {
      send(text: string): Promise<void>
      stop(): Promise<void>
      pin(pinned: boolean): Promise<void>
      hide(): Promise<void>
      show(): Promise<void>
      openConversation(sessionId?: string): Promise<void>
      newTask(): Promise<void>
      approve(approvalId: string, scope?: ScreenReviewScope): Promise<void>
      deny(approvalId: string): Promise<void>
      answerQuestion(questionId: string, answers: readonly ScreenQuestionItemAnswerWire[]): Promise<void>
      prepareSpeech(): Promise<void>
      cancelSpeechPreparation(): Promise<void>
      continueNow(): Promise<void>
      askAgain(): Promise<void>
      snapPosition(position: ScreenBarSnapPosition): Promise<void>
    }
  }
  readonly audio: {
    readonly frames: {
      send(this: void, frame: ArrayBuffer | Int16Array, metadata: ScreenAudioFrameMetadata): void
    }
  }
}

/** Compact update payload pushed to one display's overlay canvas renderer. */
export interface ScreenOverlayUpdatePayload {
  readonly displayId: number
  readonly scaleFactor: number
  readonly state: ScreenState
  readonly activity: ScreenOverlayActivity
}

/** Narrow sandboxed API exposed by `screen-overlay-preload.ts` to the overlay canvas renderer. */
export interface ScreenOverlayPreloadApi {
  subscribe(listener: (payload: ScreenOverlayUpdatePayload) => void): () => void
}
