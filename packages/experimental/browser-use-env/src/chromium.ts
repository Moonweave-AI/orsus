/** One Chromium process inside an environment and the CDP calls the runtime makes on it. @module */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EnvironmentOwner } from '@moonweaveai/cantilune-experimental-environment'
import type { SubprocessHandle, SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import type { RawData, WebSocket } from 'ws'
import { parseCdpMessage } from './cdp-scope.ts'
import type { Config } from './config.ts'
import { BrowserEnvironmentError } from './errors.ts'
import { verifyProfilePolicy } from './policy.ts'
import { frameText, Relays } from './relay.ts'

/** Per-instance launch overrides accepted by {@link EnvironmentBrowser.start}. */
export interface BrowserStartOptions {
  /** Owning principal (for example a resident) scoping this Chromium process and its persistent profile directory. */
  readonly owner?: EnvironmentOwner | undefined
  /** Explicit persistent profile directory override inside the environment. */
  readonly profileDir?: string | undefined
  /** Explicit loopback CDP port override inside the environment. */
  readonly cdpPort?: number | undefined
}

/**
 * Derive the persistent Chromium profile directory inside an environment for an owner.
 * Distinct owners receive deterministic, collision-resistant subdirectories under `baseProfileDir` that survive
 * context close/reopen across turns without sharing state.
 * @param baseProfileDir - configured base persistent profile path inside the environment.
 * @param owner - owning principal, or `undefined` to use `baseProfileDir` directly.
 * @returns normalized POSIX profile directory path inside the environment.
 */
export function residentProfileDir(baseProfileDir: string, owner?: EnvironmentOwner): string {
  const normalized = baseProfileDir.replace(/\/+$/u, '')
  if (owner === undefined) return normalized
  const digest = createHash('sha256').update(`${owner.kind}:${owner.id}`).digest('hex').slice(0, 16)
  return `${normalized}/${owner.kind}-${digest}`
}

/** Execution world of one environment: its process service, workspace, and release. */
export interface BrowserWorld {
  /** Starts processes inside the environment. */
  readonly subprocess: SubprocessRuntime
  /** Working directory inside the environment. */
  readonly workspace: string
  /** True when running directly on the local Host (`same-world`) instead of an isolated container. */
  readonly hostWorld?: boolean | undefined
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

type CdpCall = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>

/**
 * Wait on a clock.
 * @param clock - clock owning the timer.
 * @param ms - milliseconds to wait.
 * @param signal - cancels the wait.
 * @returns resolution after the wait; rejects with the signal's reason when cancelled, including when it is already cancelled.
 */
export async function sleep(clock: Clock, ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clock.clearTimeout(timer); reject(signal.reason as Error) }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function stopProcess(handle: SubprocessHandle, clock: Clock, graceMs: number): Promise<void> {
  handle.terminate()
  const grace = new AbortController()
  const timer = clock.setTimeout(() => { grace.abort() }, graceMs)
  try {
    await handle.waitForExit(grace.signal)
  } finally {
    clock.clearTimeout(timer)
  }
}

const HOST_CHROMIUM_CANDIDATES: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

const PLAYWRIGHT_CHROMIUM_SUBPATHS: readonly string[] = [
  'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  'chrome-linux/chrome',
  'chrome-headless-shell-mac-arm64/chrome-headless-shell',
  'chrome-headless-shell-mac-x64/chrome-headless-shell',
  'chrome-headless-shell-linux64/chrome-headless-shell',
  'chrome-linux/headless_shell',
]

function resolvePlaywrightChromium(): string | undefined {
  const roots = [
    process.env['PLAYWRIGHT_BROWSERS_PATH'],
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
  ].filter((root): root is string => typeof root === 'string' && root.length > 0 && existsSync(root))
  for (const root of roots) {
    let dirs: string[]
    try {
      dirs = readdirSync(root).filter(name => /^chromium(?:-|_headless_shell-)/u.test(name)).sort().reverse()
    } catch {
      continue
    }
    for (const dir of dirs) {
      for (const subpath of PLAYWRIGHT_CHROMIUM_SUBPATHS) {
        const candidate = join(root, dir, subpath)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return undefined
}

function resolveChromiumCommand(config: Readonly<Config>, hostWorld: boolean): string {
  if (!hostWorld || config.chromiumCommand !== 'chromium') return config.chromiumCommand
  for (const candidate of HOST_CHROMIUM_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return resolvePlaywrightChromium() ?? config.chromiumCommand
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      srv.close((closeErr) => {
        if (closeErr !== undefined) reject(closeErr)
        else resolve(port)
      })
    })
  })
}

function prepareHostProfile(profileDir: string): void {
  const defaultDir = join(profileDir, 'Default')
  mkdirSync(defaultDir, { recursive: true })
  const prefsPath = join(defaultDir, 'Preferences')
  if (!existsSync(prefsPath)) {
    writeFileSync(prefsPath, JSON.stringify({
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { credit_card_enabled: false, profile_enabled: false },
    }))
  }
}

function chromiumArgv(config: Readonly<Config>, profileDir: string, cdpPort: number, hostWorld = false): string[] {
  return [
    resolveChromiumCommand(config, hostWorld),
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    ...hostWorld ? ['--disable-save-password-bubble', '--window-size=1280,900'] : [],
    ...config.display === undefined ? ['--headless=new'] : [],
    ...config.chromiumSandbox ? [] : ['--no-sandbox'],
    'about:blank',
  ]
}

/**
 * Environment of the Chromium process. Crashpad and Fontconfig write under the XDG directories, and a read-only
 * root file system leaves the profile directory as the only place the environment user can write, so both point there.
 */
function chromiumEnv(config: Readonly<Config>, profileDir: string): Record<string, string> {
  return {
    XDG_CONFIG_HOME: `${profileDir}/xdg-config`,
    XDG_CACHE_HOME: `${profileDir}/xdg-cache`,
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
    /** Persistent Chromium profile directory inside the environment. */
    readonly profileDir: string,
    /** Loopback-only CDP debugging port inside the environment. */
    readonly cdpPort: number,
    /** Owning principal scoping this browser instance, when present. */
    readonly owner: EnvironmentOwner | undefined,
  ) {
    void handle.done.then(() => { this.exited = true }, () => { this.exited = true })
  }

  /** X display (`:99`) when running headed; `undefined` when headless. */
  get display(): string | undefined {
    return this.config.display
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
   * Verify the profile policy, start Chromium, and wait until it answers on its debugging port.
   * @param world - execution world of the environment; closed again when startup fails.
   * @param config - resolved settings.
   * @param clock - clock owning the readiness timers.
   * @param signal - cancels startup.
   * @param options - optional owner scope, persistent profile path, and loopback CDP port overrides.
   * @returns the ready browser; the caller stops it exactly once.
   * @throws BrowserEnvironmentError `BROWSER_ENV_POLICY` or `BROWSER_ENV_START`.
   */
  static async start(
    world: BrowserWorld,
    config: Readonly<Config>,
    clock: Clock,
    signal: AbortSignal,
    options: BrowserStartOptions = {},
  ): Promise<EnvironmentBrowser> {
    const hostWorld = world.hostWorld === true
    const baseProfileDir = hostWorld ? join(tmpdir(), 'cantilune-browser-env') : config.profileDir
    const profileDir = options.profileDir ?? residentProfileDir(baseProfileDir, options.owner)
    const cdpPort = options.cdpPort ?? (hostWorld ? await allocateLoopbackPort() : config.cdpPort)
    const relays = new Relays({
      runtime: world.subprocess, relayCommand: config.relayCommand, cwd: world.workspace,
      port: cdpPort, graceMs: config.stopGraceMs, maxRelays: config.maxRelays,
      directLoopback: hostWorld,
    })
    let handle: SubprocessHandle | undefined
    try {
      if (hostWorld) {
        prepareHostProfile(profileDir)
      } else {
        await verifyProfilePolicy(world.subprocess, world.workspace, config.policyFileName, config.stopGraceMs, signal)
      }
      signal.throwIfAborted()
      handle = world.subprocess.spawn({
        argv: chromiumArgv(config, profileDir, cdpPort, hostWorld), cwd: world.workspace, graceMs: config.stopGraceMs,
        env: hostWorld ? undefined : chromiumEnv(config, profileDir),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      })
      let diagnostic = ''
      handle.stderr?.on('data', (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString('utf8')).slice(-MAX_DIAGNOSTIC_CHARS) })
      handle.stdout?.resume()
      const version = await EnvironmentBrowser.awaitReady(relays, handle, config, clock, signal, () => diagnostic)
      return new EnvironmentBrowser(
        world, handle, relays, config, clock, new URL(version.webSocketDebuggerUrl).pathname, version,
        profileDir, cdpPort, options.owner,
      )
    } catch (error) {
      // Cleanup failures must not hide why the start failed.
      await Promise.allSettled([handle === undefined ? undefined : stopProcess(handle, clock, config.stopGraceMs), relays.close()])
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
    const budget = new AbortController()
    const pending = AbortSignal.any([signal, budget.signal])
    let lastFailure: unknown
    const timer = clock.setTimeout(() => {
      budget.abort(fail(`no answer within ${config.startTimeoutMs} ms`, lastFailure))
    }, config.startTimeoutMs)
    void handle.done.then(
      (outcome) => {
        const detail = diagnostic().trim()
        budget.abort(fail(`exit code ${String(outcome.exitCode)}`, detail === '' ? lastFailure : new Error(detail, { cause: lastFailure })))
      },
      (error: unknown) => { budget.abort(fail('the process could not be observed', error)) },
    )
    try {
      for (;;) {
        pending.throwIfAborted()
        try {
          const version = await relays.getJson('/json/version', pending)
          pending.throwIfAborted()
          if (isVersion(version)) return version
          lastFailure = new Error('The browser returned an unexpected version document.')
        } catch (error) {
          pending.throwIfAborted()
          lastFailure = error
        }
        await sleep(clock, config.pollIntervalMs, pending)
      }
    } finally {
      clock.clearTimeout(timer)
    }
  }

  /**
   * Open a relay-backed WebSocket to the browser target of the debugging port.
   * @returns the connecting socket.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` if the relay cannot open.
   */
  connect(): ReturnType<Relays['connect']> {
    try {
      return this.relays.connect(this.wsPath, this.config.maxMessageBytes)
    } catch (error) {
      throw new BrowserEnvironmentError('The browser connection could not be opened. Close unused connections and try again.', 'BROWSER_ENV_CONTEXT', { cause: error })
    }
  }

  /**
   * Fetch the browser's current `/json/version` document.
   * @returns the version document.
   */
  async readVersion(): Promise<BrowserVersion> {
    const abort = new AbortController()
    const timeout = new BrowserEnvironmentError('The browser version request timed out.', 'BROWSER_ENV_CONTEXT')
    const timer = this.clock.setTimeout(() => { abort.abort(timeout) }, this.config.startTimeoutMs)
    try {
      const version = await this.relays.getJson('/json/version', abort.signal)
      if (!isVersion(version)) throw new BrowserEnvironmentError('The browser returned an unexpected version document.', 'BROWSER_ENV_CONTEXT')
      return version
    } catch (error) {
      abort.signal.throwIfAborted()
      throw error
    } finally {
      this.clock.clearTimeout(timer)
    }
  }

  /**
   * Send one browser-level CDP request on a short-lived connection.
   * @param method - CDP method.
   * @param params - method parameters.
   * @returns the result object.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` when the browser refuses the request or the connection fails.
   */
  call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.withConnection(call => call(method, params))
  }

  /**
   * Keep one browser-level relay open across an operation and its rollback.
   * @param operation - awaits each request before sending the next, and finishes using the connection before returning.
   * @returns the operation's result after requesting relay termination.
   * @throws BrowserEnvironmentError `BROWSER_ENV_CONTEXT` if the connection cannot open or a request fails.
   */
  async withConnection<T>(operation: (call: CdpCall) => Promise<T>): Promise<T> {
    const ws = this.connect()
    let connectionError: Error | undefined
    ws.on('error', (error) => { connectionError = error })
    let nextId = 1
    try {
      return await operation((method, params) => {
        if (connectionError !== undefined) {
          return Promise.reject(new BrowserEnvironmentError(`${method} lost its connection.`, 'BROWSER_ENV_CONTEXT', { cause: connectionError }))
        }
        return this.request(ws, nextId++, method, params)
      })
    } finally {
      ws.terminate()
    }
  }

  private request(ws: WebSocket, id: number, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = this.clock.setTimeout(() => { fail(`${method} timed out.`) }, this.config.startTimeoutMs)
      const settle = (): void => {
        this.clock.clearTimeout(timer)
        ws.off('open', send).off('message', receive).off('error', onError).off('close', onClose)
      }
      const fail = (message: string, cause?: Error): void => {
        settle()
        reject(new BrowserEnvironmentError(message, 'BROWSER_ENV_CONTEXT', { cause }))
      }
      const onError = (error: Error): void => { fail(`${method} failed: ${error.message}`, error) }
      const onClose = (): void => { fail(`${method} lost its connection.`) }
      const send = (): void => { ws.send(JSON.stringify({ id, method, params })) }
      const receive = (data: RawData, binary: boolean): void => {
        const reply = binary ? undefined : parseCdpMessage(frameText(data))
        if (reply === undefined) {
          fail(`${method} received an invalid browser response.`)
          return
        }
        if (reply.id !== id) return
        if (reply.result === undefined) {
          fail(`${method} was refused: ${reply.error?.message ?? 'no result'}`)
          return
        }
        settle()
        resolve(reply.result)
      }
      ws.on('message', receive).once('error', onError).once('close', onClose)
      if (ws.readyState === ws.OPEN) send()
      else if (ws.readyState === ws.CONNECTING) ws.once('open', send)
      else onClose()
    })
  }

  /**
   * Stop Chromium, its relays, and release the world. Idempotent.
   * @returns resolution once no process of this browser remains.
   */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      try {
        await stopProcess(this.handle, this.clock, this.config.stopGraceMs)
      } finally {
        try {
          await this.relays.close()
        } finally {
          await this.world.close()
        }
      }
    })()
  }
}
