/**
 * Structural host bridge connecting `integration-apps` to Orsus's local WeChat database reader (`messageRuntime` /
 * `wechatFeedOnboarding`) and local QQ capture store without module-global state or extra package dependencies.
 * @module @moonweaveai/orsus-experimental-integration-apps/local-message-bridge
 */

import type { Context } from '@moonweaveai/cordis'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

/** Relationship of one local WeChat directory entry to the signed-in account. */
export type LocalWechatContactKind = 'friend' | 'group' | 'official' | 'other'

/** One friend, group, or official account read from the local WeChat database. */
export interface LocalWechatContact {
  readonly contactId: string
  readonly conversationId: string
  readonly kind: LocalWechatContactKind
  readonly name: string
  readonly nickname: string | null
  readonly remark: string | null
  readonly alias: string | null
  readonly memberCount: number | null
}

/** One member of a local WeChat group. */
export interface LocalWechatGroupMember {
  readonly contactId: string
  readonly name: string
  readonly memberName: string | null
  readonly nickname: string | null
  readonly remark: string | null
  readonly friend: boolean
  readonly owner: boolean
}

/** Group facts and member page returned by the local WeChat reader. */
export interface LocalWechatGroupPage {
  readonly group: (LocalWechatContact & {
    readonly ownerId: string | null
    readonly ownerName: string | null
    readonly announcement: string | null
  }) | null
  readonly members: readonly LocalWechatGroupMember[]
  readonly nextCursor: string | null
}

/** One stored attachment on a captured local WeChat message. */
export interface LocalWechatAttachment {
  readonly mediaId: string
  readonly kind: string
  readonly name: string | null
  readonly state: string
}

/** One captured local WeChat message with resolved sender display name. */
export interface LocalWechatMessage {
  readonly messageId: string
  readonly conversationId: string
  readonly senderId: string
  readonly senderName: string | null
  readonly fromSelf: boolean
  readonly text: string
  readonly occurredAt: string
  readonly attachments: readonly LocalWechatAttachment[]
}

/** One active local WeChat conversation with its latest message. */
export interface LocalWechatConversation {
  readonly conversationId: string
  readonly name: string | null
  readonly kind: LocalWechatContactKind | null
  readonly memberCount: number | null
  readonly lastMessage: LocalWechatMessage
}

/** Health of one configured local WeChat capture source. */
export interface LocalSourceHealth {
  readonly id: string
  readonly enabled: boolean
  readonly state: string
  readonly observations?: number | null
  readonly lastSuccessMs?: string | null
  readonly error: string | null
  readonly lockedDatabases?: number
}

/** One authorized local WeChat account. */
export interface LocalWechatAccount {
  readonly accountId: string
  readonly sourceId: string
  readonly health: LocalSourceHealth
}

/** Change marker for live WeChat updates. */
export interface LocalWechatChangeMarker {
  readonly messages: string
  readonly contacts: string | null
}

/** One discovered local WeChat account candidate. */
export interface LocalWechatCandidate {
  readonly id: string
  readonly label: string
}

/** Discovery / onboarding status returned by `wechatFeedOnboarding`. */
export type LocalWechatSetupState =
  | { readonly status: 'ready'; readonly candidates: readonly LocalWechatCandidate[]; readonly connected?: string }
  | { readonly status: 'unavailable'; readonly reason: string }

/** Structural view of `ctx.messageRuntime`. */
export interface LocalMessageRuntimeFace {
  wechatAccounts(): Promise<readonly LocalWechatAccount[]>
  wechatContacts(
    account: string,
    request: { readonly kind?: LocalWechatContactKind; readonly search?: string; readonly cursor?: string; readonly limit: number },
  ): Promise<{
    readonly items: readonly LocalWechatContact[]
    readonly nextCursor: string | null
    readonly counts: Readonly<Record<string, number>>
    readonly version: string | null
  }>
  wechatConversations(
    account: string,
    request: { readonly kind?: LocalWechatContactKind; readonly search?: string; readonly cursor?: string; readonly limit: number },
  ): Promise<{ readonly items: readonly LocalWechatConversation[]; readonly nextCursor: string | null }>
  wechatGroup(
    account: string,
    conversationId: string,
    request: { readonly cursor?: string; readonly limit: number },
  ): Promise<LocalWechatGroupPage>
  wechatMessages(
    account: string,
    conversationId: string,
    request: { readonly cursor?: string; readonly limit: number },
  ): Promise<{ readonly items: readonly LocalWechatMessage[]; readonly nextCursor: string | null }>
  wechatChangeMarker(account: string): Promise<LocalWechatChangeMarker>
  call(request: {
    readonly method: string
    readonly role: 'query'
    readonly params: Readonly<Record<string, unknown>>
  }): Promise<unknown>
  health(): Promise<{
    readonly runtime: string
    readonly sources: readonly LocalSourceHealth[]
    readonly qq?: { readonly state: string; readonly online: boolean }
  }>
}

/** Structural view of `ctx.wechatFeedOnboarding`. */
export interface LocalWechatOnboardingFace {
  discover(signal: AbortSignal): Promise<LocalWechatSetupState>
  connect(candidate: string, signal: AbortSignal): Promise<LocalWechatSetupState>
}

/** Host services captured by `integration-apps` when mounted in Cordis. */
export interface LocalMessageHost {
  readonly runtime?: LocalMessageRuntimeFace
  readonly onboarding?: LocalWechatOnboardingFace
}

/** Lazy resolver returning the Host's current local message services. */
export type LocalMessageHostResolver = () => LocalMessageHost

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function asRuntime(value: unknown): LocalMessageRuntimeFace | undefined {
  const rec = asRecord(value)
  if (
    rec !== undefined
    && typeof rec['wechatAccounts'] === 'function'
    && typeof rec['wechatContacts'] === 'function'
    && typeof rec['wechatConversations'] === 'function'
    && typeof rec['wechatGroup'] === 'function'
    && typeof rec['wechatMessages'] === 'function'
    && typeof rec['wechatChangeMarker'] === 'function'
    && typeof rec['call'] === 'function'
    && typeof rec['health'] === 'function'
  ) {
    return value as LocalMessageRuntimeFace
  }
  return undefined
}

function asOnboarding(value: unknown): LocalWechatOnboardingFace | undefined {
  const rec = asRecord(value)
  if (rec !== undefined && typeof rec['discover'] === 'function' && typeof rec['connect'] === 'function') {
    return value as LocalWechatOnboardingFace
  }
  return undefined
}

/**
 * Read optional local message runtime and WeChat onboarding providers from a Host Cordis context.
 * @param ctx - Host Cordis context.
 * @returns resolved local runtime and onboarding interfaces when mounted.
 */
export function resolveLocalMessageHost(ctx: Context): LocalMessageHost {
  const getter = ctx as Context & { get(key: string): unknown }
  const runtime = asRuntime(getter.get('messageRuntime'))
  const onboarding = asOnboarding(getter.get('wechatFeedOnboarding'))
  return {
    ...(runtime === undefined ? {} : { runtime }),
    ...(onboarding === undefined ? {} : { onboarding }),
  }
}

const UNAVAILABLE_REASON: Readonly<Record<string, LocalText>> = {
  'native-runtime-missing': {
    en: 'The bundled local WeChat database reader is not installed on this platform (macOS Desktop bundles it; on Windows/Linux switch to the WeChat Hook bridge tab at http://127.0.0.1:30001).',
    zh: '当前平台未内置本地微信数据库读取组件（macOS 桌面端内置；Windows/Linux 请切换到「WeChat Hook 本地桥接」标签，连接 http://127.0.0.1:30001）。',
  },
  'permission-required': {
    en: 'Orsus needs permission to read the local WeChat storage folder. Grant access in system settings and retry.',
    zh: 'Orsus 需要权限才能读取本地微信数据目录，请在系统设置中授权后重试。',
  },
  'no-local-account': {
    en: 'No local WeChat account database was found on this computer. Sign in to desktop WeChat first, or use the WeChat Hook bridge tab.',
    zh: '本机未检测到本地微信数据库。请先登录电脑版微信，或改用「WeChat Hook 本地桥接」方式连接。',
  },
  'needs-supported-authorization': {
    en: 'The local WeChat database requires saved read authorization in Messages settings before live reading can start.',
    zh: '本地微信数据库尚未完成读取授权，请先在「消息」设置中完成授权，或改用 WeChat Hook 本地桥接。',
  },
  'provider-disabled': {
    en: 'Local WeChat onboarding is disabled in the current profile. Enable the messages plugin or use the WeChat Hook bridge tab.',
    zh: '当前配置未启用本地微信读取插件。请启用消息采集插件，或切换到「WeChat Hook 本地桥接」方式。',
  },
  'profile-read-only': {
    en: 'Current profile settings are read-only, so a new local WeChat database source cannot be written automatically.',
    zh: '当前配置为只读，无法自动写入本地微信数据源配置。',
  },
  'configured-not-connected': {
    en: 'Local WeChat source was configured, but the reader has not finished unlocking the databases yet. Check WeChat status in Messages.',
    zh: '已配置本地微信数据源，但读取器尚未完成数据库解锁，请在「消息」页查看状态。',
  },
}

function localizedUnavailable(reason: string): IntegrationError {
  const local = UNAVAILABLE_REASON[reason] ?? {
    en: `Local WeChat database is unavailable (${reason}). Switch to the WeChat Hook bridge tab (http://127.0.0.1:30001) or authorize the local reader in Messages.`,
    zh: `本地微信数据库当前不可用（${reason}）。请切换到「WeChat Hook 本地桥接」（http://127.0.0.1:30001）或在「消息」中检查本地授权。`,
  }
  return new IntegrationError(local.en, 'INTEGRATION_FAILED', { problem: 'unreachable', local })
}

function chooseAccount(names: readonly string[]): IntegrationError {
  const local = {
    en: `Several WeChat accounts are on this computer: ${names.join(', ')}. Choose one in the connection settings.`,
    zh: `本机有多个微信账号：${names.join('、')}。请在连接设置中选择一个。`,
  }
  return new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
}

/**
 * Resolve an active authorized local WeChat account, auto-connecting a discovered local candidate when onboarding is available.
 * @param host - Host local message bridge.
 * @param requestedAccount - WeChat account id or candidate label; without it the computer must have one account only.
 * @param signal - cancellation signal.
 * @returns the active local WeChat account and runtime face.
 */
export async function resolveLocalWechatAccount(
  host: LocalMessageHost,
  requestedAccount: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly runtime: LocalMessageRuntimeFace; readonly account: LocalWechatAccount }> {
  const { runtime, onboarding } = host
  if (runtime === undefined) {
    throw localizedUnavailable('provider-disabled')
  }
  const wanted = requestedAccount?.trim() ?? ''
  const pickAccount = (accounts: readonly LocalWechatAccount[]): LocalWechatAccount | undefined => {
    if (wanted !== '') {
      return accounts.find(item => item.accountId === wanted || item.sourceId === wanted)
    }
    if (accounts.length > 1) throw chooseAccount(accounts.map(item => item.accountId))
    return accounts[0]
  }
  let accounts: readonly LocalWechatAccount[] = []
  try {
    accounts = await runtime.wechatAccounts()
  } catch (error: unknown) {
    if (onboarding === undefined) {
      throw new IntegrationError(
        'Local WeChat database reader is not active. Enable it in Messages or switch to the WeChat Hook bridge.',
        'INTEGRATION_FAILED',
        {
          problem: 'unreachable',
          cause: error,
          ...(UNAVAILABLE_REASON['provider-disabled'] === undefined ? {} : { local: UNAVAILABLE_REASON['provider-disabled'] }),
        },
      )
    }
  }
  const existing = pickAccount(accounts)
  if (existing !== undefined) {
    if (existing.health.state === 'blocked' && (existing.health.lockedDatabases ?? 0) > 0) {
      throw localizedUnavailable('needs-supported-authorization')
    }
    return { runtime, account: existing }
  }
  if (onboarding !== undefined) {
    const discovered = await onboarding.discover(signal)
    if (discovered.status !== 'ready') throw localizedUnavailable(discovered.reason)
    if (wanted === '' && discovered.candidates.length > 1) throw chooseAccount(discovered.candidates.map(item => item.label))
    const candidate = wanted !== ''
      ? discovered.candidates.find(item => item.id === wanted || item.label === wanted)
      : discovered.candidates[0]
    if (candidate === undefined) throw localizedUnavailable('no-local-account')
    const connected = await onboarding.connect(candidate.id, signal)
    if (connected.status !== 'ready') throw localizedUnavailable(connected.reason)
    const refreshed = await runtime.wechatAccounts()
    const matched = refreshed.find(item =>
      item.accountId === candidate.label || item.accountId === wanted || item.sourceId === wanted,
    ) ?? pickAccount(refreshed)
    if (matched !== undefined) return { runtime, account: matched }
  }
  throw localizedUnavailable(accounts.length === 0 ? 'no-local-account' : 'configured-not-connected')
}

/**
 * Format a captured local WeChat message including non-text attachments so no media, voice, or file message is blank.
 * @param msg - captured local WeChat message.
 * @returns non-empty display text and detected message type.
 */
export function formatLocalWechatMessage(msg: LocalWechatMessage): { readonly text: string; readonly messageType: string } {
  const parts: string[] = []
  const body = msg.text.trim()
  if (body !== '') parts.push(body)
  let primaryType = body !== '' ? 'text' : 'unknown'
  for (const att of msg.attachments) {
    if (primaryType === 'unknown' || primaryType === 'text') primaryType = att.kind || 'attachment'
    const label = att.kind === 'image' ? '图片'
      : att.kind === 'audio' ? '语音'
        : att.kind === 'video' ? '视频'
          : att.kind === 'file' ? '文件'
            : att.kind
    const namePart = att.name !== null && att.name.trim() !== '' ? `: ${att.name.trim()}` : ''
    const statePart = att.state !== 'available' ? ` (${att.state})` : ''
    parts.push(`[${label}${namePart}${statePart}]`)
  }
  if (parts.length === 0) return { text: '[消息]', messageType: primaryType }
  return { text: parts.join(' '), messageType: primaryType }
}

/** Normalized local QQ conversation entry returned from `messageRuntime`. */
export interface LocalQqConversation {
  readonly id: string
  readonly name: string
  readonly kind: 'group' | 'friend' | 'device'
  readonly lastText?: string
  readonly lastAt?: string
}

/** Normalized local QQ message entry returned from `messageRuntime`. */
export type LocalQqMessage = {
  readonly id: string
  readonly conversationId: string
  readonly author: string
  readonly text: string
  readonly at: string
  readonly messageType: string
  /** Set when the signed-in account wrote it. */
  readonly own?: boolean
}

/**
 * Query local QQ conversations captured by Codex's `qqBridge` / `qqProvider` inside `messageRuntime`.
 * @param host - Host local message bridge.
 * @param requestedAccount - optional QQ number filter.
 * @param limit - maximum rows to request.
 * @returns list of captured QQ conversations split by group/friend kind.
 */
export async function listLocalQqConversations(
  host: LocalMessageHost,
  requestedAccount: string | undefined,
  limit: number,
): Promise<readonly LocalQqConversation[]> {
  const { runtime } = host
  if (runtime === undefined) {
    throw new IntegrationError(
      'Local QQ database bridge is not active. Enable local QQ capture in Messages or switch to the OneBot v11 bridge tab (http://127.0.0.1:3000).',
      'INTEGRATION_FAILED',
      {
        problem: 'unreachable',
        local: {
          en: 'Local QQ database bridge is not active. Enable local QQ capture in Messages or switch to the OneBot v11 bridge tab (http://127.0.0.1:3000).',
          zh: '本地 QQ 数据库桥接未启用。请在「消息」设置中启用本地 QQ 采集，或切换到「OneBot v11 桥接」标签（http://127.0.0.1:3000）。',
        },
      },
    )
  }
  const params: Record<string, unknown> = { limit: Math.min(Math.max(1, limit), 500) }
  if (requestedAccount !== undefined && requestedAccount.trim() !== '') params['account'] = requestedAccount.trim()
  const raw = await runtime.call({ role: 'query', method: 'list_conversations', params })
  const rec = asRecord(raw)
  const list = Array.isArray(raw) ? raw
    : Array.isArray(rec?.['items']) ? rec['items']
      : Array.isArray(rec?.['conversations']) ? rec['conversations']
        : []
  const out: LocalQqConversation[] = []
  for (const item of list) {
    const row = asRecord(item)
    if (row === undefined) continue
    const convId = typeof row['conversationId'] === 'string' ? row['conversationId']
      : typeof row['conversation'] === 'string' ? row['conversation']
        : ''
    if (!convId.startsWith('qq:')) continue
    const kind: 'group' | 'friend' | 'device' = convId.startsWith('qq:group:') ? 'group'
      : convId.startsWith('qq:device:') ? 'device'
        : 'friend'
    const name = typeof row['conversationName'] === 'string' && row['conversationName'].trim() !== ''
      ? row['conversationName'].trim()
      : typeof row['name'] === 'string' && row['name'].trim() !== ''
        ? row['name'].trim()
        : convId.replace(/^qq:(?:group|private|device):/u, '')
    const lastMsg = asRecord(row['lastMessage'])
    const lastText = typeof lastMsg?.['text'] === 'string' ? lastMsg['text']
      : typeof lastMsg?.['content'] === 'string' ? lastMsg['content'] : undefined
    const lastAt = typeof lastMsg?.['occurredAt'] === 'string' ? lastMsg['occurredAt'] : undefined
    out.push({
      id: convId,
      name,
      kind,
      ...(lastText === undefined ? {} : { lastText }),
      ...(lastAt === undefined ? {} : { lastAt }),
    })
  }
  return out
}

/**
 * Query captured local QQ messages for one conversation from `messageRuntime`.
 * @param host - Host local message bridge.
 * @param conversationId - `qq:group:<id>`, `qq:private:<id>`, `group:<id>`, or `private:<id>`.
 * @param requestedAccount - optional QQ account number.
 * @param limit - maximum messages to return.
 * @returns normalized messages newest-first.
 */
export async function listLocalQqMessages(
  host: LocalMessageHost,
  conversationId: string,
  requestedAccount: string | undefined,
  limit: number,
): Promise<readonly LocalQqMessage[]> {
  const { runtime } = host
  if (runtime === undefined) {
    throw new IntegrationError('Local QQ database bridge is not active.', 'INTEGRATION_FAILED', { problem: 'unreachable' })
  }
  const normalizedConv = conversationId.startsWith('qq:')
    ? conversationId
    : conversationId.startsWith('group:')
      ? `qq:${conversationId}`
      : conversationId.startsWith('private:')
        ? `qq:${conversationId}`
        : `qq:private:${conversationId}`
  const params: Record<string, unknown> = {
    conversationId: normalizedConv,
    order: 'desc',
    limit: Math.min(Math.max(1, limit), 200),
  }
  if (requestedAccount !== undefined && requestedAccount.trim() !== '') params['account'] = requestedAccount.trim()
  const raw = await runtime.call({ role: 'query', method: 'get_messages', params })
  const rec = asRecord(raw)
  const list = Array.isArray(raw) ? raw
    : Array.isArray(rec?.['items']) ? rec['items']
      : Array.isArray(rec?.['messages']) ? rec['messages']
        : []
  const out: LocalQqMessage[] = []
  for (const item of list) {
    const row = asRecord(item)
    if (row === undefined) continue
    const id = typeof row['messageId'] === 'string' ? row['messageId']
      : typeof row['id'] === 'string' ? row['id'] : ''
    if (id === '') continue
    const senderName = typeof row['senderName'] === 'string' && row['senderName'].trim() !== ''
      ? row['senderName'].trim()
      : typeof row['senderId'] === 'string' ? row['senderId'] : 'QQ'
    const rawText = typeof row['text'] === 'string' ? row['text']
      : typeof row['content'] === 'string' ? row['content'] : ''
    const attachments = Array.isArray(row['attachments']) ? row['attachments'] : []
    const parts = rawText.trim() !== '' ? [rawText.trim()] : []
    let messageType = rawText.trim() !== '' ? 'text' : 'unknown'
    for (const attRaw of attachments) {
      const att = asRecord(attRaw)
      if (att === undefined) continue
      const kind = typeof att['kind'] === 'string' ? att['kind'] : 'file'
      if (messageType === 'unknown' || messageType === 'text') messageType = kind
      const name = typeof att['name'] === 'string' && att['name'].trim() !== '' ? `: ${att['name'].trim()}` : ''
      parts.push(`[${kind}${name}]`)
    }
    const at = typeof row['occurredAt'] === 'string' ? row['occurredAt'] : new Date().toISOString()
    out.push({
      id,
      conversationId: normalizedConv,
      author: senderName,
      text: parts.join(' ') || '[消息]',
      at,
      messageType,
      ...(row['fromSelf'] === true ? { own: true } : {}),
    })
  }
  return out
}
