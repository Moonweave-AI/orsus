/** React-free state of one Session's Environment tab: status, the attached surface, takeover, and input. @module */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/dsh-client-store'
import { assertNever } from '@moonweaveai/dsh-util-values'
import type { RemoteResult, RemoteStreamHandle } from '@moonweaveai/dsh-typert-protocol'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import type {
  EnvironmentViewStatus, TakeoverView, ViewFrame, ViewInput, ViewSurface,
} from '../types.ts'

/** The generated Client namespace of the Host's `environmentView` service, as the model uses it. */
export interface EnvironmentViewRemote {
  /** Read the bound environment and any takeover. */
  status(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<EnvironmentViewStatus>>
  /** Take the surface over for the human. */
  startTakeover(sessionId: SessionId, surface: ViewSurface, signal: AbortSignal): Promise<RemoteResult<TakeoverView>>
  /** Hand control back to the Agent. */
  returnTakeover(sessionId: SessionId, signal: AbortSignal): Promise<RemoteResult<void>>
  /** Attach one surface; the handle carries frames down and input up. */
  attach(sessionId: SessionId, surface: ViewSurface, signal: AbortSignal): RemoteStreamHandle<ViewFrame, ViewInput>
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
export type ViewNotice = 'refused' | 'takeover-failed' | 'takeover-active'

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
  /** Latest browser frame. */
  readonly screen: ViewScreen | undefined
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

/** State and commands of one Session's Environment tab. */
export class EnvironmentViewModel {
  /** Observable state. */
  readonly state: SnapshotStore<EnvironmentViewState>
  /** Byte channel of the VNC surface. */
  readonly vnc: VncPipe
  private readonly vncListeners = new Set<(bytes: Uint8Array) => void>()
  /** Server bytes that arrived before a viewer listened: the RFB greeting the server sends first. */
  private vncBacklog: Uint8Array[] = []
  private lifetime: AbortController | undefined
  private attachment: { readonly handle: RemoteStreamHandle<ViewFrame, ViewInput>; readonly abort: AbortController } | undefined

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
      phase: 'loading', status: undefined, surface, connection: 'idle', takeover: null, screen: undefined, busy: false, notice: undefined,
    })
    this.vnc = {
      onBytes: (listener) => {
        this.vncListeners.add(listener)
        for (const bytes of this.vncBacklog.splice(0)) listener(bytes)
        return () => { this.vncListeners.delete(listener) }
      },
      send: (bytes) => { this.send({ type: 'vnc', data: base64Of(bytes) }) },
    }
  }

  /** Read the status and attach the surface. Restartable after {@link EnvironmentViewModel.dispose}. */
  start(): void {
    this.lifetime?.abort()
    const lifetime = new AbortController()
    this.lifetime = lifetime
    void this.load(lifetime)
  }

  /** Detach the surface and cancel pending calls. The environment keeps running and the takeover state is unchanged. */
  dispose(): void {
    this.lifetime?.abort()
    this.lifetime = undefined
    this.detach()
  }

  /** Read the status again and reattach the surface. */
  reload(): void {
    this.start()
  }

  /** Tell the human that input needs a takeover first. */
  blocked(): void {
    this.patch({ notice: 'refused' })
  }

  /**
   * Switch to another surface.
   * @param surface - the surface to show; ignored while the human controls the current one.
   */
  select(surface: ViewSurface): void {
    const { takeover, status, surface: current } = this.state.getSnapshot()
    if (takeover !== null || surface === current || this.lifetime === undefined) return
    this.remember(surface)
    this.patch({ surface, screen: undefined })
    if (status?.environment?.surfaces.includes(surface) === true) this.attach(this.lifetime)
  }

  /** Reattach the current surface after it ended or failed. */
  reconnect(): void {
    if (this.lifetime !== undefined) this.attach(this.lifetime)
  }

  /** Give the surface to the human; the agent pauses its environment actions. */
  async takeOver(): Promise<void> {
    await this.change(signal => this.remote.startTakeover(this.sessionId, this.state.getSnapshot().surface, signal), takeover => takeover)
  }

  /** Hand control back to the agent. */
  async giveBack(): Promise<void> {
    await this.change(signal => this.remote.returnTakeover(this.sessionId, signal), () => null)
  }

  /**
   * Send one input item to the surface. The Host applies it only while the human controls the surface.
   * @param input - pointer, wheel, key, or text input.
   */
  send(input: ViewInput): void {
    const { takeover, surface } = this.state.getSnapshot()
    // VNC bytes carry the protocol handshake, so they always flow; the viewer is view-only until the human takes over.
    if (input.type !== 'vnc' && takeover?.surface !== surface) {
      this.patch({ notice: 'refused' })
      return
    }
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

  private async change<T>(call: (signal: AbortSignal) => Promise<RemoteResult<T>>, next: (value: T) => TakeoverView | null): Promise<void> {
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
    else if (result.ok) this.patch({ busy: false, takeover: next(result.value) })
    else this.patch({ busy: false, notice: result.error.code === 'environmentView/takeover-active' ? 'takeover-active' : 'takeover-failed' })
  }

  private async load(lifetime: AbortController): Promise<void> {
    this.detach()
    this.patch({ phase: 'loading', connection: 'idle' })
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
    const wanted = this.state.getSnapshot().surface
    this.patch({ phase: 'ready', status, takeover: status.takeover, surface: surfaces.includes(wanted) ? wanted : (surfaces[0] ?? wanted) })
    if (surfaces.length > 0) this.attach(lifetime)
  }

  private attach(lifetime: AbortController): void {
    this.detach()
    const abort = new AbortController()
    lifetime.signal.addEventListener('abort', () => { abort.abort() }, { once: true })
    const handle = this.remote.attach(this.sessionId, this.state.getSnapshot().surface, abort.signal)
    this.attachment = { handle, abort }
    this.vncBacklog = []
    this.patch({ connection: 'connecting' })
    void this.consume(handle, abort)
  }

  private detach(): void {
    const attachment = this.attachment
    this.attachment = undefined
    attachment?.abort.abort()
    attachment?.handle.dispose()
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
    if (current === 'live' || current === 'connecting' || current === 'waiting') this.patch({ connection })
  }

  private apply(frame: ViewFrame): void {
    switch (frame.type) {
      case 'ready':
        this.patch({ takeover: frame.takeover, connection: frame.surface === 'browser' ? 'waiting' : 'live' })
        return
      case 'takeover':
        this.patch({ takeover: frame.takeover })
        return
      case 'waiting':
        this.patch({ connection: 'waiting', screen: undefined })
        return
      case 'frame':
        this.patch({ connection: 'live', screen: { data: frame.data, width: frame.width, height: frame.height } })
        return
      case 'vnc': {
        const bytes = bytesOf(frame.data)
        if (this.vncListeners.size === 0) this.vncBacklog.push(bytes)
        else for (const listener of this.vncListeners) listener(bytes)
        return
      }
      case 'refused':
        this.patch({ notice: 'refused' })
        return
      case 'closed':
        this.patch({ connection: frame.reason === 'unavailable' ? 'unavailable' : frame.reason === 'failed' ? 'failed' : 'ended' })
        return
      /* v8 ignore next -- the closed union is exhaustive. */
      default: assertNever(frame, 'ViewFrame')
    }
  }
}
