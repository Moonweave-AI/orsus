/**
 * Supervised Windows `wechatauto-replica` JSON-RPC bridge for Orsus's WeChat integration.
 *
 * Manages a single long-lived Python 3 worker process executing {@link WECHATAUTO_WORKER_PY}
 * against the bundled (or cached) `wechatauto-replica` package, multiplexing JSON-RPC requests
 * with abort/timeout cancellation and forwarding live `Listener` / `RecallGuard` push notifications
 * to integration observers.
 * @module @moonweaveai/orsus-experimental-integration-apps/wechatauto-bridge
 */

import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import {
  AutomationWorkerSupervisor,
  findBundledPythonPackagesDir,
  hasWechatautoPackage,
  resolveBundledPythonPath,
  type AutomationAttachment,
  type AutomationChatRow,
  type AutomationPollResult,
  type AutomationRichMessageFields,
  type AutomationSupervisorOptions,
  type AutomationWorkerConfig,
} from './automation-worker.ts'
import { WECHATAUTO_WORKER_PY } from './wechatauto-worker-source.ts'

export { findBundledPythonPackagesDir, resolveBundledPythonPath }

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
export type WechatautoChatRow = AutomationChatRow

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
export type WechatautoAttachment = AutomationAttachment

/** Normalized WeChat 4.x message row returned by `messages.list` and push events. */
export interface WechatautoMessageRow extends AutomationRichMessageFields {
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
export type WechatautoPollResult = AutomationPollResult<WechatautoEventEntry>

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
export type WechatautoSupervisorOptions = AutomationSupervisorOptions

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

const WECHATAUTO_WORKER_CONFIG: AutomationWorkerConfig = {
  workerName: 'wechatauto',
  displayName: 'WeChat',
  defaultStateSubpath: ['wechatauto'],
  pythonEnvVar: 'ORSUS_WECHATAUTO_PYTHON',
  packagesEnvVar: 'ORSUS_WECHATAUTO_PACKAGES',
  validatePackagesDir: hasWechatautoPackage,
  scriptPrefix: 'wechatauto_worker',
  workerSource: WECHATAUTO_WORKER_PY,
  pushEventMethods: ['event.message', 'event.recalled'],
  unsupportedPlatformError: {
    message: 'WeChat automatic integration via wechatauto-replica requires WeChat for Windows (4.1.12+).',
    local: {
      en: 'WeChat automatic integration via wechatauto-replica currently requires Windows with WeChat 4.1.12+.',
      zh: '基于 wechatauto-replica 的本机微信全自动接入目前仅支持 Windows 端微信（4.1.12+）。',
    },
  },
  readyTimeoutLocal: {
    en: 'WeChat background worker timed out while starting.',
    zh: '微信后台工作进程启动超时，请稍后重试。',
  },
  formatRequestTimeoutLocal: method => ({
    en: `WeChat operation '${method}' timed out. Verify WeChat is responsive and retry.`,
    zh: `微信操作（${method}）超时，请确认微信客户端正常运行后重试。`,
  }),
  mapWorkerError,
}

/**
 * Supervises a dedicated Python 3 `wechatauto-replica` worker process for Orsus's WeChat integration.
 */
export class WechatautoSupervisor
  extends AutomationWorkerSupervisor<
    WechatautoStatus,
    WechatautoGroupRow,
    WechatautoContactRow,
    WechatautoMessageRow,
    WechatautoEventEntry
  >
  implements WechatautoClient
{
  private installingPackages: Promise<string> | undefined

  /**
   * Create a `wechatauto-replica` supervisor.
   * @param options - optional overrides for Python, packages directory, state directory, and timeouts.
   */
  constructor(options: WechatautoSupervisorOptions = {}) {
    super(options, WECHATAUTO_WORKER_CONFIG)
  }

  /**
   * Locate or install `wechatauto-replica` into `stateDir/packages` on first launch.
   * @param python - resolved Python 3 executable path.
   * @returns directory containing installed Python packages.
   */
  protected override async resolvePackagesDir(python: string): Promise<string> {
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

  /** @inheritdoc */
  protected override onObserverReconnect(): Promise<unknown> {
    return this.discover()
  }

  /** @inheritdoc */
  protected override onObserveAdded(account: string | undefined): Promise<unknown> {
    return this.status(account)
  }

  /** @inheritdoc */
  override async discover(account?: string, signal?: AbortSignal): Promise<WechatautoDiscoverResult> {
    const result = await this.rpc<WechatautoDiscoverResult>('discover', {
      ...(account ? { account } : {}),
    }, signal)
    this.updateDiscoveredAccounts(result.activeAccount, result.accounts)
    return result
  }

  /** @inheritdoc */
  async readGroup(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly WechatautoGroupMember[]> {
    return this.rpcChatItems<WechatautoGroupMember>('groups.read', chat, options, signal)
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
}
