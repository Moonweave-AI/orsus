/**
 * Supervised Windows NTQQ (`qqauto`) JSON-RPC bridge for Orsus's local QQ integration.
 *
 * Manages a single long-lived Python 3 worker process executing {@link QQAUTO_WORKER_PY} to extract
 * SQLCipher 4 keys read-only from `QQ.exe`, cache them under Windows DPAPI, read conversations,
 * groups, friends, group members, and multi-type messages, and watch `-wal` updates in real time.
 * @module @moonweaveai/orsus-experimental-integration-apps/qqauto-bridge
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { QQAUTO_WORKER_PY } from './qqauto-worker-source.ts'
import { findBundledPythonPackagesDir, resolveBundledPythonPath } from './wechatauto-bridge.ts'

/** One discovered Windows NTQQ account reported by `discover`. */
export interface QqautoAccountInfo {
  readonly uin: string
  readonly uid: string
  readonly nickname: string
  readonly display: string
  readonly dbDir: string
  readonly qqRunning: boolean
  readonly keysLoaded: number
  readonly liveSync: string
}

/** Discovery metadata returned by the Windows NTQQ worker. */
export interface QqautoDiscoverResult {
  readonly accounts: readonly QqautoAccountInfo[]
  readonly activeAccount: string | null
  readonly qqRunning: boolean
  readonly qqPids: readonly number[]
  readonly keysLoaded: number
  readonly dbTotal: number
}

/** Active account and database decryption status returned by `status`. */
export interface QqautoStatus {
  readonly account: string
  readonly uin: string
  readonly uid: string
  readonly nickname: string
  readonly display: string
  readonly qqRunning: boolean
  readonly keysLoaded: number
  readonly dbTotal: number
  readonly listening: boolean
  readonly liveSync: string
  readonly latestMessageAt: string | null
}

/** One conversation entry returned by `chats.list`. */
export interface QqautoChatRow {
  readonly id: string
  readonly name: string
  readonly kind: string
  readonly unread: number
  readonly preview: string
  readonly lastSender: string
  readonly at: string
}

/** One QQ group entry returned by `groups.list`. */
export interface QqautoGroupRow {
  readonly id: string
  readonly groupId: string
  readonly name: string
  readonly groupName?: string | undefined
  readonly remark?: string | undefined
  readonly memberCount: number
}

/** One QQ friend entry returned by `contacts.list` (remark-first). */
export interface QqautoContactRow {
  readonly id: string
  readonly userId: string
  readonly uid?: string | undefined
  readonly name: string
  readonly remark: string
  readonly nickname: string
  readonly origNickname: string
}

/** One QQ group member entry returned by `groups.members` (role + remark-first). */
export interface QqautoGroupMember {
  readonly id: string
  readonly userId: string
  readonly name: string
  readonly remark: string
  readonly card: string
  readonly nickname: string
  readonly origNickname: string
  readonly role: string
}

/** Structured media/file reference extracted from an NTQQ message element. */
export interface QqautoAttachment {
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

/** Input parameters for locating or downloading a QQ message attachment. */
export interface QqautoMediaDownloadInput {
  readonly account?: string | undefined
  readonly chat: string
  readonly messageId: string
  readonly saveDir?: string | undefined
}

/** Result of resolving or downloading a QQ message attachment. */
export interface QqautoMediaDownloadResult {
  readonly path?: string | null | undefined
  readonly exists?: boolean | undefined
  readonly bytes?: number | undefined
  readonly kind?: string | undefined
  readonly name?: string | null | undefined
  readonly url?: string | null | undefined
}

/** Normalized NTQQ message row returned by `messages.list` and push events. */
export interface QqautoMessageRow {
  readonly id: string
  readonly seq: number
  readonly chat: string
  readonly chatName: string
  readonly group: boolean
  readonly senderId: string
  readonly author: string
  readonly own: boolean
  readonly text: string
  readonly messageType: string
  readonly attachments: readonly QqautoAttachment[]
  readonly quotedMessageId?: string | undefined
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
  readonly at: string
}

/** Buffered event emitted by the NTQQ `-wal` watcher. */
export interface QqautoEventEntry {
  readonly seq: number
  readonly kind: 'message'
  readonly data: QqautoMessageRow
}

/** Incremental poll snapshot returned by `events.poll`. */
export interface QqautoPollResult {
  readonly seq: number
  readonly events: readonly QqautoEventEntry[]
  readonly directory: {
    readonly digest: string
    readonly groupCount: number
    readonly friendCount: number
  }
}

/** Client contract used by Orsus's QQ app definition to talk to the Windows NTQQ (`qqauto`) worker. */
export interface QqautoClient {
  /** Whether this host platform supports Windows NTQQ (`qqauto`) live decryption. */
  isSupportedPlatform(): boolean
  /** Discover local NTQQ databases, running `QQ.exe` processes, and decryption key status. */
  discover(account?: string, signal?: AbortSignal): Promise<QqautoDiscoverResult>
  /** Verify live NTQQ database decryption and return active account metadata. */
  status(account?: string, signal?: AbortSignal): Promise<QqautoStatus>
  /** List recent QQ conversations with remark-first names and decoded summaries. */
  listChats(
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly QqautoChatRow[]>
  /** List QQ groups with group remarks, names, and member counts. */
  listGroups(
    options?: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly QqautoGroupRow[]>
  /** List QQ friends sorted remark-first with optional search filtering. */
  listContacts(
    options?: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly QqautoContactRow[]>
  /** List members of one QQ group sorted by role and friend remarks first. */
  listGroupMembers(
    chat: string,
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly QqautoGroupMember[]>
  /** Read chronological normalized messages of all types from a QQ group, friend, or dataline chat. */
  listMessages(
    chat: string,
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly items: readonly QqautoMessageRow[] }>
  /** Resolve a cached local path or download a remote QQ message attachment to disk. */
  downloadMedia?(
    input: QqautoMediaDownloadInput,
    signal?: AbortSignal,
  ): Promise<QqautoMediaDownloadResult>
  /** Ensure the background NTQQ `-wal` watcher is running for an account. */
  startListening(
    account?: string,
    signal?: AbortSignal,
  ): Promise<{ readonly listening: boolean; readonly seq: number }>
  /** Poll buffered real-time NTQQ message events and directory digest since `sinceSeq`. */
  pollEvents(
    options?: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined },
    signal?: AbortSignal,
  ): Promise<QqautoPollResult>
  /** Subscribe to live message push notifications emitted by the background watcher. */
  observe(account: string | undefined, onChanged: () => void): () => void
  /** Return the most recent discovery snapshot captured during warmup or `discover()`. */
  discovered(): QqautoDiscoverResult | undefined
  /** Return cached local QQ UINs detected during warmup or discovery. */
  discoveredAccounts(): readonly string[]
  /** Opportunistically pre-discover local NTQQ accounts without failing startup. */
  warmup(): Promise<void>
  /** Stop the Python worker process and release timers and observers. */
  dispose(): void
}

/** Configuration options for {@link QqautoSupervisor}. */
export interface QqautoSupervisorOptions {
  /** Override Python 3 executable path (defaults to Orsus's bundled Python 3.12). */
  readonly pythonPath?: string | undefined
  /** Override site-packages directory containing `cryptography` and `pywin32`. */
  readonly packagesDir?: string | undefined
  /** Persistent state directory for worker script, DPAPI key cache, and decrypted SQLite cache. */
  readonly stateDir?: string | undefined
  /** Callback invoked when background warmup discovers or updates local QQ accounts. */
  readonly onStateChange?: (() => void) | undefined
  /** Default JSON-RPC request timeout in milliseconds. */
  readonly requestTimeoutMs?: number | undefined
  /** Override environment variables for path resolution (tests). */
  readonly env?: NodeJS.ProcessEnv | undefined
  /** Override platform check (tests). */
  readonly platform?: NodeJS.Platform | undefined
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly cleanupAbort: () => void
}

type WorkerChild = ChildProcessByStdio<Writable, Readable, Readable>

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000
const WORKER_READY_TIMEOUT_MS = 25_000
const MAX_STDERR_LINES = 40

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasQqautoPackages(dir: string): boolean {
  return existsSync(join(dir, 'cryptography')) && existsSync(join(dir, 'win32'))
}

function mapQqWorkerError(message: string): IntegrationError {
  const lower = message.toLowerCase()
  if (
    lower.includes('database keys could not be extracted')
    || lower.includes('database keys could not be verified')
    || lower.includes('no local ntqq account')
    || lower.includes('tencent files')
    || lower.includes('open and logged in')
  ) {
    return new IntegrationError(message, 'INTEGRATION_FAILED', {
      problem: 'unreachable',
      local: {
        en: 'Could not read local QQ databases. Make sure QQ for Windows (NTQQ) is open and signed in.',
        zh: '无法读取本机 QQ 数据库。请确认 Windows 版 QQ（NTQQ）已打开并处于登录状态。',
      },
    })
  }
  if (
    lower.includes('unknown qq group')
    || lower.includes('unknown qq conversation')
    || lower.includes('is required')
    || lower.includes('must be')
  ) {
    return new IntegrationError(message, 'INTEGRATION_INVALID_INPUT', {
      local: {
        en: message,
        zh: `QQ 参数无效：${message}`,
      },
    })
  }
  return new IntegrationError(message, 'INTEGRATION_FAILED', {
    local: {
      en: `QQ operation failed: ${message}`,
      zh: `QQ 操作失败：${message}`,
    },
  })
}

/**
 * Supervises a dedicated Python 3 Windows NTQQ (`qqauto`) worker process for Orsus's local QQ integration.
 */
export class QqautoSupervisor implements QqautoClient {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly requestTimeoutMs: number
  private readonly stateDir: string
  private readonly onStateChange: (() => void) | undefined
  private readonly pending = new Map<number, PendingRpc>()
  private readonly observers = new Set<{ readonly account: string | undefined; readonly notify: () => void }>()
  private child: WorkerChild | undefined
  private starting: Promise<WorkerChild> | undefined
  private nextId = 1
  private stdoutBuffer = ''
  private stderrLines: string[] = []
  private lastDiscover: QqautoDiscoverResult | undefined
  private accounts: readonly string[] = []
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  /**
   * Create a Windows NTQQ (`qqauto`) supervisor.
   * @param options - optional overrides for Python, packages directory, state directory, and timeouts.
   */
  constructor(private readonly options: QqautoSupervisorOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.onStateChange = options.onStateChange
    const home = this.env['ORSUS_HOME']?.trim() || this.env['DSH_HOME']?.trim() || join(homedir(), '.orsus')
    this.stateDir = resolve(options.stateDir ?? join(home, 'integrations', 'qqauto'))
  }

  /** @inheritdoc */
  isSupportedPlatform(): boolean {
    return this.platform === 'win32'
  }

  private assertWindows(): void {
    if (!this.isSupportedPlatform()) {
      throw new IntegrationError(
        'Automatic local QQ decryption via qqauto requires QQ for Windows (NTQQ).',
        'INTEGRATION_NOT_ALLOWED',
        {
          local: {
            en: 'Automatic local QQ integration currently requires Windows with NTQQ.',
            zh: '本机 QQ 全自动接入目前仅支持 Windows 端 NTQQ。',
          },
        },
      )
    }
  }

  private resolvePython(): string {
    return resolveBundledPythonPath({
      pythonPath: this.options.pythonPath,
      env: this.env,
      envVar: 'ORSUS_QQAUTO_PYTHON',
    })
  }

  private findExistingPackagesDir(): string | undefined {
    return findBundledPythonPackagesDir({
      packagesDir: this.options.packagesDir,
      stateDir: this.stateDir,
      env: this.env,
      envVar: 'ORSUS_QQAUTO_PACKAGES',
      validate: hasQqautoPackages,
    })
  }

  private materializeWorkerScript(): string {
    mkdirSync(this.stateDir, { recursive: true })
    const hash = createHash('sha256').update(QQAUTO_WORKER_PY).digest('hex').slice(0, 12)
    const scriptPath = join(this.stateDir, `qqauto_worker_${hash}.py`)
    if (!existsSync(scriptPath)) {
      writeFileSync(scriptPath, QQAUTO_WORKER_PY, 'utf8')
    }
    return scriptPath
  }

  private async ensureWorker(): Promise<WorkerChild> {
    this.assertWindows()
    if (this.disposed) {
      throw new IntegrationError('QQ worker supervisor has been disposed.', 'INTEGRATION_FAILED')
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

  private async spawnWorker(): Promise<WorkerChild> {
    const python = this.resolvePython()
    const packagesDir = this.findExistingPackagesDir() ?? ''
    const scriptPath = this.materializeWorkerScript()
    this.stderrLines = []
    this.stdoutBuffer = ''

    return new Promise<WorkerChild>((resolveWorker, rejectWorker) => {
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
            ...(packagesDir ? { ORSUS_QQAUTO_PACKAGES: packagesDir } : {}),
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
          `qqauto worker did not become ready within ${WORKER_READY_TIMEOUT_MS}ms. ${this.stderrLines.join(' | ')}`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: {
              en: 'QQ background worker timed out while starting.',
              zh: 'QQ 后台工作进程启动超时，请稍后重试。',
            },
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
        if (method === 'event.message') {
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
          const msg = typeof parsed['error']['message'] === 'string' ? parsed['error']['message'] : 'qqauto worker error'
          entry.reject(mapQqWorkerError(msg))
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
        const wrapped = new IntegrationError(`Failed to spawn qqauto worker: ${error.message}`, 'INTEGRATION_FAILED', {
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
          `qqauto worker exited (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail}` : ''}`,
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

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.cleanupAbort()
      entry.reject(error)
    }
  }

  private notifyObservers(): void {
    for (const observer of this.observers) {
      try {
        observer.notify()
      } catch (_err) {
        // An observer callback failure must not disrupt other observers.
      }
    }
  }

  private scheduleObserverReconnect(): void {
    if (this.reconnectTimer !== undefined || this.disposed) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.disposed || this.observers.size === 0) return
      void this.ensureWorker().then(() => this.startListening()).catch(() => {
        if (!this.disposed && this.observers.size > 0) this.scheduleObserverReconnect()
      })
    }, 5_000)
    this.reconnectTimer.unref()
  }

  private async rpc<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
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
        rejectReq(new IntegrationError('QQ operation aborted.', 'INTEGRATION_FAILED', { problem: 'unreachable' }))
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
          `QQ operation '${method}' timed out after ${this.requestTimeoutMs}ms.`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: {
              en: `QQ operation '${method}' timed out. Verify QQ is responsive and retry.`,
              zh: `QQ 操作（${method}）超时，请确认 QQ 客户端正常运行后重试。`,
            },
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
        rejectReq(new IntegrationError(`Failed to send request to qqauto worker: ${writeErr.message}`, 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          cause: writeErr,
        }))
      })
    })
  }

  /** @inheritdoc */
  async discover(account?: string, signal?: AbortSignal): Promise<QqautoDiscoverResult> {
    const result = await this.rpc<QqautoDiscoverResult>('discover', {
      ...(account ? { account } : {}),
    }, signal)
    this.lastDiscover = result
    const next = [...new Set([
      ...(result.activeAccount ? [result.activeAccount] : []),
      ...result.accounts.map(a => a.uin),
    ])]
    const changed = next.length !== this.accounts.length || next.some((item, idx) => item !== this.accounts[idx])
    this.accounts = next
    if (changed) this.onStateChange?.()
    return result
  }

  /** @inheritdoc */
  async status(account?: string, signal?: AbortSignal): Promise<QqautoStatus> {
    return this.rpc<QqautoStatus>('status', {
      ...(account ? { account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async listChats(
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly QqautoChatRow[]> {
    const res = await this.rpc<{ readonly items: readonly QqautoChatRow[] }>('chats.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listGroups(
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly QqautoGroupRow[]> {
    const res = await this.rpc<{ readonly items: readonly QqautoGroupRow[] }>('groups.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.search ? { search: options.search } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listContacts(
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly QqautoContactRow[]> {
    const res = await this.rpc<{ readonly items: readonly QqautoContactRow[] }>('contacts.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.search ? { search: options.search } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listGroupMembers(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly QqautoGroupMember[]> {
    const res = await this.rpc<{ readonly items: readonly QqautoGroupMember[] }>('groups.members', {
      chat,
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listMessages(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly items: readonly QqautoMessageRow[] }> {
    return this.rpc<{ readonly chat: string; readonly items: readonly QqautoMessageRow[] }>('messages.list', {
      chat,
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, signal)
  }

  /** @inheritdoc */
  async downloadMedia(
    input: QqautoMediaDownloadInput,
    signal?: AbortSignal,
  ): Promise<QqautoMediaDownloadResult> {
    return this.rpc<QqautoMediaDownloadResult>('media.download', {
      chat: input.chat,
      messageId: input.messageId,
      ...(input.account ? { account: input.account } : {}),
      ...(input.saveDir ? { saveDir: input.saveDir } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async startListening(
    account?: string,
    signal?: AbortSignal,
  ): Promise<{ readonly listening: boolean; readonly seq: number }> {
    return this.rpc<{ readonly listening: boolean; readonly seq: number }>('listen.start', {
      ...(account ? { account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async pollEvents(
    options: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<QqautoPollResult> {
    return this.rpc<QqautoPollResult>('events.poll', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.sinceSeq === undefined ? {} : { sinceSeq: options.sinceSeq }),
    }, signal)
  }

  /** @inheritdoc */
  observe(account: string | undefined, onChanged: () => void): () => void {
    const entry = { account, notify: onChanged }
    this.observers.add(entry)
    if (!this.disposed && this.isSupportedPlatform() && this.findExistingPackagesDir() !== undefined) {
      void this.startListening(account).catch(() => undefined)
    }
    return () => {
      this.observers.delete(entry)
    }
  }

  /** @inheritdoc */
  discovered(): QqautoDiscoverResult | undefined {
    return this.lastDiscover
  }

  /** @inheritdoc */
  discoveredAccounts(): readonly string[] {
    return this.accounts
  }

  /** @inheritdoc */
  async warmup(): Promise<void> {
    if (this.disposed || !this.isSupportedPlatform()) return
    if (this.findExistingPackagesDir() === undefined) return
    try {
      await this.discover(undefined, AbortSignal.timeout(20_000))
    } catch (_err) {
      // Warmup is best-effort; explicit connect/status calls report actionable errors.
    }
  }

  /** @inheritdoc */
  dispose(): void {
    this.disposed = true
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    this.observers.clear()
    this.rejectAllPending(new IntegrationError('QQ worker supervisor disposed.', 'INTEGRATION_FAILED'))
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
