/**
 * Pure vocabulary for full-screen computer-use sessions (`ctx.screenSession`):
 * branded identifiers, state machine variants, request/spec split, display provider
 * interfaces, and person-input events. Browser-safe with no Host runtime side effects.
 * @module @moonweaveai/orsus-experimental-screen-session/types
 */

import { brandString, type Branded } from '@moonweaveai/orsus-brand'
import type {
  ComputerInputLeaseSnapshot,
  ComputerTakeoverReason,
  ComputerTakeoverReturnReason,
  EnvironmentInputOperation,
  InputLeaseTarget,
  TargetInputGuard,
} from '@moonweaveai/orsus-experimental-environment/types'
import type {
  EngineDeletionClosureReceipt,
  FactId,
  MemoryScope,
} from '@moonweaveai/orsus-experimental-memory/types'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { ModelModality } from '@moonweaveai/orsus-llm/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ApprovalOutcome, ApprovalRequestId } from '@moonweaveai/orsus-user-approval/types'

export type {
  ComputerInputLeaseSnapshot,
  ComputerTakeoverReason,
  ComputerTakeoverReturnReason,
  EngineDeletionClosureReceipt,
  EnvironmentInputOperation,
  FactId,
  InputLeaseTarget,
  MemoryScope,
  TargetInputGuard,
}

/** Identifies one host takeover span pairing `computer/takeover` `started` and `returned` records. */
export type HostTakeoverId = Branded<'TakeoverId'>

/**
 * Brand a host takeover identifier matching the shared `TakeoverId` brand.
 * @param value - opaque takeover id minted on pause or read from the log.
 * @returns the same string carrying the `TakeoverId` brand.
 */
export function HostTakeoverId(value: string): HostTakeoverId {
  return brandString<HostTakeoverId>(value)
}

/** Payload of `computer/takeover` logged when a person acquires control of the host computer. */
export interface HostTakeoverStartedData {
  /** Phase discriminator. */
  readonly phase: 'started'
  /** Identity pairing this record with its `returned` record. */
  readonly takeoverId: HostTakeoverId
  /** Computer target governed by this takeover (`'host'`). */
  readonly target: 'host'
  /** Why the person acquired control (`'mouse'`, `'keyboard'`, or `'manual'`). */
  readonly reason: ComputerTakeoverReason
  /** Epoch milliseconds when the person took control. */
  readonly startedAt: number
}

/** Payload of `computer/takeover` logged when host control returns to the agent. */
export interface HostTakeoverReturnedData {
  /** Phase discriminator. */
  readonly phase: 'returned'
  /** Identity pairing this record with its `started` record. */
  readonly takeoverId: HostTakeoverId
  /** Computer target governed by this takeover (`'host'`). */
  readonly target: 'host'
  /** Why the person originally acquired control (`'mouse'`, `'keyboard'`, or `'manual'`). */
  readonly reason: ComputerTakeoverReason
  /** Why control returned to the agent (`'human'`, `'timeout'`, or `'released'`). */
  readonly returnReason: ComputerTakeoverReturnReason
  /** Epoch milliseconds when the person took control. */
  readonly startedAt: number
  /** Epoch milliseconds when control returned to the agent. */
  readonly endedAt: number
  /** Non-negative milliseconds from `startedAt` to `endedAt`. */
  readonly durationMs: number
  /** Model-visible notice stating control duration and instructing the model to look again before acting. */
  readonly summary: string
}

/** Union of host-target `computer/takeover` Session event payloads written by `ctx.screenSession`. */
export type HostTakeoverEventData = HostTakeoverStartedData | HostTakeoverReturnedData

/** Identifies one full-screen session on this computer. */
export type ScreenSessionId = Branded<'ScreenSessionId'>

/**
 * Brand a full-screen session identifier.
 * @param value - opaque screen session id minted by the service or read from the log.
 * @returns the same string carrying the `ScreenSessionId` brand.
 */
export function ScreenSessionId(value: string): ScreenSessionId {
  return brandString<ScreenSessionId>(value)
}

/** Identifies one physical or virtual display managed by a display provider. */
export type DisplayId = Branded<'DisplayId'>

/**
 * Brand a display identifier.
 * @param value - provider-assigned display identifier.
 * @returns the same string carrying the `DisplayId` brand.
 */
export function DisplayId(value: string): DisplayId {
  return brandString<DisplayId>(value)
}

/** Approval identifier tracked during the `review` state; aliases {@link ApprovalRequestId}. */
export type ApprovalId = ApprovalRequestId

/** Principal initiating a screen session lifecycle action. */
export type ScreenSessionActor =
  | { readonly kind: 'human'; readonly id: string }
  | { readonly kind: 'resident'; readonly id: string }
  | { readonly kind: 'system'; readonly id: string }

/** Rectangle in display points (origin at the display's top-left corner). */
export interface DisplayBounds {
  /** Horizontal offset in display points. */
  readonly x: number
  /** Vertical offset in display points. */
  readonly y: number
  /** Positive width in display points. */
  readonly width: number
  /** Positive height in display points. */
  readonly height: number
}

/** Physical or virtual display metadata resolved at session open. */
export interface DisplayInfo {
  /** Stable display identifier within the display provider. */
  readonly id: DisplayId
  /** Human-readable display label (for example `"Built-in Retina Display"`). */
  readonly name: string
  /** Display bounds in logical points. */
  readonly bounds: DisplayBounds
  /** Backing pixel density multiplier (for example `1` or `2`). */
  readonly scaleFactor: number
  /** Whether this display is the OS primary display. */
  readonly primary: boolean
}

/** Closed list of configured speed preset names. */
export const SPEED_PRESETS = ['deliberate', 'balanced', 'fast'] as const

/** Caller-selectable execution pacing preset. */
export type SpeedPreset = (typeof SPEED_PRESETS)[number]

/** Closed list of post-action screenshot verification cadences. */
export const VERIFY_CADENCES = [
  'every-step',
  'commit-and-every-third',
  'change-or-commit',
] as const

/** When the agent captures another frame to verify screen state. */
export type VerifyCadence = (typeof VERIFY_CADENCES)[number]

/** Resolved speed profile stored in {@link ScreenSessionSpec} and logged with `screen/opened`. */
export interface SpeedProfile {
  /** Named preset from which this profile was resolved. */
  readonly preset: SpeedPreset
  /** Milliseconds to wait between consecutive actions. */
  readonly interStepDelayMs: number
  /** Post-action verification cadence. */
  readonly verifyCadence: VerifyCadence
}

/** Resolved person-takeover sensitivity and auto-resume timings. */
export interface TakeoverPolicy {
  /** Accumulated pointer travel in logical pixels required to pause the agent. */
  readonly thresholdPx: number
  /** Milliseconds of person stillness before control automatically returns unless pinned. */
  readonly resumeAfterMs: number
}

/** One numbered visual mark drawn by the screen overlay during `teaching` or tool execution. */
export interface ScreenMark {
  /** 1-based display index shown inside the mark badge. */
  readonly n: number
  /** Left coordinate in display points. */
  readonly x: number
  /** Top coordinate in display points. */
  readonly y: number
  /** Width in display points. */
  readonly w: number
  /** Height in display points. */
  readonly h: number
  /** Concise label naming the marked target or instruction. */
  readonly label: string
  /** Optional presentation role for overlay rendering. */
  readonly kind?: 'target' | 'teach' | 'info'
}

/** Concise step caption shown in the screen bar and overlay while the agent works. */
export interface StepCaption {
  /** Short action summary shown beside the agent cursor and in the bar. */
  readonly label: string
  /** Optional secondary detail (such as target application or control name). */
  readonly detail?: string
  /** Optional 1-based step index within the active run. */
  readonly stepIndex?: number
}

/** What caused the session to pause for person control. */
export type PauseCause = 'mouse' | 'keyboard' | 'manual'

/** Terminal outcome of a full-screen session. */
export type ScreenOutcome = 'done' | 'stopped' | 'failed'

/** Discriminated state machine of one full-screen session on this computer. */
export type ScreenState =
  | { readonly kind: 'ready' }
  | { readonly kind: 'teaching'; readonly marks: readonly ScreenMark[] }
  | { readonly kind: 'working'; readonly step?: StepCaption }
  | {
    readonly kind: 'paused'
    readonly by: PauseCause
    readonly pinned: boolean
    readonly since: number
  }
  | { readonly kind: 'review'; readonly approval: ApprovalId }
  | {
    readonly kind: 'finished'
    readonly outcome: ScreenOutcome
    readonly summary?: string
    readonly unverifiedInputNotice?: string
  }

/** Optional model route validated during `resolve()` for image-input support. */
export interface ScreenSessionModelRoute {
  /** Registered LLM provider route identifier. */
  readonly provider: string
  /** Model identifier on `provider`. */
  readonly model: string
  /** Pre-resolved model input modalities; when provided without `'image'`, `resolve()` refuses immediately. */
  readonly inputModalities?: readonly ModelModality[]
}

/** Caller request passed to {@link ScreenSessionService.resolve}; omitted fields fill from validated config. */
export interface ScreenSessionRequest {
  /** Existing work Session to bind; omitted mints a fresh id for `open()` to create. */
  readonly session?: SessionId
  /** Resident agent acting on the screen; omitted uses `config.defaultAgent`. */
  readonly agent?: ResidentId
  /** Target display id; omitted picks the display currently under the pointer. */
  readonly display?: DisplayId
  /** Execution speed preset; omitted uses `config.defaultSpeed`. */
  readonly speed?: SpeedPreset
  /** Optional model route checked for image-input support before opening. */
  readonly modelRoute?: ScreenSessionModelRoute
}

/**
 * Resolved, immutable full-screen session specification produced by {@link ScreenSessionService.resolve}
 * and logged verbatim inside `screen/opened`.
 */
export interface ScreenSessionSpec {
  /** Bound work Session identifier. */
  readonly session: SessionId
  /** Whether `open()` binds to an existing live Session or creates a new work Session. */
  readonly sessionBinding: 'existing' | 'new'
  /** Resident agent operating this screen session. */
  readonly agent: ResidentId
  /** Display geometry and scale factor captured at resolution. */
  readonly display: DisplayInfo
  /** Resolved inter-step delay and verification cadence. */
  readonly speed: SpeedProfile
  /** Resolved pointer threshold and stillness auto-resume policy. */
  readonly takeover: TakeoverPolicy
  /** Double-Escape chord window in milliseconds. */
  readonly stopChordMs: number
  /** Execution target for full-screen sessions on this machine. */
  readonly executionTarget: 'host'
  /** Configured computer-use provider name bound to this full-screen session. */
  readonly computerUseProvider: string
  /** Optional validated model route attached to this session. */
  readonly modelRoute?: {
    readonly provider: string
    readonly model: string
    readonly imageInputVerified: boolean
  }
}

/** Non-synthetic person input reported by the native input monitor. */
export type PersonInput =
  | {
    readonly kind: 'pointer-move'
    /** Horizontal pointer delta in logical pixels. */
    readonly dx: number
    /** Vertical pointer delta in logical pixels. */
    readonly dy: number
    /** Optional absolute pointer X coordinate in display points. */
    readonly x?: number
    /** Optional absolute pointer Y coordinate in display points. */
    readonly y?: number
  }
  | {
    readonly kind: 'pointer-button'
    /** Mouse button acted upon by the person. */
    readonly button: 'left' | 'right' | 'middle'
    /** True on button press, false on release. */
    readonly pressed: boolean
    /** Optional absolute pointer X coordinate in display points. */
    readonly x?: number
    /** Optional absolute pointer Y coordinate in display points. */
    readonly y?: number
  }
  | {
    readonly kind: 'key'
    /** Platform-neutral key identifier. */
    readonly key: string
    /** True on key down, false on key up. */
    readonly pressed: boolean
  }

/** Why a full-screen session was explicitly stopped before completion. */
export type StopReason =
  | { readonly kind: 'esc-chord' }
  | { readonly kind: 'bar-button' }
  | { readonly kind: 'menu-bar' }
  | { readonly kind: 'permission-revoked'; readonly detail?: string }
  | { readonly kind: 'helper-crashed'; readonly detail?: string }
  | { readonly kind: 'external'; readonly detail?: string }

/** Result returned by {@link ScreenSessionService.escPress}. */
export type EscPressResult =
  | { readonly kind: 'hint'; readonly expiresAt: number }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'ignored'; readonly reason: ScreenState['kind'] }

/** Metadata about an input action dispatched to the screen before post-action verification. */
export interface InFlightInputInfo {
  /** Action verb dispatched (for example `'click'`, `'drag'`, `'typeText'`). */
  readonly action: string
  /** Input delivery tier (`1` AX, `2` per-process, `3` HID pointer/keyboard). */
  readonly tier: 1 | 2 | 3
  /** Optional human-readable target label. */
  readonly label?: string
  /** Epoch milliseconds when the input was dispatched. */
  readonly dispatchedAt: number
}

/** A person's standing choices for full-screen sessions, applied until the service is replaced. */
export interface ScreenSessionChoices {
  /** Whether full-screen sessions may open. */
  readonly enabled: boolean
  /** Speed preset of a request that names none. */
  readonly speed: SpeedPreset
}

/** Optional behavior flags when resolving an active review approval. */
export interface ReviewResolutionOptions {
  /**
   * When `true` alongside a `'cancelled'` outcome (the person chose "I'll do it"),
   * immediately hands control to the person in a pinned manual pause.
   */
  readonly handControlToPerson?: boolean
}

/** Closed list of model-classified full-screen request modes (`teach` vs `do`). */
export const SCREEN_REQUEST_MODES = ['teach', 'do'] as const

/** Model-classified intent for a full-screen request (`teach` draws marks only; `do` acts). */
export type ScreenRequestMode = (typeof SCREEN_REQUEST_MODES)[number]

/** Structured first-step classification emitted by the model for a full-screen request. */
export interface ScreenFirstStepClassification {
  /** Whether the agent should teach with `cua.annotate` marks or act directly on the screen. */
  readonly mode: ScreenRequestMode
  /** Optional concise model explanation of the chosen mode or first action. */
  readonly summary?: string
}

/** Options accepted by {@link ScreenSessionService.continueFromTeaching} (`"Do it, and …"` handoff). */
export interface ContinueFromTeachingOptions {
  /** Optional follow-up request text (for example `"Do it, and email it to Yuki"`). */
  readonly followUp?: string
  /** Optional explicit step caption for the entering `working` state. */
  readonly step?: StepCaption
}

/** Result returned by {@link ScreenSessionService.continueFromTeaching}. */
export interface TeachToDoTransition {
  /** Numbered marks from the prior `teaching` turn retained for reuse as initial `do` targets. */
  readonly reusedMarks: readonly ScreenMark[]
  /** Follow-up request text when supplied by the caller. */
  readonly followUp?: string
  /** Resulting `working` state after clearing teach marks. */
  readonly state: Extract<ScreenState, { readonly kind: 'working' }>
}

/** One active global pinned "How you like things done" preference backed by `ctx.memoryEngine`. */
export interface ScreenPreference {
  /** Bitemporal memory fact identifier owned by `ctx.memoryEngine`. */
  readonly factId: FactId
  /** Monotonic revision number of this preference version. */
  readonly revision: number
  /** Human-authored preference statement ("How you like things done"). */
  readonly statement: string
  /** Stable slot key identifying this preference across superseding edits. */
  readonly key: string
  /** Global memory scope storing this preference (`{ layer: 'global', id }`). */
  readonly scope: MemoryScope
  /** Always `true` for active pinned computer-use preferences. */
  readonly pinned: boolean
  /** ISO-8601 reality validity start timestamp. */
  readonly validFrom: string
  /** ISO-8601 recording timestamp in memory storage. */
  readonly recordedFrom: string
  /** Superseded predecessor fact id when edited, or `null` for an initial version. */
  readonly supersedesFactId: string | null
}

/** Optional scope and slot filters for computer-use preferences. */
export interface ScreenPreferenceScopeOptions {
  /** Resident anchor for `ctx.memoryEngine`; omitted uses `ResidentId(config.defaultAgent)`. */
  readonly resident?: ResidentId
  /** Global scope identifier override; omitted uses `config.preferences.scopeId`. */
  readonly scopeId?: string
  /** Stable slot key. Omission selects all slots on read and assigns a unique key on creation. */
  readonly key?: string
}

/** Options accepted by {@link ScreenSessionService.addPreference}. */
export type AddScreenPreferenceOptions = ScreenPreferenceScopeOptions

/** Options accepted by {@link ScreenSessionService.updatePreference}. */
export interface UpdateScreenPreferenceOptions extends ScreenPreferenceScopeOptions {
  /** Optional audit reason recorded on the superseding preference version. */
  readonly reason?: string
}

/** Options accepted by {@link ScreenSessionService.removePreference} and {@link ScreenSessionService.clearPreferences}. */
export interface RemoveScreenPreferenceOptions extends ScreenPreferenceScopeOptions {
  /** Optional deletion audit reason forwarded to `ctx.memoryEngine.forgetWithClosure`. */
  readonly reason?: string
}

/** Result returned by {@link ScreenSessionService.updatePreference} after superseding the prior version. */
export interface ScreenPreferenceUpdateResult {
  /** Superseded prior fact id preserved in bitemporal memory history. */
  readonly previousFactId: FactId
  /** Newly active superseding preference fact. */
  readonly preference: ScreenPreference
  /** Always `true`: edits supersede prior versions rather than mutating in place. */
  readonly superseded: true
}

/** Result returned by {@link ScreenSessionService.clearPreferences}. */
export interface ScreenPreferencesClearResult {
  /** Number of active preference facts purged. */
  readonly clearedCount: number
  /** Fact identifiers purged through `ctx.memoryEngine.forgetWithClosure`. */
  readonly clearedFactIds: readonly FactId[]
  /** `D_closure` deletion receipt when at least one preference was purged; absent when already empty. */
  readonly receipt?: EngineDeletionClosureReceipt
}

/** Immutable read snapshot of one live full-screen session. */
export interface ScreenSessionSnapshot {
  /** Screen session identifier. */
  readonly id: ScreenSessionId
  /** Resolved specification frozen at open. */
  readonly spec: ScreenSessionSpec
  /** Current state machine variant. */
  readonly state: ScreenState
  /** True when the screen bar is collapsed to the orb while the session state runs unchanged. */
  readonly hidden: boolean
  /** True while the first Escape press is awaiting a second Escape within `stopChordMs`. */
  readonly stopHint: boolean
  /** Epoch milliseconds when the single-Escape hint expires; absent when `stopHint` is false. */
  readonly stopHintExpiresAt?: number
  /** Epoch milliseconds when active `teaching` marks expire automatically; absent outside `teaching`. */
  readonly teachMarksExpiresAt?: number
  /** Marks retained from the most recent `teaching` step for `"Do it, and …"` target reuse. */
  readonly lastTeachMarks?: readonly ScreenMark[]
  /** Active global pinned preferences recalled into model-visible context at session open, when any. */
  readonly recalledPreferences?: readonly ScreenPreference[]
  /** True only when `ctx.memoryEngine` was mounted at session open and preference recall failed. */
  readonly preferencesContextDegraded?: boolean
  /** Unverified input currently in flight, when any. */
  readonly inFlightInput?: InFlightInputInfo
  /** Epoch milliseconds when the screen session opened. */
  readonly openedAt: number
  /** Epoch milliseconds when the screen session reached a terminal state, when finished. */
  readonly closedAt?: number
  /** Number of completed person takeover pauses in this screen session. */
  readonly takeoverCount: number
  /** Total accumulated person control duration across completed pauses, in milliseconds. */
  readonly totalTakeoverMs: number
}

/** Live handle returned by {@link ScreenSessionService.open}. */
export interface ScreenSessionHandle {
  /** Screen session identifier. */
  readonly id: ScreenSessionId
  /** Bound work Session identifier. */
  readonly session: SessionId
  /** Frozen resolved specification. */
  readonly spec: ScreenSessionSpec
  /** AbortSignal aborted immediately when the session stops or closes. */
  readonly signal: AbortSignal
  /**
   * Read the latest immutable snapshot of this screen session, or `undefined` after {@link close}.
   * @returns current snapshot or `undefined`.
   */
  snapshot(): ScreenSessionSnapshot | undefined
  /**
   * Close this screen session and release its timers and listeners.
   * @returns resolution once teardown has completed.
   */
  close(): Promise<void>
}

/** Captured display image returned by a {@link ScreenDisplayProvider}. */
export interface DisplayFrame {
  /** Display that produced this frame. */
  readonly displayId: DisplayId
  /** Encoded image media type. */
  readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  /** Base64-encoded image bytes. */
  readonly dataBase64: string
  /** Pixel width of the encoded frame. */
  readonly width: number
  /** Pixel height of the encoded frame. */
  readonly height: number
  /** Display backing scale factor when captured. */
  readonly scaleFactor: number
  /** Epoch milliseconds when captured. */
  readonly capturedAt: number
}

/** Display-level input action dispatched through a {@link ScreenDisplayProvider}. */
export type DisplayInputAction =
  | {
    readonly kind: 'click'
    readonly x: number
    readonly y: number
    readonly button?: 'left' | 'right' | 'middle'
    readonly clickCount?: 1 | 2
    readonly tier?: 1 | 2 | 3
    readonly intent?: string
    readonly label?: string
  }
  | {
    readonly kind: 'typeText'
    readonly text: string
    readonly tier?: 1 | 2 | 3
    readonly intent?: string
    readonly label?: string
  }
  | {
    readonly kind: 'pressKey'
    readonly key: string
    readonly modifiers?: readonly string[]
    readonly tier?: 1 | 2 | 3
    readonly intent?: string
    readonly label?: string
  }
  | {
    readonly kind: 'drag'
    readonly fromX: number
    readonly fromY: number
    readonly toX: number
    readonly toY: number
    readonly tier?: 1 | 2 | 3
    readonly intent?: string
    readonly label?: string
  }

/** Outcome returned by {@link ScreenDisplayProvider.dispatchInput}. */
export interface DisplayInputReceipt {
  /** Always `true` once the input was handed to the display backend. */
  readonly dispatched: true
  /** `false` until a subsequent frame confirms screen state changed. */
  readonly verified: boolean
  /** Input delivery tier actually executed by the provider. */
  readonly tier: 1 | 2 | 3
  /** One sentence for the model when the provider saw that the input changed nothing. */
  readonly note?: string
}

/**
 * Display capture, enumeration, and input provider registered with {@link ScreenSessionService}.
 * Native host drivers (CU-3/4/5) and deterministic test fakes implement this seam.
 */
export interface ScreenDisplayProvider {
  /** Provider name for diagnostics (for example `'fake-display'` or `'computer-use-host-screen'`). */
  readonly name: string
  /**
   * Populate the display list and pointer target before asynchronous resolution.
   * @param signal - cancellation for the pending display query.
   * @returns completion when the display snapshot is available.
   */
  prepareDisplays?(signal?: AbortSignal): Promise<void>
  /**
   * Enumerate currently attached displays.
   * @returns read-only list of available displays.
   */
  listDisplays(): readonly DisplayInfo[]
  /**
   * Return the display currently under the person's pointer, or the primary fallback when pointer position is unavailable.
   * @returns display info, or `undefined` when no displays are attached.
   */
  displayUnderPointer(): DisplayInfo | undefined
  /**
   * Capture the selected display with the exclusions supported by this provider.
   * @param displayId - target display identifier.
   * @returns encoded display frame.
   */
  capture(displayId: DisplayId): Promise<DisplayFrame>
  /**
   * Dispatch one display-level input action.
   * @param displayId - target display identifier.
   * @param action - input operation to execute.
   * @returns dispatch receipt noting tier and verification state.
   */
  dispatchInput(displayId: DisplayId, action: DisplayInputAction): Promise<DisplayInputReceipt>
  /**
   * Optional overlay annotation hook drawing marks without dispatching input.
   * @param displayId - target display identifier.
   * @param marks - numbered overlay marks to display.
   * @returns echoed marks after drawing.
   */
  annotate?(displayId: DisplayId, marks: readonly ScreenMark[]): Promise<readonly ScreenMark[]>
}

/**
 * Service Definition mounted at `ctx.screenSession`.
 * Owns full-screen session resolution, Session binding, state transitions, person takeover
 * timers, double-Escape stop chords, review routing, orb visibility, and display providers.
 */
export interface ScreenSessionService {
  /**
   * Replace a person's standing choices for full-screen sessions; absent fields keep their value.
   * Switching sessions off stops the open ones.
   * @param choices - fields to replace.
   * @returns after every session stopped by the change has settled.
   */
  configure(choices: Partial<ScreenSessionChoices>): Promise<void>
  /**
   * Register a {@link ScreenDisplayProvider} until the returned disposer runs.
   * @param provider - display provider to make active for `resolve()` and display actions.
   * @returns idempotent disposer withdrawing this exact registration.
   */
  registerDisplayProvider(provider: ScreenDisplayProvider): () => void
  /**
   * Read the currently active display provider, if one is registered.
   * @returns active display provider or `undefined`.
   */
  displayProvider(): ScreenDisplayProvider | undefined
  /**
   * Resolve a caller request into an immutable {@link ScreenSessionSpec}.
   * Fills all defaults explicitly from validated plugin config and fails loudly on missing display,
   * unknown Session, or a model route lacking image input.
   * @param request - caller-supplied overrides.
   * @returns frozen, fully resolved specification ready for {@link open}.
   */
  resolve(request: ScreenSessionRequest): ScreenSessionSpec
  /**
   * Refresh displays and check model route image-input modalities against `ctx.llm`
   * when `request.modelRoute` is provided without pre-resolved `inputModalities`.
   * @param request - caller-supplied overrides.
   * @param signal - optional cancellation signal for display preparation and model lookup.
   * @returns frozen, fully resolved specification ready for {@link open}.
   */
  resolveWithModelCheck(request: ScreenSessionRequest, signal?: AbortSignal): Promise<ScreenSessionSpec>
  /**
   * Open a full-screen session bound to `spec.session` (binding an existing Session or creating a
   * new work Session), log `screen/opened`, emit `screen/state`, and return a live handle.
   * @param spec - resolved specification from {@link resolve}.
   * @param actor - principal opening this screen session.
   * @returns live handle owning the session's `AbortSignal`.
   */
  open(spec: ScreenSessionSpec, actor: ScreenSessionActor): Promise<ScreenSessionHandle>
  /**
   * Read an immutable snapshot of one open screen session.
   * @param id - screen session identifier.
   * @returns snapshot, or `undefined` when unknown or closed.
   */
  get(id: ScreenSessionId): ScreenSessionSnapshot | undefined
  /**
   * List snapshots of all currently open screen sessions in creation order.
   * @returns read-only list of open session snapshots.
   */
  list(): readonly ScreenSessionSnapshot[]
  /**
   * Look up the currently open screen session bound to work Session `sessionId`.
   * @param sessionId - bound work Session identifier.
   * @returns immutable snapshot of the open screen session, or `undefined` when none is bound.
   */
  findBySession(sessionId: SessionId): ScreenSessionSnapshot | undefined
  /**
   * Resolve the shared `InputLease` target key (`{ kind: 'host', displayId }`) owned by this screen session.
   * @param id - open screen session identifier.
   * @returns host input lease target descriptor.
   */
  hostInputTarget(id: ScreenSessionId): InputLeaseTarget
  /**
   * Acquire a shared in-flight agent input guard on the screen session's host `InputLease`.
   * Raises `ENVIRONMENT_INPUT_LEASED` during pause, review or a display takeover,
   * and `SCREEN_SESSION_INVALID_STATE` after completion.
   * @param id - open screen session identifier.
   * @param operation - dispatching provider and optional caller identifier.
   * @returns idempotent guard that MUST be released in `finally`.
   */
  acquireHostInputGuard(id: ScreenSessionId, operation: EnvironmentInputOperation): TargetInputGuard
  /**
   * Report whether agent input dispatches are currently blocked on this screen session's host `InputLease`.
   * @param id - open screen session identifier.
   * @returns `true` during pause, review, a display takeover or after completion.
   */
  isHostInputBlocked(id: ScreenSessionId): boolean
  /**
   * Inspect the active or draining exclusive host `InputLease` snapshot for this screen session.
   * @param id - open screen session identifier.
   * @returns lease snapshot when blocked, or `undefined` when unblocked.
   */
  activeHostInputLease(id: ScreenSessionId): ComputerInputLeaseSnapshot | undefined
  /**
   * Enter the `teaching` state with numbered overlay marks and no input dispatch, arming the
   * configured `teachMarkLifetimeMs` automatic expiry timer.
   * @param id - open screen session identifier.
   * @param marks - numbered overlay marks to present.
   */
  startTeaching(id: ScreenSessionId, marks: readonly ScreenMark[]): void
  /**
   * Replace the active `teaching` marks, refresh the configured `teachMarkLifetimeMs` timer,
   * and emit updated overlay marks. Passing an empty list clears marks and returns to `ready`.
   * @param id - open screen session identifier.
   * @param marks - refreshed numbered overlay marks.
   */
  refreshTeachingMarks(id: ScreenSessionId, marks: readonly ScreenMark[]): void
  /**
   * Cancel the active teach-mark timer, clear overlay marks, and return `teaching` to `ready`
   * (for example when the person clicks "Got it" or starts a fresh prompt).
   * @param id - open screen session identifier.
   */
  clearTeachingMarks(id: ScreenSessionId): void
  /**
   * Transition from `teaching` (or `ready` with retained marks) into `working` for a
   * `"Do it, and …"` follow-up in the same bound Session, clearing active overlay marks and
   * returning the prior annotated marks for target reuse.
   * @param id - open screen session identifier.
   * @param options - optional follow-up text and step caption.
   * @returns transition summary carrying reused marks and the new `working` state.
   */
  continueFromTeaching(id: ScreenSessionId, options?: ContinueFromTeachingOptions): TeachToDoTransition
  /**
   * List active global pinned "How you like things done" preferences from `ctx.memoryEngine`.
   * Fails with `SCREEN_MEMORY_UNAVAILABLE` when `ctx.memoryEngine` is not mounted.
   * @param options - optional slot key, resident anchor and global scope id override.
   * @returns ordered list of active global pinned preference facts.
   */
  listPreferences(options?: ScreenPreferenceScopeOptions): Promise<readonly ScreenPreference[]>
  /**
   * Store a new global pinned "How you like things done" preference fact in `ctx.memoryEngine`.
   * Fails with `SCREEN_MEMORY_UNAVAILABLE` when `ctx.memoryEngine` is not mounted.
   * @param statement - non-blank preference text authored by the person.
   * @param options - optional slot key, resident anchor, and global scope id override.
   * @returns newly committed pinned global preference fact.
   */
  addPreference(statement: string, options?: AddScreenPreferenceOptions): Promise<ScreenPreference>
  /**
   * Edit an existing preference by superseding the prior fact in `ctx.memoryEngine` (preserving
   * full bitemporal history, never mutating in place).
   * @param factId - active preference fact id to supersede.
   * @param statement - replacement non-blank preference text.
   * @param options - optional audit reason, resident anchor, and global scope id override.
   * @returns update result naming the superseded fact id and newly active preference fact.
   */
  updatePreference(
    factId: FactId,
    statement: string,
    options?: UpdateScreenPreferenceOptions,
  ): Promise<ScreenPreferenceUpdateResult>
  /**
   * Remove one active preference fact through `ctx.memoryEngine.forgetWithClosure`.
   * @param factId - active preference fact id to forget.
   * @param options - optional audit reason, resident anchor, and global scope id override.
   * @returns `D_closure` deletion receipt from `ctx.memoryEngine`.
   */
  removePreference(
    factId: FactId,
    options?: RemoveScreenPreferenceOptions,
  ): Promise<EngineDeletionClosureReceipt>
  /**
   * Clear all active global computer-use preferences through `ctx.memoryEngine.forgetWithClosure`
   * without touching unrelated global memory facts.
   * @param options - optional audit reason, resident anchor, and global scope id override.
   * @returns clear count, purged fact ids, and optional `D_closure` deletion receipt.
   */
  clearPreferences(options?: RemoveScreenPreferenceOptions): Promise<ScreenPreferencesClearResult>
  /**
   * Enter the `working` state with an optional initial step caption.
   * @param id - open screen session identifier.
   * @param step - optional caption describing the active step.
   */
  startWorking(id: ScreenSessionId, step?: StepCaption): void
  /**
   * Update the active step caption while in the `working` state.
   * @param id - open screen session identifier.
   * @param step - new step caption.
   */
  updateStep(id: ScreenSessionId, step: StepCaption): void
  /**
   * Record that a screen input action has been dispatched and is awaiting post-action verification.
   * @param id - open screen session identifier.
   * @param input - dispatched action verb, delivery tier, and optional label.
   */
  markInputDispatched(id: ScreenSessionId, input: Omit<InFlightInputInfo, 'dispatchedAt'>): void
  /**
   * Clear the pending unverified input marker after a subsequent look confirms screen state.
   * @param id - open screen session identifier.
   */
  markInputVerified(id: ScreenSessionId): void
  /**
   * Report non-synthetic person input from the native monitor. Accumulates pointer travel against
   * `thresholdPx` or pauses immediately on pointer button or key press, arming or resetting the
   * `resumeAfterMs` stillness timer unless pinned.
   * @param id - open screen session identifier.
   * @param input - pointer or keyboard event from the person.
   */
  personInput(id: ScreenSessionId, input: PersonInput): void
  /**
   * Pin or unpin person control. Pinning holds a pause indefinitely (entering a manual pause if
   * currently working); unpinning resumes work immediately.
   * @param id - open screen session identifier.
   * @param pinned - `true` to hold pause indefinitely; `false` to resume.
   */
  pin(id: ScreenSessionId, pinned: boolean): void
  /**
   * Wait until review and person control both end. Recheck the display lease and session state on each wake.
   * Rejects immediately if the session stops, closes, or `signal` aborts.
   * @param id - open screen session identifier.
   * @param signal - optional caller cancellation signal.
   * @returns resolution once agent input may proceed.
   */
  waitUntilNotPaused(id: ScreenSessionId, signal?: AbortSignal): Promise<void>
  /**
   * Handle a global Escape key press for the double-Escape stop chord.
   * First press while working arms the `stopChordMs` hint; second press within the window stops
   * cleanly. Escape during `review` never decides or cancels the pending approval.
   * @param id - open screen session identifier.
   * @param actor - optional principal attribution when the second press stops the session.
   * @returns whether the press armed a hint, stopped the session, or was ignored.
   */
  escPress(id: ScreenSessionId, actor?: ScreenSessionActor): Promise<EscPressResult>
  /**
   * Transition to `review` bound to one shared approval identifier (bar card and Inbox share it).
   * @param id - open screen session identifier.
   * @param approval - approval request id from `ctx.approval`.
   */
  enterReview(id: ScreenSessionId, approval: ApprovalId): void
  /**
   * Leave `review` without dropping a person takeover. An unavailable approval holds a manual pause.
   * @param id - open screen session identifier.
   * @param approval - approval request id matching the active review state.
   * @param outcome - closed approval outcome.
   * @param options - optional behavior overrides (such as handing control to the person on cancel).
   */
  resolveReview(
    id: ScreenSessionId,
    approval: ApprovalId,
    outcome: ApprovalOutcome,
    options?: ReviewResolutionOptions,
  ): void
  /**
   * Toggle bar visibility (orb mode) without changing the session's state or timers.
   * @param id - open screen session identifier.
   * @param hidden - `true` to collapse to the orb, `false` to show the bar.
   */
  setHidden(id: ScreenSessionId, hidden: boolean): void
  /**
   * Reveal the floating bar for an open screen session even if it was previously hidden or collapsed.
   * @param id - open screen session identifier.
   */
  reveal(id: ScreenSessionId): void
  /**
   * Mark an open screen session completed or failed, logging `screen/closed` once.
   * @param id - open screen session identifier.
   * @param outcome - terminal non-stop outcome (`'done'` or `'failed'`).
   * @param summary - optional final summary presented in the bar.
   */
  finish(id: ScreenSessionId, outcome: 'done' | 'failed', summary?: string): void
  /**
   * Stop an open screen session immediately: abort its controller, cancel timers, attach a
   * `"nothing is retried"` notice if the last dispatched input was unverified, and log `screen/closed`.
   * @param id - open screen session identifier.
   * @param actor - principal stopping the session.
   * @param reason - structured reason for stopping.
   * @returns resolution once stop teardown has settled.
   */
  stop(id: ScreenSessionId, actor: ScreenSessionActor, reason: StopReason): Promise<void>
  /**
   * Close a screen session, cleaning up all timers and listeners and logging `screen/closed` if
   * the session had not already reached a terminal state. Idempotent after close.
   * @param id - screen session identifier.
   * @returns resolution once resources are released.
   */
  close(id: ScreenSessionId): Promise<void>
}
