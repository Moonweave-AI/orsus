/**
 * Host side of the environment view: the Remote service that streams a Session environment's browser or desktop to
 * the right-sidebar Environment tab and carries the human's input, and the takeover state that pauses the Agent while
 * a human is in control.
 * @module @moonweaveai/dsh-experimental-client-ui-environment-view
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { leasedWorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env/src/world.ts'
import type { WorldOpener } from '@moonweaveai/dsh-experimental-browser-use-env'
import type { EnvironmentBinding } from '@moonweaveai/dsh-experimental-environment'
import { Remote, RemoteError, TypertRemoteService, type RemoteStream } from '@moonweaveai/dsh-typert-protocol'
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'
import { CdpScreencast } from './cdp.ts'
import { Config } from './config.ts'
import { EnvironmentViewError } from './errors.ts'
import { isAcceptableInput } from './input.ts'
import { FrameMailbox } from './mailbox.ts'
import { EnvironmentTakeover, takeoverView } from './takeover.ts'
import type { EnvironmentViewStatus, TakeoverView, ViewFrame, ViewInput, ViewSurface } from './types.ts'
import { VIEW_SURFACES } from './types.ts'
import { relayVncOpener, type VncOpener } from './vnc.ts'
import type {} from '@moonweaveai/dsh-experimental-browser-use-env'
import type {} from '@moonweaveai/dsh-experimental-environment'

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
   * @returns resolution once the item reached the environment.
   */
  apply(input: ViewInput): Promise<void>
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
  private viewers = 0

  /**
   * @param ctx - Host context carrying typed Remote, environments, and environment bindings.
   * @param config - validated view and takeover settings.
   * @param options - same-process collaborators; tests pass fakes.
   */
  constructor(ctx: Context, private readonly config: Config, options: EnvironmentViewOptions = {}) {
    super(ctx, 'environmentView', { namespace: 'environmentView' })
    this.clock = options.clock ?? systemClock
    this.takeover = new EnvironmentTakeover(ctx, config, this.clock)
    this.vnc = options.vnc ?? relayVncOpener(options.worlds ?? leasedWorldOpener(ctx, 'view'), {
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
    const current = this.takeover.current(agent.id)
    const takeover = current === undefined ? null : takeoverView(current)
    if (binding === undefined || binding.data.isolation === 'same-world') return { environment: null, takeover }
    const { provider, os, display } = binding.data
    return { environment: { provider, os, surfaces: display === 'available' ? [...VIEW_SURFACES] : [] }, takeover }
  }

  /**
   * Give the Session's environment to the human; the Agent's later tool calls wait until control returns.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface the human takes over.
   * @param signal - cancels the call before it changes anything.
   * @returns the takeover that started.
   */
  @Remote
  startTakeover(agent: Agent, surface: ViewSurface, signal: AbortSignal): TakeoverView {
    signal.throwIfAborted()
    try {
      this.requireSurface(this.isolatedBinding(agent), surface)
      return takeoverView(this.takeover.start(agent, surface))
    } catch (error) {
      throw remoteOf(error)
    }
  }

  /**
   * Hand control back to the Agent.
   * @param agent - Session owner supplied by the Gateway.
   * @param signal - cancels this caller's wait; the return itself still completes.
   * @returns resolution once the return is logged and the Agent's paused tool calls are released.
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
   * human's input flows up. The Host applies browser input only while the human has taken the browser over.
   * @param agent - Session owner supplied by the Gateway.
   * @param surface - the surface to show.
   * @param signal - physical Remote stream cancellation; the environment keeps running.
   * @returns the ready frame, then screen and takeover frames until the stream ends.
   */
  @Remote({ mode: 'stream' })
  attach(agent: Agent, surface: ViewSurface, signal: AbortSignal): RemoteStream<ViewFrame, ViewInput> {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw new Error('The environment view requires a Remote invocation')
    return this.view(agent, surface, invocation.uplink<ViewInput>(), signal)
  }

  private isolatedBinding(agent: Agent): EnvironmentBinding {
    const binding = this.ctx.environmentBindings.current(agent)
    if (binding === undefined) throw new EnvironmentViewError('The Session is not bound to an environment.', 'VIEW_NOT_BOUND')
    if (binding.data.isolation === 'same-world') {
      throw new EnvironmentViewError('The Session runs in the Host world; only an isolated environment has a view.', 'VIEW_UNSUPPORTED')
    }
    return binding
  }

  private requireSurface(binding: EnvironmentBinding, surface: ViewSurface): void {
    if (binding.data.display !== 'available') {
      throw new EnvironmentViewError(`The ${surface} is not available: the environment image has no virtual display.`, 'VIEW_SURFACE_UNAVAILABLE')
    }
  }

  private async *view(
    agent: Agent, surface: ViewSurface, uplink: AsyncIterable<ViewInput>, signal: AbortSignal,
  ): AsyncGenerator<ViewFrame> {
    let binding: EnvironmentBinding
    try {
      binding = this.isolatedBinding(agent)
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
    let pump: Promise<void> | undefined
    try {
      const connected = await this.connect(agent, binding, surface, mailbox, signal, cleanups, (next) => { resume = next })
      const unsubscribe = this.ctx.on('environment/takeover', (sessionId) => {
        if (sessionId !== agent.id) return
        const current = this.takeover.current(agent.id)
        mailbox.push({ type: 'takeover', takeover: current === undefined ? null : takeoverView(current) })
      })
      cleanups.push(() => { unsubscribe() })
      const current = this.takeover.current(agent.id)
      yield { type: 'ready', surface, takeover: current === undefined ? null : takeoverView(current) }
      if (connected !== undefined) pump = this.pump(input, agent, surface, connected, mailbox, signal)
      yield* mailbox.drain(signal)
    } finally {
      this.viewers -= 1
      mailbox.end()
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup()
        } catch (error) {
          this.ctx.logger.warn('An environment view resource did not close cleanly.', { error })
        }
      }
      // The Gateway's uplink return wakes a pending read before the pump is joined.
      await input.return?.()
      await pump
    }
  }

  /** Connect the surface; a surface that cannot be served ends the stream with a `closed` frame instead of an error. */
  private async connect(
    agent: Agent, binding: EnvironmentBinding, surface: ViewSurface, mailbox: FrameMailbox, signal: AbortSignal,
    cleanups: Array<() => void | Promise<void>>, onResume: (resume: () => void) => void,
  ): Promise<Surface | undefined> {
    const close = (reason: 'unavailable' | 'ended' | 'failed'): void => {
      mailbox.push({ type: 'closed', reason })
      mailbox.end()
    }
    try {
      if (surface === 'browser') return await this.connectBrowser(agent, mailbox, signal, cleanups, close)
      return await this.connectDesktop(binding, mailbox, signal, cleanups, close, onResume)
    } catch (error) {
      if (signal.aborted) throw error
      this.ctx.logger.warn('The environment view could not connect its surface.', { surface, error })
      close('failed')
      return undefined
    }
  }

  private async connectBrowser(
    agent: Agent, mailbox: FrameMailbox, signal: AbortSignal, cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void,
  ): Promise<Surface | undefined> {
    const browserEnvironment = this.ctx.get('browserEnvironment')
    if (browserEnvironment === undefined) { close('unavailable'); return undefined }
    const { endpoint } = await browserEnvironment.open(agent, signal)
    const cdp = await CdpScreencast.open({
      endpoint, quality: this.config.screencastQuality,
      maxWidth: this.config.screencastMaxWidth, maxHeight: this.config.screencastMaxHeight,
      requestTimeoutMs: this.config.cdpTimeoutMs, maxMessageBytes: this.config.cdpMaxMessageBytes,
      graceMs: this.config.stopGraceMs, clock: this.clock,
      sink: {
        frame: (data, width, height) => { mailbox.push({ type: 'frame', data, width, height }) },
        waiting: () => { mailbox.push({ type: 'waiting' }) },
        closed: (error) => { close(error === undefined ? 'ended' : 'failed') },
      },
    }, signal)
    cleanups.push(() => cdp.close())
    return { apply: async (input) => { await cdp.input(input) } }
  }

  private async connectDesktop(
    binding: EnvironmentBinding, mailbox: FrameMailbox, signal: AbortSignal, cleanups: Array<() => void | Promise<void>>,
    close: (reason: 'unavailable' | 'ended' | 'failed') => void, onResume: (resume: () => void) => void,
  ): Promise<Surface | undefined> {
    const { environmentId, workspacePath } = binding.data
    const gui = await this.ctx.environments.ensureGui(environmentId, signal)
    if (!gui.services.includes('vnc')) { close('unavailable'); return undefined }
    const channel = await this.vnc(environmentId, workspacePath, signal)
    cleanups.push(() => channel.close())
    const { socket } = channel
    onResume(() => { socket.resume() })
    socket.on('data', (chunk: Buffer) => { if (mailbox.push({ type: 'vnc', data: chunk.toString('base64') })) socket.pause() })
    socket.once('error', () => { close('failed') })
    socket.once('close', () => { close('ended') })
    return {
      apply: async (input) => {
        if (input.type !== 'vnc') return
        this.ctx.environments.touchGui(environmentId)
        await new Promise<void>((resolve, reject) => {
          socket.write(Buffer.from(input.data, 'base64'), (error) => { if (error === null || error === undefined) resolve(); else reject(error) })
        })
      },
    }
  }

  /** Apply the uplink until it ends; a failure ends the stream. */
  private async pump(
    input: AsyncIterator<ViewInput>, agent: Agent, surface: ViewSurface, connected: Surface, mailbox: FrameMailbox, signal: AbortSignal,
  ): Promise<void> {
    const limits = { maxTextChars: this.config.maxInputTextChars, maxVncChunkBytes: this.config.maxVncChunkBytes }
    try {
      for (let next = await input.next(); next.done !== true && !signal.aborted; next = await input.next()) {
        const item = next.value
        if (!isAcceptableInput(item, limits)) {
          throw new RemoteError('environmentView/invalid-input', 'The input is outside the accepted ranges.', {})
        }
        // VNC bytes include the protocol handshake, so they flow while the human only watches; the view enforces view-only.
        const watching = this.takeover.current(agent.id)?.surface !== surface
        if (surface === 'browser' && watching && item.type !== 'vnc') { mailbox.push({ type: 'refused' }); continue }
        await connected.apply(item)
      }
    } catch (error) {
      mailbox.end(asError(error))
    }
  }
}
