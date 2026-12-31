/** Release metadata, typed screen-session and agent-tab IPC messages, and binary PCM audio framing for the Desktop Host protocol. */

/** Lifecycle protocol generation recorded in Desktop release metadata. */
export const DESKTOP_HOST_PROTOCOL_VERSION = 4 as const

/** Supported full-screen shortcut identifiers forwarded from Electron main to the Host. */
export type ScreenShortcutId = 'toggle-bar' | 'escape'

/** All full-screen session lifecycle state discriminants, including `idle` when no session is open. */
export type ScreenSessionStateKind = 'idle' | 'ready' | 'teaching' | 'working' | 'paused' | 'review' | 'finished'

/** Horizontal snap positions remembered per display for the floating screen bar. */
export type ScreenBarSnapPosition = 'left' | 'center' | 'right'

/** One numbered visual annotation mark drawn by the overlay during teach mode. */
export interface ScreenMark {
  readonly n: number
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly label: string
}

/** One active-step caption displayed by the screen bar while the agent works. */
export interface ScreenStepCaption {
  readonly label: string
  readonly detail?: string
  readonly stepIndex?: number
}

/** Scope choice offered when approving a review card in the docked bar. */
export type ScreenReviewScope = 'once' | 'session' | 'always'

/** Placement of a question option in the docked review card. */
export type ScreenReviewOptionPlacement = 'row' | 'primary' | 'decline' | 'more'

/** Selectable option rendered on a question review card. */
export interface ScreenReviewOption {
  /** Value submitted in `selected` when chosen. */
  readonly value: string
  /** Localized label displayed on the card. */
  readonly label: string
  /** Optional localized one-line description under the label. */
  readonly description?: string
  /** Optional footer or overflow placement for permission-style questions. */
  readonly placement?: ScreenReviewOptionPlacement
}

/** One question step when a `user-questions/request` batch contains multiple questions. */
export interface ScreenReviewQuestionStep {
  readonly id: string
  readonly title: string
  readonly details?: string
  readonly multiSelect?: boolean
  readonly allowCustom?: boolean
  readonly options: readonly ScreenReviewOption[]
}

/** Queue position (`1`-based `index` of `total`) of the active review card. */
export interface ScreenReviewQueuePosition {
  readonly index: number
  readonly total: number
}

/** Localized approval or question review card delivered to the docked screen bar. */
export interface ScreenReviewItemCard {
  readonly id: string
  readonly kind: 'approval' | 'question'
  readonly title: string
  readonly app?: string
  readonly object?: string
  readonly command?: string
  readonly recipients?: readonly string[]
  readonly fileName?: string
  readonly warning?: string
  readonly details?: string
  readonly scopes: readonly ScreenReviewScope[]
  readonly queue: ScreenReviewQueuePosition
  readonly options?: readonly ScreenReviewOption[]
  readonly questions?: readonly ScreenReviewQuestionStep[]
  readonly questionItemId?: string
  readonly multiSelect?: boolean
  readonly allowCustom?: boolean
  readonly cropImageUrl?: string
  readonly targetCenterRatioX?: number
  readonly approvalId?: string
  readonly canDecide?: boolean
  readonly viewerName?: string
}

/** Legacy computer-action review card accepted by older Desktop window fixtures. */
export interface LegacyScreenReviewCard {
  readonly approvalId: string
  readonly question: string
  readonly appName?: string
  readonly targetLabel?: string
  readonly whatGoesOut: {
    readonly summary: string
    readonly recipients?: readonly string[]
    readonly fileName?: string
    readonly recipientFromUntrustedPage?: boolean
  }
  readonly canDecide: boolean
  readonly viewerName?: string
  readonly targetCenterRatioX?: number
}

/** Review evidence attached to the active `review` screen state. */
export type ScreenReviewCard = ScreenReviewItemCard | LegacyScreenReviewCard

/** Snapshot of the full-screen session state mirrored to the bar, overlay, tray, and shortcut manager. */
export type ScreenState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'ready'; readonly inputMode?: 'voice' | 'text' }
  | {
    readonly kind: 'teaching'
    readonly marks: readonly ScreenMark[]
    readonly inputMode?: 'voice' | 'text'
    readonly question?: string
    readonly answer?: string
    readonly followUpPrompt?: string
  }
  | { readonly kind: 'working'; readonly step?: ScreenStepCaption }
  | {
    readonly kind: 'paused'
    readonly by: 'mouse' | 'keyboard' | 'manual'
    readonly pinned: boolean
    readonly since: number
    readonly resumeAfterMs?: number
  }
  | { readonly kind: 'review'; readonly approval: string; readonly review?: ScreenReviewCard }
  | {
    readonly kind: 'finished'
    readonly outcome: 'done' | 'stopped' | 'failed'
    readonly summary?: string
    readonly failure?: ScreenFailureWire
    readonly unverifiedInputNotice?: string
  }

/** Why a turn ended before the agent was done; the bar has its own words for each kind. */
export interface ScreenFailureWire {
  readonly kind: 'error' | 'step-cap' | 'max-tokens' | 'blocked' | 'interrupted'
  /** Message of the program that failed. */
  readonly detail?: string
}

/** What the agent says in the current turn, with its line breaks and markdown. */
export interface ScreenReplyWire {
  readonly text: string
  /** More words of the same message are arriving. */
  readonly streaming: boolean
  /** The message is longer than the bar shows. */
  readonly truncated?: boolean
}

/** Visual activity kinds rendered by the per-display screen overlay canvas. */
export type ScreenOverlayActivityKind = 'idle' | 'move' | 'click' | 'type' | 'drag' | 'scroll' | 'annotate' | 'capture' | 'think' | 'read'

/** Display-local point in logical display points. */
export interface ScreenOverlayPoint {
  readonly x: number
  readonly y: number
}

/** Display-local rectangle in logical display points. */
export interface ScreenOverlayBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Compact overlay drawing update forwarded from `cua/activity` to the overlay canvas. */
export interface ScreenOverlayActivity {
  readonly displayId?: number
  /** Origin of the display that `point` and `bounds` are relative to, when the sender has no display identifier. */
  readonly displayOrigin?: ScreenOverlayPoint
  readonly kind: ScreenOverlayActivityKind
  readonly point?: ScreenOverlayPoint
  readonly bounds?: ScreenOverlayBounds
  readonly label?: string
  readonly agentName?: string
  readonly agentColor?: string
  readonly marks?: readonly ScreenMark[]
}

/** Structured outcome of registering the configurable global full-screen shortcut. */
export type ScreenShortcutRegistrationStatus =
  | {
    readonly accelerator: string
    readonly registered: true
    readonly conflict: false
  }
  /** Released on purpose: full-screen control is switched off. */
  | {
    readonly accelerator: string
    readonly registered: false
    readonly conflict: false
  }
  | {
    readonly accelerator: string
    readonly registered: false
    readonly conflict: true
    readonly reason: string
  }

/** Cross-platform OS permission identifiers probed for full-screen computer use. */
export type ScreenPermissionKind = 'screen-recording' | 'accessibility' | 'input-monitoring' | 'microphone'

/** Normalized authorization status for one OS permission. */
export type ScreenPermissionStatus = 'granted' | 'denied' | 'not-determined' | 'restricted' | 'not-required' | 'unknown'

/** Single permission row returned by the desktop permission probe. */
export interface ScreenPermissionEntry {
  readonly kind: ScreenPermissionKind
  readonly status: ScreenPermissionStatus
  readonly required: boolean
  readonly settingsUrl?: string
  readonly detail?: string
  /**
   * macOS only: the app is not trusted although an earlier build of this app recorded a grant, so the stored
   * System Settings entry belongs to a different code identity and must be removed and added again.
   */
  readonly stale?: boolean
  /** macOS diagnostic: result reported by the `orsus-cua-native` helper, which has a different code identity and never changes `status`. */
  readonly helperStatus?: ScreenPermissionStatus
}

/** Linux display server session kind derived from `XDG_SESSION_TYPE`. */
export type LinuxSessionType = 'x11' | 'wayland' | 'unknown'

/** Availability of XDG Desktop Portal interfaces required on Linux Wayland/desktop sessions. */
export interface LinuxPortalAvailability {
  readonly globalShortcuts: boolean
  readonly screenCast: boolean
  readonly remoteDesktop: boolean
}

/** Windows UIPI target-elevation status reported when an elevated window blocks non-elevated input. */
export interface WindowsElevationStatus {
  readonly processElevated: boolean
  readonly targetElevated: boolean
  readonly uipiBlocked: boolean
  readonly notice?: string
}

/** Platform-specific structured permission probe output returned to Settings and the first-use sheet. */
export type ScreenPermissionsReport =
  | {
    readonly platform: 'darwin'
    readonly status: 'ready' | 'missing-permissions'
    readonly permissions: readonly ScreenPermissionEntry[]
    /** Absolute path of the running `.app` bundle (or executable when not inside a bundle) the user must authorize. */
    readonly appBundlePath?: string
  }
  | {
    readonly platform: 'win32'
    readonly status: 'not-required'
    readonly message: 'nothing to grant'
    readonly permissions: readonly ScreenPermissionEntry[]
    readonly elevation?: WindowsElevationStatus
  }
  | {
    readonly platform: 'linux'
    readonly status: 'ready' | 'degraded' | 'unavailable'
    readonly sessionType: LinuxSessionType
    readonly portals: LinuxPortalAvailability
    readonly permissions: readonly ScreenPermissionEntry[]
    readonly notice?: string
  }
  | {
    readonly platform: 'unsupported'
    readonly status: 'unavailable'
    readonly message: string
    readonly permissions: readonly ScreenPermissionEntry[]
  }

/** One question's answer submitted from a bar review card. */
export interface ScreenQuestionItemAnswerWire {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

/** Commands emitted by the screen bar renderer or tray and forwarded to the Host. */
export type ScreenBarCommand =
  | { readonly action: 'open'; readonly source?: string; readonly sessionId?: string }
  | { readonly action: 'send'; readonly text: string }
  | { readonly action: 'stop' }
  | { readonly action: 'pin'; readonly pinned: boolean }
  | { readonly action: 'hide' }
  | { readonly action: 'show' }
  | { readonly action: 'openConversation'; readonly sessionId?: string }
  | { readonly action: 'newTask' }
  | { readonly action: 'approve'; readonly approvalId: string; readonly scope?: ScreenReviewScope }
  | { readonly action: 'deny'; readonly approvalId: string }
  | { readonly action: 'answerQuestion'; readonly questionId: string; readonly answers: readonly ScreenQuestionItemAnswerWire[] }
  | { readonly action: 'prepareSpeech' }
  | { readonly action: 'cancelSpeechPreparation' }
  | { readonly action: 'continueNow' }
  | { readonly action: 'askAgain' }
  | { readonly action: 'snapPosition'; readonly position: ScreenBarSnapPosition; readonly displayId?: number }

/** Main-to-Host message reporting a global shortcut activation. */
export interface ScreenShortcutMessage {
  readonly type: 'screen.shortcut'
  readonly id: ScreenShortcutId
  readonly accelerator: string
  readonly timestamp: number
}

/** Main-to-Host message forwarding a validated bar or tray command. */
export interface ScreenCommandMessage {
  readonly type: 'screen.command'
  readonly command: ScreenBarCommand
  readonly timestamp: number
}

/** Main-to-Host message answering a permission query or reporting updated permission status. */
export interface ScreenPermissionsStatusMessage {
  readonly type: 'screen.permissions.status'
  readonly requestId?: number
  readonly report: ScreenPermissionsReport
}

/** Main-to-Host message reporting shortcut registration success or conflict. */
export interface ScreenShortcutStatusMessage {
  readonly type: 'screen.shortcut.status'
  readonly requestId?: number
  readonly status: ScreenShortcutRegistrationStatus
}

/** Main-to-Host message forwarding one binary-framed `OAF1` PCM audio packet encoded as base64. */
export interface ScreenAudioMessage {
  readonly type: 'screen.audio'
  readonly dataBase64: string
}

/** Union of all screen-session control messages sent from Electron main to the Host. */
export type DesktopToHostScreenMessage =
  | ScreenShortcutMessage
  | ScreenCommandMessage
  | ScreenAudioMessage
  | ScreenPermissionsStatusMessage
  | ScreenShortcutStatusMessage

/** Speech provider metadata forwarded from Host to the bar renderer. */
export interface ScreenVoiceProviderWire {
  readonly id: string
  readonly name: string
  readonly location: 'host-local' | 'cloud'
}

/** Readiness phase of the configured streaming speech-to-text provider. */
export type ScreenSpeechReadinessPhase =
  | 'unavailable'
  | 'unprepared'
  | 'preparing'
  | 'standby'
  | 'ready'
  | 'failed'

/** Streaming speech-to-text readiness update forwarded from Host to the bar renderer. */
export interface ScreenVoiceReadinessEventWire {
  readonly kind: 'readiness'
  readonly phase: ScreenSpeechReadinessPhase
  readonly completedBytes?: number
  readonly totalBytes?: number
  readonly message?: string
}

/** Live streaming voice transcript or provider event forwarded from Host to the bar renderer. */
export type ScreenVoiceEventWire =
  | { readonly kind: 'provider'; readonly provider: ScreenVoiceProviderWire }
  | ScreenVoiceReadinessEventWire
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

/** Kind of the latest computer operation; each surface names it in its own language. */
export type ScreenOperationKind =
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

/** Latest task, thought, and computer operation of the agent working on this computer. */
export interface ScreenLiveActivityWire {
  /** Request the person sent from the bar for the current task. */
  readonly task?: string
  /** End of the latest user-visible assistant text. */
  readonly thought?: string
  /** Latest computer operation and the label of its target control. */
  readonly operation?: { readonly kind: ScreenOperationKind; readonly target?: string }
  /** Small copy of the screenshot the latest operation returned, as a `data:image/` URL. */
  readonly picture?: { readonly id: string; readonly url: string }
}

/** Most characters accepted in one live task, thought, or operation target text. */
export const SCREEN_LIVE_TEXT_MAX_CHARS = 2000

/** Host-to-Main message publishing the latest full-screen session state. */
export interface ScreenStateMessage {
  readonly type: 'screen.state'
  readonly sessionId?: string
  readonly displayId?: number
  readonly state: ScreenState
  readonly barVisible?: boolean
  readonly orbMode?: boolean
  readonly agentName?: string
  readonly stopHint?: boolean
  readonly shortcutLabel?: string
  readonly voiceProvider?: ScreenVoiceProviderWire
  readonly speechReadiness?: ScreenVoiceReadinessEventWire
  /** Latest progress of the bound work Session. */
  readonly live?: ScreenLiveActivityWire
}

/** Host-to-Main message publishing a live streaming voice transcript or provider event. */
export interface ScreenVoiceHostMessage {
  readonly type: 'screen.voice'
  readonly event: ScreenVoiceEventWire
}

/** Host-to-Main message carrying the words of the agent while they arrive; an empty text clears the previous answer. */
export interface ScreenReplyHostMessage {
  readonly type: 'screen.reply'
  readonly sessionId: string
  readonly reply: ScreenReplyWire
}

/** Host-to-Main message requesting the first-use sheet to be shown again (`Settings › Computer use`). */
export interface ScreenFirstUseResetMessage {
  readonly type: 'screen.first-use.reset'
}

/** Host-to-Main message asking Electron main to focus the primary Orsus window on a conversation. */
export interface ScreenOpenConversationHostMessage {
  readonly type: 'screen.open-conversation'
  readonly sessionId?: string
}

/** Host-to-Main message publishing an overlay cursor/bounds/marks update. */
export interface ScreenOverlayMessage {
  readonly type: 'screen.overlay'
  readonly activity: ScreenOverlayActivity
  readonly state?: ScreenState
}

/** Host-to-Main message requesting a permission probe, prompt, or Settings deep-link open. */
export interface ScreenPermissionsQueryMessage {
  readonly type: 'screen.permissions.query'
  readonly requestId?: number
  readonly openSettings?: ScreenPermissionKind
  readonly prompt?: ScreenPermissionKind
}

/** Host-to-Main message updating the configurable full-screen shortcut accelerator at runtime. */
export interface ScreenShortcutConfigureMessage {
  readonly type: 'screen.shortcut.configure'
  readonly requestId?: number
  readonly accelerator: string
  /** `false` releases the shortcut while full-screen computer use is switched off. */
  readonly enabled?: boolean
}

/** Host-to-Main request to leave Orsus's own windows out of the screen picture it is about to take. */
export interface ScreenProtectWindowsMessage {
  readonly type: 'screen.protect-windows'
  /**
   * Which windows also move out of the way of an action: the bar lets it through, `all` also minimizes the main window,
   * and `done` ends the way through the bar once the action was sent.
   */
  readonly stepAside: ScreenStepAside
}

/** Orsus windows that make room for an action of the agent. */
export type ScreenStepAside = 'none' | 'bar' | 'all' | 'done'

const SCREEN_STEP_ASIDE: ReadonlySet<unknown> = new Set<ScreenStepAside>(['none', 'bar', 'all', 'done'])

function isScreenStepAside(value: unknown): value is ScreenStepAside {
  return SCREEN_STEP_ASIDE.has(value)
}

/** Union of all screen-session control messages sent from the Host to Electron main. */
export type HostToDesktopScreenMessage =
  | ScreenProtectWindowsMessage
  | ScreenStateMessage
  | ScreenVoiceHostMessage
  | ScreenReplyHostMessage
  | ScreenFirstUseResetMessage
  | ScreenOpenConversationHostMessage
  | ScreenOverlayMessage
  | ScreenPermissionsQueryMessage
  | ScreenShortcutConfigureMessage

/** Rectangle bounds in logical DIPs for an agent browser tab `WebContentsView`. */
export interface AgentTabBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Reparent target container for an agent browser tab view. */
export type AgentTabReparentMode = 'hidden' | 'dock'

/** Structured CDP error payload relayed over the Desktop Host protocol. */
export interface AgentTabCdpError {
  readonly code: number
  readonly message: string
}

/** Host-to-Main request to create one isolated agent browser tab `WebContentsView`. */
export interface AgentTabOpenMessage {
  readonly type: 'agentTab.open'
  readonly requestId: number
  readonly tabId: string
  readonly partitionKey: string
  readonly workspaceDir: string
  readonly initialUrl?: string
  readonly allowedSites?: readonly string[]
  readonly blockedSites?: readonly string[]
}

/** Clear an agent's persisted browsing data after all tabs for its partition have closed. */
export interface AgentTabClearPartitionMessage {
  readonly type: 'agentTab.clearPartition'
  readonly requestId: number
  readonly partitionKey: string
}

/** Host-to-Main request to close and destroy one agent browser tab. */
export interface AgentTabCloseMessage {
  readonly type: 'agentTab.close'
  readonly requestId: number
  readonly tabId: string
}

/** Host-to-Main request to run one DevTools Protocol command on an agent browser tab. */
export interface AgentTabCdpCommandMessage {
  readonly type: 'agentTab.cdpCommand'
  readonly requestId: number
  readonly tabId: string
  readonly method: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
}

/** Host-to-Main notification updating an agent browser tab's visibility and optional bounds. */
export interface AgentTabSetVisibilityMessage {
  readonly type: 'agentTab.setVisibility'
  readonly tabId: string
  readonly visible: boolean
  readonly bounds?: AgentTabBounds
}

/** Host-to-Main request to reparent an agent browser tab between hidden offscreen host and dock. */
export interface AgentTabReparentMessage {
  readonly type: 'agentTab.reparent'
  readonly requestId: number
  readonly tabId: string
  readonly mode: AgentTabReparentMode
  readonly bounds?: AgentTabBounds
}

/** Union of all agent browser tab messages sent from the Host to Electron main. */
export type HostToDesktopAgentTabMessage =
  | AgentTabOpenMessage
  | AgentTabClearPartitionMessage
  | AgentTabCloseMessage
  | AgentTabCdpCommandMessage
  | AgentTabSetVisibilityMessage
  | AgentTabReparentMessage

/** Main-to-Host response confirming an agent browser tab has been opened and attached. */
export interface AgentTabOpenedMessage {
  readonly type: 'agentTab.opened'
  readonly requestId: number
  readonly tabId: string
  readonly targetId: string
  readonly partition: string
  readonly url: string
  readonly title: string
}

/** Main-to-Host notification or response reporting an agent browser tab closure. */
export interface AgentTabClosedMessage {
  readonly type: 'agentTab.closed'
  readonly requestId?: number
  readonly tabId: string
  readonly reason?: string
}

/** Main-to-Host response returning one relayed CDP command result or error. */
export interface AgentTabCdpResponseMessage {
  readonly type: 'agentTab.cdpResponse'
  readonly requestId: number
  readonly tabId: string
  readonly result?: Record<string, unknown>
  readonly error?: AgentTabCdpError
}

/** Main-to-Host event forwarding one CDP instrumentation event emitted by a tab's debugger. */
export interface AgentTabCdpEventMessage {
  readonly type: 'agentTab.cdpEvent'
  readonly tabId: string
  readonly method: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
}

/** Main-to-Host confirmation that an agent browser tab was reparented. */
export interface AgentTabReparentedMessage {
  readonly type: 'agentTab.reparented'
  readonly requestId: number
  readonly tabId: string
  readonly mode: AgentTabReparentMode
}

/** Confirms that Electron finished clearing the isolated browser partition. */
export interface AgentTabPartitionClearedMessage {
  readonly type: 'agentTab.partitionCleared'
  readonly requestId: number
  readonly partitionKey: string
}

/** Main-to-Host structured error for a failed agent browser tab operation. */
export interface AgentTabErrorMessage {
  readonly type: 'agentTab.error'
  readonly requestId?: number
  readonly tabId: string
  readonly code: string
  readonly message: string
}

/** Union of all agent browser tab messages sent from Electron main to the Host. */
export type DesktopToHostAgentTabMessage =
  | AgentTabOpenedMessage
  | AgentTabClosedMessage
  | AgentTabCdpResponseMessage
  | AgentTabCdpEventMessage
  | AgentTabReparentedMessage
  | AgentTabPartitionClearedMessage
  | AgentTabErrorMessage

/** Supported streaming PCM sample rates in Hz. */
export type ScreenAudioSampleRate = 16000 | 24000 | 48000

/** Metadata attached to one binary PCM audio frame. */
export interface ScreenAudioFrameMetadata {
  readonly streamId: number
  readonly sequence: number
  readonly sampleRate: ScreenAudioSampleRate
  readonly channels: number
  readonly endOfStream?: boolean
}

/** Input payload for encoding one binary PCM audio frame without JSON stringification. */
export interface ScreenAudioFrameInput extends ScreenAudioFrameMetadata {
  readonly pcm: Int16Array | Uint8Array
}

/** Decoded binary PCM audio frame containing raw 16-bit little-endian samples. */
export interface ScreenAudioFrame extends ScreenAudioFrameMetadata {
  readonly endOfStream: boolean
  readonly pcm: Int16Array
}

/** 4-byte ASCII magic header (`OAF1`) for binary screen audio frames. */
export const SCREEN_AUDIO_FRAME_MAGIC = new Uint8Array([0x4f, 0x41, 0x46, 0x31])

/** Binary audio frame wire header version. */
export const SCREEN_AUDIO_FRAME_VERSION = 1

/** Binary audio frame wire header length in bytes. */
export const SCREEN_AUDIO_FRAME_HEADER_BYTES = 24

/** Maximum PCM payload bytes allowed in one binary audio frame (1 MiB). */
export const MAX_SCREEN_AUDIO_FRAME_BYTES = 1024 * 1024

const AUDIO_FORMAT_PCM_S16LE = 1
const AUDIO_FLAG_END_OF_STREAM = 1 << 0
const VALID_SAMPLE_RATES = new Set<number>([16000, 24000, 48000])
const VALID_SNAP_POSITIONS = new Set<string>(['left', 'center', 'right'])
const VALID_PERMISSION_KINDS = new Set<string>(['screen-recording', 'accessibility', 'input-monitoring', 'microphone'])
const VALID_PERMISSION_STATUSES = new Set<string>(['granted', 'denied', 'not-determined', 'restricted', 'not-required', 'unknown'])
const VALID_OVERLAY_KINDS = new Set<string>(['idle', 'move', 'click', 'type', 'drag', 'scroll', 'annotate', 'capture', 'think', 'read'])
const VALID_OPERATION_KINDS = new Set<string>(['click', 'type', 'key', 'scroll', 'move', 'drag', 'open', 'focus', 'capture', 'wait', 'command', 'page', 'ask', 'look', 'select', 'other'])
const VALID_REVIEW_SCOPES = new Set<string>(['once', 'session', 'always'])
const VALID_REVIEW_OPTION_PLACEMENTS = new Set<string>(['row', 'primary', 'decline', 'more'])
const VALID_SPEECH_READINESS_PHASES = new Set<string>(['unavailable', 'unprepared', 'preparing', 'standby', 'ready', 'failed'])

/** Machine-readable failure codes for binary audio frame encoding and decoding. */
export type ScreenAudioFrameErrorCode =
  | 'invalid-metadata'
  | 'invalid-magic'
  | 'unsupported-version'
  | 'unsupported-format'
  | 'invalid-length'
  | 'truncated-frame'
  | 'frame-too-large'

/** Structured error thrown when a binary screen audio frame fails header or payload validation. */
export class ScreenAudioFrameError extends Error {
  /** Machine-readable failure discriminant. */
  readonly code: ScreenAudioFrameErrorCode

  /**
   * @param code - Structured failure discriminant.
   * @param message - Diagnostic describing the violated binary-frame rule.
   */
  constructor(code: ScreenAudioFrameErrorCode, message: string) {
    super(message)
    this.name = 'ScreenAudioFrameError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff
}

function parseOptionalRequestId(value: unknown): { ok: true; value?: number } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (!isSafeNonNegativeInt(value)) return { ok: false }
  return { ok: true, value }
}

function parsePermissionKind(value: unknown): ScreenPermissionKind | undefined {
  return typeof value === 'string' && VALID_PERMISSION_KINDS.has(value) ? value as ScreenPermissionKind : undefined
}

function parseSnapPosition(value: unknown): ScreenBarSnapPosition | undefined {
  return typeof value === 'string' && VALID_SNAP_POSITIONS.has(value) ? value as ScreenBarSnapPosition : undefined
}

function parseScreenMark(value: unknown): ScreenMark | undefined {
  if (!isRecord(value)) return undefined
  // ScreenSession uses w/h while the renderer and overlay use width/height.
  const compact = value.width === undefined && value.height === undefined
  const width = compact ? value.w : value.width
  const height = compact ? value.h : value.height
  if (!isSafeNonNegativeInt(value.n) || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)
    || !isFiniteNumber(width) || !isFiniteNumber(height) || width < 0 || height < 0
    || typeof value.label !== 'string') return undefined
  return { n: value.n, x: value.x, y: value.y, width, height, label: value.label }
}

function parseScreenMarks(value: unknown): readonly ScreenMark[] | undefined {
  if (!Array.isArray(value)) return undefined
  const marks: ScreenMark[] = []
  for (const item of value) {
    const parsed = parseScreenMark(item)
    if (parsed === undefined) return undefined
    marks.push(parsed)
  }
  return marks
}

function parsePoint(value: unknown): ScreenOverlayPoint | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)) return undefined
  return { x: value.x, y: value.y }
}

function parseBounds(value: unknown): ScreenOverlayBounds | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.x) || !isFiniteNumber(value.y)
    || !isFiniteNumber(value.width) || !isFiniteNumber(value.height)
    || value.width < 0 || value.height < 0) return undefined
  return { x: value.x, y: value.y, width: value.width, height: value.height }
}

function parseInputMode(value: unknown): { ok: true; value?: 'voice' | 'text' } | { ok: false } {
  if (value === undefined) return { ok: true }
  if (value === 'voice' || value === 'text') return { ok: true, value }
  return { ok: false }
}

function optionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function parseReviewScope(value: unknown): ScreenReviewScope | undefined {
  return typeof value === 'string' && VALID_REVIEW_SCOPES.has(value) ? value as ScreenReviewScope : undefined
}

function parseReviewOption(value: unknown): ScreenReviewOption | undefined {
  if (!isRecord(value) || typeof value.value !== 'string' || value.value.length === 0
    || typeof value.label !== 'string' || value.label.length === 0
    || !optionalText(value.description)) return undefined
  if (value.placement !== undefined
    && (typeof value.placement !== 'string' || !VALID_REVIEW_OPTION_PLACEMENTS.has(value.placement))) return undefined
  return {
    value: value.value,
    label: value.label,
    ...(value.description === undefined ? {} : { description: value.description }),
    ...(value.placement === undefined ? {} : { placement: value.placement as ScreenReviewOptionPlacement }),
  }
}

function parseReviewOptions(value: unknown): readonly ScreenReviewOption[] | undefined {
  if (!Array.isArray(value)) return undefined
  const options: ScreenReviewOption[] = []
  for (const item of value) {
    const parsed = parseReviewOption(item)
    if (parsed === undefined) return undefined
    options.push(parsed)
  }
  return options
}

function parseReviewQuestionStep(value: unknown): ScreenReviewQuestionStep | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length === 0
    || typeof value.title !== 'string' || value.title.length === 0
    || !optionalText(value.details)) return undefined
  if (value.multiSelect !== undefined && typeof value.multiSelect !== 'boolean') return undefined
  if (value.allowCustom !== undefined && typeof value.allowCustom !== 'boolean') return undefined
  const options = parseReviewOptions(value.options)
  if (options === undefined) return undefined
  return {
    id: value.id,
    title: value.title,
    ...(value.details === undefined ? {} : { details: value.details }),
    ...(value.multiSelect === undefined ? {} : { multiSelect: value.multiSelect }),
    ...(value.allowCustom === undefined ? {} : { allowCustom: value.allowCustom }),
    options,
  }
}

function parseReviewQuestionSteps(value: unknown): readonly ScreenReviewQuestionStep[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const steps: ScreenReviewQuestionStep[] = []
  for (const item of value) {
    const parsed = parseReviewQuestionStep(item)
    if (parsed === undefined) return undefined
    steps.push(parsed)
  }
  return steps
}

function parseReviewItemCard(value: Record<string, unknown>, approval: string): ScreenReviewItemCard | undefined {
  if (value.id !== approval || (value.kind !== 'approval' && value.kind !== 'question')
    || typeof value.title !== 'string' || value.title.length === 0) return undefined
  if (!optionalText(value.app) || !optionalText(value.object) || !optionalText(value.command)
    || !optionalText(value.fileName) || !optionalText(value.warning) || !optionalText(value.details)
    || !optionalText(value.questionItemId) || !optionalText(value.viewerName)) return undefined
  if (value.approvalId !== undefined && value.approvalId !== approval) return undefined
  if (value.canDecide !== undefined && typeof value.canDecide !== 'boolean') return undefined
  if (value.multiSelect !== undefined && typeof value.multiSelect !== 'boolean') return undefined
  if (value.allowCustom !== undefined && typeof value.allowCustom !== 'boolean') return undefined
  if (value.recipients !== undefined && !isTextList(value.recipients)) return undefined
  if (value.targetCenterRatioX !== undefined && (!isFiniteNumber(value.targetCenterRatioX)
    || value.targetCenterRatioX < 0 || value.targetCenterRatioX > 1)) return undefined
  if (value.cropImageUrl !== undefined && (typeof value.cropImageUrl !== 'string'
    || !value.cropImageUrl.startsWith('data:image/') || value.cropImageUrl.length > MAX_LIVE_PICTURE_CHARS)) {
    return undefined
  }
  if (!Array.isArray(value.scopes)) return undefined
  const scopes: ScreenReviewScope[] = []
  for (const entry of value.scopes) {
    const scope = parseReviewScope(entry)
    if (scope === undefined) return undefined
    scopes.push(scope)
  }
  if (!isRecord(value.queue) || !isSafeNonNegativeInt(value.queue.index) || !isSafeNonNegativeInt(value.queue.total)
    || value.queue.index < 1 || value.queue.total < value.queue.index) return undefined
  const options = value.options === undefined ? undefined : parseReviewOptions(value.options)
  if (value.options !== undefined && options === undefined) return undefined
  const questions = value.questions === undefined ? undefined : parseReviewQuestionSteps(value.questions)
  if (value.questions !== undefined && questions === undefined) return undefined
  return {
    id: approval,
    kind: value.kind,
    title: value.title,
    ...(value.app === undefined ? {} : { app: value.app }),
    ...(value.object === undefined ? {} : { object: value.object }),
    ...(value.command === undefined ? {} : { command: value.command }),
    ...(value.recipients === undefined ? {} : { recipients: value.recipients }),
    ...(value.fileName === undefined ? {} : { fileName: value.fileName }),
    ...(value.warning === undefined ? {} : { warning: value.warning }),
    ...(value.details === undefined ? {} : { details: value.details }),
    scopes,
    queue: { index: value.queue.index, total: value.queue.total },
    ...(options === undefined ? {} : { options }),
    ...(questions === undefined ? {} : { questions }),
    ...(value.questionItemId === undefined ? {} : { questionItemId: value.questionItemId }),
    ...(value.multiSelect === undefined ? {} : { multiSelect: value.multiSelect }),
    ...(value.allowCustom === undefined ? {} : { allowCustom: value.allowCustom }),
    ...(value.cropImageUrl === undefined ? {} : { cropImageUrl: value.cropImageUrl }),
    ...(value.targetCenterRatioX === undefined ? {} : { targetCenterRatioX: value.targetCenterRatioX }),
    ...(value.approvalId === undefined ? {} : { approvalId: approval }),
    ...(value.canDecide === undefined ? {} : { canDecide: value.canDecide }),
    ...(value.viewerName === undefined ? {} : { viewerName: value.viewerName }),
  }
}

function parseReview(value: unknown, approval: string): ScreenReviewCard | undefined {
  if (!isRecord(value)) return undefined
  if ('id' in value) return parseReviewItemCard(value, approval)
  if (value.approvalId !== approval || typeof value.question !== 'string'
    || typeof value.canDecide !== 'boolean' || !optionalText(value.appName) || !optionalText(value.targetLabel)
    || !optionalText(value.viewerName)) return undefined
  const { whatGoesOut, targetCenterRatioX } = value
  if (targetCenterRatioX !== undefined && (!isFiniteNumber(targetCenterRatioX)
    || targetCenterRatioX < 0 || targetCenterRatioX > 1)) return undefined
  if (!isRecord(whatGoesOut) || typeof whatGoesOut.summary !== 'string' || !optionalText(whatGoesOut.fileName)) return undefined
  const { recipients, recipientFromUntrustedPage } = whatGoesOut
  if (recipients !== undefined && !isTextList(recipients)) return undefined
  if (recipientFromUntrustedPage !== undefined && typeof recipientFromUntrustedPage !== 'boolean') return undefined
  return {
    approvalId: approval, question: value.question, canDecide: value.canDecide,
    ...(value.appName === undefined ? {} : { appName: value.appName }),
    ...(value.targetLabel === undefined ? {} : { targetLabel: value.targetLabel }),
    ...(value.viewerName === undefined ? {} : { viewerName: value.viewerName }),
    ...(targetCenterRatioX === undefined ? {} : { targetCenterRatioX }),
    whatGoesOut: {
      summary: whatGoesOut.summary,
      ...(recipients === undefined ? {} : { recipients }),
      ...(whatGoesOut.fileName === undefined ? {} : { fileName: whatGoesOut.fileName }),
      ...(recipientFromUntrustedPage === undefined ? {} : { recipientFromUntrustedPage }),
    },
  }
}

/**
 * Validate a wire `ScreenState` value.
 * @param value - Untrusted candidate payload.
 * @returns Normalized `ScreenState`, or `undefined` when malformed.
 */
export function parseScreenState(value: unknown): ScreenState | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined
  switch (value.kind) {
    case 'idle':
      return { kind: 'idle' }
    case 'ready': {
      const mode = parseInputMode(value.inputMode)
      if (!mode.ok) return undefined
      return mode.value === undefined ? { kind: 'ready' } : { kind: 'ready', inputMode: mode.value }
    }
    case 'teaching': {
      const marks = parseScreenMarks(value.marks)
      const mode = parseInputMode(value.inputMode)
      if (marks === undefined || !mode.ok || !optionalText(value.question)
        || !optionalText(value.answer) || !optionalText(value.followUpPrompt)) return undefined
      return {
        kind: 'teaching', marks,
        ...(mode.value === undefined ? {} : { inputMode: mode.value }),
        ...(value.question === undefined ? {} : { question: value.question }),
        ...(value.answer === undefined ? {} : { answer: value.answer }),
        ...(value.followUpPrompt === undefined ? {} : { followUpPrompt: value.followUpPrompt }),
      }
    }
    case 'working': {
      if (value.step === undefined) return { kind: 'working' }
      if (!isRecord(value.step) || typeof value.step.label !== 'string'
        || !optionalText(value.step.detail)
        || (value.step.stepIndex !== undefined && !isSafeNonNegativeInt(value.step.stepIndex))) return undefined
      return {
        kind: 'working',
        step: {
          label: value.step.label,
          ...(value.step.detail === undefined ? {} : { detail: value.step.detail }),
          ...(value.step.stepIndex === undefined ? {} : { stepIndex: value.step.stepIndex }),
        },
      }
    }
    case 'paused': {
      if ((value.by !== 'mouse' && value.by !== 'keyboard' && value.by !== 'manual')
        || typeof value.pinned !== 'boolean' || !isFiniteNumber(value.since)) return undefined
      if (value.resumeAfterMs !== undefined && !isSafeNonNegativeInt(value.resumeAfterMs)) return undefined
      return {
        kind: 'paused', by: value.by, pinned: value.pinned, since: value.since,
        ...(value.resumeAfterMs === undefined ? {} : { resumeAfterMs: value.resumeAfterMs }),
      }
    }
    case 'review': {
      if (typeof value.approval !== 'string' || value.approval.length === 0) return undefined
      if (value.review === undefined) return { kind: 'review', approval: value.approval }
      const review = parseReview(value.review, value.approval)
      return review === undefined ? undefined : { kind: 'review', approval: value.approval, review }
    }
    case 'finished': {
      if ((value.outcome !== 'done' && value.outcome !== 'stopped' && value.outcome !== 'failed')
        || !optionalText(value.summary) || !optionalText(value.unverifiedInputNotice)) return undefined
      const failure = parseScreenFailure(value.failure)
      return {
        kind: 'finished', outcome: value.outcome,
        ...(value.summary === undefined ? {} : { summary: value.summary }),
        ...(failure === undefined ? {} : { failure }),
        ...(value.unverifiedInputNotice === undefined ? {} : { unverifiedInputNotice: value.unverifiedInputNotice }),
      }
    }
    default:
      return undefined
  }
}

const SCREEN_FAILURE_KINDS: ReadonlySet<unknown> = new Set<ScreenFailureWire['kind']>([
  'error', 'step-cap', 'max-tokens', 'blocked', 'interrupted',
])

function isScreenFailureKind(value: unknown): value is ScreenFailureWire['kind'] {
  return SCREEN_FAILURE_KINDS.has(value)
}

/** A malformed reason is dropped: the finished state still says that the turn failed. */
function parseScreenFailure(value: unknown): ScreenFailureWire | undefined {
  if (!isRecord(value) || !isScreenFailureKind(value.kind)) return undefined
  return { kind: value.kind, ...(typeof value.detail === 'string' ? { detail: value.detail } : {}) }
}

function parseScreenReply(value: unknown): ScreenReplyWire | undefined {
  if (!isRecord(value) || typeof value.text !== 'string' || typeof value.streaming !== 'boolean') return undefined
  return { text: value.text, streaming: value.streaming, ...(value.truncated === true ? { truncated: true } : {}) }
}

/**
 * Validate a wire `ScreenBarCommand` value from the bar preload or IPC.
 * @param value - Untrusted candidate command.
 * @returns Normalized command, or `undefined` when malformed.
 */
export function parseScreenBarCommand(value: unknown): ScreenBarCommand | undefined {
  if (!isRecord(value) || typeof value.action !== 'string') return undefined
  switch (value.action) {
    case 'open':
      if ((value.source !== undefined && typeof value.source !== 'string')
        || (value.sessionId !== undefined && typeof value.sessionId !== 'string')) return undefined
      return {
        action: 'open',
        ...(value.source === undefined ? {} : { source: value.source }),
        ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
      }
    case 'send':
      return typeof value.text === 'string' ? { action: 'send', text: value.text } : undefined
    case 'stop':
      return { action: 'stop' }
    case 'pin':
      return typeof value.pinned === 'boolean' ? { action: 'pin', pinned: value.pinned } : undefined
    case 'hide':
      return { action: 'hide' }
    case 'show':
      return { action: 'show' }
    case 'openConversation':
      if (value.sessionId !== undefined && typeof value.sessionId !== 'string') return undefined
      return value.sessionId === undefined
        ? { action: 'openConversation' }
        : { action: 'openConversation', sessionId: value.sessionId }
    case 'newTask':
      return { action: 'newTask' }
    case 'approve': {
      if (typeof value.approvalId !== 'string' || value.approvalId.length === 0) return undefined
      if (value.scope === undefined) return { action: 'approve', approvalId: value.approvalId }
      const scope = parseReviewScope(value.scope)
      return scope === undefined ? undefined : { action: 'approve', approvalId: value.approvalId, scope }
    }
    case 'deny':
      return typeof value.approvalId === 'string' && value.approvalId.length > 0
        ? { action: 'deny', approvalId: value.approvalId }
        : undefined
    case 'answerQuestion': {
      if (typeof value.questionId !== 'string' || value.questionId.length === 0 || !Array.isArray(value.answers)) {
        return undefined
      }
      const answers: ScreenQuestionItemAnswerWire[] = []
      for (const item of value.answers) {
        if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0
          || !isTextList(item.selected) || !optionalText(item.custom)) return undefined
        answers.push({
          id: item.id,
          selected: item.selected,
          ...(item.custom === undefined ? {} : { custom: item.custom }),
        })
      }
      return { action: 'answerQuestion', questionId: value.questionId, answers }
    }
    case 'prepareSpeech':
      return { action: 'prepareSpeech' }
    case 'cancelSpeechPreparation':
      return { action: 'cancelSpeechPreparation' }
    case 'continueNow':
      return { action: 'continueNow' }
    case 'askAgain':
      return { action: 'askAgain' }
    case 'snapPosition': {
      const position = parseSnapPosition(value.position)
      if (position === undefined) return undefined
      if (value.displayId !== undefined && !isFiniteNumber(value.displayId)) return undefined
      return value.displayId === undefined
        ? { action: 'snapPosition', position }
        : { action: 'snapPosition', position, displayId: value.displayId }
    }
    default:
      return undefined
  }
}

function parseOverlayActivity(value: unknown): ScreenOverlayActivity | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string' || !VALID_OVERLAY_KINDS.has(value.kind)) return undefined
  if (value.displayId !== undefined && !isFiniteNumber(value.displayId)) return undefined
  if (value.label !== undefined && typeof value.label !== 'string') return undefined
  if (value.agentName !== undefined && typeof value.agentName !== 'string') return undefined
  if (value.agentColor !== undefined && typeof value.agentColor !== 'string') return undefined
  const point = value.point === undefined ? undefined : parsePoint(value.point)
  if (value.point !== undefined && point === undefined) return undefined
  const bounds = value.bounds === undefined ? undefined : parseBounds(value.bounds)
  if (value.bounds !== undefined && bounds === undefined) return undefined
  const displayOrigin = value.displayOrigin === undefined ? undefined : parsePoint(value.displayOrigin)
  if (value.displayOrigin !== undefined && displayOrigin === undefined) return undefined
  const marks = value.marks === undefined ? undefined : parseScreenMarks(value.marks)
  if (value.marks !== undefined && marks === undefined) return undefined
  return {
    kind: value.kind as ScreenOverlayActivityKind,
    ...(value.displayId === undefined ? {} : { displayId: value.displayId }),
    ...(displayOrigin === undefined ? {} : { displayOrigin }),
    ...(point === undefined ? {} : { point }),
    ...(bounds === undefined ? {} : { bounds }),
    ...(value.label === undefined ? {} : { label: value.label }),
    ...(value.agentName === undefined ? {} : { agentName: value.agentName }),
    ...(value.agentColor === undefined ? {} : { agentColor: value.agentColor }),
    ...(marks === undefined ? {} : { marks }),
  }
}

function parsePermissionEntry(value: unknown): ScreenPermissionEntry | undefined {
  if (!isRecord(value)) return undefined
  const kind = parsePermissionKind(value.kind)
  if (kind === undefined || typeof value.status !== 'string' || !VALID_PERMISSION_STATUSES.has(value.status)
    || typeof value.required !== 'boolean') return undefined
  if (value.settingsUrl !== undefined && typeof value.settingsUrl !== 'string') return undefined
  if (value.detail !== undefined && typeof value.detail !== 'string') return undefined
  if (value.stale !== undefined && typeof value.stale !== 'boolean') return undefined
  if (value.helperStatus !== undefined
    && (typeof value.helperStatus !== 'string' || !VALID_PERMISSION_STATUSES.has(value.helperStatus))) return undefined
  return {
    kind,
    status: value.status as ScreenPermissionStatus,
    required: value.required,
    ...(value.settingsUrl === undefined ? {} : { settingsUrl: value.settingsUrl }),
    ...(value.detail === undefined ? {} : { detail: value.detail }),
    ...(value.stale === undefined ? {} : { stale: value.stale }),
    ...(value.helperStatus === undefined ? {} : { helperStatus: value.helperStatus as ScreenPermissionStatus }),
  }
}

function parsePermissionEntries(value: unknown): readonly ScreenPermissionEntry[] | undefined {
  if (!Array.isArray(value)) return undefined
  const entries: ScreenPermissionEntry[] = []
  for (const item of value) {
    const parsed = parsePermissionEntry(item)
    if (parsed === undefined) return undefined
    entries.push(parsed)
  }
  return entries
}

function parsePermissionsReport(value: unknown): ScreenPermissionsReport | undefined {
  if (!isRecord(value) || typeof value.platform !== 'string') return undefined
  const permissions = parsePermissionEntries(value.permissions)
  if (permissions === undefined) return undefined
  switch (value.platform) {
    case 'darwin':
      if (value.status !== 'ready' && value.status !== 'missing-permissions') return undefined
      if (value.appBundlePath !== undefined && typeof value.appBundlePath !== 'string') return undefined
      return {
        platform: 'darwin',
        status: value.status,
        permissions,
        ...(value.appBundlePath === undefined ? {} : { appBundlePath: value.appBundlePath }),
      }
    case 'win32': {
      if (value.status !== 'not-required' || value.message !== 'nothing to grant') return undefined
      let elevation: WindowsElevationStatus | undefined
      if (value.elevation !== undefined) {
        if (!isRecord(value.elevation) || typeof value.elevation.processElevated !== 'boolean'
          || typeof value.elevation.targetElevated !== 'boolean'
          || typeof value.elevation.uipiBlocked !== 'boolean'
          || (value.elevation.notice !== undefined && typeof value.elevation.notice !== 'string')) return undefined
        elevation = {
          processElevated: value.elevation.processElevated,
          targetElevated: value.elevation.targetElevated,
          uipiBlocked: value.elevation.uipiBlocked,
          ...(value.elevation.notice === undefined ? {} : { notice: value.elevation.notice }),
        }
      }
      return {
        platform: 'win32',
        status: 'not-required',
        message: 'nothing to grant',
        permissions,
        ...(elevation === undefined ? {} : { elevation }),
      }
    }
    case 'linux': {
      if ((value.status !== 'ready' && value.status !== 'degraded' && value.status !== 'unavailable')
        || (value.sessionType !== 'x11' && value.sessionType !== 'wayland' && value.sessionType !== 'unknown')
        || !isRecord(value.portals)
        || typeof value.portals.globalShortcuts !== 'boolean'
        || typeof value.portals.screenCast !== 'boolean'
        || typeof value.portals.remoteDesktop !== 'boolean'
        || (value.notice !== undefined && typeof value.notice !== 'string')) return undefined
      return {
        platform: 'linux',
        status: value.status,
        sessionType: value.sessionType,
        portals: {
          globalShortcuts: value.portals.globalShortcuts,
          screenCast: value.portals.screenCast,
          remoteDesktop: value.portals.remoteDesktop,
        },
        permissions,
        ...(value.notice === undefined ? {} : { notice: value.notice }),
      }
    }
    case 'unsupported':
      if (value.status !== 'unavailable' || typeof value.message !== 'string') return undefined
      return { platform: 'unsupported', status: 'unavailable', message: value.message, permissions }
    default:
      return undefined
  }
}

function parseShortcutStatus(value: unknown): ScreenShortcutRegistrationStatus | undefined {
  if (!isRecord(value) || typeof value.accelerator !== 'string'
    || typeof value.registered !== 'boolean' || typeof value.conflict !== 'boolean') return undefined
  if (!value.conflict) return { accelerator: value.accelerator, registered: value.registered, conflict: false }
  if (!value.registered && typeof value.reason === 'string' && value.reason.length > 0) {
    return { accelerator: value.accelerator, registered: false, conflict: true, reason: value.reason }
  }
  return undefined
}

/**
 * Validate a screen-session message sent from Electron main to the Host.
 * @param value - Untrusted candidate IPC message.
 * @returns Validated message, or `undefined` when not a valid main-to-host screen message.
 */
export function parseDesktopToHostScreenMessage(value: unknown): DesktopToHostScreenMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined
  switch (value.type) {
    case 'screen.shortcut':
      if ((value.id !== 'toggle-bar' && value.id !== 'escape')
        || typeof value.accelerator !== 'string' || value.accelerator.length === 0
        || !isFiniteNumber(value.timestamp)) return undefined
      return { type: 'screen.shortcut', id: value.id, accelerator: value.accelerator, timestamp: value.timestamp }
    case 'screen.command': {
      const command = parseScreenBarCommand(value.command)
      if (command === undefined || !isFiniteNumber(value.timestamp)) return undefined
      return { type: 'screen.command', command, timestamp: value.timestamp }
    }
    case 'screen.audio':
      return typeof value.dataBase64 === 'string' && value.dataBase64.length > 0
        ? { type: 'screen.audio', dataBase64: value.dataBase64 }
        : undefined
    case 'screen.permissions.status': {
      const requestId = parseOptionalRequestId(value.requestId)
      const report = parsePermissionsReport(value.report)
      if (!requestId.ok || report === undefined) return undefined
      return {
        type: 'screen.permissions.status',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        report,
      }
    }
    case 'screen.shortcut.status': {
      const requestId = parseOptionalRequestId(value.requestId)
      const status = parseShortcutStatus(value.status)
      if (!requestId.ok || status === undefined) return undefined
      return {
        type: 'screen.shortcut.status',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        status,
      }
    }
    default:
      return undefined
  }
}

/** Longest step picture accepted over IPC, in characters. */
const MAX_LIVE_PICTURE_CHARS = 600_000

function isLiveText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= SCREEN_LIVE_TEXT_MAX_CHARS
}

function parseLiveActivityWire(value: unknown): ScreenLiveActivityWire | undefined {
  if (!isRecord(value)) return undefined
  if (value.task !== undefined && !isLiveText(value.task)) return undefined
  if (value.thought !== undefined && !isLiveText(value.thought)) return undefined
  let operation: ScreenLiveActivityWire['operation']
  if (value.operation !== undefined) {
    const raw = value.operation
    if (!isRecord(raw) || typeof raw.kind !== 'string' || !VALID_OPERATION_KINDS.has(raw.kind)) return undefined
    if (raw.target !== undefined && !isLiveText(raw.target)) return undefined
    operation = {
      kind: raw.kind as ScreenOperationKind,
      ...(raw.target === undefined ? {} : { target: raw.target }),
    }
  }
  let picture: ScreenLiveActivityWire['picture']
  if (value.picture !== undefined) {
    const raw = value.picture
    if (!isRecord(raw) || !isLiveText(raw.id) || typeof raw.url !== 'string'
      || !raw.url.startsWith('data:image/') || raw.url.length > MAX_LIVE_PICTURE_CHARS) return undefined
    picture = { id: raw.id, url: raw.url }
  }
  return {
    ...(picture === undefined ? {} : { picture }),
    ...(value.task === undefined ? {} : { task: value.task }),
    ...(value.thought === undefined ? {} : { thought: value.thought }),
    ...(operation === undefined ? {} : { operation }),
  }
}

function parseVoiceProviderWire(value: unknown): ScreenVoiceProviderWire | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return undefined
  if (value.location !== 'host-local' && value.location !== 'cloud') return undefined
  return { id: value.id, name: value.name, location: value.location }
}

function parseVoiceReadinessEventWire(value: Record<string, unknown>): ScreenVoiceReadinessEventWire | undefined {
  if (typeof value.phase !== 'string' || !VALID_SPEECH_READINESS_PHASES.has(value.phase)) return undefined
  if (value.completedBytes !== undefined && !isSafeNonNegativeInt(value.completedBytes)) return undefined
  if (value.totalBytes !== undefined && !isSafeNonNegativeInt(value.totalBytes)) return undefined
  if (value.message !== undefined && typeof value.message !== 'string') return undefined
  return {
    kind: 'readiness',
    phase: value.phase as ScreenSpeechReadinessPhase,
    ...(value.completedBytes === undefined ? {} : { completedBytes: value.completedBytes }),
    ...(value.totalBytes === undefined ? {} : { totalBytes: value.totalBytes }),
    ...(value.message === undefined ? {} : { message: value.message }),
  }
}

function parseVoiceEventWire(value: unknown): ScreenVoiceEventWire | undefined {
  if (!isRecord(value) || typeof value.kind !== 'string') return undefined
  switch (value.kind) {
    case 'provider': {
      const provider = parseVoiceProviderWire(value.provider)
      return provider === undefined ? undefined : { kind: 'provider', provider }
    }
    case 'readiness':
      return parseVoiceReadinessEventWire(value)
    case 'speech-start':
      return { kind: 'speech-start' }
    case 'partial':
      return typeof value.text === 'string' ? { kind: 'partial', text: value.text } : undefined
    case 'speech-end':
      return { kind: 'speech-end' }
    case 'final':
      return typeof value.text === 'string' && isFiniteNumber(value.startMs) && isFiniteNumber(value.endMs)
        ? { kind: 'final', text: value.text, startMs: value.startMs, endMs: value.endMs }
        : undefined
    case 'error':
      return typeof value.code === 'string' && typeof value.message === 'string'
        ? { kind: 'error', code: value.code, message: value.message,
          ...(typeof value.text === 'string' ? { text: value.text } : {}),
          ...(typeof value.detail === 'string' ? { detail: value.detail } : {}),
          ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}) }
        : undefined
    default:
      return undefined
  }
}

/**
 * Validate a screen-session message sent from the Host to Electron main.
 * @param value - Untrusted candidate IPC message.
 * @returns Validated message, or `undefined` when not a valid host-to-main screen message.
 */
export function parseHostToDesktopScreenMessage(value: unknown): HostToDesktopScreenMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined
  switch (value.type) {
    case 'screen.state': {
      const state = parseScreenState(value.state)
      if (state === undefined) return undefined
      if (value.sessionId !== undefined && typeof value.sessionId !== 'string') return undefined
      if (value.displayId !== undefined && !isFiniteNumber(value.displayId)) return undefined
      if (value.barVisible !== undefined && typeof value.barVisible !== 'boolean') return undefined
      if (value.orbMode !== undefined && typeof value.orbMode !== 'boolean') return undefined
      if (value.agentName !== undefined && typeof value.agentName !== 'string') return undefined
      if (value.stopHint !== undefined && typeof value.stopHint !== 'boolean') return undefined
      if (value.shortcutLabel !== undefined && typeof value.shortcutLabel !== 'string') return undefined
      const voiceProvider = value.voiceProvider === undefined ? undefined : parseVoiceProviderWire(value.voiceProvider)
      if (value.voiceProvider !== undefined && voiceProvider === undefined) return undefined
      const speechReadiness = value.speechReadiness === undefined
        ? undefined
        : isRecord(value.speechReadiness) && value.speechReadiness.kind === 'readiness'
          ? parseVoiceReadinessEventWire(value.speechReadiness)
          : undefined
      if (value.speechReadiness !== undefined && speechReadiness === undefined) return undefined
      const live = value.live === undefined ? undefined : parseLiveActivityWire(value.live)
      if (value.live !== undefined && live === undefined) return undefined
      return {
        type: 'screen.state',
        ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
        ...(value.displayId === undefined ? {} : { displayId: value.displayId }),
        state,
        ...(value.barVisible === undefined ? {} : { barVisible: value.barVisible }),
        ...(value.orbMode === undefined ? {} : { orbMode: value.orbMode }),
        ...(value.agentName === undefined ? {} : { agentName: value.agentName }),
        ...(value.stopHint === undefined ? {} : { stopHint: value.stopHint }),
        ...(value.shortcutLabel === undefined ? {} : { shortcutLabel: value.shortcutLabel }),
        ...(voiceProvider === undefined ? {} : { voiceProvider }),
        ...(speechReadiness === undefined ? {} : { speechReadiness }),
        ...(live === undefined ? {} : { live }),
      }
    }
    case 'screen.voice': {
      const event = parseVoiceEventWire(value.event)
      return event === undefined ? undefined : { type: 'screen.voice', event }
    }
    case 'screen.reply': {
      const reply = parseScreenReply(value.reply)
      return reply === undefined || typeof value.sessionId !== 'string'
        ? undefined
        : { type: 'screen.reply', sessionId: value.sessionId, reply }
    }
    case 'screen.first-use.reset':
      return { type: 'screen.first-use.reset' }
    case 'screen.protect-windows':
      return isScreenStepAside(value.stepAside) ? { type: 'screen.protect-windows', stepAside: value.stepAside } : undefined
    case 'screen.open-conversation':
      if (value.sessionId !== undefined && typeof value.sessionId !== 'string') return undefined
      return value.sessionId === undefined
        ? { type: 'screen.open-conversation' }
        : { type: 'screen.open-conversation', sessionId: value.sessionId }
    case 'screen.overlay': {
      const activity = parseOverlayActivity(value.activity)
      if (activity === undefined) return undefined
      const state = value.state === undefined ? undefined : parseScreenState(value.state)
      if (value.state !== undefined && state === undefined) return undefined
      return {
        type: 'screen.overlay',
        activity,
        ...(state === undefined ? {} : { state }),
      }
    }
    case 'screen.permissions.query': {
      const requestId = parseOptionalRequestId(value.requestId)
      if (!requestId.ok) return undefined
      const openSettings = value.openSettings === undefined ? undefined : parsePermissionKind(value.openSettings)
      if (value.openSettings !== undefined && openSettings === undefined) return undefined
      const prompt = value.prompt === undefined ? undefined : parsePermissionKind(value.prompt)
      if (value.prompt !== undefined && prompt === undefined) return undefined
      return {
        type: 'screen.permissions.query',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        ...(openSettings === undefined ? {} : { openSettings }),
        ...(prompt === undefined ? {} : { prompt }),
      }
    }
    case 'screen.shortcut.configure': {
      const requestId = parseOptionalRequestId(value.requestId)
      if (!requestId.ok || typeof value.accelerator !== 'string') return undefined
      if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return undefined
      return {
        type: 'screen.shortcut.configure',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        accelerator: value.accelerator,
        ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
      }
    }
    default:
      return undefined
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function parseStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) return undefined
    items.push(item)
  }
  return items
}

function parseAgentTabCdpError(value: unknown): AgentTabCdpError | undefined {
  if (!isRecord(value) || !isFiniteNumber(value.code) || typeof value.message !== 'string') return undefined
  return { code: value.code, message: value.message }
}

/**
 * Validate an agent browser tab message sent from the Host to Electron main.
 * @param value - Untrusted candidate IPC message.
 * @returns Validated message, or `undefined` when not a valid host-to-main agent-tab message.
 */
export function parseHostToDesktopAgentTabMessage(value: unknown): HostToDesktopAgentTabMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined
  switch (value.type) {
    case 'agentTab.open': {
      if (!isSafeNonNegativeInt(value.requestId)
        || !isNonEmptyString(value.tabId)
        || !isNonEmptyString(value.partitionKey)
        || !isNonEmptyString(value.workspaceDir)) return undefined
      if (value.initialUrl !== undefined && typeof value.initialUrl !== 'string') return undefined
      const allowedSites = value.allowedSites === undefined ? undefined : parseStringArray(value.allowedSites)
      if (value.allowedSites !== undefined && allowedSites === undefined) return undefined
      const blockedSites = value.blockedSites === undefined ? undefined : parseStringArray(value.blockedSites)
      if (value.blockedSites !== undefined && blockedSites === undefined) return undefined
      return {
        type: 'agentTab.open',
        requestId: value.requestId,
        tabId: value.tabId,
        partitionKey: value.partitionKey,
        workspaceDir: value.workspaceDir,
        ...(value.initialUrl === undefined ? {} : { initialUrl: value.initialUrl }),
        ...(allowedSites === undefined ? {} : { allowedSites }),
        ...(blockedSites === undefined ? {} : { blockedSites }),
      }
    }
    case 'agentTab.clearPartition':
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.partitionKey) || !value.partitionKey.trim()) return undefined
      return { type: 'agentTab.clearPartition', requestId: value.requestId, partitionKey: value.partitionKey }
    case 'agentTab.close':
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.tabId)) return undefined
      return { type: 'agentTab.close', requestId: value.requestId, tabId: value.tabId }
    case 'agentTab.cdpCommand': {
      if (!isSafeNonNegativeInt(value.requestId)
        || !isNonEmptyString(value.tabId)
        || !isNonEmptyString(value.method)) return undefined
      if (value.params !== undefined && !isRecord(value.params)) return undefined
      if (value.sessionId !== undefined && !isNonEmptyString(value.sessionId)) return undefined
      return {
        type: 'agentTab.cdpCommand',
        requestId: value.requestId,
        tabId: value.tabId,
        method: value.method,
        ...(value.params === undefined ? {} : { params: value.params }),
        ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
      }
    }
    case 'agentTab.setVisibility': {
      if (!isNonEmptyString(value.tabId) || typeof value.visible !== 'boolean') return undefined
      const bounds = value.bounds === undefined ? undefined : parseBounds(value.bounds)
      if (value.bounds !== undefined && bounds === undefined) return undefined
      return {
        type: 'agentTab.setVisibility',
        tabId: value.tabId,
        visible: value.visible,
        ...(bounds === undefined ? {} : { bounds }),
      }
    }
    case 'agentTab.reparent': {
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.tabId)) return undefined
      if (value.mode !== 'hidden' && value.mode !== 'dock') return undefined
      const bounds = value.bounds === undefined ? undefined : parseBounds(value.bounds)
      if (value.bounds !== undefined && bounds === undefined) return undefined
      return {
        type: 'agentTab.reparent',
        requestId: value.requestId,
        tabId: value.tabId,
        mode: value.mode,
        ...(bounds === undefined ? {} : { bounds }),
      }
    }
    default:
      return undefined
  }
}

/**
 * Validate an agent browser tab message sent from Electron main to the Host.
 * @param value - Untrusted candidate IPC message.
 * @returns Validated message, or `undefined` when not a valid main-to-host agent-tab message.
 */
export function parseDesktopToHostAgentTabMessage(value: unknown): DesktopToHostAgentTabMessage | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined
  switch (value.type) {
    case 'agentTab.partitionCleared':
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.partitionKey) || !value.partitionKey.trim()) return undefined
      return { type: 'agentTab.partitionCleared', requestId: value.requestId, partitionKey: value.partitionKey }
    case 'agentTab.opened':
      if (!isSafeNonNegativeInt(value.requestId)
        || !isNonEmptyString(value.tabId)
        || !isNonEmptyString(value.targetId)
        || !isNonEmptyString(value.partition)
        || typeof value.url !== 'string'
        || typeof value.title !== 'string') return undefined
      return {
        type: 'agentTab.opened',
        requestId: value.requestId,
        tabId: value.tabId,
        targetId: value.targetId,
        partition: value.partition,
        url: value.url,
        title: value.title,
      }
    case 'agentTab.closed': {
      const requestId = parseOptionalRequestId(value.requestId)
      if (!requestId.ok || !isNonEmptyString(value.tabId)) return undefined
      if (value.reason !== undefined && typeof value.reason !== 'string') return undefined
      return {
        type: 'agentTab.closed',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        tabId: value.tabId,
        ...(value.reason === undefined ? {} : { reason: value.reason }),
      }
    }
    case 'agentTab.cdpResponse': {
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.tabId)) return undefined
      if (value.result !== undefined && !isRecord(value.result)) return undefined
      const error = value.error === undefined ? undefined : parseAgentTabCdpError(value.error)
      if (value.error !== undefined && error === undefined) return undefined
      if (value.result !== undefined && error !== undefined) return undefined
      return {
        type: 'agentTab.cdpResponse',
        requestId: value.requestId,
        tabId: value.tabId,
        ...(value.result === undefined ? {} : { result: value.result }),
        ...(error === undefined ? {} : { error }),
      }
    }
    case 'agentTab.cdpEvent': {
      if (!isNonEmptyString(value.tabId) || !isNonEmptyString(value.method)) return undefined
      if (value.params !== undefined && !isRecord(value.params)) return undefined
      if (value.sessionId !== undefined && !isNonEmptyString(value.sessionId)) return undefined
      return {
        type: 'agentTab.cdpEvent',
        tabId: value.tabId,
        method: value.method,
        ...(value.params === undefined ? {} : { params: value.params }),
        ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
      }
    }
    case 'agentTab.reparented':
      if (!isSafeNonNegativeInt(value.requestId) || !isNonEmptyString(value.tabId)) return undefined
      if (value.mode !== 'hidden' && value.mode !== 'dock') return undefined
      return {
        type: 'agentTab.reparented',
        requestId: value.requestId,
        tabId: value.tabId,
        mode: value.mode,
      }
    case 'agentTab.error': {
      const requestId = parseOptionalRequestId(value.requestId)
      if (!requestId.ok
        || !(isNonEmptyString(value.tabId) || (value.tabId === '' && value.code === 'PARTITION_CLEAR_FAILED' && requestId.value !== undefined))
        || !isNonEmptyString(value.code)
        || typeof value.message !== 'string') return undefined
      return {
        type: 'agentTab.error',
        ...(requestId.value === undefined ? {} : { requestId: requestId.value }),
        tabId: value.tabId,
        code: value.code,
        message: value.message,
      }
    }
    default:
      return undefined
  }
}

/**
 * Validate binary audio frame metadata before encoding or IPC forwarding.
 * @param value - Untrusted metadata candidate.
 * @returns Validated metadata, or `undefined` when invalid.
 */
export function parseScreenAudioFrameMetadata(value: unknown): ScreenAudioFrameMetadata | undefined {
  if (!isRecord(value)) return undefined
  if (!isUint32(value.streamId) || !isUint32(value.sequence)
    || !isFiniteNumber(value.sampleRate) || !VALID_SAMPLE_RATES.has(value.sampleRate)
    || !isSafeNonNegativeInt(value.channels) || value.channels < 1 || value.channels > 8
    || (value.endOfStream !== undefined && typeof value.endOfStream !== 'boolean')) return undefined
  return {
    streamId: value.streamId,
    sequence: value.sequence,
    sampleRate: value.sampleRate as ScreenAudioSampleRate,
    channels: value.channels,
    ...(value.endOfStream === undefined ? {} : { endOfStream: value.endOfStream }),
  }
}

function hostIsLittleEndian(): boolean {
  const probe = new Uint16Array([0x0102])
  return new Uint8Array(probe.buffer)[0] === 0x02
}

const LITTLE_ENDIAN_HOST = hostIsLittleEndian()

/**
 * Encode one PCM-S16LE audio frame into a length-prefixed binary packet (no JSON or base64 encoding).
 * @param frame - Validated stream metadata and PCM sample payload.
 * @returns Binary frame bytes beginning with {@link SCREEN_AUDIO_FRAME_MAGIC}.
 */
export function encodeScreenAudioFrame(frame: ScreenAudioFrameInput): Uint8Array {
  if (!isUint32(frame.streamId) || !isUint32(frame.sequence)
    || !VALID_SAMPLE_RATES.has(frame.sampleRate)
    || !Number.isSafeInteger(frame.channels) || frame.channels < 1 || frame.channels > 8) {
    throw new ScreenAudioFrameError('invalid-metadata', 'screen audio frame: invalid stream metadata')
  }
  const byteLength = frame.pcm.byteLength
  if (byteLength > MAX_SCREEN_AUDIO_FRAME_BYTES) {
    throw new ScreenAudioFrameError('frame-too-large', `screen audio frame: payload ${byteLength} exceeds ${MAX_SCREEN_AUDIO_FRAME_BYTES} bytes`)
  }
  if (byteLength % 2 !== 0) {
    throw new ScreenAudioFrameError('invalid-length', `screen audio frame: PCM-S16LE payload length ${byteLength} must be even`)
  }
  const packet = new Uint8Array(SCREEN_AUDIO_FRAME_HEADER_BYTES + byteLength)
  packet.set(SCREEN_AUDIO_FRAME_MAGIC, 0)
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  view.setUint8(4, SCREEN_AUDIO_FRAME_VERSION)
  view.setUint8(5, frame.channels)
  view.setUint8(6, AUDIO_FORMAT_PCM_S16LE)
  view.setUint8(7, frame.endOfStream === true ? AUDIO_FLAG_END_OF_STREAM : 0)
  view.setUint32(8, frame.streamId, true)
  view.setUint32(12, frame.sequence, true)
  view.setUint32(16, frame.sampleRate, true)
  view.setUint32(20, byteLength, true)
  if (frame.pcm instanceof Uint8Array) {
    packet.set(frame.pcm, SCREEN_AUDIO_FRAME_HEADER_BYTES)
  } else if (LITTLE_ENDIAN_HOST) {
    packet.set(new Uint8Array(frame.pcm.buffer, frame.pcm.byteOffset, frame.pcm.byteLength), SCREEN_AUDIO_FRAME_HEADER_BYTES)
  } else {
    for (let index = 0; index < frame.pcm.length; index++) {
      view.setInt16(SCREEN_AUDIO_FRAME_HEADER_BYTES + index * 2, frame.pcm[index] ?? 0, true)
    }
  }
  return packet
}

interface ParsedAudioHeader {
  readonly streamId: number
  readonly sequence: number
  readonly sampleRate: ScreenAudioSampleRate
  readonly channels: number
  readonly endOfStream: boolean
  readonly byteLength: number
}

function parseAudioFrameHeader(bytes: Uint8Array, offset: number): ParsedAudioHeader {
  for (let index = 0; index < SCREEN_AUDIO_FRAME_MAGIC.length; index++) {
    if (bytes[offset + index] !== SCREEN_AUDIO_FRAME_MAGIC[index]) {
      throw new ScreenAudioFrameError('invalid-magic', 'screen audio frame: invalid magic header')
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, SCREEN_AUDIO_FRAME_HEADER_BYTES)
  const version = view.getUint8(4)
  if (version !== SCREEN_AUDIO_FRAME_VERSION) {
    throw new ScreenAudioFrameError('unsupported-version', `screen audio frame: unsupported version ${version}`)
  }
  const channels = view.getUint8(5)
  const format = view.getUint8(6)
  const flags = view.getUint8(7)
  if (format !== AUDIO_FORMAT_PCM_S16LE) {
    throw new ScreenAudioFrameError('unsupported-format', `screen audio frame: unsupported format ${format}`)
  }
  const streamId = view.getUint32(8, true)
  const sequence = view.getUint32(12, true)
  const sampleRate = view.getUint32(16, true)
  const byteLength = view.getUint32(20, true)
  if (channels < 1 || channels > 8 || !VALID_SAMPLE_RATES.has(sampleRate)) {
    throw new ScreenAudioFrameError('invalid-metadata', 'screen audio frame: unsupported channel count or sample rate')
  }
  if (byteLength > MAX_SCREEN_AUDIO_FRAME_BYTES) {
    throw new ScreenAudioFrameError('frame-too-large', `screen audio frame: payload ${byteLength} exceeds ${MAX_SCREEN_AUDIO_FRAME_BYTES} bytes`)
  }
  if (byteLength % 2 !== 0) {
    throw new ScreenAudioFrameError('invalid-length', `screen audio frame: payload length ${byteLength} must be even`)
  }
  return {
    streamId,
    sequence,
    sampleRate: sampleRate as ScreenAudioSampleRate,
    channels,
    endOfStream: (flags & AUDIO_FLAG_END_OF_STREAM) !== 0,
    byteLength,
  }
}

function decodePcmPayload(bytes: Uint8Array, offset: number, byteLength: number): Int16Array {
  const sampleCount = byteLength / 2
  const pcm = new Int16Array(sampleCount)
  if (LITTLE_ENDIAN_HOST) {
    new Uint8Array(pcm.buffer).set(bytes.subarray(offset, offset + byteLength))
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, byteLength)
    for (let index = 0; index < sampleCount; index++) pcm[index] = view.getInt16(index * 2, true)
  }
  return pcm
}

/**
 * Decode a single complete binary screen audio frame packet.
 * @param bytes - Complete framed binary packet.
 * @returns Decoded metadata and PCM-S16LE sample buffer.
 */
export function decodeScreenAudioFrame(bytes: Uint8Array): ScreenAudioFrame {
  if (bytes.byteLength < SCREEN_AUDIO_FRAME_HEADER_BYTES) {
    throw new ScreenAudioFrameError('truncated-frame', 'screen audio frame: packet shorter than header')
  }
  const header = parseAudioFrameHeader(bytes, 0)
  const expectedLength = SCREEN_AUDIO_FRAME_HEADER_BYTES + header.byteLength
  if (bytes.byteLength < expectedLength) {
    throw new ScreenAudioFrameError('truncated-frame', `screen audio frame: expected ${expectedLength} bytes, got ${bytes.byteLength}`)
  }
  if (bytes.byteLength > expectedLength) {
    throw new ScreenAudioFrameError('invalid-length', `screen audio frame: trailing bytes after frame (${bytes.byteLength} > ${expectedLength})`)
  }
  return {
    streamId: header.streamId,
    sequence: header.sequence,
    sampleRate: header.sampleRate,
    channels: header.channels,
    endOfStream: header.endOfStream,
    pcm: decodePcmPayload(bytes, SCREEN_AUDIO_FRAME_HEADER_BYTES, header.byteLength),
  }
}

/** Incremental decoder for binary screen audio frames carried over stream/socket transports. */
export class ScreenAudioFrameDecoder {
  private buffer: Uint8Array = new Uint8Array(0)

  /** Pending buffered bytes awaiting completion of the next frame. */
  get bufferedBytes(): number { return this.buffer.byteLength }

  /**
   * Append one incoming binary chunk and extract all complete frames.
   * Rejects malformed headers or oversized lengths and discards corrupted buffered bytes.
   * @param chunk - Next raw binary transport chunk.
   * @returns All complete decoded frames extracted in arrival order.
   */
  push(chunk: Uint8Array): ScreenAudioFrame[] {
    if (chunk.byteLength === 0) return []
    const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength)
    combined.set(this.buffer, 0)
    combined.set(chunk, this.buffer.byteLength)
    let offset = 0
    const frames: ScreenAudioFrame[] = []
    try {
      while (combined.byteLength - offset >= SCREEN_AUDIO_FRAME_HEADER_BYTES) {
        const header = parseAudioFrameHeader(combined, offset)
        const total = SCREEN_AUDIO_FRAME_HEADER_BYTES + header.byteLength
        if (combined.byteLength - offset < total) break
        frames.push({
          streamId: header.streamId,
          sequence: header.sequence,
          sampleRate: header.sampleRate,
          channels: header.channels,
          endOfStream: header.endOfStream,
          pcm: decodePcmPayload(combined, offset + SCREEN_AUDIO_FRAME_HEADER_BYTES, header.byteLength),
        })
        offset += total
      }
      this.buffer = offset === combined.byteLength ? new Uint8Array(0) : combined.slice(offset)
      return frames
    } catch (error) {
      this.buffer = new Uint8Array(0)
      throw error
    }
  }

  /** Discard any buffered partial frame bytes. */
  reset(): void {
    this.buffer = new Uint8Array(0)
  }
}
