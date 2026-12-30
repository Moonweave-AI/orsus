/**
 * Supervised Windows NTQQ (`qqauto`) JSON-RPC bridge for Orsus's local QQ integration.
 *
 * Manages a single long-lived Python 3 worker process executing {@link QQAUTO_WORKER_PY} to read
 * conversations, groups, friends, group members, and multi-type messages, and watch `-wal` updates in real time.
 * @module @moonweaveai/orsus-experimental-integration-apps/qqauto-bridge
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import {
  AutomationWorkerSupervisor,
  type AutomationAttachment,
  type AutomationChatRow,
  type AutomationPollResult,
  type AutomationRichMessageFields,
  type AutomationSupervisorOptions,
  type AutomationWorkerConfig,
} from './automation-worker.ts'
import { QQAUTO_WORKER_PY } from './qqauto-worker-source.ts'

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
export type QqautoChatRow = AutomationChatRow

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
export type QqautoAttachment = AutomationAttachment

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
export interface QqautoMessageRow extends AutomationRichMessageFields {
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
  readonly at: string
}

/** Buffered event emitted by the NTQQ `-wal` watcher. */
export interface QqautoEventEntry {
  readonly seq: number
  readonly kind: 'message'
  readonly data: QqautoMessageRow
}

/** Incremental poll snapshot returned by `events.poll`. */
export type QqautoPollResult = AutomationPollResult<QqautoEventEntry>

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
export type QqautoSupervisorOptions = AutomationSupervisorOptions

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

const QQAUTO_WORKER_CONFIG: AutomationWorkerConfig = {
  workerName: 'qqauto',
  displayName: 'QQ',
  defaultStateSubpath: ['integrations', 'qqauto'],
  pythonEnvVar: 'ORSUS_QQAUTO_PYTHON',
  packagesEnvVar: 'ORSUS_QQAUTO_PACKAGES',
  validatePackagesDir: hasQqautoPackages,
  scriptPrefix: 'qqauto_worker',
  workerSource: QQAUTO_WORKER_PY,
  pushEventMethods: ['event.message'],
  unsupportedPlatformError: {
    message: 'Automatic local QQ decryption via qqauto requires QQ for Windows (NTQQ).',
    local: {
      en: 'Automatic local QQ integration currently requires Windows with NTQQ.',
      zh: '本机 QQ 全自动接入目前仅支持 Windows 端 NTQQ。',
    },
  },
  readyTimeoutLocal: {
    en: 'QQ background worker timed out while starting.',
    zh: 'QQ 后台工作进程启动超时，请稍后重试。',
  },
  formatRequestTimeoutLocal: method => ({
    en: `QQ operation '${method}' timed out. Verify QQ is responsive and retry.`,
    zh: `QQ 操作（${method}）超时，请确认 QQ 客户端正常运行后重试。`,
  }),
  mapWorkerError: mapQqWorkerError,
}

/**
 * Supervises a dedicated Python 3 Windows NTQQ (`qqauto`) worker process for Orsus's local QQ integration.
 */
export class QqautoSupervisor
  extends AutomationWorkerSupervisor<
    QqautoStatus,
    QqautoGroupRow,
    QqautoContactRow,
    QqautoMessageRow,
    QqautoEventEntry
  >
  implements QqautoClient
{
  private lastDiscover: QqautoDiscoverResult | undefined

  /**
   * Create a Windows NTQQ (`qqauto`) supervisor.
   * @param options - optional overrides for Python, packages directory, state directory, and timeouts.
   */
  constructor(options: QqautoSupervisorOptions = {}) {
    super(options, QQAUTO_WORKER_CONFIG)
  }

  /** @inheritdoc */
  protected override onObserverReconnect(): Promise<unknown> {
    return this.startListening()
  }

  /** @inheritdoc */
  protected override onObserveAdded(account: string | undefined): Promise<unknown> {
    return this.startListening(account)
  }

  /** @inheritdoc */
  override async discover(account?: string, signal?: AbortSignal): Promise<QqautoDiscoverResult> {
    const result = await this.rpc<QqautoDiscoverResult>('discover', {
      ...(account ? { account } : {}),
    }, signal)
    this.lastDiscover = result
    this.updateDiscoveredAccounts(result.activeAccount, result.accounts.map(a => a.uin))
    return result
  }

  /** @inheritdoc */
  async listGroupMembers(
    chat: string,
    options: { readonly account?: string | undefined; readonly limit?: number | undefined } = {},
    signal?: AbortSignal,
  ): Promise<readonly QqautoGroupMember[]> {
    return this.rpcChatItems<QqautoGroupMember>('groups.members', chat, options, signal)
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
  discovered(): QqautoDiscoverResult | undefined {
    return this.lastDiscover
  }
}
