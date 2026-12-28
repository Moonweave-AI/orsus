/**
 * Reaches the VNC server on the environment's loopback without a Host listener: a relay process in the environment
 * copies its stdio to the server's port, and the Host reads and writes the RFB byte stream through it.
 * The VNC server is reached the shortest way first: the provider's own port stream, then the relay process over the
 * remote helper. Neither opens a network connection on the person's computer.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/vnc
 */

import type { Duplex } from 'node:stream'
import type { Clock } from '@moonweaveai/orsus-util-time'
import type { WorldOpener } from '@moonweaveai/orsus-experimental-browser-use-env'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { RelayTunnel } from '@moonweaveai/orsus-mcp-client'
import { EnvironmentViewError } from './errors.ts'

/** Address the VNC server listens on inside the environment; the server binds loopback only. */
const LOOPBACK_HOST = '127.0.0.1'

/** One open byte channel to the environment's VNC server. */
export interface VncChannel {
  /** Duplex byte stream of the RFB protocol; destroying it ends the relay process. */
  readonly socket: Duplex
  /** Bytes already read from the socket while checking that the server answered; the caller delivers them first. */
  readonly greeting?: Buffer | undefined
  /**
   * Destroy the stream, wait for the relay process to end, and release the environment lease. Idempotent.
   * @returns resolution once the process is gone and the lease is released.
   */
  close(): Promise<void>
}

/**
 * Open a byte channel to the VNC server of one environment.
 * @param environmentId - environment whose desktop to reach.
 * @param workspace - working directory inside the environment.
 * @param signal - cancels the open.
 * @returns the open channel; the caller closes it exactly once.
 */
export type VncOpener = (environmentId: EnvironmentId, workspace: string, signal: AbortSignal) => Promise<VncChannel>

/** Settings of {@link relayVncOpener}. */
export interface RelayVncOptions {
  /** Executable inside the environment that runs the relay source (`node`). */
  readonly relayCommand: string
  /** VNC server port on the environment's loopback. */
  readonly port: number
  /** Milliseconds a relay process may take to exit before it is abandoned. */
  readonly graceMs: number
}

/**
 * Build the opener that leases the environment through a world opener and forwards the VNC port through a relay process.
 * @param openWorld - acquires the execution world of an environment.
 * @param options - relay command, port, and grace period.
 * @returns the opener.
 */
export function relayVncOpener(openWorld: WorldOpener, options: RelayVncOptions): VncOpener {
  return async (environmentId, workspace, signal) => {
    const world = await openWorld({ environmentId, workspace, signal })
    const tunnel = new RelayTunnel({
      runtime: world.subprocess, relayCommand: options.relayCommand, cwd: world.workspace,
      endpoint: { host: LOOPBACK_HOST, port: options.port }, graceMs: options.graceMs, maxConnections: 1,
    })
    let socket: Duplex
    try {
      socket = tunnel.open(signal)
    } catch (error) {
      await world.close()
      throw error
    }
    let closing: Promise<void> | undefined
    return {
      socket,
      close: () => closing ??= (async () => {
        try {
          socket.destroy()
          await tunnel.close()
        } finally {
          await world.close()
        }
      })(),
    }
  }
}

/** The provider's direct port stream of {@link portVncOpener}. */
export type PortStream = (environmentId: EnvironmentId, port: number, signal: AbortSignal) => Promise<Duplex | undefined>

/**
 * Reach the VNC server through the provider's own port stream.
 * @param openPort - opens a port of a running environment; `undefined` when its provider has no direct way.
 * @param port - VNC server port on the environment's loopback.
 * @returns an opener that resolves `undefined` when there is no direct way.
 */
export function portVncOpener(openPort: PortStream, port: number): VncRoute {
  return async (environmentId, _workspace, signal) => {
    const socket = await openPort(environmentId, port, signal)
    if (socket === undefined) return undefined
    return { socket, close: () => { socket.destroy(); return Promise.resolve() } }
  }
}

/** A way to the VNC server that may not exist for an environment. */
export type VncRoute = (environmentId: EnvironmentId, workspace: string, signal: AbortSignal) => Promise<VncChannel | undefined>

/** Settings of {@link answeringVncOpener}. */
export interface AnsweringVncOptions {
  /** Clock of the waits. */
  readonly clock: Clock
  /** Milliseconds a route may stay silent before the next one is tried beside it. */
  readonly fallbackMs: number
  /** Milliseconds between rounds while the server is not listening yet. */
  readonly retryMs: number
  /** Milliseconds after which a server that never answered is reported. */
  readonly answerTimeoutMs: number
}

/** The first bytes of every RFB server. */
const RFB_PREFIX = 'RFB '

/** Reads until the server greets; rejects when the stream ends or the signal aborts first. */
function greetingOf(socket: Duplex, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let read = Buffer.alloc(0)
    const done = (error?: Error): void => {
      socket.off('data', onData)
      socket.off('end', onEnd)
      signal.removeEventListener('abort', onAbort)
      // The failure listener stays: a stream that errors later must not crash the Host.
      if (error !== undefined) reject(error)
      else { socket.pause(); resolve(read) }
    }
    const onData = (chunk: Buffer): void => {
      read = Buffer.concat([read, chunk])
      if (read.length < RFB_PREFIX.length) return
      done(read.toString('latin1', 0, RFB_PREFIX.length) === RFB_PREFIX ? undefined : new Error('The port is not a VNC server.'))
    }
    const onEnd = (): void => { done(new Error('The VNC stream ended before the server answered.')) }
    const onAbort = (): void => { done(new Error('The VNC server did not answer.')) }
    socket.on('error', done)
    socket.once('close', onEnd)
    socket.on('data', onData)
    socket.once('end', onEnd)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
  })
}

/**
 * Open the first route whose VNC server answers. A server that is still starting refuses or drops the connection, so
 * rounds repeat until it greets; a route that stays silent gets the next one beside it instead of being waited out.
 * @param routes - ways to the server, shortest first.
 * @param options - waits.
 * @returns an opener whose channel carries the server's greeting.
 * @throws EnvironmentViewError `VIEW_SCREEN_SILENT` when no route answered in time.
 */
export function answeringVncOpener(routes: readonly VncRoute[], options: AnsweringVncOptions): VncOpener {
  return async (environmentId, workspace, signal) => {
    const { clock, fallbackMs, retryMs, answerTimeoutMs } = options
    const expired = new AbortController()
    const deadline = clock.setTimeout(() => { expired.abort() }, answerTimeoutMs)
    const live = AbortSignal.any([signal, expired.signal])
    const expiredOrCancelled = (): boolean => live.aborted
    let last: unknown
    try {
      while (!live.aborted) {
        // A round in which no route even opened is not a server that is still starting; it is reported at once.
        const round: { opened: boolean; refusal?: { readonly error: unknown } } = { opened: false }
        const winner = Promise.withResolvers<VncChannel | undefined>()
        const losers = new AbortController()
        const attemptSignal = AbortSignal.any([live, losers.signal])
        let next = 0
        let running = 0
        let fallback: ReturnType<Clock['setTimeout']> | undefined
        const startNext = (): void => {
          if (fallback !== undefined) clock.clearTimeout(fallback)
          fallback = undefined
          const route = routes[next]
          if (route === undefined || attemptSignal.aborted) {
            if (running === 0) winner.resolve(undefined)
            return
          }
          next += 1
          running += 1
          if (next < routes.length) fallback = clock.setTimeout(startNext, fallbackMs)
          void (async () => {
            let channel: VncChannel | undefined
            try {
              channel = await route(environmentId, workspace, attemptSignal)
              if (channel === undefined) return
              round.opened = true
              const greeting = await greetingOf(channel.socket, attemptSignal)
              if (losers.signal.aborted) return
              losers.abort()
              const won = channel
              winner.resolve({ socket: won.socket, close: () => won.close(), greeting })
              channel = undefined
            } catch (error) {
              last = error
              if (channel === undefined) round.refusal = { error }
            } finally {
              running -= 1
              // A route that lost or failed keeps nothing open; its close failure changes nothing for the winner.
              if (channel !== undefined) await channel.close().catch((error: unknown) => { last ??= error })
              if (!losers.signal.aborted) startNext()
            }
          })()
        }
        const onAbort = (): void => { winner.resolve(undefined) }
        live.addEventListener('abort', onAbort, { once: true })
        startNext()
        const channel = await winner.promise
        live.removeEventListener('abort', onAbort)
        if (fallback !== undefined) clock.clearTimeout(fallback)
        if (channel !== undefined) return channel
        losers.abort()
        if (expiredOrCancelled()) break
        if (!round.opened && round.refusal !== undefined) throw round.refusal.error
        const pause = Promise.withResolvers<void>()
        const timer = clock.setTimeout(() => { pause.resolve() }, retryMs)
        live.addEventListener('abort', () => { pause.resolve() }, { once: true })
        await pause.promise
        clock.clearTimeout(timer)
      }
    } finally {
      clock.clearTimeout(deadline)
    }
    signal.throwIfAborted()
    throw new EnvironmentViewError('The screen of the computer did not answer.', 'VIEW_SCREEN_SILENT', { cause: last })
  }
}
