/** React-free state of one Session's Environment tab: status, the attached surface, takeover, and input. @module */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { RemoteResult, RemoteStreamHandle } from '@moonweaveai/orsus-typert-protocol'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  BrowserMetaState, CompileRoutineResult, ComputerDockSize, ComputerUseSettingsPatch, ComputerUseSettingsSnapshot,
  ContainerActionKind, ComputerUseCheckStep, ContainerRuntimeReadiness, DeskLifecycleRequest, DeskListSnapshot, DeskSignInState,
  DeskThumbnailBatch, DeskThumbnailFrame, DockBoundsRect, EnvironmentControlPlane, EnvironmentViewStatus,
  HostDesktopStatusCode, OpenFullScreenResult, StepInState, TakeoverId, TakeoverView, ViewFrame, ViewId, ViewInput,
  ViewSurface, VirtualCursorState,
} from '../types.ts'
import { nextComputerDockSize } from './dock-layout.ts'
import { sshConnectErrorOf, type SshConnectError } from './ssh-profiles.ts'

/** Time between reads of a running engine setup. */
const SETUP_POLL_MS = 2000

/** The generated Client namespace of the Host's `environmentView` service, as the model uses it. */
export interface EnvironmentViewRemote {
  /** Read the bound environment and any takeover. */
  status(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<EnvironmentViewStatus>>
  /** Take the surface over for the human. */
  startTakeover(sessionId: SessionId, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): Promise<RemoteResult<TakeoverView>>
  /** Change the current controller's temporary desktop browsing grant. */
  setTakeoverBrowsing?(
    sessionId: SessionId, viewId: ViewId, takeoverId: TakeoverId, enabled: boolean, signal: AbortSignal,
  ): Promise<RemoteResult<boolean>>
  /** Hand control back to the Agent. */
  returnTakeover(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<void>>
  /** Attach one surface; the handle carries frames down and input up. */
  attach(sessionId: SessionId, surface: ViewSurface, signal: AbortSignal): RemoteStreamHandle<ViewFrame, ViewInput>
  /** Optional unified control-plane snapshot (targets, snapshots, Docker health, pause state, CUA telemetry). */
  controlPlane?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<EnvironmentControlPlane>>
  /** Optional standalone pause/resume toggle independent of surface takeover. */
  setPaused?(sessionId: SessionId, paused: boolean, signal: AbortSignal): Promise<RemoteResult<boolean>>
  /** Optional target switcher binding the Session to Host, Container, or SSH Remote. */
  switchTarget?(sessionId: SessionId, targetId: string, signal: AbortSignal): Promise<RemoteResult<EnvironmentControlPlane>>
  /** Optional container lifecycle control (`start`, `stop`, `snapshot`, `restore`, `reset`). */
  containerAction?(
    sessionId: SessionId,
    action: ContainerActionKind,
    snapshotId: string | null,
    label: string | null,
    signal: AbortSignal,
  ): Promise<RemoteResult<EnvironmentControlPlane>>
  /** Optional routine compiler solidifying recorded CUA actions into a deterministic zero-token skill. */
  compileRoutine?(
    sessionId: SessionId,
    name: string | null,
    signal: AbortSignal,
  ): Promise<RemoteResult<CompileRoutineResult>>
  /** Optional Desktop Strip desk enumeration and `DK-4` runtime readiness (`DK-2` / `DK-3`). */
  listDesks?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<DeskListSnapshot>>
  /** Optional on-demand `152×95` Desktop Strip thumbnail sampler (`DK-2`). */
  captureDeskThumbnails?(
    sessionId: SessionId,
    deskIds: readonly string[],
    signal: AbortSignal,
  ): Promise<RemoteResult<DeskThumbnailBatch>>
  /** Optional agent computer lifecycle command (`DK-3`: `give`, `wake`, `sleep`, `restart`, `reset`, `remove`). */
  deskLifecycle?(
    sessionId: SessionId,
    request: DeskLifecycleRequest,
    signal: AbortSignal,
  ): Promise<RemoteResult<DeskListSnapshot>>
  /** Optional full-screen mode launcher triggered by `"Expand"` on `This computer` (`DK-1`). */
  openFullScreen?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<OpenFullScreenResult>>
  /** Optional BT-2 browser-tab sign-in handoff bridge (`begin`, `bounds`, `handback`). */
  browserTabSignIn?(
    sessionId: SessionId,
    action: 'begin' | 'bounds' | 'handback',
    bounds: DockBoundsRect | null,
    signal: AbortSignal,
  ): Promise<RemoteResult<DeskSignInState>>
  /** Optional unified Settings › Computer use snapshot (`CU-11` / `BT-3` / `DK-7`). */
  getComputerUseSettings?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<ComputerUseSettingsSnapshot>>
  /** Optional Settings › Computer use updater (`CU-11` / `BT-3` / `DK-7`). */
  updateComputerUseSettings?(
    sessionId: SessionId,
    patch: ComputerUseSettingsPatch,
    signal: AbortSignal,
  ): Promise<RemoteResult<ComputerUseSettingsSnapshot>>
  /** Optional `DK-4` live container runtime re-probe. */
  reprobeContainerRuntime?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<ContainerRuntimeReadiness>>
  /** Optional `BT-3` agent browser partition clear action. */
  clearAgentBrowserPartition?(sessionId: SessionId, partitionKey: string, signal: AbortSignal): Promise<RemoteResult<void>>
  /** Optional `CU-11` full-screen preferences saver. */
  saveScreenPreferences?(sessionId: SessionId, preferencesText: string, signal: AbortSignal): Promise<RemoteResult<string>>
  /** Optional computer-use check: tries each part of screen control on the Host. */
  checkComputerUse?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<readonly ComputerUseCheckStep[]>>
  /** Optional `CU-11` first-use sheet reset action (`"Show again"`). */
  resetFirstUseSheet?(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<void>>
}

/** Feedback state from the last routine solidification request. */
export interface RoutineCompileStatus {
  /** Result status of the compilation request. */
  readonly kind: 'compiled' | 'empty' | 'failed'
  /** Compiled skill name when `kind === 'compiled'`. */
  readonly skillName?: string | undefined
  /** Number of steps compiled when `kind === 'compiled'`. */
  readonly stepCount?: number | undefined
  /** Human review in memory is required before replay. */
  readonly pendingReview?: boolean | undefined
}

/** How the attached surface is doing. */
export type ViewConnection = 'idle' | 'connecting' | 'live' | 'waiting' | 'ended' | 'failed' | 'unavailable'

/** The latest browser screencast frame. */
export interface ViewScreen {
  /** Base64 JPEG image. */
  readonly data: string
  /** Viewport width in CSS pixels. */
  readonly width: number
  /** Viewport height in CSS pixels. */
  readonly height: number
}

/** Why the last user action did not go through; the view shows copy for it. */
export type ViewNotice =
  | 'refused'
  | 'browsing-failed'
  | 'takeover-failed'
  | 'takeover-active'
  | 'return-log-failed'
  | 'input-release-failed'
  | 'switch-failed'
  | 'switch-queued'
  | 'container-failed'
  | 'pause-failed'

/** A position recorded for one step, in pixels of that step's screenshot. */
export interface RecordedStepMark {
  /** `point` is the coordinate a pointer action used, `drag` its swept box, `annotate` a numbered overlay box. */
  readonly kind: 'point' | 'drag' | 'annotate'
  readonly x: number
  readonly y: number
  /** Box size; zero for a point. */
  readonly w: number
  readonly h: number
  /** Number the agent gave an annotate mark. */
  readonly n?: number | undefined
}

/** Historical CUA step frame focused from the conversation transcript inside the Computer Dock. */
export interface FocusedStepFrame {
  /** Originating tool call identifier. */
  readonly callId: string
  /** Surface kind recorded on the step (`'browser'` or `'computer'`). */
  readonly surface: 'browser' | 'computer'
  /** Action method recorded on the step (e.g. `click`, `type`, `navigate`). */
  readonly method: string
  /** Compact human-readable caption summarizing the step. */
  readonly caption: string
  /** Optional durable frame attachment identifier. */
  readonly frameAttachmentId?: string | undefined
  /** Resolved blob/data image URL when the frame attachment loaded. */
  readonly imageSrc?: string | undefined
  /** Optional target application name. */
  readonly targetApp?: string | undefined
  /** Optional target element label. */
  readonly targetLabel?: string | undefined
  /** Optional capture timestamp in epoch milliseconds. */
  readonly timestamp?: number | undefined
  /** Positions recorded on the screenshot; absent when the step records none. */
  readonly marks?: readonly RecordedStepMark[] | undefined
}

/** Waits before each automatic reconnection of a picture that stopped. */
const RECONNECT_DELAYS_MS = [1000, 3000, 8000, 20_000, 40_000] as const

/** Time on screen after which a picture that stops counts as a new loss and gets every delay again. */
const STEADY_PICTURE_MS = 10_000

/** A connected server whose picture has not appeared by then is reported instead of waiting on. */
const PICTURE_TIMEOUT_MS = 20_000

/** Host code for a full-screen request refused because a person switched full-screen control off. */
export const FULL_SCREEN_OFF = 'SCREEN_SESSION_DISABLED'

/** Desk failure of a computer that a conversation is using, which the view words itself. */
export const DESK_IN_USE = 'environmentView/in-use'

/** Observable state of the Environment tab. */
export interface EnvironmentViewState {
  /** Whether the status read is pending, done, or failed. */
  readonly phase: 'loading' | 'ready' | 'error'
  /** Latest status; `undefined` before the first read finishes. */
  readonly status: EnvironmentViewStatus | undefined
  /** Surface the human looks at. */
  readonly surface: ViewSurface
  /** State of the attached surface. */
  readonly connection: ViewConnection
  /** What opening the computer's screen is doing while `connection` is `connecting`. */
  readonly step?: 'computer' | 'screen' | 'picture' | 'retry' | undefined
  /** Safe cause reported by the current stream, cleared on reconnect. */
  readonly failure?: Extract<ViewFrame, { type: 'closed' }>['failure']
  /** Takeover in progress; `null` when the agent has control. */
  readonly takeover: TakeoverView | null
  /** Identity of the takeover whose temporary browsing grant the Host confirmed. */
  readonly browsing?: TakeoverId | undefined
  /** Whether the attached stream can send human input. */
  readonly controlling: boolean
  /** Keep matching releases while the Host drains previous Agent input. */
  readonly awaitingInput?: boolean | undefined
  /** Byte pipe of the current desktop attachment. */
  readonly vnc: VncPipe | undefined
  /** Latest browser frame. */
  readonly screen: ViewScreen | undefined
  /** Latest browser omnibox metadata (URL, title, history flags, open tabs). */
  readonly browserMeta: BrowserMetaState | undefined
  /** Active human step-in verification prompt state when requested by the Agent. */
  readonly stepIn: StepInState | undefined
  /** Latest live synthetic cursor overlay state driven by `cua/activity`. */
  readonly cursor: VirtualCursorState | undefined
  /** Outcome of the most recent routine solidification attempt. */
  readonly routineResult: RoutineCompileStatus | undefined
  /** Whether the Agent is paused independently of surface takeover. */
  readonly paused: boolean
  /** Unified Control Plane snapshot when the Host exposes control-plane RPCs. */
  readonly controlPlane: EnvironmentControlPlane | undefined
  /** Whether a target switch or container lifecycle call is in flight. */
  readonly controlBusy: boolean
  /** Whether a takeover or return call is in flight. */
  readonly busy: boolean
  /** Why the last action did not go through. */
  readonly notice: ViewNotice | undefined
  /** Why the latest `switch-failed` could not connect to an SSH host. */
  readonly switchFailure?: SshConnectError | undefined
  /** Structured environment error code from the latest failed target switch. */
  readonly switchErrorCode?: string | undefined
  /** Detailed failure reason from the latest failed target switch. */
  readonly switchErrorMessage?: string | undefined
  /** Structured availability status of the Host desktop stream when viewing `This computer`. */
  readonly hostDesktopStatus: { readonly code: HostDesktopStatusCode; readonly message: string } | undefined
  /** Active three-size Computer Dock posture (`'chip'`, `'docked'`, or `'expanded'`). */
  readonly dockSize: ComputerDockSize
  /** Latest Desktop Strip snapshot (`This computer`, active browser tab, agent computers, runtime readiness). */
  readonly desks: DeskListSnapshot | undefined
  /** Currently selected desk id in the Desktop Strip (`'mine'`, `'tab'`, or `'vm:<id>'`). */
  readonly activeDeskId: string | undefined
  /** A desk outside this Session's live surfaces is read-only. */
  readonly previewOnly?: boolean | undefined
  /** Latest `152×95` thumbnails keyed by desk id. */
  readonly thumbnails: Readonly<Record<string, DeskThumbnailFrame>>
  /** Live BT-2 browser-tab sign-in handoff state when active. */
  readonly signIn: DeskSignInState | undefined
  /** Whether a desk lifecycle, sign-in handoff, or full-screen action is currently in flight. */
  readonly deskBusy: boolean
  /** Latest desk or full-screen error message, or {@link FULL_SCREEN_OFF}, which the view words itself. */
  readonly deskError: string | undefined
  /** Historical CUA step frame currently inspected inside the Computer Dock, or `null` when showing live view. */
  readonly focusedStepFrame: FocusedStepFrame | null
}

/** Byte channel to the desktop's VNC server, for the VNC surface. */
export interface VncPipe {
  /**
   * Listen for bytes from the VNC server.
   * @param listener - receives each chunk.
   * @returns a function that removes the listener.
   */
  onBytes(listener: (bytes: Uint8Array) => void): () => void
  /**
   * Send bytes to the VNC server.
   * @param bytes - RFB bytes from the viewer.
   */
  send(bytes: Uint8Array): void
}

/**
 * Decode base64 text.
 * @param text - base64 text.
 * @returns the bytes.
 */
export function bytesOf(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/**
 * Encode bytes as base64 text.
 * @param bytes - the bytes.
 * @returns base64 text.
 */
export function base64Of(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) binary += String.fromCharCode(...bytes.subarray(index, index + step))
  return btoa(binary)
}

/**
 * An agent tab can retain its sign-in window while control changes hands.
 * @param state - Current Environment tab state.
 * @returns Whether the attached browser belongs to the native sign-in window.
 */
export function hasNativeSignIn(state: EnvironmentViewState): boolean {
  return state.signIn?.active === true && state.signIn.reparentedToDock
}

const CONTROL_PLANE_CACHE_TTL_MS = 15_000
/** How often the target list is read while an SSH host connects. */
const SSH_SETUP_POLL_MS = 700
const MAX_PENDING_INPUTS = 32

/** State and commands of one Session's Environment tab. */
export class EnvironmentViewModel {
  /** Observable state. */
  readonly state: SnapshotStore<EnvironmentViewState>
  private lifetime: AbortController | undefined
  private attachment: {
    readonly handle: RemoteStreamHandle<ViewFrame, ViewInput>
    readonly abort: AbortController
    readonly vnc?: VncAttachment
    runtimeChecked?: boolean
    viewId?: ViewId
  } | undefined
  private bindingChanged = false
  private thumbnailRequest: AbortController | undefined
  private deskRequest: AbortController | undefined
  private pendingInputs: ViewInput[] = []
  private autoTakeoverPromise: Promise<void> | undefined
  private controlPlaneFetchedAt = 0
  private controlPlaneInFlight: Promise<void> | undefined
  private controlPlaneAbort: AbortController | undefined
  private switchAbort: AbortController | undefined
  private viewers = 0

  /** Signal of one remote call: aborted when the model is disposed. */
  private callSignal(): AbortSignal {
    const controller = new AbortController()
    return this.lifetime === undefined
      ? controller.signal
      : AbortSignal.any([this.lifetime.signal, controller.signal])
  }

  /**
   * @param sessionId - the Session whose environment the tab shows.
   * @param remote - generated Client namespace of the Host service.
   * @param surface - surface to open first.
   * @param remember - records the surface the human chose, so the next tab opens on it.
   */
  private wantsThisComputer = false
  private retries = 0
  /** A picture that was on screen stopped and has not come back yet. */
  private recovering = false
  /** The person controlled the computer when the picture stopped and gets control back with it. */
  private regain = false
  private liveSince = 0
  /** Attempts of the person, or complete rounds of automatic ones, that brought no picture. */
  private failedRounds = 0
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private pictureTimer: ReturnType<typeof setTimeout> | undefined
  private followsThisComputer = false

  constructor(
    private readonly sessionId: SessionId,
    private readonly remote: EnvironmentViewRemote,
    surface: ViewSurface,
    private readonly remember: (surface: ViewSurface) => void,
  ) {
    this.state = createSnapshotStore<EnvironmentViewState>({
      phase: 'loading', status: undefined, surface, connection: 'idle', takeover: null, controlling: false, vnc: undefined,
      screen: undefined, browserMeta: undefined, stepIn: undefined, cursor: undefined, routineResult: undefined,
      paused: false, controlPlane: undefined, controlBusy: false, busy: false, notice: undefined,
      hostDesktopStatus: undefined, dockSize: 'docked', desks: undefined, activeDeskId: undefined,
      thumbnails: {}, signIn: undefined, deskBusy: false, deskError: undefined, focusedStepFrame: null,
    })
  }

  /** Read the status and attach once; repeated consumers share the active lifetime. Restartable after disposal. */
  start(): void {
    if (this.lifetime !== undefined) return
    const lifetime = new AbortController()
    this.lifetime = lifetime
    void this.load(lifetime)
  }

  /**
   * Attach a view without restarting another view or a pending command.
   * @returns an idempotent release; the final view release stops the attachment and pending calls.
   */
  retain(): () => void {
    this.viewers++
    this.start()
    let released = false
    return () => {
      if (released) return
      released = true
      if (--this.viewers === 0) this.stopView()
    }
  }

  /** Stop the attached view stream and view-scoped requests without cancelling an in-flight target switch. */
  private stopView(): void {
    this.lifetime?.abort()
    this.lifetime = undefined
    this.deskRequest?.abort()
    this.thumbnailRequest?.abort()
    this.thumbnailRequest = undefined
    this.controlPlaneAbort?.abort()
    this.controlPlaneAbort = undefined
    this.controlPlaneInFlight = undefined
    this.patch({ busy: false })
    this.pendingInputs = []
    this.autoTakeoverPromise = undefined
    this.detach()
  }

  /** Detach the surface and cancel pending calls. The environment keeps running and the takeover state is unchanged. */
  dispose(): void {
    this.switchAbort?.abort()
    this.switchAbort = undefined
    this.stopView()
    this.patch({ controlBusy: false })
  }

  /** Read the status again and reattach the surface. */
  reload(): void {
    this.dispose()
    this.start()
  }

  /**
   * Switch the three-size Computer Dock posture (`chip`, `docked`, `expanded`).
   * Entering `'chip'` detaches any live screencast/VNC stream immediately (`0%` background traffic);
   * leaving `'chip'` re-attaches cleanly when the environment exposes a surface.
   * @param size - target dock posture.
   */
  setDockSize(size: ComputerDockSize): void {
    const current = this.state.getSnapshot()
    if (current.dockSize === size) return
    this.patch({ dockSize: size })
    if (size === 'chip') {
      this.thumbnailRequest?.abort()
      this.thumbnailRequest = undefined
      this.detach()
      this.patch({ connection: 'idle' })
      return
    }
    if (current.dockSize === 'chip' && this.lifetime !== undefined && (current.status?.environment?.surfaces.length ?? 0) > 0) {
      this.attach(this.lifetime)
    }
  }

  /** Cycle the Computer Dock through `'chip' -> 'docked' -> 'expanded' -> 'chip'` (`⇧⌘\`). */
  cycleDockSize(): void {
    this.setDockSize(nextComputerDockSize(this.state.getSnapshot().dockSize))
  }

  /**
   * Focus a recorded CUA step frame inside the Computer Dock replay bar.
   * @param frame - step metadata and optional resolved screenshot URL.
   */
  focusStepFrame(frame: FocusedStepFrame): void {
    const current = this.state.getSnapshot().focusedStepFrame
    if (
      current !== null
      && current.callId === frame.callId
      && (frame.imageSrc === undefined || current.imageSrc === frame.imageSrc)
    ) {
      return
    }
    this.patch({ focusedStepFrame: frame })
  }

  /**
   * Attach a lazily resolved screenshot URL to the currently focused step frame when its `callId` still matches.
   * @param callId - tool call identifier owning the resolved image.
   * @param imageSrc - object or data URL for the recorded screenshot.
   */
  setFocusedStepFrameImage(callId: string, imageSrc: string): void {
    const current = this.state.getSnapshot().focusedStepFrame
    if (current === null || current.callId !== callId) return
    this.patch({ focusedStepFrame: { ...current, imageSrc } })
  }

  /** Clear the recorded step frame inspection and return the Computer Dock to its live surface. */
  clearFocusedStepFrame(): void {
    if (this.state.getSnapshot().focusedStepFrame === null) return
    this.patch({ focusedStepFrame: null })
  }

  /** Refresh Desktop Strip desks, agents without computers, and `DK-4` runtime readiness. */
  async refreshDesks(): Promise<void> {
    if (this.remote.listDesks === undefined) return
    this.deskRequest?.abort()
    const controller = new AbortController()
    this.deskRequest = controller
    const signal = this.lifetime === undefined
      ? controller.signal
      : AbortSignal.any([this.lifetime.signal, controller.signal])
    try {
      const result = await this.remote.listDesks(this.sessionId, signal)
      if (!result.ok || signal.aborted) return
      const snapshot = result.value
      const current = this.state.getSnapshot()
      const nextThumbnails: Record<string, DeskThumbnailFrame> = {}
      for (const desk of snapshot.desks) {
        if (desk.thumbnail !== undefined) nextThumbnails[desk.id] = desk.thumbnail
      }
      const tabDesk = snapshot.desks.find(item => item.place === 'tab')
      const signIn = current.browserMeta?.agentTab ?? tabDesk?.signIn
      const nextActiveDesk = current.activeDeskId !== undefined && snapshot.desks.some(item => item.id === current.activeDeskId)
        ? current.activeDeskId
        : snapshot.activeDeskId
      this.patch({
        desks: snapshot,
        activeDeskId: nextActiveDesk,
        thumbnails: nextThumbnails,
        signIn: signIn?.active === true ? signIn : undefined,
      })
    } catch {
      // Desk listing is advisory when an older host omits the endpoint.
    }
  }

  /**
   * Sample `152×95` thumbnails for visible Desktop Strip items.
   * Strict no-op when the dock is collapsed (`'chip'`) or the document is hidden (`0%` background CPU).
   * @param deskIds - currently visible desk identifiers.
   */
  async refreshVisibleThumbnails(deskIds: readonly string[]): Promise<void> {
    if (this.remote.captureDeskThumbnails === undefined || deskIds.length === 0 || this.thumbnailRequest !== undefined) return
    if (this.state.getSnapshot().dockSize === 'chip') return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const controller = new AbortController()
    this.thumbnailRequest = controller
    const signal = this.lifetime === undefined
      ? controller.signal
      : AbortSignal.any([this.lifetime.signal, controller.signal])
    try {
      const result = await this.remote.captureDeskThumbnails(this.sessionId, deskIds, signal)
      if (!result.ok || signal.aborted) return
      this.patch({
        thumbnails: { ...this.state.getSnapshot().thumbnails, ...result.value.frames },
      })
    } catch {
      // Transient thumbnail capture failures retain the last known preview frame.
    } finally {
      if (this.thumbnailRequest === controller) this.thumbnailRequest = undefined
    }
  }

  /**
   * Select one desk in the Desktop Strip (`This computer`, active browser tab, or agent computer).
   * @param deskId - target desk identifier.
   * @returns Whether the desk selection was accepted.
   */
  selectDesk(deskId: string): boolean {
    const snap = this.state.getSnapshot()
    const desk = snap.desks?.desks.find(item => item.id === deskId)
    if (desk === undefined || desk.place === 'mine' || snap.takeover !== null || snap.busy || snap.deskBusy) return false
    if (hasNativeSignIn(snap)) {
      if (snap.controlBusy) return false
      void this.handBackBrowserTabSignIn().then(() => {
        if (!hasNativeSignIn(this.state.getSnapshot())) this.selectDesk(deskId)
      })
      return true
    }
    const environment = snap.status?.environment
    const activeTarget = snap.controlPlane?.targets.find(item => item.active)
    this.wantsThisComputer = false
    if (desk.place === 'own') {
      const targetId = desk.environmentId ?? 'container:own'
      this.remember('desktop')
      this.patch({ activeDeskId: desk.id, surface: 'desktop', previewOnly: false, deskError: undefined, notice: undefined })
      const needsSwitch = desk.activeSessionId !== this.sessionId
        || environment?.provider === 'host'
        || environment?.provider === 'ssh'
      if (needsSwitch) {
        if (snap.controlBusy) return false
        void this.requestSwitch(targetId).then((failure) => {
          if (failure !== undefined) return
          this.wantsThisComputer = false
          this.remember('desktop')
          this.patch({ activeDeskId: desk.id, surface: 'desktop', previewOnly: false, deskError: undefined })
          if (this.lifetime !== undefined && this.state.getSnapshot().dockSize !== 'chip'
            && this.state.getSnapshot().status?.environment?.surfaces.includes('desktop') === true
            && this.attachment === undefined) {
            this.attach(this.lifetime)
          }
        })
        return true
      }
      if (environment?.surfaces.includes('desktop') !== true) {
        this.detach()
        this.patch({ activeDeskId: desk.id, deskError: undefined, previewOnly: true, connection: 'idle' })
        return true
      }
      this.select('desktop')
      this.patch({ activeDeskId: desk.id, deskError: undefined, previewOnly: false })
      return true
    }
    const onIsolatedTarget = environment?.provider !== 'host'
      || (activeTarget !== undefined && activeTarget.kind !== 'host')
    if (onIsolatedTarget) {
      if (snap.controlBusy) return false
      this.remember('browser')
      this.patch({ activeDeskId: desk.id, surface: 'browser', previewOnly: false, deskError: undefined, notice: undefined })
      void this.requestSwitch('host').then((failure) => {
        if (failure !== undefined) return
        this.remember('browser')
        this.patch({ activeDeskId: desk.id, surface: 'browser', previewOnly: false, deskError: undefined })
        if (this.lifetime !== undefined && this.state.getSnapshot().dockSize !== 'chip'
          && this.state.getSnapshot().status?.environment?.surfaces.includes('browser') === true
          && this.attachment === undefined) {
          this.attach(this.lifetime)
        }
      })
      return true
    }
    if (!environment.surfaces.includes('browser')) {
      this.detach()
      this.patch({ activeDeskId: desk.id, deskError: undefined, previewOnly: true, connection: 'idle' })
      return true
    }
    this.select('browser')
    this.patch({ activeDeskId: desk.id, deskError: undefined, previewOnly: false })
    return true
  }

  /**
   * Step across Desktop Strip desks (`⌃⌥←` / `⌃⌥→` or Linux `Ctrl+Alt+PageUp` / `PageDown`).
   * @param delta - `-1` for previous desk, `1` for next desk.
   * @returns Whether the tab switched to another available desk.
   */
  stepDesk(delta: -1 | 1): boolean {
    const snap = this.state.getSnapshot()
    const desks = snap.desks?.desks.filter(desk => desk.place !== 'mine') ?? []
    if (desks.length < 2) return false
    const currentIndex = Math.max(0, desks.findIndex(item => item.id === snap.activeDeskId))
    const nextIndex = (currentIndex + delta + desks.length) % desks.length
    const next = desks[nextIndex]
    if (next === undefined) return false
    return this.selectDesk(next.id)
  }

  /**
   * Execute one DK-3 agent computer lifecycle action (`start-runtime`, `give`, `wake`, `sleep`, `restart`, `reset`, `remove`).
   * @param request - validated lifecycle command.
   * @returns `true` on success, `false` on refusal or failure.
   */
  async runDeskLifecycle(request: DeskLifecycleRequest): Promise<boolean> {
    if (this.remote.deskLifecycle === undefined || this.state.getSnapshot().deskBusy) return false
    const signal = this.callSignal()
    this.patch({ deskBusy: true, deskError: undefined })
    // Setting up an engine or downloading its image takes minutes; the current step is read while the request runs.
    const progress = request.action === 'start-runtime' || request.action === 'give' ? setInterval(() => { void this.refreshSetup(signal) }, SETUP_POLL_MS) : undefined
    try {
      const result = await this.remote.deskLifecycle(this.sessionId, request, signal)
      if (signal.aborted) return false
      if (!result.ok) {
        this.patch({ deskBusy: false, deskError: result.error.code === DESK_IN_USE ? DESK_IN_USE : result.error.message })
        return false
      }
      this.thumbnailRequest?.abort()
      this.thumbnailRequest = undefined
      this.deskRequest?.abort()
      this.patch({
        deskBusy: false,
        thumbnails: {},
        desks: result.value,
        activeDeskId: result.value.desks.some(d => d.id === this.state.getSnapshot().activeDeskId)
          ? this.state.getSnapshot().activeDeskId
          : result.value.activeDeskId,
      })
      void this.refreshControlPlane(true)
      return true
    } catch (error) {
      this.patch({
        deskBusy: false,
        deskError: error instanceof Error ? error.message : undefined,
      })
      return false
    } finally {
      clearInterval(progress)
    }
  }

  private async refreshSetup(signal: AbortSignal): Promise<void> {
    const listed = await this.remote.listDesks?.(this.sessionId, signal)
    if (listed?.ok === true && !signal.aborted && this.state.getSnapshot().deskBusy) this.patch({ desks: listed.value })
  }

  /** Clear the latest inline desk lifecycle failure after the member dismisses it. */
  clearDeskError(): void {
    if (this.state.getSnapshot().deskError !== undefined) this.patch({ deskError: undefined })
  }

  /**
   * Re-probe the local container runtime (`DK-4`) and refresh the Desktop Strip snapshot.
   */
  async reprobeContainerRuntime(): Promise<void> {
    if (this.remote.reprobeContainerRuntime === undefined) return
    const signal = this.callSignal()
    this.patch({ deskBusy: true, deskError: undefined })
    try {
      const result = await this.remote.reprobeContainerRuntime(this.sessionId, signal)
      if (!result.ok && !signal.aborted) this.patch({ deskError: result.error.message })
      if (result.ok && !signal.aborted) {
        const currentDesks = this.state.getSnapshot().desks
        if (currentDesks !== undefined) {
          this.patch({ desks: { ...currentDesks, containerRuntime: result.value } })
        }
      }
    } finally {
      this.patch({ deskBusy: false })
    }
  }

  /**
   * Open full-screen mode cleanly when clicking `"Expand"` on `This computer` (`DK-1`).
   * @returns result indicating whether a full-screen session opened or why it was unavailable.
   */
  async openFullScreen(): Promise<OpenFullScreenResult> {
    if (this.remote.openFullScreen === undefined) {
      return { opened: false, errorCode: 'SCREEN_SESSION_UNAVAILABLE' }
    }
    const signal = this.callSignal()
    this.patch({ deskBusy: true, deskError: undefined })
    try {
      const result = await this.remote.openFullScreen(this.sessionId, signal)
      if (!result.ok) {
        this.patch({ deskBusy: false, deskError: result.error.message })
        return { opened: false, errorCode: result.error.code, message: result.error.message }
      }
      this.patch({
        deskBusy: false,
        ...(result.value.opened ? {}
          : { deskError: result.value.errorCode === FULL_SCREEN_OFF ? FULL_SCREEN_OFF : result.value.message }),
      })
      return result.value
    } catch (error) {
      const errorDetail = error instanceof Error ? error.message : undefined
      this.patch({ deskBusy: false, ...(errorDetail === undefined ? {} : { deskError: errorDetail }) })
      return { opened: false, errorCode: 'SCREEN_SESSION_OPEN_FAILED', ...(errorDetail === undefined ? {} : { message: errorDetail }) }
    }
  }

  /**
   * Begin BT-2 browser-tab sign-in handoff and reparent the live `WebContentsView` into `bounds`.
   * @param bounds - Dock viewport rect in logical DIPs, or `null`.
   */
  async beginBrowserTabSignIn(bounds: DockBoundsRect | null): Promise<void> {
    if (this.remote.browserTabSignIn === undefined) return
    const signal = this.callSignal()
    this.patch({ deskBusy: true, deskError: undefined })
    try {
      const result = await this.remote.browserTabSignIn(this.sessionId, 'begin', bounds, signal)
      if (result.ok && !signal.aborted) {
        this.patch({ deskBusy: false, signIn: result.value, activeDeskId: 'tab' })
      } else {
        this.patch({ deskBusy: false, deskError: result.ok ? undefined : result.error.message })
      }
    } catch (error) {
      this.patch({ deskBusy: false, deskError: error instanceof Error ? error.message : undefined })
    }
  }

  /**
   * Forward updated primary-window dock bounds while a browser tab is reparented for sign-in.
   * @param bounds - Updated dock rect in logical DIPs.
   */
  async updateBrowserTabSignInBounds(bounds: DockBoundsRect): Promise<void> {
    if (this.remote.browserTabSignIn === undefined || this.state.getSnapshot().signIn?.active !== true) return
    const signal = this.callSignal()
    await this.remote.browserTabSignIn(this.sessionId, 'bounds', bounds, signal).catch(() => undefined)
  }

  /**
   * Complete BT-2 browser-tab sign-in handoff (`"Hand back"`), detaching the view back offscreen and resuming the agent.
   */
  async handBackBrowserTabSignIn(): Promise<void> {
    // A sign-in on the supervised browser page is an ordinary takeover; only the Desktop tab reparents its view.
    if (this.state.getSnapshot().takeover?.signin === true) {
      await this.giveBack()
      return
    }
    if (this.remote.browserTabSignIn === undefined) return
    const signal = this.callSignal()
    this.patch({ deskBusy: true, deskError: undefined })
    try {
      const result = await this.remote.browserTabSignIn(this.sessionId, 'handback', null, signal)
      if (result.ok && !signal.aborted) {
        this.patch({ deskBusy: false, signIn: undefined })
        void this.refreshDesks()
      } else {
        this.patch({ deskBusy: false, deskError: result.ok ? undefined : result.error.message })
      }
    } catch (error) {
      this.patch({ deskBusy: false, deskError: error instanceof Error ? error.message : undefined })
    }
  }

  /**
   * Read the bound Session's remote client for Settings › Computer use.
   * @returns Remote client facade bound to this view model.
   */
  getRemote(): EnvironmentViewRemote {
    return this.remote
  }

  /**
   * Read the owning Session id.
   * @returns Branded Session identifier owned by this view model.
   */
  getSessionId(): SessionId {
    return this.sessionId
  }

  /** Tell the human that input needs a takeover first. */
  blocked(): void {
    this.patch({ notice: 'refused' })
  }

  /**
   * Show this computer without reading its screen: the card with the control-bar entry. It applies to a Session in the
   * Host world, now or when its status arrives, and yields to a takeover or a sign-in.
   */
  showThisComputer(): void {
    this.wantsThisComputer = true
    if (this.state.getSnapshot().phase === 'ready') this.applyThisComputer()
  }

  /**
   * Show the desktop the person asked for: this computer's card for a Session in the Host world, else the desktop surface.
   */
  showDesktop(): void {
    this.selectOnOpen('desktop')
    this.showThisComputer()
  }

  /**
   * Show this computer once when the Session starts to operate it. A surface the human picks afterwards stays.
   * @param operating - whether the latest computer operation ran on this computer.
   */
  followThisComputer(operating: boolean): void {
    if (operating && !this.followsThisComputer) this.showThisComputer()
    this.followsThisComputer = operating
  }

  private applyThisComputer(): void {
    const snap = this.state.getSnapshot()
    if (!this.wantsThisComputer || snap.takeover !== null || hasNativeSignIn(snap)
      || snap.status?.environment?.provider !== 'host') return
    this.detach()
    this.patch({ previewOnly: true, activeDeskId: 'mine', connection: 'idle' })
  }

  /**
   * Switch to another surface. Wakes up a disposed/unstarted model automatically.
   * @param surface - the surface to show; ignored while the human controls the current one.
   */
  select(surface: ViewSurface): void {
    if (surface === 'browser') this.wantsThisComputer = false
    const snap = this.state.getSnapshot()
    const { takeover, status, surface: current, previewOnly, desks } = snap
    if (takeover !== null) return
    if (hasNativeSignIn(snap)) {
      void this.handBackBrowserTabSignIn().then(() => {
        if (!hasNativeSignIn(this.state.getSnapshot())) this.select(surface)
      })
      return
    }
    if (surface === 'desktop' && status?.environment?.provider === 'host' && status.environment.surfaces.includes('browser')) return
    if (this.lifetime === undefined) {
      this.remember(surface)
      this.patch({ surface, screen: undefined })
      this.start()
      return
    }
    if (surface === current && !previewOnly) return
    const activeDeskId = status?.environment?.provider === 'host'
      ? surface === 'browser' && desks?.desks.some(desk => desk.place === 'tab') === true ? 'tab' : 'mine'
      : desks?.desks.find(desk => desk.activeSessionId === this.sessionId)?.id
    this.patch({ previewOnly: false, activeDeskId })
    this.remember(surface)
    this.patch({ surface, screen: undefined })
    if (status?.environment?.surfaces.includes(surface) === true) this.attach(this.lifetime)
  }

  /**
   * Honor an explicit surface when the tab is opened or already mounted.
   * Wakes up a closed/disposed model automatically so reopening never stays dead.
   * @param surface - requested surface, subject to any active takeover.
   */
  selectOnOpen(surface: ViewSurface): void {
    if (this.lifetime === undefined) {
      this.remember(surface)
      this.patch({ surface })
      this.start()
      return
    }
    this.select(surface)
  }

  /** Reattach the current surface after it ended or failed. Wakes up a disposed model automatically. */
  reconnect(): void {
    if (this.lifetime === undefined) {
      this.start()
      return
    }
    this.retries = 0
    this.failedRounds++
    if (this.bindingChanged) this.reload()
    else this.attach(this.lifetime)
  }

  /** Give the surface to the human; the agent pauses its environment actions. */
  async takeOver(): Promise<void> {
    const viewId = this.attachment?.viewId
    if (viewId === undefined) return
    await this.change(
      signal => this.remote.startTakeover(this.sessionId, this.state.getSnapshot().surface, viewId, signal),
      (takeover) => {
        if (this.attachment?.viewId === viewId) {
          // Only the stream's input-ready event grants authority after draining outstanding Agent input.
          this.patch({ takeover, notice: undefined })
        }
      },
    )
  }

  /**
   * Apply explicit consent only to the takeover shown in the prompt.
   * @param id - takeover the person saw.
   * @param enabled - whether the person approved public browsing.
   */
  async setTakeoverBrowsing(id: TakeoverId, enabled: boolean): Promise<void> {
    const viewId = this.attachment?.viewId
    const snap = this.state.getSnapshot()
    const request = this.remote.setTakeoverBrowsing?.bind(this.remote)
    if (!request || !viewId || snap.takeover?.id !== id || !snap.controlling || snap.surface !== 'desktop'
      || !snap.status?.environment?.supportsTakeoverBrowsing) return
    await this.change(signal => request(this.sessionId, viewId, id, enabled, signal), (active) => {
      const current = this.state.getSnapshot()
      if (this.attachment?.viewId === viewId && current.controlling && current.takeover?.id === id) {
        this.patch({ browsing: active ? id : undefined })
      }
    }, 'browsing-failed')
  }

  /** Hand control back to the agent. */
  async giveBack(): Promise<void> {
    const id = this.state.getSnapshot().takeover?.id
    this.pendingInputs = []
    this.patch({ awaitingInput: false })
    await this.change(signal => this.remote.returnTakeover(this.sessionId, signal), () => {
      if (this.state.getSnapshot().takeover?.id === id) {
        this.patch({ takeover: null, controlling: false, stepIn: undefined })
      } else {
        this.patch({ stepIn: undefined })
      }
    })
  }

  /**
   * Refresh the unified control-plane snapshot (targets, snapshots, Docker health, CUA telemetry)
   * using single-flight stale-while-revalidate caching to avoid per-mount RPC storms.
   * @param force - bypass the freshness TTL and force a live refresh.
   */
  async refreshControlPlane(force = false): Promise<void> {
    if (this.remote.controlPlane === undefined) return
    const now = Date.now()
    const hasCached = this.state.getSnapshot().controlPlane !== undefined
    if (!force && hasCached && now - this.controlPlaneFetchedAt < CONTROL_PLANE_CACHE_TTL_MS) return
    if (this.controlPlaneInFlight !== undefined) {
      if (!hasCached || force) await this.controlPlaneInFlight
      return
    }
    const controller = new AbortController()
    this.controlPlaneAbort = controller
    const signal = this.lifetime === undefined
      ? controller.signal
      : AbortSignal.any([this.lifetime.signal, controller.signal])
    const request = (async () => {
      try {
        const result = await this.remote.controlPlane?.(this.sessionId, signal)
        if (result === undefined || !result.ok || signal.aborted) return
        this.controlPlaneFetchedAt = Date.now()
        this.patch({ controlPlane: result.value, paused: result.value.paused })
      } catch {
        // Control-plane metadata is advisory; keep existing view rendered.
      }
    })().finally(() => {
      if (this.controlPlaneInFlight === request) {
        this.controlPlaneInFlight = undefined
        this.controlPlaneAbort = undefined
      }
    })
    this.controlPlaneInFlight = request
    await request
  }

  /**
   * Show a take-over or hand-back that failed outside this view (approval card, chat notice).
   * @param notice - which of the two failed.
   */
  reportPauseFailure(notice: 'takeover-failed' | 'pause-failed'): void {
    if (this.lifetime === undefined) this.start()
    this.patch({ notice })
  }

  /** Toggle standalone Agent pause/resume without claiming surface input takeover. */
  async togglePause(): Promise<void> {
    if (this.lifetime === undefined) this.start()
    const lifetime = this.lifetime
    if (lifetime === undefined || this.remote.setPaused === undefined || this.state.getSnapshot().controlBusy) return
    const next = !this.state.getSnapshot().paused
    this.patch({ controlBusy: true, notice: undefined })
    try {
      const result = await this.remote.setPaused(this.sessionId, next, lifetime.signal)
      if (this.lifetime !== lifetime) return
      if (result.ok) {
        const plane = this.state.getSnapshot().controlPlane
        this.patch({
          controlBusy: false,
          paused: result.value,
          ...(plane === undefined ? {} : { controlPlane: { ...plane, paused: result.value } }),
        })
      } else {
        this.patch({ controlBusy: false, notice: 'pause-failed' })
      }
    } catch {
      if (this.lifetime === lifetime) this.patch({ controlBusy: false, notice: 'pause-failed' })
    }
  }

  /**
   * Switch the Session's active execution target (`host`, container id, or SSH target id).
   * Wakes up a disposed/unstarted model automatically.
   * @param targetId - target identifier from `controlPlane.targets`.
   * @returns why the Host refused the switch, or `undefined` when it did not.
   */
  async switchTarget(targetId: string): Promise<string | SshConnectError | undefined> {
    if (hasNativeSignIn(this.state.getSnapshot())) {
      await this.handBackBrowserTabSignIn()
    }
    const followed = targetId.startsWith('ssh:') && !this.state.getSnapshot().controlBusy ? this.followSshConnect() : undefined
    try {
      return await this.requestSwitch(targetId)
    } finally {
      void followed?.()
    }
  }

  /**
   * Read the target list again and again while an SSH host connects, so that the step it is at shows.
   * @returns stops reading and reads the list once more.
   */
  followSshConnect(): () => Promise<void> {
    const timer = setInterval(() => { void this.refreshControlPlane(true) }, SSH_SETUP_POLL_MS)
    return async () => {
      clearInterval(timer)
      // A read still in flight may be older than the outcome.
      await this.controlPlaneInFlight
      await this.refreshControlPlane(true)
    }
  }

  /** Report that a target switch was queued until the current turn finishes. */
  reportSwitchQueued(): void {
    this.patch({ notice: 'switch-queued', switchFailure: undefined, switchErrorCode: undefined, switchErrorMessage: undefined })
  }

  private async requestSwitch(targetId: string): Promise<string | SshConnectError | undefined> {
    if (this.remote.switchTarget === undefined || this.state.getSnapshot().controlBusy) return undefined
    const switchAbort = new AbortController()
    this.switchAbort = switchAbort
    this.patch({
      controlBusy: true,
      notice: undefined,
      switchFailure: undefined,
      switchErrorCode: undefined,
      switchErrorMessage: undefined,
    })
    try {
      const result = await this.remote.switchTarget(this.sessionId, targetId, switchAbort.signal)
      if (this.switchAbort !== switchAbort) return undefined
      this.switchAbort = undefined
      if (result.ok) {
        this.controlPlaneAbort?.abort()
        this.controlPlaneAbort = undefined
        this.controlPlaneInFlight = undefined
        this.controlPlaneFetchedAt = Date.now()
        const desks = this.state.getSnapshot().desks
        const activeId = result.value.activeTargetId ?? targetId
        const matchingOwnDesk = desks?.desks.find(item => item.place === 'own'
          && (item.environmentId === targetId || item.environmentId === activeId))
        const isContainer = targetId.startsWith('container:')
          || matchingOwnDesk !== undefined
          || result.value.targets.some(item => (item.id === targetId || item.id === activeId) && item.kind === 'container')
        if (isContainer) {
          this.wantsThisComputer = false
          this.remember('desktop')
        }
        this.patch({
          controlBusy: false,
          controlPlane: result.value,
          paused: result.value.paused,
          ...(isContainer ? {
            surface: 'desktop',
            previewOnly: false,
            ...(matchingOwnDesk === undefined ? {} : { activeDeskId: matchingOwnDesk.id }),
          } : {}),
        })
        if (this.viewers > 0 || this.lifetime !== undefined) this.reload()
      } else {
        const failure = sshConnectErrorOf(result.error)
        const details = typeof result.error.details === 'object'
          ? result.error.details as Record<string, unknown>
          : undefined
        const reasonCode = typeof details?.reasonCode === 'string' ? details.reasonCode : undefined
        const reasonMessage = typeof details?.reason === 'string' ? details.reason : result.error.message
        this.patch({
          controlBusy: false,
          notice: 'switch-failed',
          switchFailure: failure,
          switchErrorCode: reasonCode,
          switchErrorMessage: reasonMessage,
        })
        // A failed connection changes what the host list shows.
        void this.refreshControlPlane(true)
        return failure ?? reasonMessage
      }
    } catch (error) {
      if (this.switchAbort === switchAbort) {
        this.switchAbort = undefined
        const message = error instanceof Error ? error.message : String(error)
        this.patch({ controlBusy: false, notice: 'switch-failed', switchErrorMessage: message })
      }
      return error instanceof Error ? error.message : String(error)
    }
    return undefined
  }

  /**
   * Run a container lifecycle control (`start`, `stop`, `snapshot`, `restore`, or `reset`).
   * Wakes up a disposed/unstarted model automatically and reattaches surfaces after `start`/`restore`/`reset`.
   * @param action - lifecycle operation to execute.
   * @param options - optional snapshot id (for `restore`) or label (for `snapshot`).
   */
  async runContainerAction(
    action: ContainerActionKind,
    options: { readonly snapshotId?: string | undefined; readonly label?: string | undefined } = {},
  ): Promise<void> {
    if (this.lifetime === undefined) this.start()
    const lifetime = this.lifetime
    if (lifetime === undefined || this.remote.containerAction === undefined || this.state.getSnapshot().controlBusy) return
    this.patch({ controlBusy: true, notice: undefined })
    try {
      const result = await this.remote.containerAction(
        this.sessionId,
        action,
        options.snapshotId ?? null,
        options.label ?? null,
        lifetime.signal,
      )
      if (this.lifetime !== lifetime) return
      if (result.ok) {
        this.controlPlaneFetchedAt = Date.now()
        this.patch({ controlBusy: false, controlPlane: result.value, paused: result.value.paused })
        if (action === 'start' || action === 'reset' || action === 'restore') {
          this.reload()
        }
      } else {
        this.patch({ controlBusy: false, notice: 'container-failed' })
      }
    } catch {
      if (this.lifetime === lifetime) this.patch({ controlBusy: false, notice: 'container-failed' })
    }
  }

  /**
   * Solidify the Session's recorded CUA actions into a deterministic zero-token routine skill.
   * @param name - optional skill name override.
   */
  async compileRoutine(name?: string): Promise<void> {
    const lifetime = this.lifetime
    if (lifetime === undefined || this.remote.compileRoutine === undefined || this.state.getSnapshot().controlBusy) return
    this.patch({ controlBusy: true, routineResult: undefined })
    try {
      const result = await this.remote.compileRoutine(this.sessionId, name ?? null, lifetime.signal)
      if (this.lifetime !== lifetime) return
      if (result.ok) {
        const plane = this.state.getSnapshot().controlPlane
        const nextPlane = plane !== undefined && result.value.telemetry !== undefined
          ? { ...plane, cuaTelemetry: result.value.telemetry }
          : plane
        this.patch({
          controlBusy: false,
          ...(nextPlane === undefined ? {} : { controlPlane: nextPlane }),
          routineResult: result.value.stepCount > 0
            ? { kind: 'compiled', skillName: result.value.skillName, stepCount: result.value.stepCount, pendingReview: result.value.pendingReview }
            : { kind: 'empty' },
        })
      } else {
        this.patch({ controlBusy: false, routineResult: { kind: 'failed' } })
      }
    } catch {
      if (this.lifetime === lifetime) this.patch({ controlBusy: false, routineResult: { kind: 'failed' } })
    }
  }

  /**
   * Navigate the attached browser surface to a URL via the omnibox.
   * @param url - raw URL or hostname entered by the human.
   */
  navigate(url: string): void {
    this.send({ type: 'navigate', url })
  }

  /**
   * Trigger a browser history, reload, or new-tab command from the omnibox toolbar.
   * @param action - `'back'`, `'forward'`, `'reload'`, or `'new-tab'`.
   */
  browserNav(action: 'back' | 'forward' | 'reload' | 'new-tab'): void {
    this.send({ type: 'browser-nav', action })
  }

  /**
   * Switch the active browser tab on the attached browser surface.
   * @param targetId - CDP page target identifier.
   */
  selectTab(targetId: string): void {
    this.send({ type: 'select-tab', targetId })
  }

  /**
   * Send one input item to the surface. When the human interacts intentionally while `controlling === false`
   * (click, key, text, scroll, omnibox navigation, or tab switch), automatically acquires interactive control
   * (`Auto-Step-In`) and delivers the queued input immediately.
   * @param input - Viewport dimensions or a pointer, wheel, key, text, or navigation action.
   */
  send(input: ViewInput): void {
    const snap = this.state.getSnapshot()
    if (snap.previewOnly || hasNativeSignIn(snap)) return
    if (input.type === 'viewport') {
      if (snap.surface === 'browser' && snap.browserMeta?.agentTab !== undefined) this.dispatchInput(input)
      return
    }
    if (input.type !== 'vnc' && !snap.controlling) {
      // Moving the pointer over the picture asks for nothing, so it is dropped without a notice.
      if (input.type === 'pointer' && input.action === 'move') return
      const canAutoStepIn = this.lifetime !== undefined
        && this.attachment?.viewId !== undefined
        && (snap.takeover === null || snap.takeover.claimable === true || snap.awaitingInput === true)
      if (!canAutoStepIn) {
        this.patch({ notice: 'refused' })
        return
      }
      if (this.pendingInputs.length >= MAX_PENDING_INPUTS) {
        // Never replay a truncated drag or key chord.
        this.pendingInputs = []
        this.patch({ awaitingInput: false, notice: 'refused' })
        return
      }
      this.pendingInputs.push(input)
      if (!snap.awaitingInput) {
        this.patch({ awaitingInput: true })
        this.ensureAutoTakeover()
      }
      return
    }
    this.dispatchInput(input)
  }

  private ensureAutoTakeover(): void {
    if (this.autoTakeoverPromise !== undefined) return
    const promise = this.takeOver().finally(() => {
      if (this.autoTakeoverPromise !== promise) return
      this.autoTakeoverPromise = undefined
      const snap = this.state.getSnapshot()
      if (!snap.controlling && (snap.takeover === null || snap.notice !== undefined)) {
        this.pendingInputs = []
        this.patch({ awaitingInput: false })
      }
    })
    this.autoTakeoverPromise = promise
  }

  private flushPendingInputs(): void {
    if (!this.state.getSnapshot().controlling || this.pendingInputs.length === 0) return
    const queued = this.pendingInputs.splice(0)
    for (const item of queued) {
      this.dispatchInput(item)
    }
  }

  private dispatchInput(input: ViewInput): void {
    try {
      this.attachment?.handle.send(input)
    } catch {
      // The stream ended while the input was in flight; the view offers reconnecting.
      this.patch({ connection: 'failed' })
    }
  }

  private patch(next: Partial<EnvironmentViewState>): void {
    this.state.set({ ...this.state.getSnapshot(), ...next })
  }

  private async change<T>(
    call: (signal: AbortSignal) => Promise<RemoteResult<T>>,
    onSuccess?: (value: T) => void,
    failure: 'takeover-failed' | 'browsing-failed' = 'takeover-failed',
  ): Promise<void> {
    const lifetime = this.lifetime
    if (lifetime === undefined || this.state.getSnapshot().busy) return
    this.patch({ busy: true, notice: undefined })
    let result: RemoteResult<T> | undefined
    try {
      result = await call(lifetime.signal)
    } catch {
      // The tab closed or the connection dropped mid-call; the status read on the next open shows the real state.
    }
    if (this.lifetime !== lifetime) return
    if (result === undefined) this.patch({ busy: false, notice: failure })
    else if (result.ok) {
      onSuccess?.(result.value)
      this.patch({ busy: false })
    }
    else {
      const { code } = result.error
      const notice = code === 'environmentView/takeover-active' ? 'takeover-active'
        : code === 'environmentView/input-release-failed' ? 'input-release-failed'
          : code === 'environmentView/log-failed' && this.state.getSnapshot().takeover !== null ? 'return-log-failed'
            : failure
      this.patch({ busy: false, notice })
    }
  }

  private async load(lifetime: AbortController): Promise<void> {
    this.detach()
    this.bindingChanged = false
    this.patch({ phase: 'loading', previewOnly: false, activeDeskId: undefined, connection: 'idle', busy: false, notice: undefined })
    let result: RemoteResult<EnvironmentViewStatus> | undefined
    try {
      result = await this.remote.status(this.sessionId, lifetime.signal)
    } catch {
      // A carrier failure reads as an unreadable environment; reload retries.
    }
    if (this.lifetime !== lifetime) return
    if (result === undefined || !result.ok) {
      this.patch({ phase: 'error' })
      return
    }
    const status = result.value
    const surfaces = status.environment?.surfaces ?? []
    // Returning from an isolated desktop must never start capturing the local display.
    const preferred = status.environment?.provider === 'host' && surfaces.includes('browser')
      ? 'browser' : this.state.getSnapshot().surface
    const wanted = status.takeover?.surface ?? preferred
    this.patch({ phase: 'ready', status, takeover: status.takeover, surface: surfaces.includes(wanted) ? wanted : (surfaces[0] ?? wanted) })
    this.applyThisComputer()
    if (surfaces.length > 0 && this.state.getSnapshot().dockSize !== 'chip') this.attach(lifetime)
    if (this.remote.controlPlane !== undefined) void this.refreshControlPlane()
    if (this.remote.listDesks !== undefined) void this.refreshDesks()
  }

  /** @param again - connects for a picture that stopped, which stays on screen until the new one arrives. */
  private attach(lifetime: AbortController, again = false): void {
    if (!again) this.recovering = this.regain = false
    const kept = again ? this.state.getSnapshot().screen : undefined
    this.detach()
    const abort = new AbortController()
    const surface = this.state.getSnapshot().surface
    if (this.state.getSnapshot().previewOnly || this.state.getSnapshot().dockSize === 'chip') return
    const handle = this.remote.attach(this.sessionId, surface, AbortSignal.any([abort.signal, lifetime.signal]))
    const isHostProvider = this.state.getSnapshot().status?.environment?.provider === 'host'
    const vnc = surface === 'desktop' && !isHostProvider ? new VncAttachment((bytes) => {
      if (!abort.signal.aborted) this.send({ type: 'vnc', data: base64Of(bytes) })
    }) : undefined
    this.attachment = { handle, abort, ...(vnc === undefined ? {} : { vnc }) }
    this.patch({ connection: 'connecting', step: undefined, failure: undefined, vnc, controlling: false, screen: kept })
    void this.consume(handle, abort)
  }

  private detach(): void {
    clearTimeout(this.retryTimer)
    clearTimeout(this.pictureTimer)
    this.pendingInputs = []
    this.autoTakeoverPromise = undefined
    const attachment = this.attachment
    this.attachment = undefined
    attachment?.abort.abort()
    attachment?.handle.dispose()
    this.patch({
      vnc: undefined, screen: undefined, browserMeta: undefined, stepIn: undefined, cursor: undefined,
      controlling: false, browsing: undefined, awaitingInput: false, hostDesktopStatus: undefined,
    })
  }

  /** Mark the current desktop live after its viewer completes the RFB handshake. */
  desktopReady(): void {
    if (this.attachment?.vnc === undefined || this.state.getSnapshot().connection !== 'connecting') return
    clearTimeout(this.pictureTimer)
    this.pictureArrived()
    this.patch({ connection: 'live', screen: undefined })
    void this.reconcileRuntime()
  }

  // A historical Session can read an offline snapshot before attaching starts the engine.
  private async reconcileRuntime(): Promise<void> {
    const attachment = this.attachment
    if (!attachment || attachment.runtimeChecked) return
    attachment.runtimeChecked = true
    const provider = this.state.getSnapshot().status?.environment?.provider
    if (provider !== 'docker' && provider !== 'apple-container') return
    const { signal } = attachment.abort
    const isCurrent = (): boolean => this.attachment === attachment && !signal.aborted
    await this.controlPlaneInFlight
    if (!isCurrent() || this.state.getSnapshot().controlPlane?.dockerRunning !== false) return
    if (this.remote.reprobeContainerRuntime !== undefined) {
      try {
        const result = await this.remote.reprobeContainerRuntime(this.sessionId, signal)
        if (!isCurrent() || !result.ok) return
        const desks = this.state.getSnapshot().desks
        if (desks !== undefined) this.patch({ desks: { ...desks, containerRuntime: result.value } })
      } catch {
        // Preserve the offline warning when the Host cannot verify recovery.
        return
      }
    }
    await this.controlPlaneInFlight
    if (isCurrent()) await this.refreshControlPlane(true)
  }

  /** Detach a desktop whose viewer failed; a picture that was on screen is reconnected by itself. */
  desktopFailed(): void {
    this.pictureStopped()
    const { screen } = this.state.getSnapshot()
    this.detach()
    this.patch({ connection: 'failed', screen })
    this.retrySoon()
  }

  /**
   * Keep the last picture of a desktop on screen while its connection comes back.
   * @param screen - the picture.
   */
  keepPicture(screen: ViewScreen): void {
    if (this.recovering) this.patch({ screen })
  }

  /** Reconnect after the network or the PC came back, when the view had stopped. */
  resume(): void {
    const { connection } = this.state.getSnapshot()
    if (this.lifetime !== undefined && (connection === 'failed' || connection === 'ended') && this.isolatedComputer()) this.reconnect()
  }

  /**
   * The computer whose screen this view shows, when restarting it can repair the view. A restart ends what runs on the
   * computer, so it is offered for a failed screen, or once connecting again did not help.
   * @returns its environment id, or `undefined`.
   */
  repairTarget(): string | undefined {
    const { desks, activeDeskId, surface, failure } = this.state.getSnapshot()
    if (surface !== 'desktop' || !this.isolatedComputer()) return undefined
    if (failure !== 'display' && failure !== 'screen' && this.failedRounds === 0) return undefined
    const mine = desks?.desks.find(desk => desk.activeSessionId === this.sessionId)
      ?? desks?.desks.find(desk => desk.id === activeDeskId)
    return mine?.environmentId
  }

  /** Restart the computer behind a view that could not show its screen, then connect again. */
  async repair(): Promise<void> {
    const environmentId = this.repairTarget()
    if (environmentId !== undefined) {
      this.patch({ connection: 'connecting', step: 'computer', failure: undefined })
      if (!await this.runDeskLifecycle({ action: 'restart', environmentId })) {
        this.patch({ connection: 'failed', step: undefined })
        return
      }
    }
    this.reconnect()
  }

  private isolatedComputer(): boolean {
    const provider = this.state.getSnapshot().status?.environment?.provider
    return provider !== undefined && provider !== 'host' && provider !== 'ssh'
  }

  private pictureArrived(): void {
    this.liveSince = Date.now()
    this.recovering = false
    this.failedRounds = 0
  }

  /** Remember a loss before the state changes; a picture that never came is not one. */
  private pictureStopped(): void {
    const { connection, controlling } = this.state.getSnapshot()
    if (connection !== 'live') return
    if (Date.now() - this.liveSince >= STEADY_PICTURE_MS) this.retries = 0
    this.recovering = true
    this.regain = controlling
  }

  // A picture that was live and stopped (sleep, a network change, a restarted engine) comes back without a click.
  private retrySoon(): void {
    const delay = RECONNECT_DELAYS_MS[this.retries]
    if (!this.recovering || this.bindingChanged || this.lifetime === undefined || delay === undefined || !this.isolatedComputer()) {
      if (this.recovering) this.failedRounds++
      this.recovering = false
      this.regain = false
      this.patch({ screen: undefined })
      return
    }
    this.retries++
    const lifetime = this.lifetime
    this.patch({ connection: 'connecting', step: 'retry', failure: undefined })
    this.retryTimer = setTimeout(() => { if (this.lifetime === lifetime) this.attach(lifetime, true) }, delay)
  }

  private async consume(handle: RemoteStreamHandle<ViewFrame, ViewInput>, abort: AbortController): Promise<void> {
    try {
      for await (const frame of handle) {
        if (abort.signal.aborted) return
        this.apply(frame)
      }
      if (!abort.signal.aborted) this.end('ended')
    } catch {
      // The carrier or the stream failed; the view shows its failed state with a reconnect action.
      if (!abort.signal.aborted) this.end('failed')
    }
  }

  private end(connection: 'ended' | 'failed'): void {
    const current = this.state.getSnapshot().connection
    if (current === 'live' || current === 'connecting' || current === 'waiting') this.connectionEnded(connection)
  }

  private connectionEnded(connection: 'ended' | 'failed' | 'unavailable', failure?: Extract<ViewFrame, { type: 'closed' }>['failure']): void {
    if (this.attachment !== undefined) delete this.attachment.viewId
    if (connection === 'unavailable') this.recovering = false
    else this.pictureStopped()
    clearTimeout(this.pictureTimer)
    this.patch({ connection, failure, controlling: false, vnc: undefined, cursor: undefined })
    this.retrySoon()
  }

  /** Take control again for a person who had it when the picture stopped. */
  private regainControl(frame: Extract<ViewFrame, { type: 'ready' | 'takeover' }>): void {
    if (!this.regain || frame.takeover?.claimable !== true || frame.takeover.surface !== this.state.getSnapshot().surface) return
    this.regain = false
    void this.takeOver()
  }

  private apply(frame: ViewFrame): void {
    switch (frame.type) {
      case 'ready':
        if (frame.viewId !== null && this.attachment !== undefined) this.attachment.viewId = frame.viewId
        this.patch({
          controlling: frame.controlling, takeover: frame.takeover,
          connection: frame.surface === 'browser' || this.state.getSnapshot().status?.environment?.provider === 'host'
            ? 'waiting'
            : 'connecting',
          step: 'picture',
        })
        if (this.attachment?.vnc !== undefined) {
          clearTimeout(this.pictureTimer)
          this.pictureTimer = setTimeout(() => {
            if (this.state.getSnapshot().connection !== 'connecting') return
            const { screen } = this.state.getSnapshot()
            this.detach()
            this.patch({ connection: 'failed', failure: 'screen', screen })
            this.retrySoon()
          }, PICTURE_TIMEOUT_MS)
        }
        if (frame.controlling) this.flushPendingInputs()
        this.followTakeover(frame.takeover)
        this.regainControl(frame)
        return
      case 'takeover':
        if (frame.takeover === null) this.pendingInputs = []
        this.patch({
          takeover: frame.takeover,
          controlling: frame.controlling,
          awaitingInput: frame.takeover !== null && !frame.controlling && this.pendingInputs.length > 0,
        })
        if (frame.controlling) this.flushPendingInputs()
        this.followTakeover(frame.takeover)
        this.regainControl(frame)
        return
      case 'progress':
        this.patch({ step: frame.step })
        return
      case 'waiting':
        this.patch({ connection: 'waiting', screen: undefined })
        return
      case 'frame':
        if (hasNativeSignIn(this.state.getSnapshot())) return
        if (this.state.getSnapshot().connection !== 'live') this.pictureArrived()
        this.patch({ connection: 'live', screen: { data: frame.data, width: frame.width, height: frame.height } })
        if (!this.attachment?.runtimeChecked) void this.reconcileRuntime()
        return
      case 'vnc':
        this.attachment?.vnc?.receive(bytesOf(frame.data))
        return
      case 'refused':
        this.patch({ notice: 'refused' })
        return
      case 'cursor':
        this.patch({ cursor: frame.cursor })
        return
      case 'pause': {
        const plane = this.state.getSnapshot().controlPlane
        this.patch({
          paused: frame.paused,
          ...(plane === undefined ? {} : { controlPlane: { ...plane, paused: frame.paused } }),
        })
        return
      }
      case 'browser-meta': {
        const current = this.state.getSnapshot()
        const tab = frame.agentTab
        const refresh = tab !== undefined && (current.browserMeta?.agentTab?.active !== tab.active
          || current.browserMeta.agentTab.tabId !== tab.tabId)
        this.patch({
          ...(tab === undefined ? {} : {
            activeDeskId: 'tab',
            signIn: tab.active ? tab : undefined,
            ...(tab.active ? { screen: undefined } : {}),
          }),
          // A cursor marks a place on the page it was recorded on.
          ...(current.browserMeta !== undefined && current.browserMeta.url !== frame.url ? { cursor: undefined } : {}),
          browserMeta: {
            ...(tab === undefined ? {} : { agentTab: tab }),
            url: frame.url,
            title: frame.title,
            canGoBack: frame.canGoBack,
            canGoForward: frame.canGoForward,
            tabs: frame.tabs,
          },
        })
        if (refresh) void this.refreshDesks()
        return
      }
      case 'step-in':
        this.patch({
          stepIn: {
            active: frame.active,
            ...(frame.reason === undefined ? {} : { reason: frame.reason }),
          },
        })
        return
      case 'host-status':
        this.patch({ hostDesktopStatus: { code: frame.code, message: frame.message } })
        return
      case 'closed':
        if (frame.reason === 'browser-mode') {
          this.reload()
          return
        }
        if (frame.reason === 'unbound') this.bindingChanged = true
        this.connectionEnded(frame.reason === 'unavailable' ? 'unavailable' : frame.reason === 'failed' ? 'failed' : 'ended', frame.failure)
        return
      /* v8 ignore next -- the closed union is exhaustive. */
      default: assertNever(frame, 'ViewFrame')
    }
  }

  private followTakeover(takeover: TakeoverView | null): void {
    const { surface, status } = this.state.getSnapshot()
    if (takeover === null || takeover.surface === surface || this.lifetime === undefined
      || status?.environment?.surfaces.includes(takeover.surface) !== true) return
    this.patch({ surface: takeover.surface })
    this.attach(this.lifetime)
  }
}

/** Buffers the unsolicited greeting until this attachment's viewer starts listening. */
class VncAttachment implements VncPipe {
  private listener: ((bytes: Uint8Array) => void) | undefined
  private backlog: Uint8Array[] = []

  constructor(readonly send: (bytes: Uint8Array) => void) {}

  onBytes(listener: (bytes: Uint8Array) => void): () => void {
    this.listener = listener
    for (const bytes of this.backlog.splice(0)) listener(bytes)
    return () => { this.listener = undefined }
  }

  receive(bytes: Uint8Array): void {
    if (this.listener === undefined) this.backlog.push(bytes)
    else this.listener(bytes)
  }
}
