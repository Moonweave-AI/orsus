/**
 * Host side of the environment view: the Remote service that streams a Session environment's browser or desktop to
 * the right-sidebar Environment tab and carries the human's input, and the takeover state that pauses the Agent while
 * a human is in control.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { EnvironmentBinding } from '@moonweaveai/orsus-experimental-environment'
import { Remote, RemoteError, TypertRemoteService, type PeerId, type RemoteStream } from '@moonweaveai/orsus-typert-protocol'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { CdpScreencast } from './cdp.ts'
import { Config } from './config.ts'
import { EnvironmentViewError } from './errors.ts'
import { connectHostDesktop } from './host-desktop.ts'
import { isAcceptableInput } from './input.ts'
import { FrameMailbox } from './mailbox.ts'
import { RfbInput } from './rfb-input.ts'
import { EnvironmentTakeover, takeoverView, type TakeoverRecord } from './takeover.ts'
import type { EnvironmentViewStatus, TakeoverId, TakeoverView, ViewFrame, ViewId, ViewInput, ViewSurface } from './types.ts'
import { VIEW_SURFACES } from './types.ts'
import { relayVncOpener, type VncOpener } from './vnc.ts'
import { leasedDesktopWorld } from './world.ts'
import type {} from '@moonweaveai/orsus-experimental-environment'

export { Config } from './config.ts'
export type { ConfigInput } from './config.ts'
export { EnvironmentViewError } from './errors.ts'
export type { EnvironmentViewErrorCode } from './errors.ts'
export { EnvironmentTakeover, takeoverView } from './takeover.ts'
export type { TakeoverRecord, TakeoverSummarizer } from './takeover.ts'
export { renderTakeoverSummary, takeoverSummaryProjection } from './summary-context.ts'
export type { PendingTakeoverSummary, TakeoverSummaryState } from './summary-context.ts'
export type {
  EnvironmentTakeoverData, EnvironmentTakeoverReturnedData, EnvironmentTakeoverReturnReason, EnvironmentTakeoverStartedData,
} from './session-events.ts'
export type * from './types.ts'
export type { VncChannel, VncOpener } from './vnc.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote service that streams the Session environment's browser or desktop and applies human input. */
    environmentView: EnvironmentViewController
  }
}

/** Same-process collaborators of {@link EnvironmentViewController}. */
export interface EnvironmentViewOptions {
  /** Clock owning takeover, summary, and connection timers; defaults to the system clock. */
  readonly clock?: Clock | undefined
  /** Opens environment execution worlds for the desktop relay; defaults to leasing the environment over its helper connection. */
  readonly worlds?: WorldOpener | undefined
  /** Opens the byte channel to the environment's VNC server; defaults to a relay process through `worlds`. */
  readonly vnc?: VncOpener | undefined
}

/** Frames queued for a slow consumer before the desktop byte stream pauses. */
const HIGH_WATER_FRAMES = 256

/** What a connected surface offers the input pump. */
interface Surface {
  /**
   * Apply one input item.
   * @param input - an accepted item.
   * @returns whether the item was accepted.
   */
  apply(input: ViewInput): Promise<boolean>
}

interface AttachedView {
  readonly agent: Agent
  readonly peer: PeerId
  readonly surface: ViewSurface
  readonly environmentId: EnvironmentBinding['data']['environmentId']
  readonly signal: AbortSignal
}

interface HumanInput {
  current(): TakeoverId | undefined
  apply(operation: (takeover: TakeoverRecord) => Promise<void>): Promise<boolean>
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

/** Maps an {@link EnvironmentViewError} to the Remote error the Client reads; any other failure propagates. */
function remoteOf(error: unknown): unknown {
  if (!(error instanceof EnvironmentViewError)) return error
  switch (error.code) {
    case 'VIEW_NOT_BOUND': return new RemoteError('environmentView/not-bound', error.message, {})
    case 'VIEW_UNSUPPORTED': return new RemoteError('environmentView/unsupported', error.message, {})
    case 'VIEW_TAKEOVER_ACTIVE': return new RemoteError('environmentView/takeover-active', error.message, {})
    case 'VIEW_INVALID_INPUT': return new RemoteError('environmentView/invalid-input', error.message, {})
    case 'VIEW_LOG_FAILED': return new RemoteError('environmentView/log-failed', error.message, {})
    case 'VIEW_INPUT_RELEASE_FAILED': return new RemoteError('environmentView/input-release-failed', error.message, {})
    case 'VIEW_NO_TAKEOVER': return new RemoteError('environmentView/no-takeover', error.message, {})
    case 'VIEW_SURFACE_UNAVAILABLE':
    case 'VIEW_CONNECT':
    case 'VIEW_CLOSED': return new RemoteError('environmentView/unavailable', error.message, {})
  }
}

/** Typed Remote control of the environment view; it also owns the {@link EnvironmentTakeover} service. */
export default class EnvironmentViewController extends TypertRemoteService {
  static inject = ['typert', 'environments', 'environmentBindings', 'systemPrompt', 'sessionProjections']
  static Config = Config

  /** Takeover state of every Session served by this Host. */
  readonly takeover: EnvironmentTakeover
  private readonly clock: Clock
  private readonly vnc: VncOpener
  private readonly attached = new Map<ViewId, AttachedView>()
  private readonly pointerReleases = new WeakMap<TakeoverRecord, () => Promise<void>>()
  private viewers = 0

  /**
   * @param ctx - Host context carrying typed Remote, environments, and environment bindings.
   * @param config - validated view and takeover settings.
   * @param options - same-process collaborators; tests pass fakes.
   */
  constructor(ctx: Context, private readonly config: Config, options: EnvironmentViewOptions = {}) {
    super(ctx, 'environmentView', { namespace: 'environmentView' })
    this.clock = options.clock ?? systemClock
    this.takeover = new EnvironmentTakeover(ctx, config, this.clock, async (takeover) => {
      await this.pointerReleases.get(takeover)?.()
    })
    this.vnc = options.vnc ?? relayVncOpener(options.worlds ?? leasedDesktopWorld(ctx), {
      relayCommand: config.relayCommand, port: config.vncPort, graceMs: config.stopGraceMs,
    })
  }

  /**
   * Read what the Environment tab shows: the bound environment and any takeover.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels the read.
   * @returns the environment facts and the takeover in progress; `environment` is `null` in the Host world.
   */
  @Remote
  status(agent: Agent, signal: AbortSignal): EnvironmentViewStatus {
    signal.throwIfAborted()
    const binding = this.ctx.environmentBindings.current(agent)
    const takeover = this.takeover.view(agent.id)
    if (binding === undefined) return { environment: null, takeover }
    if (binding.data.isolation === 'same-world') {
      const surfaces: ViewSurface[] = []
      if (this.config.allowHostBrowser && this.ctx.get('browserEnvironment') !== undefined) surfaces.push('browser')
      if (this.config.allowHostDesktop && this.hasHostComputerUseProvider()) surfaces.push('desktop')
      if (surfaces.length > 0) {
        return {
          environment: { provider: binding.data.provider, os: binding.data.os, surfaces },
          takeover,
        }
      }
      return { environment: null, takeover }
    }
    const { provider, os, display } = binding.data
    return { environment: { provider, os, surfaces: display === 'available' ? [...VIEW_SURFACES] : [] }, takeover }
  }

  /**
   * Start or claim a takeover from an attached view. The Agent's later tool calls wait until control returns.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface the human takes over.
   * @param viewId - id sent in the attached view's ready frame.
   * @param signal - cancels the call before it changes anything.
   * @returns the started or claimed takeover.
   */
  @Remote
  startTakeover(agent: Agent, surface: ViewSurface, viewId: ViewId, signal: AbortSignal): TakeoverView {
    signal.throwIfAborted()
    try {
      const binding = this.bindingForSurface(agent, surface)
      this.requireSurface(binding, surface)
      const view = this.attached.get(viewId)
      if (view === undefined || view.signal.aborted || view.agent !== agent || view.surface !== surface
        || view.peer !== this.ctx.invocation?.peer.id || view.environmentId !== binding.data.environmentId) {
        throw new EnvironmentViewError('Connect the environment view before taking control.', 'VIEW_CLOSED')
      }
      return takeoverView(this.takeover.start(agent, surface, viewId))
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Hand control back to the Agent.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels this caller's wait; the return itself still completes.
   * @returns resolution once the return is logged and the Agent's paused tool calls are released.
   * @remarks A desktop button release failure rejects with `environmentView/input-release-failed` and keeps tools paused.
   */
  @Remote
  async returnTakeover(agent: Agent, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    try {
      await this.takeover.returnControl(agent.id, 'human')
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Attach one surface of the Session's environment to a stream: screen frames and takeover changes flow down, and the
   * human's input flows up. Only the stream that started or claimed a takeover can send human input.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface to show.
   * @param signal - physical Remote stream cancellation; the environment keeps running.
   * @returns the ready frame, then screen and takeover frames until the stream ends.
   */
  @Remote({ mode: 'stream' })
  attach(agent: Agent, surface: ViewSurface, signal: AbortSignal): RemoteStream<ViewFrame, ViewInput> {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw new Error('The environment view requires a Remote invocation')
    return this.view(agent, surface, invocation.peer.id, invocation.uplink<ViewInput>(), signal)
  }

  private hostBrowserAllowed(binding: EnvironmentBinding, surface: ViewSurface): boolean {
    return binding.data.isolation === 'same-world'
      && surface === 'browser'
      && this.config.allowHostBrowser
      && this.ctx.get('browserEnvironment') !== undefined
  }

  private hasHostComputerUseProvider(): boolean {
    const registry: unknown = this.ctx.get('computerUse' as string)
    if (typeof registry !== 'object' || registry === null) return false
    if ('hasHostProvider' in registry && typeof registry.hasHostProvider === 'function') {
      return Boolean((registry.hasHostProvider as () => unknown)())
    }
    return false
  }

  private hostDesktopAllowed(binding: EnvironmentBinding, surface: ViewSurface): boolean {
    return binding.data.isolation === 'same-world'
      && surface === 'desktop'
      && this.config.allowHostDesktop
      && this.hasHostComputerUseProvider()
  }

  private bindingForSurface(agent: Agent, surface: ViewSurface): EnvironmentBinding {
    const binding = this.ctx.environmentBindings.current(agent)
    if (binding === undefined) throw new EnvironmentViewError('The Session is not bound to an environment.', 'VIEW_NOT_BOUND')
    if (binding.data.isolation === 'same-world'
      && !this.hostBrowserAllowed(binding, surface)
      && !this.hostDesktopAllowed(binding, surface)) {
      throw new EnvironmentViewError('The Session runs in the Host world; only an isolated environment has a view.', 'VIEW_UNSUPPORTED')
    }
    return binding
  }

  private requireSurface(binding: EnvironmentBinding, surface: ViewSurface): void {
    if (this.hostBrowserAllowed(binding, surface) || this.hostDesktopAllowed(binding, surface)) return
    if (binding.data.display !== 'available') {
      throw new EnvironmentViewError(`The ${surface} is not available: the environment image has no virtual display.`, 'VIEW_SURFACE_UNAVAILABLE')
    }
  }

  private async *view(
    agent: Agent, surface: ViewSurface, peer: PeerId, uplink: AsyncIterable<ViewInput>, signal: AbortSignal,
  ): AsyncGenerator<ViewFrame> {
    let binding: EnvironmentBinding
    try {
      binding = this.bindingForSurface(agent, surface)
      this.requireSurface(binding, surface)
      if (this.viewers >= this.config.maxViewers) {
        throw new RemoteError('environmentView/limit', `The Host serves at most ${this.config.maxViewers} view streams.`, { limit: this.config.maxViewers })
      }
    } catch (error) {
      throw remoteOf(error)
    }
    this.viewers += 1
    const cleanups: Array<() => void | Promise<void>> = []
    let resume = (): void => {}
    const mailbox = new FrameMailbox(HIGH_WATER_FRAMES, () => { resume() })
    const input = uplink[Symbol.asyncIterator]()
    const viewId = brandString<ViewId>(randomUUID())
    const invalidated = new AbortController()
    const connectionSignal = AbortSignal.any([signal, invalidated.signal])
    const currentBinding = (): boolean => this.ctx.environmentBindings.current(agent)?.data.environmentId === binding.data.environmentId
    const authority: HumanInput = {
      current: () => connectionSignal.aborted || !currentBinding() ? undefined : this.takeover.inputAuthority(agent.id, viewId),
      apply: (operation) => {
        const takeover = this.takeover.current(agent.id)
        if (connectionSignal.aborted || !currentBinding() || takeover === undefined) return Promise.resolve(false)
        return this.takeover.applyInput(agent.id, viewId, () => operation(takeover))
      },
    }
    const takeState = (): { takeover: TakeoverView | null; controlling: boolean } => {
      return { takeover: this.takeover.view(agent.id), controlling: authority.current() !== undefined }
    }
    let opening: Promise<Surface | undefined> | undefined
    let closing: Promise<void> | undefined
    const closeResources = (): Promise<void> => closing ??= (async () => {
      // An opener can acquire a resource just before observing cancellation.
      await opening?.catch(() => undefined)
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch {
          // Helper diagnostics can contain private transport paths.
          this.ctx.logger.warn('An environment view resource did not close cleanly.', { surface })
        }
      }
    })()
    const invalidate = (): void => {
      this.attached.delete(viewId)
      mailbox.endWith({ type: 'closed', reason: 'unbound' })
      invalidated.abort()
      void closeResources()
    }
    const offBinding = this.ctx.on('environment/changed', (sessionId) => {
      if (sessionId === agent.id) invalidate()
    })
    const offAgent = this.ctx.on('agent/disposed', ({ agent: disposed }) => {
      if (disposed === agent) invalidate()
    })
    const emitTakeover = (sessionId: Agent['id']): void => {
      if (sessionId === agent.id) mailbox.push({ type: 'takeover', ...takeState() })
    }

    let pump: Promise<void> | undefined
    try {
      opening = this.connect(agent, binding, surface, authority, mailbox, connectionSignal, cleanups, (next) => { resume = next })
      const connected = await opening
      if (!currentBinding() && !invalidated.signal.aborted) invalidate()
      if (!connectionSignal.aborted) {
        const readyId = connected === undefined ? null : viewId
        if (readyId !== null) {
          this.attached.set(viewId, { agent, surface, peer, environmentId: binding.data.environmentId, signal: connectionSignal })
          const offTakeover = this.ctx.on('environment/takeover', emitTakeover)
          const offInput = this.ctx.on('environment/takeover-input-revoked', emitTakeover)
          const offReady = this.ctx.on('environment/takeover-input-ready', emitTakeover)
          cleanups.push(() => { offTakeover(); offInput(); offReady() })
        }
        yield { type: 'ready', surface, viewId: readyId, ...takeState() }
        if (connected !== undefined) pump = this.pump(input, connected, mailbox, connectionSignal)
      }
      yield* mailbox.drain(signal)
    } catch (error) {
      if (!invalidated.signal.aborted) throw error
      yield* mailbox.drain(signal)
    } finally {
      this.attached.delete(viewId)
      invalidated.abort()
      offBinding()
      offAgent()
      this.viewers -= 1
      mailbox.end()
      await closeResources()
      // The Gateway's uplink return wakes a pending read before the pump is joined.
      await input.return?.()
      await pump
    }
  }

  /** Connect the surface; a surface that cannot be served ends the stream with a `closed` frame instead of an error. */
  private async connect(
    agent: Agent, binding: EnvironmentBinding, surface: ViewSurface, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>, onResume: (resume: () => void) => void,
  ): Promise<Surface | undefined> {
    const close = (reason: 'unavailable' | 'ended' | 'failed'): void => {
      mailbox.push({ type: 'closed', reason })
      mailbox.end()
    }
    try {
      if (surface === 'browser') return await this.connectBrowser(agent, authority, mailbox, signal, cleanups, close)
      if (this.hostDesktopAllowed(binding, surface)) return await connectHostDesktop(this.ctx, agent, mailbox, signal, cleanups)
      return await this.connectDesktop(binding, authority, mailbox, signal, cleanups, close, onResume)
    } catch (error) {
      if (signal.aborted) throw error
      this.ctx.logger.warn('The environment view could not connect its surface.', { surface })
      close('failed')
      return undefined
    }
  }

  private async connectBrowser(
    agent: Agent, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal, cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void,
  ): Promise<Surface | undefined> {
    const browserEnvironment = this.ctx.get('browserEnvironment')
    if (browserEnvironment === undefined) { close('unavailable'); return undefined }
    const { endpoint, bearerSecret } = await browserEnvironment.open(agent, signal)
    const cdp = await CdpScreencast.open({
      endpoint, bearerSecret, quality: this.config.screencastQuality,
      maxWidth: this.config.screencastMaxWidth, maxHeight: this.config.screencastMaxHeight,
      requestTimeoutMs: this.config.cdpTimeoutMs, maxMessageBytes: this.config.cdpMaxMessageBytes,
      graceMs: this.config.stopGraceMs, clock: this.clock, ensureStandbyPage: true,
      sink: {
        frame: (data, width, height) => { mailbox.push({ type: 'frame', data, width, height }) },
        waiting: () => { mailbox.push({ type: 'waiting' }) },
        closed: (error) => { close(error === undefined ? 'ended' : 'failed') },
      },
    }, signal)
    cleanups.push(() => cdp.close())
    return { apply: input => input.type === 'vnc' ? Promise.resolve(true) : authority.apply(async () => { await cdp.input(input) }) }
  }

  private async connectDesktop(
    binding: EnvironmentBinding, authority: HumanInput, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void, onResume: (resume: () => void) => void,
  ): Promise<Surface | undefined> {
    const { environmentId, workspacePath } = binding.data
    await this.ctx.environments.ensureGui(environmentId, signal)
    signal.throwIfAborted()
    // The computer-use provider can serve the configured port on an image with only a display service.
    const channel = await this.vnc(environmentId, workspacePath, signal)
    cleanups.push(() => channel.close())
    const { socket } = channel
    onResume(() => { socket.resume() })
    const rfb = new RfbInput(this.config.maxVncChunkBytes)
    socket.on('data', (chunk: Buffer) => {
      rfb.observe(chunk)
      if (mailbox.push({ type: 'vnc', data: chunk.toString('base64') })) socket.pause()
    })
    socket.once('error', () => { close('failed') })
    socket.once('close', () => { close('ended') })
    const writeRaw = (bytes: Buffer): Promise<void> => new Promise((resolve, reject) => {
      if (!socket.writable) {
        reject(new Error('The desktop VNC socket is closed.'))
        return
      }
      socket.write(bytes, (error) => { if (error == null) resolve(); else reject(error) })
    })
    const write = async (bytes: Buffer): Promise<void> => {
      signal.throwIfAborted()
      await writeRaw(bytes)
    }
    let held: { readonly takeover: TakeoverRecord; release: Buffer; flushing: Promise<void> | undefined } | undefined
    const flushHeld = async (): Promise<void> => {
      const active = held
      if (active === undefined) return
      active.flushing ??= writeRaw(active.release)
      try {
        await active.flushing
        held = undefined
        this.pointerReleases.delete(active.takeover)
      } catch (error) {
        active.flushing = undefined
        throw error
      }
    }
    cleanups.push(async () => {
      try {
        await flushHeld()
      } catch (_releaseFailed) {
        // Keep the pending release so Return control reports VIEW_INPUT_RELEASE_FAILED.
      }
    })
    return {
      apply: async (input) => {
        if (input.type !== 'vnc') return true
        const refused = await rfb.accept(Buffer.from(input.data, 'base64'), () => authority.current(), async (bytes, kind) => {
          if (kind === 'protocol' || kind === 'framebuffer') {
            await write(bytes)
            if (kind === 'framebuffer') this.ctx.environments.touchGui(environmentId)
            return true
          }
          return authority.apply(async (takeover) => {
            this.ctx.environments.touchGui(environmentId)
            // A failed write can leave a press applied. Keep its release until a zero-mask write succeeds.
            if (kind === 'pointer' && bytes[1] !== 0) {
              const release = Buffer.from(bytes)
              release[1] = 0
              held = { takeover, release, flushing: undefined }
              this.pointerReleases.set(takeover, flushHeld)
            }
            await write(bytes)
            if (kind === 'pointer' && bytes[1] === 0) {
              held = undefined
              this.pointerReleases.delete(takeover)
            }
          })
        })
        return !refused
      },
    }
  }

  /** Apply the uplink until it ends; a failure ends the stream. */
  private async pump(
    input: AsyncIterator<ViewInput>, connected: Surface, mailbox: FrameMailbox, signal: AbortSignal,
  ): Promise<void> {
    const limits = { maxTextChars: this.config.maxInputTextChars, maxVncChunkBytes: this.config.maxVncChunkBytes }
    try {
      for (let next = await input.next(); next.done !== true && !signal.aborted; next = await input.next()) {
        const item = next.value
        if (!isAcceptableInput(item, limits)) {
          throw new RemoteError('environmentView/invalid-input', 'The input is outside the accepted ranges.', {})
        }
        if (!await connected.apply(item)) mailbox.push({ type: 'refused' })
      }
    } catch (error) {
      mailbox.end(asError(remoteOf(error)))
    }
  }
}
