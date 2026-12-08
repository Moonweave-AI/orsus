/** React-free state of one Session's Environment tab: status, the attached surface, takeover, and input. @module */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { RemoteResult, RemoteStreamHandle } from '@moonweaveai/orsus-typert-protocol'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  BrowserMetaState, CompileRoutineResult, ContainerActionKind, EnvironmentControlPlane, EnvironmentViewStatus,
  StepInState, TakeoverView, ViewFrame, ViewId, ViewInput, ViewSurface, VirtualCursorState,
} from '../types.ts'

/** The generated Client namespace of the Host's `environmentView` service, as the model uses it. */
export interface EnvironmentViewRemote {
  /** Read the bound environment and any takeover. */
  status(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<EnvironmentViewStatus>>
  /** Take the surface over for the human. */
  startTakeover(sessionId: SessionId, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): Promise<RemoteResult<TakeoverView>>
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
}

/** Feedback state from the last routine solidification request. */
export interface RoutineCompileStatus {
  /** Result status of the compilation request. */
  readonly kind: 'compiled' | 'empty' | 'failed'
  /** Compiled skill name when `kind === 'compiled'`. */
  readonly skillName?: string | undefined
  /** Number of steps compiled when `kind === 'compiled'`. */
  readonly stepCount?: number | undefined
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
  | 'takeover-failed'
  | 'takeover-active'
  | 'return-log-failed'
  | 'input-release-failed'
  | 'switch-failed'
  | 'container-failed'
  | 'pause-failed'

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
  /** Takeover in progress; `null` when the agent has control. */
  readonly takeover: TakeoverView | null
  /** Whether the attached stream can send human input. */
  readonly controlling: boolean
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

const CONTROL_PLANE_CACHE_TTL_MS = 15_000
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
    viewId?: ViewId
  } | undefined
  private bindingChanged = false
  private pendingInputs: ViewInput[] = []
  private autoTakeoverPromise: Promise<void> | undefined
  private controlPlaneFetchedAt = 0
  private controlPlaneInFlight: Promise<void> | undefined
  private controlPlaneAbort: AbortController | undefined
  private viewers = 0

  /**
   * @param sessionId - the Session whose environment the tab shows.
   * @param remote - generated Client namespace of the Host service.
   * @param surface - surface to open first.
   * @param remember - records the surface the human chose, so the next tab opens on it.
   */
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
      if (--this.viewers === 0) this.dispose()
    }
  }

  /** Detach the surface and cancel pending calls. The environment keeps running and the takeover state is unchanged. */
  dispose(): void {
    this.lifetime?.abort()
    this.lifetime = undefined
    this.controlPlaneAbort?.abort()
    this.controlPlaneAbort = undefined
    this.controlPlaneInFlight = undefined
    this.patch({ busy: false, controlBusy: false })
    this.pendingInputs = []
    this.autoTakeoverPromise = undefined
    this.detach()
  }

  /** Read the status again and reattach the surface. */
  reload(): void {
    this.dispose()
    this.start()
  }

  /** Tell the human that input needs a takeover first. */
  blocked(): void {
    this.patch({ notice: 'refused' })
  }

  /**
   * Switch to another surface. Wakes up a disposed/unstarted model automatically.
   * @param surface - the surface to show; ignored while the human controls the current one.
   */
  select(surface: ViewSurface): void {
    const { takeover, status, surface: current } = this.state.getSnapshot()
    if (takeover !== null) return
    if (this.lifetime === undefined) {
      this.remember(surface)
      this.patch({ surface, screen: undefined })
      this.start()
      return
    }
    if (surface === current) return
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
          this.patch({ takeover, controlling: true, notice: undefined })
          this.flushPendingInputs()
        }
      },
    )
  }

  /** Hand control back to the agent. */
  async giveBack(): Promise<void> {
    const id = this.state.getSnapshot().takeover?.id
    this.pendingInputs = []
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
   */
  async switchTarget(targetId: string): Promise<void> {
    if (this.lifetime === undefined) this.start()
    const lifetime = this.lifetime
    if (lifetime === undefined || this.remote.switchTarget === undefined || this.state.getSnapshot().controlBusy) return
    this.patch({ controlBusy: true, notice: undefined })
    try {
      const result = await this.remote.switchTarget(this.sessionId, targetId, lifetime.signal)
      if (this.lifetime !== lifetime) return
      if (result.ok) {
        this.controlPlaneFetchedAt = Date.now()
        this.patch({ controlBusy: false, controlPlane: result.value, paused: result.value.paused })
        this.reload()
      } else {
        this.patch({ controlBusy: false, notice: 'switch-failed' })
      }
    } catch {
      if (this.lifetime === lifetime) this.patch({ controlBusy: false, notice: 'switch-failed' })
    }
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
            ? { kind: 'compiled', skillName: result.value.skillName, stepCount: result.value.stepCount }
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
   * @param input - pointer, wheel, key, text, or navigation input.
   */
  send(input: ViewInput): void {
    const snap = this.state.getSnapshot()
    if (input.type !== 'vnc' && !snap.controlling) {
      const isPassiveHover = input.type === 'pointer' && input.action === 'move'
      const canAutoStepIn = !isPassiveHover
        && this.lifetime !== undefined
        && this.attachment?.viewId !== undefined
        && (snap.takeover === null || snap.takeover.claimable === true)
      if (!canAutoStepIn) {
        this.patch({ notice: 'refused' })
        return
      }
      if (this.pendingInputs.length < MAX_PENDING_INPUTS) {
        this.pendingInputs.push(input)
      }
      this.ensureAutoTakeover()
      return
    }
    this.dispatchInput(input)
  }

  private ensureAutoTakeover(): void {
    if (this.autoTakeoverPromise !== undefined) return
    const promise = this.takeOver().finally(() => {
      if (this.autoTakeoverPromise === promise) this.autoTakeoverPromise = undefined
      if (!this.state.getSnapshot().controlling) {
        this.pendingInputs = []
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

  private async change<T>(call: (signal: AbortSignal) => Promise<RemoteResult<T>>, onSuccess?: (value: T) => void): Promise<void> {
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
    if (result === undefined) this.patch({ busy: false, notice: 'takeover-failed' })
    else if (result.ok) {
      onSuccess?.(result.value)
      this.patch({ busy: false })
    }
    else {
      const { code } = result.error
      const notice = code === 'environmentView/takeover-active' ? 'takeover-active'
        : code === 'environmentView/input-release-failed' ? 'input-release-failed'
          : code === 'environmentView/log-failed' && this.state.getSnapshot().takeover !== null ? 'return-log-failed'
            : 'takeover-failed'
      this.patch({ busy: false, notice })
    }
  }

  private async load(lifetime: AbortController): Promise<void> {
    this.detach()
    this.bindingChanged = false
    this.patch({ phase: 'loading', connection: 'idle', busy: false, notice: undefined })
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
    const wanted = status.takeover?.surface ?? this.state.getSnapshot().surface
    this.patch({ phase: 'ready', status, takeover: status.takeover, surface: surfaces.includes(wanted) ? wanted : (surfaces[0] ?? wanted) })
    if (surfaces.length > 0) this.attach(lifetime)
    if (this.remote.controlPlane !== undefined) void this.refreshControlPlane()
  }

  private attach(lifetime: AbortController): void {
    this.detach()
    const abort = new AbortController()
    const surface = this.state.getSnapshot().surface
    const handle = this.remote.attach(this.sessionId, surface, AbortSignal.any([abort.signal, lifetime.signal]))
    const isHostProvider = this.state.getSnapshot().status?.environment?.provider === 'host'
    const vnc = surface === 'desktop' && !isHostProvider ? new VncAttachment((bytes) => {
      if (!abort.signal.aborted) this.send({ type: 'vnc', data: base64Of(bytes) })
    }) : undefined
    this.attachment = { handle, abort, ...(vnc === undefined ? {} : { vnc }) }
    this.patch({ connection: 'connecting', vnc, controlling: false, screen: undefined })
    void this.consume(handle, abort)
  }

  private detach(): void {
    const attachment = this.attachment
    this.attachment = undefined
    attachment?.abort.abort()
    attachment?.handle.dispose()
    this.patch({ vnc: undefined, screen: undefined, browserMeta: undefined, stepIn: undefined, cursor: undefined, controlling: false })
  }

  /** Mark the current desktop live after its viewer completes the RFB handshake. */
  desktopReady(): void {
    if (this.attachment?.vnc !== undefined && this.state.getSnapshot().connection === 'connecting') this.patch({ connection: 'live' })
  }

  /** Detach a desktop whose viewer failed and offer a fresh connection. */
  desktopFailed(): void {
    this.detach()
    this.patch({ connection: 'failed' })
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

  private connectionEnded(connection: 'ended' | 'failed' | 'unavailable'): void {
    if (this.attachment !== undefined) delete this.attachment.viewId
    this.patch({ connection, controlling: false, vnc: undefined, screen: undefined })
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
        })
        if (frame.controlling) this.flushPendingInputs()
        this.followTakeover(frame.takeover)
        return
      case 'takeover':
        this.patch({ takeover: frame.takeover, controlling: frame.controlling })
        if (frame.controlling) this.flushPendingInputs()
        this.followTakeover(frame.takeover)
        return
      case 'waiting':
        this.patch({ connection: 'waiting', screen: undefined })
        return
      case 'frame':
        this.patch({ connection: 'live', screen: { data: frame.data, width: frame.width, height: frame.height } })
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
      case 'browser-meta':
        this.patch({
          browserMeta: {
            url: frame.url,
            title: frame.title,
            canGoBack: frame.canGoBack,
            canGoForward: frame.canGoForward,
            tabs: frame.tabs,
          },
        })
        return
      case 'step-in':
        this.patch({
          stepIn: {
            active: frame.active,
            ...(frame.reason === undefined ? {} : { reason: frame.reason }),
          },
        })
        return
      case 'closed':
        if (frame.reason === 'unbound') this.bindingChanged = true
        this.connectionEnded(frame.reason === 'unavailable' ? 'unavailable' : frame.reason === 'failed' ? 'failed' : 'ended')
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
