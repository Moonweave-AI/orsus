/**
 * Stdio MCP transport that runs the server through a {@link SubprocessRuntime}, so the process lives in the
 * runtime's execution world (an environment) instead of the Host.
 *
 * @module
 */

import type { Transport } from '@modelcontextprotocol/client'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/client'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/orsus-subprocess'

/** Inputs of one {@link SubprocessTransport}. */
export interface SubprocessTransportOptions {
  /** Runtime that owns the execution world of the server process. */
  readonly runtime: SubprocessRuntime
  /** Executable and arguments, never shell-interpreted. */
  readonly argv: readonly string[]
  /** Working directory inside the runtime's execution world. */
  readonly cwd: string
  /** Environment entries given to the server process; the Host environment is never forwarded. */
  readonly env: Readonly<Record<string, string>>
  /** Milliseconds the server may take to exit after its stdin closes before it is terminated. */
  readonly graceMs: number
  /**
   * Release everything the transport's placement holds. Runs once after the process is gone, even when
   * termination could not be confirmed.
   */
  release(): Promise<void>
  /** Settles when the placement ends on its own, so the transport closes and the supervisor reconnects. */
  readonly lost: Promise<void>
}

/**
 * Normalize a thrown value.
 * @param value - any thrown value.
 * @returns the value itself when it is an Error, otherwise an Error carrying its text.
 */
export function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/** MCP stdio framing over the pipes of a runtime-owned process; one instance serves one connection generation. */
export class SubprocessTransport implements Transport {
  onclose?: (() => void) | undefined
  onerror?: ((error: Error) => void) | undefined
  onmessage?: Transport['onmessage']
  // The SDK recognizes stdio framing by these members: a server that never answers `server/discover` is then
  // initialized instead of timing out as an unreachable HTTP server would. The runtime owns both streams.
  /** Always null: the runtime owns the process. */
  readonly pid = null
  /** Always null: the runtime reads the error stream. */
  readonly stderr = null

  private handle: SubprocessHandle | undefined
  private ended = false
  private readonly buffer = new ReadBuffer()
  private closing: Promise<void> | undefined

  /**
   * @param options - runtime, command line, environment, grace period, and placement release.
   */
  constructor(private readonly options: SubprocessTransportOptions) {
    void options.lost.then(() => this.closeReporting(), () => this.closeReporting())
  }

  /** Whether the server process ended before this transport was closed. */
  get processEnded(): boolean {
    return this.ended
  }

  /**
   * Start the server process and begin reading its stdout.
   * @throws when the transport already started or closed, or when the runtime refuses the spawn.
   */
  start(): Promise<void> {
    if (this.handle !== undefined || this.closing !== undefined) return Promise.reject(new Error('SubprocessTransport already started'))
    const { runtime, argv, cwd, env, graceMs } = this.options
    const handle = runtime.spawn({ argv, cwd, env: { ...env }, graceMs, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' } })
    this.handle = handle
    handle.stdout?.on('data', (chunk: Buffer) => {
      this.buffer.append(chunk)
      this.drain()
    })
    handle.stdout?.on('error', (error) => { this.onerror?.(error) })
    handle.stdin?.on('error', (error) => { this.onerror?.(error) })
    void handle.done.then(
      () => {
        this.noteExit()
        return this.closeReporting()
      },
      (error: unknown) => {
        this.noteExit()
        this.onerror?.(asError(error))
        return this.closeReporting()
      },
    )
    return Promise.resolve()
  }

  /**
   * Write one JSON-RPC message to the server's stdin.
   * @param message - the message to frame and send.
   * @throws when the transport is not started or already closing.
   */
  send(message: Parameters<Transport['send']>[0]): Promise<void> {
    const stdin = this.closing === undefined ? this.handle?.stdin : undefined
    if (stdin === undefined) return Promise.reject(new Error('SubprocessTransport is not connected'))
    return new Promise<void>((resolve, reject) => {
      stdin.write(serializeMessage(message), (error) => {
        if (error === null || error === undefined) resolve()
        else reject(error)
      })
    })
  }

  /**
   * End the server process and release the placement; safe to call repeatedly.
   * @throws an `AggregateError` when the process exit or the placement release could not be confirmed.
   */
  close(): Promise<void> {
    this.closing ??= this.shutdown()
    return this.closing
  }

  /** An exit that follows {@link SubprocessTransport.close} is the transport's own doing. */
  private noteExit(): void {
    if (this.closing === undefined) this.ended = true
  }

  /** Close on the process's own initiative, where no caller awaits the result. */
  private closeReporting(): Promise<void> {
    return this.close().catch((error: unknown) => { this.onerror?.(asError(error)) })
  }

  private drain(): void {
    for (;;) {
      let message
      try {
        message = this.buffer.readMessage()
      } catch (error) {
        this.onerror?.(asError(error))
        continue
      }
      if (message === null) return
      this.onmessage?.(message)
    }
  }

  private async shutdown(): Promise<void> {
    const handle = this.handle
    const failures: unknown[] = []
    if (handle !== undefined) {
      try {
        handle.stdin?.end()
        if (!await handle.waitForExit(AbortSignal.timeout(this.options.graceMs))) {
          handle.terminate()
          await handle.waitForExit()
        }
      } catch (error) {
        failures.push(error)
      }
      handle.stdout?.destroy()
      handle.stdin?.destroy()
    }
    try {
      await this.options.release()
    } catch (error) {
      failures.push(error)
    }
    this.buffer.clear()
    this.onclose?.()
    if (failures.length > 0) throw new AggregateError(failures, 'MCP server process or placement could not be released')
  }
}
