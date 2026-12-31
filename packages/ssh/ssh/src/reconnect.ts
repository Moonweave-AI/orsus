/**
 * Auto-reconnecting remote-helper connection state machine with exponential backoff,
 * bounded retries, clean state transition events, and seamless `ctx.remoteHelper` re-registration.
 * @module @moonweaveai/orsus-ssh/reconnect
 */

import type { Socket } from 'node:net'
import type { z } from 'zod'
import {
  RemoteHelperTransportError,
  type HelperHello,
  type RemoteHelperConnection,
  type RemoteHelperPtcLaunch,
  type SshStreamEndpoint,
} from '@moonweaveai/orsus-remote-helper'
import { classifySshFailure, type SshProblem } from './probe.ts'

/** Lifecycle state of an auto-reconnecting SSH connection. */
export type SshConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected'

/** Payload delivered to {@link SshConnectionStateListener}. */
export interface SshConnectionStateChange {
  /** Current connection state after the transition. */
  readonly state: SshConnectionState
  /** 1-based reconnect attempt number while reconnecting. */
  readonly attempt?: number | undefined
  /** Failure that triggered reconnecting or terminal disconnection. */
  readonly error?: Error | undefined
}

/** Listener invoked whenever a reconnecting SSH connection changes state. */
export type SshConnectionStateListener = (change: SshConnectionStateChange) => void

/** Exponential backoff configuration governing transient SSH reconnects. */
export interface SshReconnectPolicy {
  /** Whether to reconnect automatically after unexpected disconnect. */
  readonly enabled: boolean
  /** Maximum consecutive reconnect attempts before transitioning to `'disconnected'`. */
  readonly maxRetries: number
  /** Initial backoff delay in milliseconds before attempt 1. */
  readonly baseDelayMs: number
  /** Upper bound on exponential backoff delay in milliseconds. */
  readonly maxDelayMs: number
}

/** Default bounded exponential-backoff policy for auto-reconnecting SSH sessions. */
export const DEFAULT_SSH_RECONNECT_POLICY: SshReconnectPolicy = Object.freeze({
  enabled: true,
  maxRetries: 5,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
})

const REFUSALS: ReadonlySet<SshProblem> = new Set(['auth', 'key-file', 'unknown-host-key', 'changed-host-key'])

/** A single underlying connection session with an optional unexpected-disconnect hook. */
export interface ManagedRemoteHelperSession extends RemoteHelperConnection {
  /**
   * Register a callback invoked once if this session drops unexpectedly before disposal.
   * @param listener - disconnect callback.
   * @returns disposer removing the listener.
   */
  onClose?(listener: (error: Error) => void): () => void
}

/** Options constructing a {@link ReconnectingRemoteHelperConnection}. */
export interface ReconnectingRemoteHelperOptions {
  /** Factory opening one fresh underlying connection session. */
  readonly openSession: (signal: AbortSignal) => ManagedRemoteHelperSession | Promise<ManagedRemoteHelperSession>
  /** Exponential backoff settings; defaults to {@link DEFAULT_SSH_RECONNECT_POLICY}. */
  readonly policy?: Partial<SshReconnectPolicy> | undefined
  /** Invoked whenever the initial or reconnected session becomes ready (for `ctx.remoteHelper` re-registration). */
  readonly onConnected?: ((session: RemoteHelperConnection, hello: HelperHello) => void) | undefined
  /** Injectable delay function for deterministic backoff testing. */
  readonly sleep?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Compute bounded exponential backoff delay in milliseconds for a 1-based attempt number.
 * @param attempt - 1-based reconnect attempt number.
 * @param policy - base and maximum backoff bounds.
 * @returns delay in milliseconds.
 */
export function computeReconnectDelayMs(attempt: number, policy: Pick<SshReconnectPolicy, 'baseDelayMs' | 'maxDelayMs'>): number {
  const exponent = Math.max(0, attempt - 1)
  return Math.min(policy.maxDelayMs, Math.round(policy.baseDelayMs * (2 ** exponent)))
}

/**
 * Auto-reconnecting {@link RemoteHelperConnection} facade.
 * Preserves non-replaying semantics for in-flight requests while transparently recovering
 * subsequent RPC and stream operations across transient SSH transport drops.
 */
export class ReconnectingRemoteHelperConnection implements RemoteHelperConnection {
  /** Resolves once the initial connection handshake succeeds. */
  readonly ready: Promise<HelperHello>
  private readonly policy: SshReconnectPolicy
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly listeners = new Set<SshConnectionStateListener>()
  private readonly lifetime = new AbortController()
  private currentState: SshConnectionState = 'connecting'
  private session: ManagedRemoteHelperSession | undefined
  private detachClose: (() => void) | undefined
  private reconnecting: Promise<ManagedRemoteHelperSession> | undefined
  private terminalError: Error | undefined
  private disposed = false
  private disposal: Promise<void> | undefined

  /**
   * @param options - session factory, backoff policy, and optional hooks.
   */
  constructor(private readonly options: ReconnectingRemoteHelperOptions) {
    this.policy = {
      enabled: options.policy?.enabled ?? DEFAULT_SSH_RECONNECT_POLICY.enabled,
      maxRetries: options.policy?.maxRetries ?? DEFAULT_SSH_RECONNECT_POLICY.maxRetries,
      baseDelayMs: options.policy?.baseDelayMs ?? DEFAULT_SSH_RECONNECT_POLICY.baseDelayMs,
      maxDelayMs: options.policy?.maxDelayMs ?? DEFAULT_SSH_RECONNECT_POLICY.maxDelayMs,
    }
    this.sleep = options.sleep ?? defaultSleep
    this.ready = this.openInitial()
    void this.ready.catch(() => {})
  }

  /** Current connection lifecycle state. */
  get state(): SshConnectionState {
    return this.currentState
  }

  /** Verified remote PTC launch configuration of the active session. */
  get ptcLaunch(): RemoteHelperPtcLaunch {
    if (this.session === undefined) throw new Error('SSH connection is not ready')
    return this.session.ptcLaunch
  }

  /**
   * Subscribe to connection state transitions (`'connected' | 'reconnecting' | 'disconnected'`).
   * @param listener - state transition callback.
   * @returns disposer removing the listener.
   */
  onStateChange(listener: SshConnectionStateListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Send a helper operation; awaits any in-flight reconnect before dispatching.
   * @param method - private helper operation.
   * @param params - JSON request parameters.
   * @param result - response validation schema.
   * @param signal - optional caller cancellation.
   * @param wait - whether to allow long process waits past administrative timeout.
   * @returns validated remote result.
   */
  async request<T>(
    method: string,
    params: unknown,
    result: z.ZodType<T>,
    signal?: AbortSignal,
    wait: boolean = false,
  ): Promise<T> {
    const active = await this.activeSession(signal)
    return active.request(method, params, result, signal, wait)
  }

  /**
   * Establish one authenticated data stream over the active session, awaiting any in-flight reconnect.
   * @param endpoint - stream coordinates issued by the active helper.
   * @param signal - optional caller cancellation.
   * @returns paused authenticated socket.
   */
  async connectStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const active = await this.activeSession(signal)
    return active.connectStream(endpoint, signal)
  }

  /** Stop reconnect loops, dispose the active session, and transition to `'disconnected'`. */
  dispose(): Promise<void> {
    this.disposal ??= (async () => {
      this.disposed = true
      this.lifetime.abort(new Error('SSH connection is closing'))
      this.detachClose?.()
      this.detachClose = undefined
      const active = this.session
      this.session = undefined
      this.transition('disconnected')
      await this.reconnecting?.catch(() => undefined)
      await active?.dispose()
    })()
    return this.disposal
  }

  private async openInitial(): Promise<HelperHello> {
    try {
      const opened = await this.options.openSession(this.lifetime.signal)
      this.session = opened
      const hello = await opened.ready
      if (this.disposed) {
        await opened.dispose().catch(() => {})
        throw new Error('SSH connection closed before startup')
      }
      this.attachSession(opened, hello)
      return hello
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      this.terminalError = err
      this.transition('disconnected', undefined, err)
      throw err
    }
  }

  private attachSession(session: ManagedRemoteHelperSession, hello: HelperHello): void {
    this.detachClose?.()
    this.session = session
    this.terminalError = undefined
    this.detachClose = session.onClose?.((error) => {
      if (this.disposed || this.session !== session) return
      this.handleUnexpectedLoss(session, error)
    })
    this.transition('connected')
    try {
      this.options.onConnected?.(this, hello)
    } catch (callbackError) {
      console.warn('ssh onConnected callback failed', callbackError)
    }
  }

  private handleUnexpectedLoss(lost: ManagedRemoteHelperSession, error: Error): void {
    this.detachClose?.()
    this.detachClose = undefined
    if (this.session === lost) this.session = undefined
    void lost.dispose().catch(() => {})
    if (!this.policy.enabled || this.policy.maxRetries <= 0) {
      this.terminalError = error
      this.transition('disconnected', undefined, error)
      return
    }
    this.reconnecting ??= this.runReconnectLoop(error).finally(() => {
      this.reconnecting = undefined
    })
    void this.reconnecting.catch(() => {})
  }

  private isClosedOrAborted(): boolean {
    return this.disposed || this.lifetime.signal.aborted
  }

  private isDisposedNow(): boolean {
    return this.disposed
  }

  private currentSession(): ManagedRemoteHelperSession | undefined {
    return this.session
  }

  private currentReconnecting(): Promise<ManagedRemoteHelperSession> | undefined {
    return this.reconnecting
  }

  private async runReconnectLoop(initialError: Error): Promise<ManagedRemoteHelperSession> {
    let lastError = initialError
    for (let attempt = 1; attempt <= this.policy.maxRetries; attempt++) {
      if (this.isClosedOrAborted()) {
        throw new Error('SSH connection closed during reconnect')
      }
      this.transition('reconnecting', attempt, lastError)
      const delayMs = computeReconnectDelayMs(attempt, this.policy)
      await this.sleep(delayMs, this.lifetime.signal)
      if (this.isClosedOrAborted()) {
        throw new Error('SSH connection closed during reconnect')
      }
      let candidate: ManagedRemoteHelperSession | undefined
      try {
        candidate = await this.options.openSession(this.lifetime.signal)
        const hello = await candidate.ready
        if (this.isDisposedNow()) {
          await candidate.dispose().catch(() => {})
          throw new Error('SSH connection closed during reconnect')
        }
        this.attachSession(candidate, hello)
        return candidate
      } catch (error) {
        await candidate?.dispose().catch(() => {})
        lastError = error instanceof Error ? error : new Error(String(error))
        // A refused sign-in or key stays refused, and repeating it can get this computer shut out by the server.
        if (REFUSALS.has(classifySshFailure(lastError.message))) break
      }
    }
    this.terminalError = lastError
    this.transition('disconnected', undefined, lastError)
    throw lastError
  }

  private async activeSession(signal?: AbortSignal): Promise<ManagedRemoteHelperSession> {
    signal?.throwIfAborted()
    if (this.disposed) throw new RemoteHelperTransportError('SSH connection is closed', 'TRANSPORT_DISCONNECTED')
    if (this.reconnecting !== undefined) {
      return awaitWithSignal(this.reconnecting, signal)
    }
    if (this.session !== undefined) {
      await awaitWithSignal(this.session.ready, signal)
      const live = this.currentSession()
      if (live !== undefined) return live
      const pending = this.currentReconnecting()
      if (pending !== undefined) return awaitWithSignal(pending, signal)
    }
    if (this.currentState === 'connecting') {
      await awaitWithSignal(this.ready, signal)
      const live = this.currentSession()
      if (live !== undefined) return live
    }
    throw this.terminalError ?? new Error('SSH connection is disconnected')
  }

  private transition(state: SshConnectionState, attempt?: number, error?: Error): void {
    if (this.currentState === state && attempt === undefined) return
    this.currentState = state
    const event: SshConnectionStateChange = {
      state,
      ...(attempt === undefined ? {} : { attempt }),
      ...(error === undefined ? {} : { error }),
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch (listenerError) {
        console.warn('ssh state listener failed', listenerError)
      }
    }
  }
}

async function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise
  signal.throwIfAborted()
  let detach: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    detach = () => { signal.removeEventListener('abort', onAbort) }
  })
  try {
    return await Promise.race([promise, aborted])
  } finally {
    detach?.()
  }
}
