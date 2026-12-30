/**
 * Shared Python 3 JSON-RPC worker process supervisor and path resolvers for Orsus's Windows local chat bridges.
 *
 * Supervises a single long-lived Python worker script over newline-delimited JSON-RPC, handling bundled Python
 * discovery, site-packages resolution, script materialization, startup readiness timeouts, request timeouts,
 * `AbortSignal` cancellation, observer push notifications, crash reconnects, and graceful shutdown.
 * @module @moonweaveai/orsus-experimental-integration-apps/automation-worker
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

/** One recent conversation summary entry returned by `chats.list`. */
export interface AutomationChatRow {
  readonly id: string
  readonly name: string
  readonly kind: string
  readonly unread: number
  readonly preview: string
  readonly lastSender: string
  readonly at: string
}

/** Structured media or file attachment metadata extracted from a chat message. */
export interface AutomationAttachment {
  readonly kind: string
  readonly name: string | null
  readonly path?: string | null | undefined
  readonly url?: string | null | undefined
  readonly bytes?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly durationSec?: number | undefined
  readonly md5?: string | undefined
  readonly state: string
}

/** Optional rich-media, card, quote, location, and forward properties shared by normalized message rows. */
export interface AutomationRichMessageFields {
  readonly filePath?: string | undefined
  readonly fileName?: string | undefined
  readonly fileSize?: number | undefined
  readonly url?: string | undefined
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly card?: Readonly<Record<string, JsonValue>> | undefined
  readonly location?: Readonly<Record<string, JsonValue>> | undefined
  readonly quotedMessage?: Readonly<Record<string, JsonValue>> | undefined
  readonly forwardedMessages?: readonly Readonly<Record<string, JsonValue>>[] | undefined
}

/** Incremental poll snapshot returned by `events.poll`. */
export interface AutomationPollResult<TEvent> {
  readonly seq: number
  readonly events: readonly TEvent[]
  readonly directory: {
    readonly digest: string
    readonly groupCount: number
    readonly friendCount: number
  }
}

/** Common configuration options for a supervised Python automation worker. */
export interface AutomationSupervisorOptions {
  /** Override Python 3 executable path (defaults to Orsus's bundled Python 3.12). */
  readonly pythonPath?: string | undefined
  /** Override Python `site-packages` directory. */
  readonly packagesDir?: string | undefined
  /** Persistent state directory for materialized worker scripts and local caches. */
  readonly stateDir?: string | undefined
  /** Callback invoked when background warmup or discovery updates the detected account list. */
  readonly onStateChange?: (() => void) | undefined
  /** Default JSON-RPC request timeout in milliseconds. */
  readonly requestTimeoutMs?: number | undefined
  /** Override environment variables for path resolution (tests). */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Override host platform check (tests). */
  readonly platform?: NodeJS.Platform | undefined
}

/** Static bridge parameters customizing {@link AutomationWorkerSupervisor} for one chat worker. */
export interface AutomationWorkerConfig {
  /** Short worker identifier used in log/error diagnostics (for example `'qqauto'` or `'wechatauto'`). */
  readonly workerName: string
  /** Product display name used in English error messages (for example `'QQ'` or `'WeChat'`). */
  readonly displayName: string
  /** Relative path segments under `~/.orsus` used when `options.stateDir` is omitted. */
  readonly defaultStateSubpath: readonly string[]
  /** Environment variable checked first for a custom Python executable path. */
  readonly pythonEnvVar: string
  /** Environment variable checked and forwarded for the Python `site-packages` path. */
  readonly packagesEnvVar: string
  /** Predicate verifying that a candidate `site-packages` directory contains required packages. */
  readonly validatePackagesDir: (dir: string) => boolean
  /** Filename prefix (`<prefix>_<hash>.py`) used when writing the embedded Python worker script. */
  readonly scriptPrefix: string
  /** Embedded Python 3 source code of the worker script. */
  readonly workerSource: string
  /** JSON-RPC notification method names that trigger observer callbacks. */
  readonly pushEventMethods: readonly string[]
  /** Error details thrown when invoked on a non-Windows platform. */
  readonly unsupportedPlatformError: {
    readonly message: string
    readonly local: LocalText
  }
  /** Localized user message attached when the worker fails to emit `worker.ready` in time. */
  readonly readyTimeoutLocal: LocalText
  /** Localized user message builder for per-request JSON-RPC timeouts. */
  readonly formatRequestTimeoutLocal: (method: string) => LocalText
  /** Domain error classifier converting raw worker JSON-RPC error strings into {@link IntegrationError}. */
  readonly mapWorkerError: (message: string) => IntegrationError
}

/** Active stdio child process handle for a spawned Python worker. */
export type AutomationWorkerChild = ChildProcessByStdio<Writable, Readable, Readable>

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly cleanupAbort: () => void
}

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
const WORKER_READY_TIMEOUT_MS = 25_000
const MAX_STDERR_LINES = 40

/**
 * Check whether an unknown JSON value is a non-null, non-array object record.
 * @param value - candidate parsed JSON value.
 * @returns `true` when `value` is a plain object record.
 */
function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Check whether a candidate directory contains the `wechatauto` Python package entrypoint.
 * @param dir - candidate `site-packages` directory path.
 * @returns `true` when `wechatauto/__init__.py` exists under `dir`.
 */
export function hasWechatautoPackage(dir: string): boolean {
  return existsSync(join(dir, 'wechatauto', '__init__.py'))
}

/**
 * Resolve the bundled Windows Python 3.12 executable path used by Orsus's local Python workers.
 * @param options - explicit override, environment map, and optional env variable name.
 * @returns resolved Python executable path or `'python'` fallback on `PATH`.
 */
export function resolveBundledPythonPath(options: {
  readonly pythonPath?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly envVar?: string | undefined
} = {}): string {
  const env = options.env ?? process.env
  const candidates: string[] = []
  if (options.pythonPath) candidates.push(options.pythonPath)
  const envVar = options.envVar ?? 'ORSUS_WECHATAUTO_PYTHON'
  if (env[envVar]?.trim()) candidates.push(env[envVar].trim())
  if (envVar !== 'ORSUS_WECHATAUTO_PYTHON' && env['ORSUS_WECHATAUTO_PYTHON']?.trim()) {
    candidates.push(env['ORSUS_WECHATAUTO_PYTHON'].trim())
  }
  const execDir = dirname(process.execPath)
  // Desktop Host runs under `<runtime>/primary-runtime/dependencies/node/bin/node.exe`.
  candidates.push(join(execDir, '..', '..', 'python', 'python.exe'))
  // Packaged Electron app resources layout.
  candidates.push(join(execDir, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe'))
  candidates.push(join(execDir, 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe'))
  // Development workspace staged Desktop runtime.
  candidates.push(join(process.cwd(), 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe'))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate)
  }
  return 'python'
}

/**
 * Locate an existing bundled or user-cached site-packages directory containing Orsus's Windows Python dependencies.
 * @param options - explicit override, environment map, fallback state directory, env variable name, and validator.
 * @returns resolved packages directory path when found, or `undefined`.
 */
export function findBundledPythonPackagesDir(options: {
  readonly packagesDir?: string | undefined
  readonly stateDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly envVar?: string | undefined
  readonly validate?: ((dir: string) => boolean) | undefined
} = {}): string | undefined {
  const env = options.env ?? process.env
  const validate = options.validate ?? hasWechatautoPackage
  const candidates: string[] = []
  if (options.packagesDir) candidates.push(options.packagesDir)
  const envVar = options.envVar ?? 'ORSUS_WECHATAUTO_PACKAGES'
  if (env[envVar]?.trim()) candidates.push(env[envVar].trim())
  if (envVar !== 'ORSUS_WECHATAUTO_PACKAGES' && env['ORSUS_WECHATAUTO_PACKAGES']?.trim()) {
    candidates.push(env['ORSUS_WECHATAUTO_PACKAGES'].trim())
  }
  const execDir = dirname(process.execPath)
  // Desktop Host under `<runtime>/primary-runtime/dependencies/node/bin/node.exe`.
  candidates.push(join(execDir, '..', '..', '..', '..', 'wechatauto', 'packages'))
  // Packaged Electron app resources layout.
  candidates.push(join(execDir, 'resources', 'runtime', 'wechatauto', 'packages'))
  candidates.push(join(execDir, 'runtime', 'wechatauto', 'packages'))
  // Development workspace staged Desktop runtime.
  candidates.push(join(process.cwd(), 'apps', 'desktop', '.desktop-build', 'targets', 'win-x64', 'runtime', 'wechatauto', 'packages'))
  if (options.stateDir) candidates.push(join(options.stateDir, 'packages'))
  for (const candidate of candidates) {
    if (validate(candidate)) return resolve(candidate)
  }
  return undefined
}

/**
 * Base supervisor managing a dedicated Python 3 JSON-RPC worker process and common chat read/watch calls.
 */
export abstract class AutomationWorkerSupervisor<
  TStatus,
  TGroupRow,
  TContactRow,
  TMessageRow,
  TEventEntry,
> {
  protected readonly options: AutomationSupervisorOptions
  protected readonly env: NodeJS.ProcessEnv
  protected readonly platform: NodeJS.Platform
  protected readonly stateDir: string
  private readonly requestTimeoutMs: number
  private readonly onStateChange: (() => void) | undefined
  private readonly pending = new Map<number, PendingRpc>()
  private readonly observers = new Set<{ readonly account: string | undefined; readonly notify: () => void }>()
  private child: AutomationWorkerChild | undefined
  private starting: Promise<AutomationWorkerChild> | undefined
  private nextId = 1
  private stdoutBuffer = ''
  private stderrLines: string[] = []
  private accounts: readonly string[] = []
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  /**
   * Initialize common Python worker supervision state.
   * @param options - caller overrides for Python path, packages directory, state directory, and timeouts.
   * @param config - static worker configuration for the concrete chat integration.
   */
  constructor(
    options: AutomationSupervisorOptions = {},
    private readonly config: AutomationWorkerConfig,
  ) {
    this.options = options
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.onStateChange = options.onStateChange
    const home = this.env['ORSUS_HOME']?.trim() || this.env['DSH_HOME']?.trim() || join(homedir(), '.orsus')
    this.stateDir = resolve(options.stateDir ?? join(home, ...config.defaultStateSubpath))
  }

  /**
   * Report whether the current host platform supports this Windows Python bridge.
   * @returns `true` on `win32`; `false` on other platforms.
   */
  isSupportedPlatform(): boolean {
    return this.platform === 'win32'
  }

  /**
   * Discover local accounts and active process state via the worker.
   * @param account - optional account filter.
   * @param signal - optional cancellation signal.
   * @returns worker-specific discovery payload.
   */
  abstract discover(account?: string, signal?: AbortSignal): Promise<unknown>

  /**
   * Re-establish background watching after an unexpected worker exit while observers remain subscribed.
   * @returns promise settling once background listening or discovery resumes.
   */
  protected abstract onObserverReconnect(): Promise<unknown>

  /**
   * Kick off initial background worker activity when an observer subscribes on a supported host.
   * @param account - optional account identifier supplied to `observe`.
   * @returns promise settling once the initial background check completes.
   */
  protected abstract onObserveAdded(account: string | undefined): Promise<unknown>

  /**
   * Resolve the Python executable path for this worker.
   * @returns path or command name of the Python 3 executable.
   */
  protected resolvePython(): string {
    return resolveBundledPythonPath({
      pythonPath: this.options.pythonPath,
      env: this.env,
      envVar: this.config.pythonEnvVar,
    })
  }

  /**
   * Find an already-present `site-packages` directory passing this worker's package validator.
   * @returns resolved directory path when present, or `undefined`.
   */
  protected findExistingPackagesDir(): string | undefined {
    return findBundledPythonPackagesDir({
      packagesDir: this.options.packagesDir,
      stateDir: this.stateDir,
      env: this.env,
      envVar: this.config.packagesEnvVar,
      validate: this.config.validatePackagesDir,
    })
  }

  /**
   * Resolve or provision the `site-packages` directory passed to `--packages` at worker launch.
   * @param _python - resolved Python executable path.
   * @returns directory path string (or `''` when optional and absent).
   */
  protected resolvePackagesDir(_python: string): Promise<string> {
    return new Promise((resolve) => {
      resolve(this.findExistingPackagesDir() ?? '')
    })
  }

  /**
   * Throw a localized `INTEGRATION_NOT_ALLOWED` error when called outside Windows.
   * @returns nothing; throws when `platform !== 'win32'`.
   */
  private assertWindows(): void {
    if (!this.isSupportedPlatform()) {
      throw new IntegrationError(
        this.config.unsupportedPlatformError.message,
        'INTEGRATION_NOT_ALLOWED',
        { local: this.config.unsupportedPlatformError.local },
      )
    }
  }

  /**
   * Write the content-hashed Python worker script into `stateDir` if not already present.
   * @returns absolute filesystem path to the materialized `.py` script.
   */
  private materializeWorkerScript(): string {
    mkdirSync(this.stateDir, { recursive: true })
    const hash = createHash('sha256').update(this.config.workerSource).digest('hex').slice(0, 12)
    const scriptPath = join(this.stateDir, `${this.config.scriptPrefix}_${hash}.py`)
    if (!existsSync(scriptPath)) {
      writeFileSync(scriptPath, this.config.workerSource, 'utf8')
    }
    return scriptPath
  }

  /**
   * Return the active worker child process or coalesce concurrent startups into one spawn.
   * @returns ready Python worker child process.
   */
  private async ensureWorker(): Promise<AutomationWorkerChild> {
    this.assertWindows()
    if (this.disposed) {
      throw new IntegrationError(`${this.config.displayName} worker supervisor has been disposed.`, 'INTEGRATION_FAILED')
    }
    if (this.child !== undefined && this.child.exitCode === null && !this.child.killed) {
      return this.child
    }
    if (this.starting !== undefined) return this.starting
    this.starting = this.spawnWorker().finally(() => {
      this.starting = undefined
    })
    return this.starting
  }

  /**
   * Spawn the Python worker process and wait for its `worker.ready` JSON-RPC handshake.
   * @returns ready Python worker child process.
   */
  private async spawnWorker(): Promise<AutomationWorkerChild> {
    const python = this.resolvePython()
    const packagesDir = await this.resolvePackagesDir(python)
    const scriptPath = this.materializeWorkerScript()
    this.stderrLines = []
    this.stdoutBuffer = ''

    return new Promise<AutomationWorkerChild>((resolveWorker, rejectWorker) => {
      let settled = false
      const child = spawn(
        python,
        ['-B', '-u', scriptPath, '--packages', packagesDir, '--state-dir', this.stateDir],
        {
          cwd: this.stateDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...this.env,
            ...(packagesDir ? { [this.config.packagesEnvVar]: packagesDir } : {}),
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
          },
        },
      )

      const readyTimer = setTimeout(() => {
        if (settled) return
        settled = true
        try { child.kill() } catch (_err) { /* Process may have already exited. */ }
        rejectWorker(new IntegrationError(
          `${this.config.workerName} worker did not become ready within ${WORKER_READY_TIMEOUT_MS}ms. ${this.stderrLines.join(' | ')}`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: this.config.readyTimeoutLocal,
          },
        ))
      }, WORKER_READY_TIMEOUT_MS)

      const handleLine = (rawLine: string): void => {
        const line = rawLine.trim()
        if (line === '') return
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch (_err) {
          // Ignore unexpected non-JSON noise if any leaks before fd redirection.
          return
        }
        if (!isRecord(parsed)) return

        const method = typeof parsed['method'] === 'string' ? parsed['method'] : undefined
        if (method === 'worker.ready') {
          if (!settled) {
            settled = true
            clearTimeout(readyTimer)
            this.child = child
            resolveWorker(child)
          }
          return
        }
        if (method !== undefined && this.config.pushEventMethods.includes(method)) {
          this.notifyObservers()
          return
        }

        const idRaw = parsed['id']
        if (typeof idRaw !== 'number') return
        const entry = this.pending.get(idRaw)
        if (entry === undefined) return
        this.pending.delete(idRaw)
        clearTimeout(entry.timer)
        entry.cleanupAbort()

        if (isRecord(parsed['error'])) {
          const msg = typeof parsed['error']['message'] === 'string'
            ? parsed['error']['message']
            : `${this.config.workerName} worker error`
          entry.reject(this.config.mapWorkerError(msg))
          return
        }
        entry.resolve(parsed['result'])
      }

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        this.stdoutBuffer += chunk
        let idx = this.stdoutBuffer.indexOf('\n')
        while (idx >= 0) {
          const line = this.stdoutBuffer.slice(0, idx)
          this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1)
          handleLine(line)
          idx = this.stdoutBuffer.indexOf('\n')
        }
      })

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        for (const line of chunk.split(/\r?\n/u)) {
          const trimmed = line.trim()
          if (trimmed === '') continue
          this.stderrLines.push(trimmed)
          if (this.stderrLines.length > MAX_STDERR_LINES) {
            this.stderrLines.shift()
          }
        }
      })

      child.on('error', (error: Error) => {
        clearTimeout(readyTimer)
        if (this.child === child) this.child = undefined
        const wrapped = new IntegrationError(`Failed to spawn ${this.config.workerName} worker: ${error.message}`, 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          cause: error,
        })
        if (!settled) {
          settled = true
          rejectWorker(wrapped)
        }
        this.rejectAllPending(wrapped)
      })

      child.on('exit', (code, signal) => {
        clearTimeout(readyTimer)
        if (this.child === child) this.child = undefined
        const detail = this.stderrLines.slice(-8).join(' | ')
        const exitError = new IntegrationError(
          `${this.config.workerName} worker exited (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail}` : ''}`,
          'INTEGRATION_FAILED',
          { problem: 'unreachable' },
        )
        if (!settled) {
          settled = true
          rejectWorker(exitError)
        }
        this.rejectAllPending(exitError)
        if (!this.disposed && this.observers.size > 0) {
          this.scheduleObserverReconnect()
        }
      })
    })
  }

  /**
   * Reject and clear all in-flight JSON-RPC requests with `error`.
   * @param error - failure reported to every waiting caller.
   * @returns nothing.
   */
  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.cleanupAbort()
      entry.reject(error)
    }
  }

  /**
   * Invoke every subscribed observer callback while isolating individual listener errors.
   * @returns nothing.
   */
  private notifyObservers(): void {
    for (const observer of this.observers) {
      try {
        observer.notify()
      } catch (_err) {
        // An observer callback failure must not disrupt other observers.
      }
    }
  }

  /**
   * Schedule a 5-second delayed worker restart when active observers remain subscribed.
   * @returns nothing.
   */
  private scheduleObserverReconnect(): void {
    if (this.reconnectTimer !== undefined || this.disposed) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.disposed || this.observers.size === 0) return
      void this.ensureWorker().then(() => this.onObserverReconnect()).catch(() => {
        if (!this.disposed && this.observers.size > 0) this.scheduleObserverReconnect()
      })
    }, 5_000)
    this.reconnectTimer.unref()
  }

  /**
   * Send one JSON-RPC 2.0 request to the supervised Python worker with abort and timeout enforcement.
   * @param method - JSON-RPC method name.
   * @param params - JSON-RPC parameter object.
   * @param signal - optional cancellation signal.
   * @returns decoded JSON-RPC `result` payload.
   */
  protected async rpc<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const child = await this.ensureWorker()
    signal?.throwIfAborted()

    const reqId = this.nextId++
    return new Promise<T>((resolveReq, rejectReq) => {
      const cleanupAbort = (): void => {
        if (signal !== undefined) signal.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        const entry = this.pending.get(reqId)
        if (entry === undefined) return
        this.pending.delete(reqId)
        clearTimeout(entry.timer)
        cleanupAbort()
        rejectReq(new IntegrationError(`${this.config.displayName} operation aborted.`, 'INTEGRATION_FAILED', { problem: 'unreachable' }))
      }
      if (signal !== undefined) {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      const timer = setTimeout(() => {
        const entry = this.pending.get(reqId)
        if (entry === undefined) return
        this.pending.delete(reqId)
        cleanupAbort()
        rejectReq(new IntegrationError(
          `${this.config.displayName} operation '${method}' timed out after ${this.requestTimeoutMs}ms.`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: this.config.formatRequestTimeoutLocal(method),
          },
        ))
      }, this.requestTimeoutMs)

      this.pending.set(reqId, {
        resolve: (value) => { resolveReq(value as T) },
        reject: rejectReq,
        timer,
        cleanupAbort,
      })

      const payload = JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }) + '\n'
      child.stdin.write(payload, 'utf8', (writeErr) => {
        if (!writeErr) return
        const entry = this.pending.get(reqId)
        if (entry === undefined) return
        this.pending.delete(reqId)
        clearTimeout(entry.timer)
        cleanupAbort()
        rejectReq(new IntegrationError(`Failed to send request to ${this.config.workerName} worker: ${writeErr.message}`, 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          cause: writeErr,
        }))
      })
    })
  }

  /**
   * Call a JSON-RPC directory endpoint (`groups.list` or `contacts.list`) accepting optional account, search, and limit filters.
   * @param method - JSON-RPC method name.
   * @param options - optional account, search query, and item cap.
   * @param signal - optional cancellation signal.
   * @returns array of items returned in `{ items }`.
   */
  protected async rpcDirectoryItems<TRow>(
    method: string,
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly TRow[]> {
    const res = await this.rpc<{ readonly items: readonly TRow[] }>(method, {
      ...(options.account ? { account: options.account } : {}),
      ...(options.search ? { search: options.search } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /**
   * Call a JSON-RPC chat-scoped list endpoint (`groups.members` or `groups.read`) accepting `chat`, optional `account`, and `limit`.
   * @param method - JSON-RPC method name.
   * @param chat - target conversation or group identifier.
   * @param options - optional account and item cap.
   * @param signal - optional cancellation signal.
   * @returns array of items returned in `{ items }`.
   */
  protected async rpcChatItems<TRow>(
    method: string,
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly TRow[]> {
    const res = await this.rpc<{ readonly items: readonly TRow[] }>(method, {
      chat,
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /**
   * Update the deduplicated discovered-account list and notify `onStateChange` when it changes.
   * @param activeAccount - currently active account identifier, if any.
   * @param accountIds - all discovered local account identifiers.
   * @returns nothing.
   */
  protected updateDiscoveredAccounts(activeAccount: string | null, accountIds: readonly string[]): void {
    const next = [...new Set([
      ...(activeAccount ? [activeAccount] : []),
      ...accountIds,
    ])]
    const changed = next.length !== this.accounts.length || next.some((item, idx) => item !== this.accounts[idx])
    this.accounts = next
    if (changed) this.onStateChange?.()
  }

  /**
   * Query active account and database status from the worker.
   * @param account - optional local account identifier.
   * @param signal - optional cancellation signal.
   * @returns worker status snapshot.
   */
  async status(account?: string, signal?: AbortSignal): Promise<TStatus> {
    return this.rpc<TStatus>('status', {
      ...(account ? { account } : {}),
    }, signal)
  }

  /**
   * List recent conversations with unread counts and latest previews.
   * @param options - optional account and maximum row count.
   * @param signal - optional cancellation signal.
   * @returns recent conversation rows.
   */
  async listChats(
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly AutomationChatRow[]> {
    const res = await this.rpc<{ readonly items: readonly AutomationChatRow[] }>('chats.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /**
   * List group chats with optional search and row limit filters.
   * @param options - optional account, search substring, and maximum row count.
   * @param signal - optional cancellation signal.
   * @returns matching group rows.
   */
  async listGroups(
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly TGroupRow[]> {
    return this.rpcDirectoryItems<TGroupRow>('groups.list', options, signal)
  }

  /**
   * List contacts/friends with optional search and row limit filters.
   * @param options - optional account, search substring, and maximum row count.
   * @param signal - optional cancellation signal.
   * @returns matching contact rows.
   */
  async listContacts(
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly TContactRow[]> {
    return this.rpcDirectoryItems<TContactRow>('contacts.list', options, signal)
  }

  /**
   * Read normalized messages from one conversation.
   * @param chat - conversation identifier or name.
   * @param options - optional account, maximum row count, and pagination offset.
   * @param signal - optional cancellation signal.
   * @returns resolved conversation identifier and chronological message items.
   */
  async listMessages(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly items: readonly TMessageRow[] }> {
    return this.rpc<{ readonly chat: string; readonly items: readonly TMessageRow[] }>('messages.list', {
      chat,
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, signal)
  }

  /**
   * Poll buffered real-time events and directory digest since `sinceSeq`.
   * @param options - optional account and previous sequence watermark.
   * @param signal - optional cancellation signal.
   * @returns incremental events, updated sequence number, and directory digest.
   */
  async pollEvents(
    options: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<AutomationPollResult<TEventEntry>> {
    return this.rpc<AutomationPollResult<TEventEntry>>('events.poll', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.sinceSeq === undefined ? {} : { sinceSeq: options.sinceSeq }),
    }, signal)
  }

  /**
   * Subscribe to push notifications emitted by the background worker listener.
   * @param account - optional local account identifier to start watching.
   * @param onChanged - callback invoked when new events arrive.
   * @returns disposer removing the subscription.
   */
  observe(account: string | undefined, onChanged: () => void): () => void {
    const entry = { account, notify: onChanged }
    this.observers.add(entry)
    if (!this.disposed && this.isSupportedPlatform() && this.findExistingPackagesDir() !== undefined) {
      void this.onObserveAdded(account).catch(() => undefined)
    }
    return () => {
      this.observers.delete(entry)
    }
  }

  /**
   * Return cached local account identifiers detected during warmup or `discover()`.
   * @returns deduplicated account identifier list.
   */
  discoveredAccounts(): readonly string[] {
    return this.accounts
  }

  /**
   * Opportunistically pre-discover local accounts on Windows when required Python packages are installed.
   * @returns promise settling after best-effort discovery finishes or skips.
   */
  async warmup(): Promise<void> {
    if (this.disposed || !this.isSupportedPlatform()) return
    if (this.findExistingPackagesDir() === undefined) return
    try {
      await this.discover(undefined, AbortSignal.timeout(20_000))
    } catch (_err) {
      // Warmup is best-effort; explicit connect/status calls report actionable errors.
    }
  }

  /**
   * Stop the Python worker process, clear reconnect timers and observers, and reject pending calls.
   * @returns nothing.
   */
  dispose(): void {
    this.disposed = true
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.observers.clear()
    this.rejectAllPending(new IntegrationError(`${this.config.displayName} worker supervisor disposed.`, 'INTEGRATION_FAILED'))
    const child = this.child
    this.child = undefined
    if (child !== undefined && child.exitCode === null) {
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'shutdown', params: {} }) + '\n')
        child.stdin.end()
      } catch (_err) {
        // Pipe may already be closed.
      }
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try { child.kill() } catch (_err) { /* Process may have exited. */ }
        }
      }, 1_500)
      killTimer.unref()
    }
  }
}
