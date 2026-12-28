/**
 * Browser-safe vocabulary for `@moonweaveai/orsus-client-ui-screen-bar`:
 * floating bar states, review card evidence, live OS permissions, streaming voice events,
 * preload bridge interfaces, and validated timing configuration types.
 * @module @moonweaveai/orsus-client-ui-screen-bar/types
 */

import type { ComputerActApprovalPayload } from '@moonweaveai/orsus-user-approval/types'

/** Supported mono PCM-16 input sample rates in Hz for real-time streaming recognition. */
export type SpeechSampleRate = 16000 | 24000 | 48000

/** Horizontal snap positions remembered per display for the floating 560 px pill. */
export type ScreenBarSnapPosition = 'left' | 'center' | 'right'

/** Active interaction input mode in `ready`, `teaching`, or mid-run steering. */
export type ScreenBarInputMode = 'voice' | 'text'

/** One numbered visual annotation target reported during `teaching`. */
export interface ScreenBarMark {
  /** 1-based display index matching the numbered circle drawn on screen. */
  readonly n: number
  /** Left coordinate in display points. */
  readonly x: number
  /** Top coordinate in display points. */
  readonly y: number
  /** Width in display points. */
  readonly width: number
  /** Height in display points. */
  readonly height: number
  /** Concise label naming the targeted control or step. */
  readonly label: string
}

/** Concise active-step caption shown in the pill while the agent works. */
export interface ScreenBarStepCaption {
  /** Short action description shown in the bar. */
  readonly label: string
  /** Optional secondary detail such as the target application. */
  readonly detail?: string
  /** Optional 1-based index of the current step in this run. */
  readonly stepIndex?: number
}

/** One clickable starter suggestion shown in the `ready` sheet below the pill. */
export interface ScreenBarSuggestion {
  /** Stable identifier for React keys and selection callbacks. */
  readonly id: string
  /** Whether this suggestion demonstrates teaching or starts acting immediately. */
  readonly kind: 'teach' | 'do'
  /** Prompt text submitted when the person clicks this suggestion. */
  readonly prompt: string
}

/** One spoken or steered utterance echoed briefly inside the `working` bar. */
export interface ScreenBarHeardEcho {
  /** Who spoke or replied (`'user'` or `'agent'`). */
  readonly speaker: 'user' | 'agent'
  /** Concise utterance text echoed in the pill. */
  readonly text: string
}

/** Kind of the latest computer operation, derived from the `cua` method so each surface names it in its own language. */
export type ScreenBarOperationKind =
  | 'click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'move'
  | 'drag'
  | 'open'
  | 'focus'
  | 'capture'
  | 'wait'
  | 'command'
  | 'page'
  | 'ask'
  | 'look'
  | 'select'
  | 'other'

/** Latest computer operation of the working agent. */
export interface ScreenBarOperation {
  readonly kind: ScreenBarOperationKind
  /** Accessible label of the targeted control, when the provider resolved one. */
  readonly target?: string
}

/**
 * Latest progress of the agent on this computer, shown under the bar and inside the Orsus window.
 * Each text is whitespace-collapsed and clipped to the configured `liveTextMaxChars`.
 */
export interface ScreenBarLiveActivity {
  /** Request the person sent from the bar for the current task. */
  readonly task?: string
  /** End of the latest user-visible assistant text. */
  readonly thought?: string
  /** Latest computer operation. */
  readonly operation?: ScreenBarOperation
  /** Small copy of the screenshot the latest operation returned, as a `data:` URL. */
  readonly picture?: { readonly id: string; readonly url: string }
}

/** Review evidence presented in the attached review card beneath the floating pill. */
export interface ScreenBarReviewCardData {
  /** Approval request identifier shared with the Human Inbox. */
  readonly approvalId: string
  /** One-line confirmation question (for example `"Send to Yuki, cc Sam?"`). */
  readonly question: string
  /** Optional target application name (for example `"Mail"`). */
  readonly appName?: string
  /** Optional accessible label of the targeted button or control. */
  readonly targetLabel?: string
  /** Optional data URL or attachment URL for the zoomed crop around the target. */
  readonly cropImageUrl?: string
  /** Agent-supplied summary of external effects (`"What goes out"`). */
  readonly whatGoesOut: ComputerActApprovalPayload['whatGoesOut']
  /** True when the current human actor may decide this approval; false shows the locked notice. */
  readonly canDecide: boolean
  /** Optional display name of the non-approving viewer shown in the locked notice. */
  readonly viewerName?: string
  /** Optional normalized horizontal target center `[0, 1]` used to dodge the review bar away from the marked control. */
  readonly targetCenterRatioX?: number
  /** Optional K02 target digest pinned when this review opened. */
  readonly targetDigest?: string
  /** Optional K02 policy revision pinned when this review opened. */
  readonly policyRevision?: number
  /** Optional K02 resource version pinned when this review opened. */
  readonly resourceVersion?: number
}

/** One verification check row displayed in the `finished` sheet. */
export interface ScreenBarFinishedCheck {
  /** Stable identifier for the check row. */
  readonly id: string
  /** Verified outcome line reported by the agent. */
  readonly text: string
}

/** Discriminated state rendered by the floating full-screen control bar. */
export type ScreenBarState =
  | { readonly kind: 'idle' }
  | {
    readonly kind: 'ready'
    readonly inputMode?: ScreenBarInputMode
    readonly suggestions?: readonly ScreenBarSuggestion[]
  }
  | {
    readonly kind: 'teaching'
    readonly marks: readonly ScreenBarMark[]
    readonly question?: string
    readonly answer?: string
    readonly followUpPrompt?: string
    readonly inputMode?: ScreenBarInputMode
  }
  | {
    readonly kind: 'working'
    readonly step?: ScreenBarStepCaption
    readonly stepCount?: number
    readonly heardEcho?: ScreenBarHeardEcho
  }
  | {
    readonly kind: 'paused'
    readonly by: 'mouse' | 'keyboard' | 'manual'
    readonly pinned: boolean
    readonly since: number
    readonly resumeAfterMs?: number
  }
  | {
    readonly kind: 'review'
    readonly approval: string
    readonly review?: ScreenBarReviewCardData
  }
  | {
    readonly kind: 'finished'
    readonly outcome: 'done' | 'stopped' | 'failed'
    readonly summary?: string
    readonly unverifiedInputNotice?: string
    readonly checks?: readonly ScreenBarFinishedCheck[]
  }

/** Cross-platform OS permission identifiers displayed in the first-use sheet. */
export type ScreenBarPermissionKind = 'screen-recording' | 'accessibility' | 'input-monitoring' | 'microphone'

/** Normalized OS authorization state for one permission row. */
export type ScreenBarPermissionStatus =
  | 'granted'
  | 'denied'
  | 'not-determined'
  | 'restricted'
  | 'not-required'
  | 'unknown'

/** Single permission row returned by the desktop permission probe. */
export interface ScreenBarPermissionEntry {
  readonly kind: ScreenBarPermissionKind
  readonly status: ScreenBarPermissionStatus
  readonly required: boolean
  readonly settingsUrl?: string
  readonly detail?: string
  /** macOS: an earlier build of Orsus was allowed but this build is not; the old Settings entry must be removed and added again. */
  readonly stale?: boolean
  /** macOS diagnostic from the native helper; never used to decide whether Orsus may proceed. */
  readonly helperStatus?: ScreenBarPermissionStatus
}

/** Windows UIPI target-elevation status when an elevated window blocks input. */
export interface ScreenBarWindowsElevationStatus {
  readonly processElevated: boolean
  readonly targetElevated: boolean
  readonly uipiBlocked: boolean
  readonly notice?: string
}

/** Availability of Linux XDG Desktop Portal interfaces. */
export interface ScreenBarLinuxPortalAvailability {
  readonly globalShortcuts: boolean
  readonly screenCast: boolean
  readonly remoteDesktop: boolean
}

/** Platform-specific OS permissions report pushed by `apps/desktop/src/screen-permissions.ts`. */
export type ScreenBarPermissionsReport =
  | {
    readonly platform: 'darwin'
    readonly status: 'ready' | 'missing-permissions'
    readonly permissions: readonly ScreenBarPermissionEntry[]
    /** Absolute path of the running Orsus `.app` the person must allow in System Settings. */
    readonly appBundlePath?: string
  }
  | {
    readonly platform: 'win32'
    readonly status: 'not-required'
    readonly message: 'nothing to grant'
    readonly permissions: readonly ScreenBarPermissionEntry[]
    readonly elevation?: ScreenBarWindowsElevationStatus
  }
  | {
    readonly platform: 'linux'
    readonly status: 'ready' | 'degraded' | 'unavailable'
    readonly sessionType: 'x11' | 'wayland' | 'unknown'
    readonly portals: ScreenBarLinuxPortalAvailability
    readonly permissions: readonly ScreenBarPermissionEntry[]
    readonly notice?: string
  }
  | {
    readonly platform: 'unsupported'
    readonly status: 'unavailable'
    readonly message: string
    readonly permissions: readonly ScreenBarPermissionEntry[]
  }

/** Public speech provider facts surfaced to the bar so cloud speech shows its indicator badge. */
export interface ScreenBarSpeechProviderMeta {
  /** Provider identifier reported by Host speech recognition. */
  readonly id: string
  /** Display name of the active speech provider. */
  readonly name: string
  /** Whether recognition runs locally on the Host or via a cloud endpoint. */
  readonly location: 'host-local' | 'cloud'
}

/** Incremental recognition event emitted by a Host streaming speech provider. */
export type ScreenBarSpeechStreamEvent =
  | { readonly kind: 'speech-start' }
  | { readonly kind: 'partial'; readonly text: string }
  | { readonly kind: 'speech-end' }
  | { readonly kind: 'final'; readonly text: string; readonly startMs: number; readonly endMs: number }

/** Structural streaming speech handle compatible with `ctx.speechToText.openStream`. */
export interface ScreenBarSpeechStream extends AsyncDisposable {
  /** Feed one mono signed 16-bit PCM frame at the stream's resolved sample rate. */
  push(frame: Int16Array): void
  /** Signal end of caller audio so pending speech flushes to a final event. */
  finish(): void
  /** Incremental recognition events produced until finish, disposal, or cancellation. */
  readonly results: AsyncIterable<ScreenBarSpeechStreamEvent>
}

/** Caller streaming selection passed to `resolveStream`. */
export interface ScreenBarSpeechStreamRequest {
  /** Optional language hint. */
  readonly language?: string
  /** Optional explicit provider identifier override. */
  readonly providerId?: string
  /** Mono PCM-16 input sample rate in Hz. */
  readonly sampleRate: SpeechSampleRate
}

/** Resolved streaming selection pinning the provider metadata, language, and sample rate. */
export interface ScreenBarSpeechStreamSpec {
  /** Resolved language hint. */
  readonly language: string
  /** Resolved mono PCM-16 input sample rate in Hz. */
  readonly sampleRate: SpeechSampleRate
  /** Registered provider metadata facade. */
  readonly provider: { readonly info: ScreenBarSpeechProviderMeta }
}

/** Live voice recognition event delivered from Host `ctx.speechToText.openStream` to the bar. */
export type ScreenBarVoiceEvent =
  | { readonly kind: 'provider'; readonly provider: ScreenBarSpeechProviderMeta }
  | { readonly kind: 'speech-start' }
  | { readonly kind: 'partial'; readonly text: string }
  | { readonly kind: 'speech-end' }
  | { readonly kind: 'final'; readonly text: string; readonly startMs: number; readonly endMs: number }
  /**
   * `text` carries an instruction that did not reach the agent. `code` may name a reason of the notices table, with
   * `detail` as the technical text shown on request.
   */
  | {
    readonly kind: 'error'
    readonly code: string
    readonly message: string
    readonly text?: string
    readonly detail?: string
    /** Work Session holding the screen, for the reason `busy`. */
    readonly sessionId?: string
  }

/** Metadata attached to each binary PCM-S16LE audio frame sent to the desktop preload. */
export interface ScreenBarAudioFrameMetadata {
  readonly streamId: number
  readonly sequence: number
  readonly sampleRate: SpeechSampleRate
  readonly channels: number
  readonly endOfStream?: boolean
}

/** Optional stream defaults supplied when transferring an `AudioWorklet` `MessagePort`. */
export interface ScreenBarAudioPortConfig {
  readonly streamId: number
  readonly sampleRate: SpeechSampleRate
  readonly channels: number
}

/** First-use onboarding visibility state synchronized between main process, Settings, and bar. */
export interface ScreenBarFirstUseState {
  readonly completed: boolean
  readonly show: boolean
}

/** State snapshot mirrored from the Electron bar window preload into the bar UI. */
export interface ScreenBarStateSnapshot {
  /** Resolved Desktop UI dictionary for both initial and live snapshots. */
  readonly locale?: 'en' | 'zh'
  readonly sessionId?: string
  readonly displayId?: number
  readonly visible: boolean
  readonly snapPosition: ScreenBarSnapPosition
  readonly state: ScreenBarState
  /** Set when the person or Host collapsed the bar to its icon. */
  readonly orbMode?: boolean
  /**
   * Whether the bar rests as its icon, collapsed explicitly or because the pointer is elsewhere. When absent, the
   * icon follows `orbMode`.
   */
  readonly docked?: boolean
  readonly stopHint?: boolean
  readonly stopHintExpiresAt?: number
  readonly agentName?: string
  readonly agentId?: string
  readonly shortcutLabel?: string
  readonly voiceProvider?: ScreenBarSpeechProviderMeta
  /** Latest task, thought, and operation of the bound work Session. */
  readonly live?: ScreenBarLiveActivity
}

/** Sandboxed preload bridge exposed on `window.orsusScreenBar` or injected in tests. */
export interface ScreenBarPreloadBridge {
  readonly screen: {
    readonly state: {
      get(): Promise<ScreenBarStateSnapshot>
      subscribe(listener: (snapshot: ScreenBarStateSnapshot) => void): () => void
      setContentHeight?(sheetHeight: number): void
      requestFocus?(): Promise<boolean>
      getPermissions?(): Promise<ScreenBarPermissionsReport>
      subscribePermissions?(listener: (report: ScreenBarPermissionsReport) => void): () => void
      setPermissionsSheetVisible?(visible: boolean): void
      getFirstUse?(): Promise<ScreenBarFirstUseState>
      subscribeFirstUse?(listener: (state: ScreenBarFirstUseState) => void): () => void
      subscribeVoice?(listener: (event: ScreenBarVoiceEvent) => void): () => void
      setOrbMode?(orbMode: boolean): void
      /** Open the bar from its icon now. */
      expandDock?(): void
      /** Rest the open bar as its icon now when it is already collapsed explicitly. */
      collapseDock?(): void
      /** Keep the open bar from resting as its icon while the person types, drags, or speaks. */
      setDockHold?(held: boolean): void
    }
    readonly command: {
      send(text: string): Promise<void>
      stop(): Promise<void>
      pin(pinned: boolean): Promise<void>
      hide(): Promise<void>
      show(): Promise<void>
      openConversation(sessionId?: string): Promise<void>
      newTask(): Promise<void>
      approve(approvalId: string): Promise<void>
      deny(approvalId: string): Promise<void>
      snapPosition(position: ScreenBarSnapPosition): Promise<void>
      dragMove?(screenX: number, grabOffsetX: number): void
      dragEnd?(screenX: number, grabOffsetX: number): Promise<ScreenBarSnapPosition>
      openPermissionSettings?(kind: ScreenBarPermissionKind): Promise<ScreenBarPermissionsReport>
      promptPermission?(kind: ScreenBarPermissionKind): Promise<ScreenBarPermissionsReport>
      refreshPermissions?(): Promise<ScreenBarPermissionsReport>
      revealApp?(): Promise<ScreenBarPermissionsReport>
      relaunchApp?(): Promise<ScreenBarPermissionsReport>
      completeFirstUse?(): Promise<void>
      showFirstUseAgain?(): Promise<void>
    }
  }
  readonly audio: {
    readonly frames: {
      send(this: void, frame: ArrayBuffer | Int16Array, metadata: ScreenBarAudioFrameMetadata): void
      attachPort?(port: MessagePort, config?: ScreenBarAudioPortConfig): void
    }
  }
}

/** Validated timing and audio parameters resolved from package configuration. */
export interface ResolvedScreenBarConfig {
  /** Milliseconds an interim partial must stay unchanged before speculative start fires (default 600). */
  readonly speculativeStableMs: number
  /** Minimum trimmed characters required before a stable partial starts speculatively (default 6). */
  readonly speculativeMinChars: number
  /** RMS ceiling below which voice energy is considered settled for speculative start (default 0.045). */
  readonly speculativeEnergyCeiling: number
  /** Waveform redraw frequency in frames per second during active voice capture (default 30). */
  readonly waveformFps: number
  /** Stillness auto-resume countdown duration in milliseconds during `paused` (default 2500). */
  readonly pauseResumeMs: number
  /** Double-Escape stop chord window in milliseconds (default 1000). */
  readonly stopChordMs: number
  /** Hold threshold in milliseconds distinguishing push-to-talk from toggle on `⌘D` (default 280). */
  readonly pushToTalkHoldMs: number
  /** Duration in milliseconds that `"You: …"` echo stays visible after voice/steering input (default 2000). */
  readonly heardEchoMs: number
  /** Live permission re-check interval in milliseconds while the onboarding sheet is visible (default 1000). */
  readonly permissionsPollMs: number
  /** Target streaming audio sample rate in Hz (default 16000). */
  readonly audioSampleRate: SpeechSampleRate
  /** Target streaming audio frame duration in milliseconds (default 20). */
  readonly audioFrameMs: number
  /** Default agent display name when a snapshot omits `agentName`. */
  readonly defaultAgentName: string
  /** Most characters of each live task or thought text sent to the bar and the Orsus window (default 280). */
  readonly liveTextMaxChars: number
  /** Longest wait in milliseconds for screen control to finish starting before the bar says why it cannot (default 30000). */
  readonly screenReadyWaitMs: number
  /** How long the agent for this computer may take to get ready. */
  readonly agentReadyWaitMs: number
  /** Optional streaming speech-to-text provider identifier passed to `ctx.speechToText.resolveStream`. */
  readonly speechProviderId?: string
}

/** Optional overrides supplied to `resolveScreenBarConfig`. */
export type ScreenBarConfigInput = Partial<ResolvedScreenBarConfig>
