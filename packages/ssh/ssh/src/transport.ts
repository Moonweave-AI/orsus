/** OpenSSH HelperTransport implementation carrying administrative RPC and forwarded Unix-socket streams. */

import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createConnection, type Socket } from 'node:net'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { PendingOperations } from '@moonweaveai/dsh-remote-helper'
import type { HelperChannel, HelperLaunch, HelperTransport, SshStreamEndpoint } from '@moonweaveai/dsh-remote-helper'

/** Validated deployment settings required by {@link SshTransport}. */
export interface SshTransportConfig {
  /** OpenSSH host alias, including its existing user, key and known-host configuration. */
  readonly host: string
  /** Explicit script or self-contained executable invocation. */
  readonly launch: HelperLaunch
  /** Absolute path to the installed, bundled helper entry. */
  readonly helper: string
  /** Control-command and termination deadline in milliseconds. */
  readonly requestTimeoutMs: number
}

/** OpenSSH carrier implementing {@link HelperTransport} with ControlMaster multiplexing and Unix-socket forwarding. */
export class SshTransport implements HelperTransport {
  /** Transport kind identifier registered for OpenSSH connections. */
  readonly kind = 'ssh'
  private childProcess: ChildProcessWithoutNullStreams | undefined
  private childClosed: Promise<void> | undefined
  private directory: string | undefined
  private closed = false
  private readonly lifetime = new AbortController()
  private readonly operations = new PendingOperations()
  private readonly rawSockets = new Set<Socket>()
  private nextSocket = 0
  private channelClosing: Promise<void> | undefined
  private transportClosing: Promise<void> | undefined
  private detachOpenAbort: (() => void) | undefined

  /**
   * Create an OpenSSH transport for one non-reconnecting helper session.
   * @param config - validated SSH alias, helper launch, and timeout configuration.
   */
  constructor(private readonly config: SshTransportConfig) {}

  /** Spawned OpenSSH master process, exposed for diagnostic teardown tests once open. */
  get child(): ChildProcessWithoutNullStreams | undefined {
    return this.childProcess
  }

  /**
   * Create the private control directory, spawn the OpenSSH master, and return its live {@link HelperChannel}.
   * @param signal - lifetime cancellation signal aborting startup and pending control commands.
   * @returns the live channel carrying framed RPC stdio and forwarded Unix-socket dialing.
   */
  async open(signal?: AbortSignal): Promise<HelperChannel> {
    if (signal !== undefined) {
      const onAbort = (): void => {
        this.closed = true
        this.lifetime.abort(signal.reason)
      }
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        this.detachOpenAbort = () => { signal.removeEventListener('abort', onAbort) }
      }
    }
    this.directory = await mkdtemp('/tmp/dsh-ssh-')
    if (this.closed || signal?.aborted) throw new Error('SSH connection closed before startup')
    const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`
    const launch = this.config.launch
    let command: string
    switch (launch.kind) {
      case 'node-script':
        command = [launch.node, '--disable-sigusr1', this.config.helper].map(quote).join(' ')
        break
      case 'executable':
        command = `NODE_OPTIONS='--disable-sigusr1' ${quote(this.config.helper)}`
        break
      /* v8 ignore next -- Config parsing admits only these two launch kinds. */
      default: return assertNever(launch)
    }
    const child = spawn('ssh', [
      '-T', '-M', '-S', this.controlPath(), '-o', 'ControlPersist=no', '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
      '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3', this.config.host, command,
    ], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.childProcess = child
    this.childClosed = new Promise((resolve) => { child.once('close', () => { resolve() }) })
    child.stderr.resume() // SSH diagnostics can contain configured paths; operation errors remain structured.
    const closeListeners = new Set<(error: Error) => void>()
    const notifyClose = (error: Error): void => {
      for (const listener of [...closeListeners]) listener(error)
    }
    child.once('error', (error) => { notifyClose(error) })
    child.once('close', () => { notifyClose(new Error('SSH helper disconnected; remote outcomes and cleanup are unknown')) })
    return {
      input: child.stdout,
      output: child.stdin,
      openStream: (endpoint, streamSignal) => this.track(this.openForwardedStream(endpoint, streamSignal)),
      onClose: (listener) => {
        closeListeners.add(listener)
        return () => { closeListeners.delete(listener) }
      },
      close: () => this.closeChannel(),
    }
  }

  /**
   * Release the SSH master, await all forwarding control commands, and remove the local control directory.
   * @returns after all transport-owned processes and temporary paths have settled.
   */
  close(): Promise<void> {
    this.transportClosing ??= this.closeOnce()
    return this.transportClosing
  }

  private async closeChannel(): Promise<void> {
    this.channelClosing ??= (async () => {
      this.closed = true
      this.lifetime.abort(new Error('SSH connection is closing'))
      this.detachOpenAbort?.()
      this.detachOpenAbort = undefined
      for (const socket of [...this.rawSockets].reverse()) socket.destroy()
      this.childProcess?.kill('SIGTERM')
      const force = setTimeout(() => { this.childProcess?.kill('SIGKILL') }, this.config.requestTimeoutMs)
      try { await this.childClosed } finally { clearTimeout(force) }
    })()
    return this.channelClosing
  }

  private async closeOnce(): Promise<void> {
    try {
      await this.closeChannel()
    } finally {
      await this.operations.drain()
      if (this.directory !== undefined) await rm(this.directory, { recursive: true, force: true })
    }
  }

  private async openForwardedStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket> {
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
    combined.throwIfAborted()
    // OpenSSH splits -L specs on ':'; the helper-root prefix is checked by the client, which knows the root.
    if (!endpoint.path.startsWith('/') || /[:\r\n\0]/u.test(endpoint.path)) throw new Error('SSH helper returned an invalid stream path')
    const local = join(this.directory as string, `s${this.nextSocket++}`)
    const forward = `${local}:${endpoint.path}`
    const cancelForward = async (): Promise<void> => {
      // An unavailable master already removed its forwarding listeners.
      if (!this.closed) await this.controlCommand(['-O', 'cancel', '-L', forward]).catch(() => {})
      await rm(local, { force: true })
    }
    try {
      await this.controlCommand(['-O', 'forward', '-o', 'ExitOnForwardFailure=yes', '-L', forward], combined)
    } catch (error) { await cancelForward(); throw error }
    combined.throwIfAborted()
    const socket = createConnection({ path: local, allowHalfOpen: true })
    this.rawSockets.add(socket)
    socket.once('close', () => {
      this.rawSockets.delete(socket)
      void this.track(cancelForward()).catch(() => {})
    })
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        combined.removeEventListener('abort', aborted)
        socket.off('connect', connected)
        socket.off('error', failed)
        socket.off('close', closed)
      }
      const connected = (): void => { cleanup(); resolve() }
      const failed = (error: Error): void => { cleanup(); reject(error) }
      const closed = (): void => { failed(new Error('SSH connection closed before stream establishment')) }
      const aborted = (): void => {
        socket.destroy(combined.reason instanceof Error ? combined.reason : new Error(String(combined.reason)))
      }
      socket.once('connect', connected)
      socket.once('error', failed)
      socket.once('close', closed)
      combined.addEventListener('abort', aborted, { once: true })
    })
    return socket
  }

  private controlPath(): string {
    return join(this.directory as string, 'master')
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    return this.operations.track(operation)
  }

  private async controlCommand(args: string[], signal?: AbortSignal): Promise<void> {
    const signals = [this.lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)]
    if (signal !== undefined) signals.push(signal)
    const combined = AbortSignal.any(signals)
    combined.throwIfAborted()
    const result = Promise.withResolvers<undefined>()
    const command = execFile('ssh', ['-S', this.controlPath(), ...args, this.config.host], {
      signal: combined, maxBuffer: 64 * 1024,
    }, (error) => { if (error === null) result.resolve(undefined); else result.reject(error) })
    const closed = new Promise<void>((resolve) => { command.once('close', () => { resolve() }) })
    let force: NodeJS.Timeout | undefined
    const escalate = (): void => {
      force = setTimeout(() => { command.kill('SIGKILL') }, this.config.requestTimeoutMs)
      force.unref()
    }
    combined.addEventListener('abort', escalate, { once: true })
    try { await result.promise }
    finally {
      await closed
      combined.removeEventListener('abort', escalate)
      if (force !== undefined) clearTimeout(force)
    }
  }
}
