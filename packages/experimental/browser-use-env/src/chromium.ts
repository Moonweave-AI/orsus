/** One Chromium process inside an environment and the CDP calls the runtime makes on it. @module */

import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/dsh-subprocess'
import type { Clock } from '@moonweaveai/dsh-util-time'
import type { Config } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { installProfilePolicy } from './policy.ts'
import { frameText, Relays } from './relay.ts'

/** Execution world of one environment: its process service, workspace, and release. */
export interface BrowserWorld {
  /** Starts processes inside the environment. */
  readonly subprocess: SubprocessRuntime
  /** Working directory inside the environment. */
  readonly workspace: string
  /**
   * Release the world after its processes are gone. Idempotent.
   * @returns resolution once the lease and connection name are released.
   */
  close(): Promise<void>
}

/** Fields of the browser's `/json/version` document the gateway repeats to clients. */
export interface BrowserVersion {
  /** Product and version, for example `HeadlessChrome/126.0.0.0`. */
  readonly Browser?: string
  /** DevTools protocol version. */
  readonly 'Protocol-Version'?: string
  /** User agent string. */
  readonly 'User-Agent'?: string
  /** Browser-level WebSocket URL; only its path is used. */
  readonly webSocketDebuggerUrl: string
}

const MAX_DIAGNOSTIC_CHARS = 200

/**
 * Wait on a clock.
 * @param clock - clock owning the timer.
 * @param ms - milliseconds to wait.
 * @param signal - cancels the wait.
 * @returns resolution after the wait; rejects with the signal's reason when cancelled first.
 */
export function sleep(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clock.clearTimeout(timer); reject(signal.reason as Error) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function chromiumArgv(config: Readonly<Config>): string[] {
  return [
    config.chromiumCommand,
    `--remote-debugging-port=${config.cdpPort}`,
    `--user-data-dir=${config.profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...config.display === undefined ? ['--headless=new'] : [],
    ...config.chromiumSandbox ? [] : ['--no-sandbox'],
    'about:blank',
  ]
}

/**
 * Environment of the Chromium process. Crashpad and Fontconfig write under the XDG directories, and a read-only
 * root file system leaves the profile directory as the only place the environment user can write, so both point there.
 */
function chromiumEnv(config: Readonly<Config>): Record<string, string> {
  return {
    XDG_CONFIG_HOME: `${config.profileDir}/xdg-config`,
    XDG_CACHE_HOME: `${config.profileDir}/xdg-cache`,
    ...config.display === undefined ? {} : { DISPLAY: config.display },
  }
}

function isVersion(value: unknown): value is BrowserVersion {
  return typeof value === 'object' && value !== null
    && typeof (value as { webSocketDebuggerUrl?: unknown }).webSocketDebuggerUrl === 'string'
}

/** One running Chromium whose debugging port is reachable through relay processes. */
export class EnvironmentBrowser {
  private stopping: Promise<void> | undefined
  private exited = false

  private constructor(
    private readonly world: BrowserWorld,
    private readonly handle: SubprocessHandle,
    private readonly relays: Relays,
    private readonly config: Readonly<Config>,
    private readonly clock: Clock,
    /** Browser-level WebSocket path on the debugging port. */
    readonly wsPath: string,
    /** Version document read when the browser became ready. */
    readonly version: BrowserVersion,
  ) {
    void handle.done.then(() => { this.exited = true }, () => { this.exited = true })
  }

  /** Whether the Chromium process is still running. */
  get alive(): boolean {
    return !this.exited
  }

  /** Settles when the Chromium process has exited. */
  get ended(): Promise<unknown> {
    return this.handle.done.catch(() => undefined)
  }

  /**
   * Write the profile policy, start Chromium, and wait until it answers on its debugging port.
   * @param world - execution world of the environment; closed again when startup fails.
   * @param config - resolved settings.
   * @param clock - clock owning the readiness timers.
   * @param signal - cancels startup.
   * @returns the ready browser; the caller stops it exactly once.
   * @throws BrowserEnvironmentError `BROWSER_ENV_POLICY` or `BROWSER_ENV_START`.
   */
  static async start(world: BrowserWorld, config: Readonly<Config>, clock: Clock, signal: AbortSignal): Promise<EnvironmentBrowser> {
    const relays = new Relays({
      runtime: world.subprocess, relayCommand: config.relayCommand, cwd: world.workspace,
      port: config.cdpPort, graceMs: config.stopGraceMs, maxRelays: config.maxRelays,
    })
    let handle: SubprocessHandle | undefined
    try {
      await installProfilePolicy(world.subprocess, world.workspace, config.policyDir, config.policyFileName, config.stopGraceMs, signal)
      handle = world.subprocess.spawn({
        argv: chromiumArgv(config), cwd: world.workspace, graceMs: config.stopGraceMs,
        env: chromiumEnv(config),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      })
      let diagnostic = ''
      handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-MAX_DIAGNOSTIC_CHARS) })
      handle.stdout?.resume()
      const version = await EnvironmentBrowser.awaitReady(relays, handle, config, clock, signal, () => diagnostic)
      return new EnvironmentBrowser(world, handle, relays, config, clock, new URL(version.webSocketDebuggerUrl).pathname, version)
    } catch (error) {
      handle?.terminate()
      // Cleanup failures must not hide why the start failed.
      await Promise.allSettled([handle?.waitForExit(), relays.close()])
      await Promise.allSettled([world.close()])
      throw error
    }
  }

  private static async awaitReady(
    relays: Relays,
    handle: SubprocessHandle,
    config: Readonly<Config>,
    clock: Clock,
    signal: AbortSignal,
    diagnostic: () => string,
  ): Promise<BrowserVersion> {
    const fail = (detail: string, cause: unknown): BrowserEnvironmentError => new BrowserEnvironmentError(
      `Chromium did not become ready inside the environment: ${detail}`, 'BROWSER_ENV_START', { cause },
    )
    let exitDetail: string | undefined
    void handle.done.then(
      (outcome) => { exitDetail = `exit code ${String(outcome.exitCode)}${diagnostic().trim() === '' ? '' : `, ${diagnostic().trim()}`}` },
      () => { exitDetail = 'the process could not be observed' },
    )
    const deadline = clock.now().getTime() + config.startTimeoutMs
    for (;;) {
      signal.throwIfAborted()
      try {
        const version: unknown = await relays.getJson('/json/version')
        if (isVersion(version)) return version
      } catch (error) {
        if (exitDetail !== undefined) throw fail(exitDetail, error)
        if (clock.now().getTime() >= deadline) throw fail(`no answer within ${config.startTimeoutMs} ms`, error)
      }
      await sleep(clock, config.pollIntervalMs, signal)
    }
  }

  /**
   * Open a relay-backed WebSocket to the browser target of the debugging port.
   * @returns the connecting socket.
   */
  connect(): ReturnType<Relays['connect']> {
    return this.relays.connect(this.wsPath, this.config.maxMessageBytes)
  }

  /**
   * Fetch the browser's current `/json/version` document.
   * @returns the version document.
   */
  async readVersion(): Promise<BrowserVersion> {
    const version = await this.relays.getJson('/json/version')
    if (!isVersion(version)) throw new BrowserEnvironmentError('The browser returned an unexpected version document.', 'BROWSER_ENV_CONTEXT')
    return version
  }

  /**
   * Send one browser-level CDP request on a short-lived connection.
   * @param method - CDP method.
   * @param params - method parameters.
   * @returns the result object.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` when the browser refuses the request or the connection fails.
   */
  call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const ws = this.connect()
      const timer = this.clock.setTimeout(() => { ws.terminate(); reject(new BrowserEnvironmentError(`${method} timed out.`, 'BROWSER_ENV_CONTEXT')) }, this.config.startTimeoutMs)
      const settle = (finish: () => void): void => { this.clock.clearTimeout(timer); ws.terminate(); finish() }
      ws.once('open', () => { ws.send(JSON.stringify({ id: 1, method, params })) })
      ws.on('message', (data) => {
        const reply = JSON.parse(frameText(data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } }
        if (reply.id !== 1) return
        settle(() => {
          if (reply.result === undefined) reject(new BrowserEnvironmentError(`${method} was refused: ${reply.error?.message ?? 'no result'}`, 'BROWSER_ENV_CONTEXT'))
          else resolve(reply.result)
        })
      })
      ws.once('error', (error) => { settle(() => { reject(new BrowserEnvironmentError(`${method} failed: ${error.message}`, 'BROWSER_ENV_CONTEXT', { cause: error })) }) })
      ws.once('close', () => { settle(() => { reject(new BrowserEnvironmentError(`${method} lost its connection.`, 'BROWSER_ENV_CONTEXT')) }) })
    })
  }

  /**
   * Stop Chromium, its relays, and release the world. Idempotent.
   * @returns resolution once no process of this browser remains.
   */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      this.handle.terminate()
      const grace = new AbortController()
      const timer = this.clock.setTimeout(() => { grace.abort() }, this.config.stopGraceMs)
      try {
        await this.handle.waitForExit(grace.signal)
      } finally {
        this.clock.clearTimeout(timer)
        try {
          await this.relays.close()
        } finally {
          await this.world.close()
        }
      }
    })()
  }
}
