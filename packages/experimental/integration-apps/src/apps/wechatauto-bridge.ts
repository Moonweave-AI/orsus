/**
 * Supervised Windows `wechatauto-replica` JSON-RPC bridge for Orsus's WeChat integration.
 *
 * Manages a single long-lived Python 3 worker process executing {@link WECHATAUTO_WORKER_PY}
 * against the bundled (or cached) `wechatauto-replica` package, multiplexing JSON-RPC requests
 * with abort/timeout cancellation and forwarding live `Listener` / `RecallGuard` push notifications
 * to integration observers.
 * @module @moonweaveai/orsus-experimental-integration-apps/wechatauto-bridge
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { WECHATAUTO_WORKER_PY } from './wechatauto-worker-source.ts'

/** Pinned PyPI version of `wechatauto-replica` embedded in Orsus. */
export const WECHATAUTO_REPLICA_VERSION = '1.3.0.14'

/** Discovery metadata returned by the `wechatauto-replica` worker. */
export interface WechatautoDiscoverResult {
  readonly dbDir: string | null
  readonly accounts: readonly string[]
  readonly activeAccount: string | null
  readonly selfInfo: Readonly<Record<string, JsonValue>>
  readonly weixinRunning: boolean
  readonly weixinPids: readonly number[]
  readonly keysLoaded: number
  readonly dbTotal: number
}

/** Active account and database decryption status returned by `status`. */
export interface WechatautoStatus {
  readonly account: string
  readonly accountDir: string
  readonly wxid: string
  readonly nickname: string
  readonly keysLoaded: number
  readonly dbTotal: number
  readonly unkeyed: readonly string[]
  readonly weixinRunning: boolean
  readonly listening: boolean
  readonly latestMessageAt: string | null
}

/** One conversation entry returned by `chats.list`. */
export interface WechatautoChatRow {
  readonly id: string
  readonly name: string
  readonly kind: string
  readonly unread: number
  readonly preview: string
  readonly lastSender: string
  readonly at: string
}

/** One group entry returned by `groups.list`. */
export interface WechatautoGroupRow {
  readonly id: string
  readonly name: string
  readonly owner: string
  readonly memberCount: number
  readonly kind: 'group'
}

/** One friend entry returned by `contacts.list`. */
export interface WechatautoContactRow {
  readonly id: string
  readonly wxid?: string | undefined
  readonly name: string
  readonly nickname: string
  readonly remark: string
  readonly origNickname?: string | undefined
  readonly alias: string
  readonly kind: 'friend'
}

/** One group member entry returned by `groups.read`. */
export interface WechatautoGroupMember {
  readonly id: string
  readonly name: string
  readonly nickname: string
  readonly remark: string
  readonly origNickname?: string | undefined
  readonly owner: boolean
}

/** Structured attachment metadata extracted from a WeChat message. */
export interface WechatautoAttachment {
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

/** Normalized WeChat 4.x message row returned by `messages.list` and push events. */
export interface WechatautoMessageRow {
  readonly id: string
  readonly localId: number
  readonly shard: string
  readonly chat: string
  readonly chatName: string
  readonly group: boolean
  readonly senderId: string
  readonly senderName: string
  readonly fromSelf: boolean
  readonly text: string
  readonly rawType: string
  readonly messageType: string
  readonly occurredAt: string
  readonly sortSeq: number
  readonly originalText?: string | undefined
  readonly attachments?: readonly WechatautoAttachment[] | undefined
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

/** Input parameters for downloading/decrypting a media attachment via `MediaDownloader`. */
export interface WechatautoMediaDownloadInput {
  readonly account?: string | undefined
  readonly chat: string
  readonly localId: number
  readonly kind?: 'auto' | 'image' | 'voice' | 'audio' | 'video' | 'file' | 'forward' | undefined
  readonly shard?: string | undefined
  readonly saveDir?: string | undefined
  readonly original?: boolean | undefined
}

/** Result of downloading/decrypting media via `MediaDownloader`. */
export interface WechatautoMediaDownloadResult {
  readonly path?: string | null | undefined
  readonly exists?: boolean | undefined
  readonly bytes?: number | undefined
  readonly manifest?: JsonValue | undefined
}

/** One WeChat Moments feed item returned by `moments.list`. */
export interface WechatautoMomentItem {
  readonly id: string
  readonly publisher: string
  readonly username: string
  readonly text: string
  readonly at: string
  readonly images: readonly string[]
  readonly likes: readonly string[]
  readonly comments: readonly { readonly author: string; readonly text: string }[]
  readonly savedMedia?: readonly string[] | undefined
}

/** Input for sending a text message via `WeChat.SendMsg` or `quick_reply`. */
export interface WechatautoSendTextInput {
  readonly account?: string | undefined
  readonly chat: string
  readonly text: string
  readonly at?: string | readonly string[] | undefined
  readonly replyTo?: string | undefined
}

/** Input for sending one or more local files/images/videos via `WeChat.SendFiles`. */
export interface WechatautoSendMediaInput {
  readonly account?: string | undefined
  readonly chat: string
  readonly paths: readonly string[]
}

/** Input for forwarding a chat message or favorite item via `WeChat.ForwardMessage` / `ForwardFavorite`. */
export interface WechatautoForwardInput {
  readonly account?: string | undefined
  readonly to: readonly string[]
  readonly chat?: string | undefined
  readonly match?: string | undefined
  readonly favorite?: boolean | undefined
}

/** Input for liking, unliking, or commenting on a Moments post via `WeChat.Moment`. */
export interface WechatautoMomentInteractInput {
  readonly account?: string | undefined
  readonly action: 'like' | 'unlike' | 'comment'
  readonly publisher?: string | undefined
  readonly keyword?: string | undefined
  readonly text?: string | undefined
  readonly replyTo?: string | undefined
}

/** Buffered event emitted by `Listener` / `RecallGuard`. */
export interface WechatautoEventEntry {
  readonly seq: number
  readonly kind: 'message' | 'recalled'
  readonly data: WechatautoMessageRow
}

/** Incremental poll snapshot returned by `events.poll`. */
export interface WechatautoPollResult {
  readonly seq: number
  readonly events: readonly WechatautoEventEntry[]
  readonly directory: {
    readonly digest: string
    readonly groupCount: number
    readonly friendCount: number
  }
}

/** Client contract used by Orsus's WeChat app definition to talk to `wechatauto-replica`. */
export interface WechatautoClient {
  /** Discover local WeChat directories, running processes, and decryption key status. */
  discover(account?: string, signal?: AbortSignal): Promise<WechatautoDiscoverResult>
  /** Verify live DB decryption and return active account metadata. */
  status(account?: string, signal?: AbortSignal): Promise<WechatautoStatus>
  /** List recent conversations with summaries and unread counts. */
  listChats(
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly WechatautoChatRow[]>
  /** List WeChat group chats with resolved names and member counts. */
  listGroups(
    options?: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly WechatautoGroupRow[]>
  /** List WeChat friends with remarks and nicknames. */
  listContacts(
    options?: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly WechatautoContactRow[]>
  /** Read members of one WeChat group chat. */
  readGroup(
    chat: string,
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly WechatautoGroupMember[]>
  /** Read normalized messages of all types from one friend or group chat. */
  listMessages(
    chat: string,
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly items: readonly WechatautoMessageRow[] }>
  /** Download and decrypt an image, voice note, video, file, or merged forward archive. */
  downloadMedia(input: WechatautoMediaDownloadInput, signal?: AbortSignal): Promise<WechatautoMediaDownloadResult>
  /** List recalled messages captured by `RecallGuard`. */
  listRecalled(
    options?: { readonly account?: string | undefined; readonly chat?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ): Promise<readonly JsonValue[]>
  /** Read WeChat Moments feed posts from `MomentDB`. */
  listMoments(
    options?: { readonly account?: string | undefined; readonly limit?: number | undefined; readonly downloadMedia?: boolean | undefined },
    signal?: AbortSignal,
  ): Promise<readonly WechatautoMomentItem[]>
  /** List contact labels or query members of a specific label. */
  listLabels(
    options?: { readonly account?: string | undefined; readonly label?: string | undefined },
    signal?: AbortSignal,
  ): Promise<JsonValue>
  /** Send a text message (optionally with `@mention` or quote reply). */
  sendMessage(
    input: WechatautoSendTextInput,
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }>
  /** Send local image, video, or file attachments. */
  sendMedia(
    input: WechatautoSendMediaInput,
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly files: readonly string[]; readonly receipt: string }>
  /** Forward a chat message or favorite item to one or more recipients. */
  forwardMessage(input: WechatautoForwardInput, signal?: AbortSignal): Promise<{ readonly to: readonly string[]; readonly receipt: string }>
  /** Send a pat (拍一拍) in a direct or group chat. */
  pat(
    input: { readonly account?: string | undefined; readonly chat: string },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }>
  /** Recall the most recently sent message in a chat. */
  recallLast(
    input: { readonly account?: string | undefined; readonly chat: string },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }>
  /** Like, unlike, or comment on a Moments post. */
  interactMoment(input: WechatautoMomentInteractInput, signal?: AbortSignal): Promise<{ readonly action: string; readonly receipt: string }>
  /** Update a contact's remark name. */
  renameContact(
    input: {
      readonly account?: string | undefined
      readonly who: string
      readonly remark: string
      readonly allowEmpty?: boolean | undefined
    },
    signal?: AbortSignal,
  ): Promise<{ readonly who: string; readonly remark: string; readonly receipt: string }>
  /** Poll buffered real-time events and directory digest since `sinceSeq`. */
  pollEvents(
    options?: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined },
    signal?: AbortSignal,
  ): Promise<WechatautoPollResult>
  /** Subscribe to live message/recall notifications emitted by the background listener. */
  observe(account: string | undefined, onChanged: () => void): () => void
  /** Return cached local WeChat account directories detected during warmup or discovery. */
  discoveredAccounts(): readonly string[]
  /** Opportunistically pre-discover local WeChat accounts without blocking startup on package installs. */
  warmup(): Promise<void>
  /** Stop the Python worker process and release timers and observers. */
  dispose(): void
}

/** Configuration options for {@link WechatautoSupervisor}. */
export interface WechatautoSupervisorOptions {
  /** Override Python 3 executable path (defaults to Orsus's bundled Python 3.12). */
  readonly pythonPath?: string | undefined
  /** Override `wechatauto-replica` site-packages directory. */
  readonly packagesDir?: string | undefined
  /** Persistent state directory for worker script, watermarks, recall mirror, and decrypted media. */
  readonly stateDir?: string | undefined
  /** Callback invoked when background warmup discovers local WeChat accounts. */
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

function hasWechatautoPackage(dir: string): boolean {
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

function mapWorkerError(message: string): IntegrationError {
  const lower = message.toLowerCase()
  if (
    lower.includes('database keys could not be extracted')
    || lower.includes('weixin')
    || lower.includes('no wechat')
    || lower.includes('db_dir')
    || lower.includes('not logged in')
    || lower.includes('open and logged in')
  ) {
    return new IntegrationError(message, 'INTEGRATION_FAILED', {
      problem: 'unreachable',
      local: {
        en: 'Could not connect to local WeChat via wechatauto. Make sure WeChat for Windows (4.1.12+) is open and signed in.',
        zh: '无法通过 wechatauto 连接本机微信。请确认 Windows 微信客户端（4.1.12+）已打开并处于登录状态。',
      },
    })
  }
  if (
    lower.includes('ambiguous wechat contact')
    || lower.includes('multiple contacts match')
    || lower.includes('is required')
    || lower.includes('must be')
    || lower.includes('does not exist')
    || lower.includes('unsupported moments action')
  ) {
    return new IntegrationError(message, 'INTEGRATION_INVALID_INPUT', {
      local: {
        en: message,
        zh: `微信参数无效：${message}`,
      },
    })
  }
  return new IntegrationError(message, 'INTEGRATION_FAILED', {
    local: {
      en: `WeChat operation failed: ${message}`,
      zh: `微信操作失败：${message}`,
    },
  })
}

/**
 * Supervises a dedicated Python 3 `wechatauto-replica` worker process for Orsus's WeChat integration.
 */
export class WechatautoSupervisor implements WechatautoClient {
  private readonly env: NodeJS.ProcessEnv
  private readonly platform: NodeJS.Platform
  private readonly requestTimeoutMs: number
  private readonly stateDir: string
  private readonly onStateChange: (() => void) | undefined
  private readonly pending = new Map<number, PendingRpc>()
  private readonly observers = new Set<{ readonly account: string | undefined; readonly notify: () => void }>()
  private child: WorkerChild | undefined
  private starting: Promise<WorkerChild> | undefined
  private installingPackages: Promise<string> | undefined
  private nextId = 1
  private stdoutBuffer = ''
  private stderrLines: string[] = []
  private accounts: readonly string[] = []
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  /**
   * Create a `wechatauto-replica` supervisor.
   * @param options - optional overrides for Python, packages directory, state directory, and timeouts.
   */
  constructor(private readonly options: WechatautoSupervisorOptions = {}) {
    this.env = options.env ?? process.env
    this.platform = options.platform ?? process.platform
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.onStateChange = options.onStateChange
    const home = this.env['ORSUS_HOME']?.trim() || this.env['DSH_HOME']?.trim() || join(homedir(), '.orsus')
    this.stateDir = resolve(options.stateDir ?? join(home, 'wechatauto'))
  }

  private assertWindows(): void {
    if (this.platform !== 'win32') {
      throw new IntegrationError(
        'WeChat automatic integration via wechatauto-replica requires WeChat for Windows (4.1.12+).',
        'INTEGRATION_NOT_ALLOWED',
        {
          local: {
            en: 'WeChat automatic integration via wechatauto-replica currently requires Windows with WeChat 4.1.12+.',
            zh: '基于 wechatauto-replica 的本机微信全自动接入目前仅支持 Windows 端微信（4.1.12+）。',
          },
        },
      )
    }
  }

  private resolvePython(): string {
    return resolveBundledPythonPath({
      pythonPath: this.options.pythonPath,
      env: this.env,
      envVar: 'ORSUS_WECHATAUTO_PYTHON',
    })
  }

  private findExistingPackagesDir(): string | undefined {
    return findBundledPythonPackagesDir({
      packagesDir: this.options.packagesDir,
      stateDir: this.stateDir,
      env: this.env,
      envVar: 'ORSUS_WECHATAUTO_PACKAGES',
      validate: hasWechatautoPackage,
    })
  }

  private async ensurePackagesDir(python: string): Promise<string> {
    const found = this.findExistingPackagesDir()
    if (found !== undefined) return found
    if (this.installingPackages !== undefined) return this.installingPackages
    const targetDir = join(this.stateDir, 'packages')
    this.installingPackages = new Promise<string>((resolveInstall, rejectInstall) => {
      mkdirSync(targetDir, { recursive: true })
      const proc = spawn(
        python,
        [
          '-B',
          '-m',
          'pip',
          'install',
          '--disable-pip-version-check',
          '--no-warn-script-location',
          '--prefer-binary',
          '--upgrade',
          '--target',
          targetDir,
          `wechatauto-replica==${WECHATAUTO_REPLICA_VERSION}`,
          'pypinyin>=0.48.0',
        ],
        {
          cwd: this.stateDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          env: {
            ...this.env,
            PIP_DISABLE_PIP_VERSION_CHECK: '1',
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
          },
        },
      )
      let stderr = ''
      proc.stderr.setEncoding('utf8')
      proc.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
      proc.on('error', (error: Error) => {
        this.installingPackages = undefined
        rejectInstall(new IntegrationError(
          `Failed to start Python to install wechatauto-replica: ${error.message}`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            cause: error,
            local: {
              en: 'Could not launch Python to install wechatauto-replica. Reinstall Orsus Desktop or check Python 3.12 availability.',
              zh: '无法启动 Python 安装 wechatauto-replica。请检查 Orsus 桌面版内置运行环境。',
            },
          },
        ))
      })
      proc.on('close', (code) => {
        this.installingPackages = undefined
        if (code === 0 && hasWechatautoPackage(targetDir)) {
          resolveInstall(targetDir)
          return
        }
        rejectInstall(new IntegrationError(
          `wechatauto-replica installation failed (exit ${String(code)}): ${stderr.trim()}`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: {
              en: 'Automatic installation of wechatauto-replica failed. Check network access and retry.',
              zh: '自动安装 wechatauto-replica 依赖失败。请检查网络连接后重试。',
            },
          },
        ))
      })
    })
    return this.installingPackages
  }

  private materializeWorkerScript(): string {
    mkdirSync(this.stateDir, { recursive: true })
    const hash = createHash('sha256').update(WECHATAUTO_WORKER_PY).digest('hex').slice(0, 12)
    const scriptPath = join(this.stateDir, `wechatauto_worker_${hash}.py`)
    if (!existsSync(scriptPath)) {
      writeFileSync(scriptPath, WECHATAUTO_WORKER_PY, 'utf8')
    }
    return scriptPath
  }

  private async ensureWorker(): Promise<WorkerChild> {
    this.assertWindows()
    if (this.disposed) {
      throw new IntegrationError('WeChat worker supervisor has been disposed.', 'INTEGRATION_FAILED')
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
    const packagesDir = await this.ensurePackagesDir(python)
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
            ORSUS_WECHATAUTO_PACKAGES: packagesDir,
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
          `wechatauto worker did not become ready within ${WORKER_READY_TIMEOUT_MS}ms. ${this.stderrLines.join(' | ')}`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: {
              en: 'WeChat background worker timed out while starting.',
              zh: '微信后台工作进程启动超时，请稍后重试。',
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
        if (method === 'event.message' || method === 'event.recalled') {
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
          const msg = typeof parsed['error']['message'] === 'string' ? parsed['error']['message'] : 'wechatauto worker error'
          entry.reject(mapWorkerError(msg))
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
        const wrapped = new IntegrationError(`Failed to spawn wechatauto worker: ${error.message}`, 'INTEGRATION_FAILED', {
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
          `wechatauto worker exited (code=${String(code)}, signal=${String(signal)})${detail ? `: ${detail}` : ''}`,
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
      void this.ensureWorker().then(() => this.discover()).catch(() => {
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
        rejectReq(new IntegrationError('WeChat operation aborted.', 'INTEGRATION_FAILED', { problem: 'unreachable' }))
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
          `WeChat operation '${method}' timed out after ${this.requestTimeoutMs}ms.`,
          'INTEGRATION_FAILED',
          {
            problem: 'unreachable',
            local: {
              en: `WeChat operation '${method}' timed out. Verify WeChat is responsive and retry.`,
              zh: `微信操作（${method}）超时，请确认微信客户端正常运行后重试。`,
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
        rejectReq(new IntegrationError(`Failed to send request to wechatauto worker: ${writeErr.message}`, 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          cause: writeErr,
        }))
      })
    })
  }

  /** @inheritdoc */
  async discover(account?: string, signal?: AbortSignal): Promise<WechatautoDiscoverResult> {
    const result = await this.rpc<WechatautoDiscoverResult>('discover', {
      ...(account ? { account } : {}),
    }, signal)
    const next = [...new Set([
      ...(result.activeAccount ? [result.activeAccount] : []),
      ...result.accounts,
    ])]
    const changed = next.length !== this.accounts.length || next.some((item, idx) => item !== this.accounts[idx])
    this.accounts = next
    if (changed) this.onStateChange?.()
    return result
  }

  /** @inheritdoc */
  async status(account?: string, signal?: AbortSignal): Promise<WechatautoStatus> {
    return this.rpc<WechatautoStatus>('status', {
      ...(account ? { account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async listChats(
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly WechatautoChatRow[]> {
    const res = await this.rpc<{ readonly items: readonly WechatautoChatRow[] }>('chats.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listGroups(
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly WechatautoGroupRow[]> {
    const res = await this.rpc<{ readonly items: readonly WechatautoGroupRow[] }>('groups.list', {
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
  ): Promise<readonly WechatautoContactRow[]> {
    const res = await this.rpc<{ readonly items: readonly WechatautoContactRow[] }>('contacts.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.search ? { search: options.search } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async readGroup(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly WechatautoGroupMember[]> {
    const res = await this.rpc<{ readonly items: readonly WechatautoGroupMember[] }>('groups.read', {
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
  ): Promise<{ readonly chat: string; readonly items: readonly WechatautoMessageRow[] }> {
    return this.rpc<{ readonly chat: string; readonly items: readonly WechatautoMessageRow[] }>('messages.list', {
      chat,
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.offset === undefined ? {} : { offset: options.offset }),
    }, signal)
  }

  /** @inheritdoc */
  async downloadMedia(input: WechatautoMediaDownloadInput, signal?: AbortSignal): Promise<WechatautoMediaDownloadResult> {
    return this.rpc<WechatautoMediaDownloadResult>('media.download', {
      chat: input.chat,
      localId: input.localId,
      ...(input.account ? { account: input.account } : {}),
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.shard ? { shard: input.shard } : {}),
      ...(input.saveDir ? { saveDir: input.saveDir } : {}),
      ...(input.original ? { original: true } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async listRecalled(
    options: { readonly account?: string | undefined; readonly chat?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly JsonValue[]> {
    const res = await this.rpc<{ readonly items: readonly JsonValue[] }>('recalled.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.chat ? { chat: options.chat } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listMoments(
    options: {
      readonly account?: string | undefined
      readonly limit?: number | undefined
      readonly downloadMedia?: boolean | undefined
    } = {},
    signal?: AbortSignal,
  ): Promise<readonly WechatautoMomentItem[]> {
    const res = await this.rpc<{ readonly items: readonly WechatautoMomentItem[] }>('moments.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.downloadMedia ? { downloadMedia: true } : {}),
    }, signal)
    return res.items
  }

  /** @inheritdoc */
  async listLabels(
    options: { readonly account?: string | undefined; readonly label?: string | undefined } = {},
    signal?: AbortSignal,
  ): Promise<JsonValue> {
    return this.rpc<JsonValue>('labels.list', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.label ? { label: options.label } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async sendMessage(
    input: WechatautoSendTextInput,
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }> {
    return this.rpc<{ readonly chat: string; readonly target: string; readonly receipt: string }>('messages.send', {
      chat: input.chat,
      text: input.text,
      ...(input.account ? { account: input.account } : {}),
      ...(input.at === undefined ? {} : { at: input.at }),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async sendMedia(
    input: WechatautoSendMediaInput,
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly files: readonly string[]; readonly receipt: string }> {
    return this.rpc<{ readonly chat: string; readonly target: string; readonly files: readonly string[]; readonly receipt: string }>('messages.media', {
      chat: input.chat,
      paths: input.paths,
      ...(input.account ? { account: input.account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async forwardMessage(
    input: WechatautoForwardInput,
    signal?: AbortSignal,
  ): Promise<{ readonly to: readonly string[]; readonly receipt: string }> {
    return this.rpc<{ readonly to: readonly string[]; readonly receipt: string }>('messages.forward', {
      to: input.to,
      ...(input.account ? { account: input.account } : {}),
      ...(input.chat ? { chat: input.chat } : {}),
      ...(input.match ? { match: input.match } : {}),
      ...(input.favorite ? { favorite: true } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async pat(
    input: { readonly account?: string | undefined; readonly chat: string },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }> {
    return this.rpc<{ readonly chat: string; readonly target: string; readonly receipt: string }>('messages.pat', {
      chat: input.chat,
      ...(input.account ? { account: input.account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async recallLast(
    input: { readonly account?: string | undefined; readonly chat: string },
    signal?: AbortSignal,
  ): Promise<{ readonly chat: string; readonly target: string; readonly receipt: string }> {
    return this.rpc<{ readonly chat: string; readonly target: string; readonly receipt: string }>('messages.recall', {
      chat: input.chat,
      ...(input.account ? { account: input.account } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async interactMoment(
    input: WechatautoMomentInteractInput,
    signal?: AbortSignal,
  ): Promise<{ readonly action: string; readonly receipt: string }> {
    return this.rpc<{ readonly action: string; readonly receipt: string }>('moments.interact', {
      action: input.action,
      ...(input.account ? { account: input.account } : {}),
      ...(input.publisher ? { publisher: input.publisher } : {}),
      ...(input.keyword ? { keyword: input.keyword } : {}),
      ...(input.text ? { text: input.text } : {}),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async renameContact(
    input: {
      readonly account?: string | undefined
      readonly who: string
      readonly remark: string
      readonly allowEmpty?: boolean | undefined
    },
    signal?: AbortSignal,
  ): Promise<{ readonly who: string; readonly remark: string; readonly receipt: string }> {
    return this.rpc<{ readonly who: string; readonly remark: string; readonly receipt: string }>('contacts.remark', {
      who: input.who,
      remark: input.remark,
      ...(input.account ? { account: input.account } : {}),
      ...(input.allowEmpty ? { allowEmpty: true } : {}),
    }, signal)
  }

  /** @inheritdoc */
  async pollEvents(
    options: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<WechatautoPollResult> {
    return this.rpc<WechatautoPollResult>('events.poll', {
      ...(options.account ? { account: options.account } : {}),
      ...(options.sinceSeq === undefined ? {} : { sinceSeq: options.sinceSeq }),
    }, signal)
  }

  /** @inheritdoc */
  observe(account: string | undefined, onChanged: () => void): () => void {
    const entry = { account, notify: onChanged }
    this.observers.add(entry)
    // Ensure the worker and its WAL Listener are running so push events arrive immediately.
    if (!this.disposed && this.platform === 'win32' && this.findExistingPackagesDir() !== undefined) {
      void this.status(account).catch(() => undefined)
    }
    return () => {
      this.observers.delete(entry)
    }
  }

  /** @inheritdoc */
  discoveredAccounts(): readonly string[] {
    return this.accounts
  }

  /** @inheritdoc */
  async warmup(): Promise<void> {
    if (this.disposed || this.platform !== 'win32') return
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
    this.rejectAllPending(new IntegrationError('WeChat worker supervisor disposed.', 'INTEGRATION_FAILED'))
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
