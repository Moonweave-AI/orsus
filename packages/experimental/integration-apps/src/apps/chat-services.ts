/**
 * Core messaging integrations: WeChat (`wechatauto-replica` embedded Windows 4.x bridge), QQ (OneBot v11 /
 * NapCat / LLOneBot / Lagrange + Local QQ Bridge + Official Bot), Feishu / Lark, WeCom, DingTalk, Slack, Telegram,
 * Discord, and Microsoft Teams.
 * @module @moonweaveai/orsus-experimental-integration-apps/chat-services
 */

import { createHmac } from 'node:crypto'
import { desktopObserver, desktopRows, desktopSnapshot, desktopUpdates, savedQqNumber, type DesktopSnapshot } from './desktop-chat.ts'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppDefinition, AppEvent, AuthField, AuthMethod, EventSource, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { AppPresentation, LiveView } from '@moonweaveai/orsus-experimental-integrations'
import { z } from 'zod'
import {
  chatTimestamp, listLocalQqConversations, listLocalQqMessages,
  type LocalMessageHostResolver, type QqLiveSyncDiagnosis,
} from './local-message-bridge.ts'
import {
  buildDirectoryUpdatedEvent, buildInboundEvent, decodeDingTalkMessage, decodeDiscordMessage, decodeFeishuMessage,
  decodeOneBotMessage, decodeSlackMessage, decodeTeamsMessage, decodeTelegramMessage,
  decodeWecomKfMessage, directoryDigest, parseTimestampMs, readChatWebhook,
} from './messaging-protocol.ts'
import {
  asRecord, asStr, buildQqBotMessagePayload, callDiscoveredLoopbackOneBot, probeActiveLocalOneBot, qqBotRoute,
  QqBotGatewaySupervisor, QqBotTokenCache, QqReplySequence, recallQqBotMessage, sendQqBotMedia, type LocalOneBotEndpoint,
} from './qqbot-v2.ts'
import type {
  AutomationAttachment,
  AutomationChatRow,
  AutomationPollResult,
  AutomationRichMessageFields,
} from './automation-worker.ts'
import type { QqautoClient } from './qqauto-bridge.ts'
import { watchPosition } from './watch-position.ts'
import { WechatSendLimit } from './send-limit.ts'
import { WechatautoSupervisor, type WechatautoClient } from './wechatauto-bridge.ts'

const id = z.string().min(1)
const target = z.string().regex(/^[\w:@.+=-]{1,256}$/u)
const wechatChatTarget = z.string().trim().min(1).max(256)
const qqChatTarget = z.string().trim().min(1).max(256)
const nameSearch = z.strictObject({ search: z.string().max(120).optional() })

function qqDiagJson(diag: QqLiveSyncDiagnosis | undefined): Record<string, JsonValue> {
  if (diag === undefined) return {}
  return {
    liveSync: diag.liveSync,
    ...(diag.platform === undefined ? {} : { platform: diag.platform }),
    stockQqRunning: diag.stockQqRunning,
    ...(diag.bridgeAppPath === undefined ? {} : { bridgeAppPath: diag.bridgeAppPath }),
    ...(diag.latestMessageAt === undefined ? {} : { latestMessageAt: diag.latestMessageAt }),
  }
}
type ChatAccount = { readonly account: string; readonly [key: string]: JsonValue }

function previewStatus({ account, rows }: DesktopSnapshot): ChatAccount {
  return { account, platform: 'win32', liveSync: rows.length ? 'desktop-preview' : 'waiting-notifications',
    latestMessageAt: rows[0]?.occurredAt ?? null }
}

const accountTitle: LocalText = { en: 'Connected account', zh: '已连接账号' }
const accountView: LiveView = { id: 'account', title: accountTitle, operation: 'account.get', input: {}, empty: { en: 'No account', zh: '暂无账号' } }
/** How the shared read operations of chat services are shown. */
const chatResults = {
  'account.get': { kind: 'items', title: 'account' },
  'chats.list': { kind: 'items', title: 'name', details: ['id'] },
  'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
} as const satisfies AppPresentation['results']
const directoryResults = {
  ...chatResults,
  'contacts.list': { kind: 'items', title: 'name', details: ['id', 'detail'] },
} as const satisfies AppPresentation['results']
const textTitle: LocalText = { en: 'Message text', zh: '消息正文' }
const chatTitle: LocalText = { en: 'Conversation ID', zh: '会话 ID' }
const messageTriggerFields: Readonly<Record<string, LocalText>> = {
  chat: chatTitle,
  chatName: { en: 'Conversation name', zh: '会话名称' },
  text: textTitle,
  author: { en: 'Sender', zh: '发送人' },
  messageId: { en: 'Message ID', zh: '消息 ID' },
  messageType: { en: 'Message type', zh: '消息类型' },
}
const previewTrigger = {
  id: 'preview.updated', title: { en: 'Desktop preview changed', zh: '桌面会话预览更新' }, fields: messageTriggerFields,
}
const directoryTriggerFields: Readonly<Record<string, LocalText>> = {
  digest: { en: 'Directory snapshot hash', zh: '通讯录快照指纹' },
  groupCount: { en: 'Group count', zh: '群聊数量' },
  friendCount: { en: 'Contact count', zh: '好友/联系人数量' },
}

const okEnvelope = z.object({ ok: z.literal(true) })
const success = z.object({ code: z.literal(0) })
const accepted = z.object({ errcode: z.literal(0) })

const EMPTY_HOST: LocalMessageHostResolver = () => ({})

type Message = {
  readonly id: string
  readonly author: string
  readonly text: string
  readonly at: string
  readonly messageType?: string
  readonly own?: boolean
}
type History = (context: AppContext, chat: string) => Promise<Message[]>
type Send = (context: AppContext, chat: string, text: string) => Promise<string>
type ChatRow = { readonly id: string; readonly name: string }
type ContactRow = { readonly id: string; readonly name: string; readonly detail?: string }

function field(key: string, en: string, zh: string = en, opts?: { readonly required?: boolean; readonly placeholder?: string; readonly kind?: 'text' | 'secret' }): AuthField {
  return {
    key,
    kind: opts?.kind ?? 'text',
    label: { en, zh },
    ...(opts?.required === undefined ? {} : { required: opts.required }),
    ...(opts?.placeholder === undefined ? {} : { placeholder: opts.placeholder }),
  }
}

function qqAccount(context: AppContext): string | undefined {
  return context.secret('localQqAccount')?.trim() || savedQqNumber(context.connection.account)
}

function desktopFields(hostOf: LocalMessageHostResolver): readonly AuthField[] {
  return hostOf().windowsPreviews
    ? [field('desktopPreview', 'Allow Windows chat notifications', '允许读取 Windows 聊天通知', { required: false })]
    : []
}

function required(context: AppContext, key: string): string {
  const value = context.secret(key)
  if (!value) throw new IntegrationError('Missing chat credential field: ' + key, 'INTEGRATION_INVALID_INPUT')
  return value
}

function sendOp(name: string, destination: string, max: number, deliver: Send, action = 'send', recipient = target): OperationDefinition {
  return operation({
    id: 'messages.' + action,
    title: action === 'group' ? { en: 'Send to group', zh: '发送群消息' } : { en: 'Send message', zh: '发送消息' },
    description: 'Send text via ' + name + ' to ' + destination + '. Requires approval unless auto-send is enabled.',
    effect: 'send',
    input: z.strictObject({ chat: recipient.describe(destination), text: z.string().min(1).max(max).regex(/\S/u) }),
    preview: ({ chat, text }) => name + ' · ' + destination + ' · ' + chat + '\n\n' + text,
    async run(context, { chat, text }) {
      return { data: { chat, receipt: await deliver(context, chat, text) } }
    },
  })
}

function queryTokenAuth(help: LocalText, extraFields: readonly AuthField[] = [], label?: LocalText): AuthMethod {
  const method = tokenAuth({ help })
  return {
    ...method,
    ...(label === undefined ? {} : { label }),
    fields: [...method.fields, ...extraFields],
    authorize(request, values) {
      const url = new URL(request.url)
      if (values['token']) url.searchParams.set('access_token', values['token'])
      return { ...request, url: url.href }
    },
  }
}

function multiChatPoll(options: {
  readonly history: History
  readonly chats?: (context: AppContext) => Promise<ChatRow[]>
  readonly contacts?: (context: AppContext) => Promise<ContactRow[]>
  readonly pollAllWhenEmpty?: (context: AppContext) => boolean
}): NonNullable<EventSource['poll']> {
  return async (context, cursor) => {
    const rawWatch = context.secret('watch')?.trim() ?? ''
    const autoAll = rawWatch === '*' || (rawWatch === '' && options.pollAllWhenEmpty?.(context) === true)
    if (rawWatch === '' && !autoAll) return { events: [], cursor: '' }

    const chatNames = new Map<string, string>()
    let targetChats: string[] = []
    let dirItems: { readonly id: string; readonly name: string }[] | undefined
    let groupCount = 0
    let friendCount = 0

    if (autoAll && options.chats !== undefined) {
      const list = await options.chats(context)
      groupCount = list.length
      for (const row of list) chatNames.set(row.id, row.name)
      targetChats = list.slice(0, 15).map(row => row.id)
      dirItems = list.map(row => ({ id: row.id, name: row.name }))
      if (options.contacts !== undefined) {
        try {
          const friends = await options.contacts(context)
          friendCount = friends.length
          dirItems = [...dirItems, ...friends.map(item => ({ id: item.id, name: item.name }))]
        } catch (err: unknown) {
          // A token may cover the chats only. Without the contacts the directory is incomplete, so it is not compared.
          void err
          dirItems = undefined
        }
      }
    } else if (rawWatch !== '' && rawWatch !== '*') {
      targetChats = rawWatch.split(',').map(item => item.trim()).filter(Boolean).map(item => target.parse(item))
    }

    const watchKey = autoAll ? '*' : targetChats.join(',')
    const position = watchPosition(cursor, watchKey)
    const events: AppEvent[] = []
    let unread = 0

    for (const chat of targetChats) {
      let rows: Message[]
      try {
        rows = await options.history(context, chat)
      } catch (err: unknown) {
        // One refused chat must not hold up the others; when none can be read, the connection has a problem.
        unread += 1
        if (unread === targetChats.length) throw err
        continue
      }
      for (const row of rows) {
        const key = `${chat}/${row.id}`
        const at = parseTimestampMs(row.at)
        if (!position.isNew(chat, key, at) || (context.connection.account !== '' && row.author === context.connection.account)) continue
        const chatName = chatNames.get(chat)
        events.push(...buildInboundEvent({
          id: key,
          chat,
          ...(chatName === undefined ? {} : { chatName }),
          author: row.author,
          text: row.text,
          ...(row.messageType === undefined ? {} : { messageType: row.messageType }),
          at,
          messageId: row.id,
        }))
      }
    }

    const digest = dirItems === undefined ? undefined : directoryDigest(dirItems)
    if (digest !== undefined && position.dirDigest !== undefined && position.dirDigest !== digest) {
      events.push(buildDirectoryUpdatedEvent(digest, groupCount, friendCount))
    }
    events.sort((a, b) => a.at - b.at)
    return { events, cursor: position.cursor(digest) }
  }
}

/** Effect-scoped services of the QQ and WeChat apps. */
export interface ChatRuntimeServices {
  readonly qqTokenCache?: QqBotTokenCache
  readonly qqGateway?: QqBotGatewaySupervisor
  readonly wechatSendLimit?: WechatSendLimit
  readonly wechatauto?: WechatautoClient
  readonly qqauto?: QqautoClient
}

/* -------------------------------------------------------------------------- */
/*  1. WeChat — Embedded wechatauto-replica (Sole Listening & Messaging)      */
/* -------------------------------------------------------------------------- */

function wechatautoAccountOf(context: AppContext): string | undefined {
  const explicit = context.secret('account')?.trim() || context.secret('localAccount')?.trim() || ''
  if (explicit !== '') return explicit
  const saved = context.connection.account.trim()
  if (saved === '') return undefined
  const paren = /\((wxid_[^)]+)\)$/u.exec(saved)
  if (paren?.[1] !== undefined) return paren[1]
  return saved.startsWith('wxid_') ? saved : undefined
}

const automationCursorSchema = z.object({
  mode: z.enum(['wechatauto', 'qqauto']),
  seq: z.number().int().min(0),
  dirDigest: z.string().optional(),
})

/**
 * Fetch up to 200 recent conversations from a local automation bridge and clip previews for tool output.
 * @param client - automation client providing `listChats`.
 * @param context - integration operation execution context.
 * @param account - optional resolved local account identifier.
 * @returns bounded conversation page and `more` continuation flag.
 */
async function listAutomationChats(
  client: {
    listChats(
      options?: { readonly account?: string | undefined; readonly limit?: number | undefined },
      signal?: AbortSignal,
    ): Promise<readonly AutomationChatRow[]>
  },
  context: AppContext,
  account: string | undefined,
): Promise<{ readonly data: Record<string, JsonValue>[]; readonly more: boolean }> {
  const limit = Math.min(context.maxItems, 200)
  const rows = await client.listChats({ account, limit }, context.signal)
  return {
    data: rows.slice(0, context.maxItems).map(row => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      unread: row.unread,
      preview: clip(row.preview, 160),
      lastSender: row.lastSender,
      at: row.at,
    })),
    more: rows.length >= limit,
  }
}

/**
 * Fetch up to 200 searchable directory entries from a local automation bridge and map each visible item.
 * @param context - integration operation execution context.
 * @param account - optional resolved local account identifier.
 * @param search - optional search filter string.
 * @param fetchRows - client method accepting `{ account, search?, limit }` and an abort signal.
 * @param mapRow - row projection into tool output fields.
 * @returns bounded projected page and `more` continuation flag.
 */
async function listPagedAutomationRows<TRow, TOut extends Record<string, JsonValue>>(
  context: AppContext,
  account: string | undefined,
  search: string | undefined,
  fetchRows: (
    options: { readonly account?: string | undefined; readonly search?: string | undefined; readonly limit?: number | undefined },
    signal?: AbortSignal,
  ) => Promise<readonly TRow[]>,
  mapRow: (row: TRow) => TOut,
): Promise<{ readonly data: TOut[]; readonly more: boolean }> {
  const limit = Math.min(context.maxItems, 200)
  const rows = await fetchRows({
    account,
    ...(search ? { search } : {}),
    limit,
  }, context.signal)
  return {
    data: rows.slice(0, context.maxItems).map(mapRow),
    more: rows.length >= limit,
  }
}

/**
 * Project optional attachments and rich message metadata shared by local automation message rows.
 * @param m - message row returned by `wechatauto` or `qqauto`.
 * @returns normalized optional fields ready to spread into a message item.
 */
function mapAutomationMessageExtras(
  m: AutomationRichMessageFields & {
    readonly attachments?: readonly AutomationAttachment[] | undefined
    readonly quotedMessageId?: string | undefined
  },
): Record<string, JsonValue> {
  return {
    ...(m.attachments && m.attachments.length > 0 ? {
      attachments: m.attachments.map(a => ({
        kind: a.kind,
        name: a.name,
        state: a.state,
        ...(a.path ? { path: a.path } : {}),
        ...(a.url ? { url: a.url } : {}),
        ...(a.bytes !== undefined && a.bytes > 0 ? { bytes: a.bytes } : {}),
        ...(a.width !== undefined && a.width > 0 ? { width: a.width } : {}),
        ...(a.height !== undefined && a.height > 0 ? { height: a.height } : {}),
        ...(a.durationSec !== undefined && a.durationSec > 0 ? { durationSec: a.durationSec } : {}),
        ...(a.md5 ? { md5: a.md5 } : {}),
      })),
    } : {}),
    ...(m.quotedMessageId === undefined ? {} : { quotedMessageId: m.quotedMessageId }),
    ...(m.filePath ? { filePath: m.filePath } : {}),
    ...(m.fileName ? { fileName: m.fileName } : {}),
    ...(m.fileSize !== undefined && m.fileSize > 0 ? { fileSize: m.fileSize } : {}),
    ...(m.url ? { url: m.url } : {}),
    ...(m.title ? { title: m.title } : {}),
    ...(m.description ? { description: m.description } : {}),
    ...(m.card ? { card: m.card } : {}),
    ...(m.location ? { location: m.location } : {}),
    ...(m.quotedMessage ? { quotedMessage: m.quotedMessage } : {}),
    ...(m.forwardedMessages && m.forwardedMessages.length > 0 ? { forwardedMessages: [...m.forwardedMessages] } : {}),
  }
}

/**
 * Convert one incoming automation message row into normalized integration inbound events.
 * @param mode - cursor and event ID prefix (`'wechatauto'` or `'qqauto'`).
 * @param seq - worker event sequence number.
 * @param row - message fields common to both automation bridges.
 * @param author - sender account or user identifier.
 * @param authorName - human-readable sender display name.
 * @param at - parsed epoch millisecond timestamp.
 * @returns inbound trigger events emitted for this message.
 */
function buildAutomationInboundEvents(
  mode: 'wechatauto' | 'qqauto',
  seq: number,
  row: {
    readonly id: string
    readonly chat: string
    readonly chatName: string
    readonly text: string
    readonly messageType: string
    readonly group: boolean
  },
  author: string,
  authorName: string,
  at: number,
): readonly AppEvent[] {
  return buildInboundEvent({
    id: `${mode}:${seq}:${row.id}`,
    chat: row.chat,
    chatName: row.chatName,
    author,
    authorName,
    text: clip(row.text, 2000),
    messageType: row.messageType,
    at,
    messageId: row.id,
    group: row.group,
  })
}

/**
 * Seed or incrementally poll a sequence-indexed automation worker event stream and track directory digest updates.
 * @param options - mode tag, account filter, cursor string, cancellation signal, automation client, and per-event mapper.
 * @returns sorted emitted events and updated JSON cursor string.
 */
async function pollAutomationWorkerEvents<TEvent>(options: {
  readonly mode: 'wechatauto' | 'qqauto'
  readonly account: string | undefined
  readonly cursor: string | undefined
  readonly signal: AbortSignal
  readonly client: {
    pollEvents(
      params?: { readonly account?: string | undefined; readonly sinceSeq?: number | undefined },
      signal?: AbortSignal,
    ): Promise<AutomationPollResult<TEvent>>
  }
  readonly mapEvent: (entry: TEvent) => readonly AppEvent[]
}): Promise<{ readonly events: AppEvent[]; readonly cursor: string }> {
  let parsedPrev: { readonly seq: number; readonly dirDigest?: string | undefined } | undefined
  if (options.cursor) {
    try {
      const check = automationCursorSchema.safeParse(JSON.parse(options.cursor))
      if (check.success && check.data.mode === options.mode) parsedPrev = check.data
    } catch (_err) {
      // Unrecognized cursor format from an older connection: re-seed cleanly.
    }
  }
  if (parsedPrev === undefined) {
    const seeded = await options.client.pollEvents({ account: options.account }, options.signal)
    return {
      events: [],
      cursor: JSON.stringify({ mode: options.mode, seq: seeded.seq, dirDigest: seeded.directory.digest }),
    }
  }
  const polled = await options.client.pollEvents({ account: options.account, sinceSeq: parsedPrev.seq }, options.signal)
  const emitted: AppEvent[] = []
  for (const entry of polled.events) {
    emitted.push(...options.mapEvent(entry))
  }
  if (
    parsedPrev.dirDigest !== undefined
    && polled.directory.digest !== ''
    && polled.directory.digest !== parsedPrev.dirDigest
  ) {
    emitted.push(buildDirectoryUpdatedEvent(
      polled.directory.digest,
      polled.directory.groupCount,
      polled.directory.friendCount,
    ))
  }
  emitted.sort((a, b) => a.at - b.at)
  return {
    events: emitted,
    cursor: JSON.stringify({
      mode: options.mode,
      seq: Math.max(parsedPrev.seq, polled.seq),
      dirDigest: polled.directory.digest || parsedPrev.dirDigest,
    }),
  }
}

function buildWechatApp(wechatauto: WechatautoClient, sendLimit: WechatSendLimit): AppDefinition {
  const wechatautoAuth: AuthMethod = {
    id: 'wechatauto',
    watchOnConnect: () => true,
    label: { en: 'Local WeChat (wechatauto)', zh: '本机微信（wechatauto 自动接入）' },
    kind: 'fields',
    get fields(): readonly AuthField[] {
      const ready = wechatauto.discoveredAccounts()
      return [
        field('account', 'WeChat account directory (optional — auto-detect)', '本机微信账号目录（留空自动识别）', {
          required: false,
          placeholder: ready.length > 0 ? `orsus-ready:${ready.join(',')}` : 'wxid_... (optional)',
        }),
      ]
    },
    help: {
      en: 'Open and sign in to WeChat for Windows (4.1.12+). Orsus uses embedded wechatauto-replica to listen to all message types, decrypt media, read groups, friends, Moments, and recalled messages, and send replies.',
      zh: '请先在本机打开并登录 Windows 版微信（4.1.12+）。Orsus 内置 wechatauto-replica 自动完成全类型消息实时监听、媒体解密、群聊好友同步、朋友圈、防撤回及自动回复，无需手动配置密钥或第三方桥接。',
    },
    authorize: request => request,
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active local WeChat connection via wechatauto-replica and return account, decryption, and listener status.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const status = await wechatauto.status(wechatautoAccountOf(context), context.signal)
      return {
        data: [{
          account: status.account,
          accountDir: status.accountDir,
          wxid: status.wxid,
          nickname: status.nickname,
          keysLoaded: status.keysLoaded,
          dbTotal: status.dbTotal,
          weixinRunning: status.weixinRunning,
          listening: status.listening,
          latestMessageAt: status.latestMessageAt,
          mode: 'wechatauto',
        }],
      }
    },
  })

  const chatsOp = operation({
    id: 'chats.list',
    title: { en: 'Conversations', zh: '最近会话' },
    description: 'List recent WeChat direct, group, and official conversations with latest message previews and timestamps.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      return listAutomationChats(wechatauto, context, wechatautoAccountOf(context))
    },
  })

  const groupsOp = operation({
    id: 'groups.list',
    title: { en: 'WeChat groups', zh: '微信群聊名单' },
    description: 'List WeChat group chats with resolved group names, owners, and member counts.',
    effect: 'read',
    input: nameSearch,
    async run(context, { search }) {
      return listPagedAutomationRows(
        context,
        wechatautoAccountOf(context),
        search,
        (opts, sig) => wechatauto.listGroups(opts, sig),
        row => ({
          id: row.id,
          name: row.name,
          owner: row.owner,
          memberCount: row.memberCount,
          kind: 'group',
        }),
      )
    },
  })

  const contactsOp = operation({
    id: 'contacts.list',
    title: { en: 'WeChat friends', zh: '微信好友名单' },
    description: 'List WeChat friends with resolved remark names, nicknames, aliases, and wxids.',
    effect: 'read',
    input: nameSearch,
    async run(context, { search }) {
      return listPagedAutomationRows(
        context,
        wechatautoAccountOf(context),
        search,
        (opts, sig) => wechatauto.listContacts(opts, sig),
        row => ({
          id: row.id,
          name: row.name,
          nickname: row.nickname,
          remark: row.remark,
          origNickname: row.origNickname ?? '',
          alias: row.alias,
          kind: 'friend',
        }),
      )
    },
  })

  const groupMembersOp = operation({
    id: 'groups.read',
    title: { en: 'Group members', zh: '微信群成员' },
    description: 'Read WeChat group member display names, remarks, nicknames, and owner status for one group chat.',
    effect: 'read',
    input: z.strictObject({ chat: wechatChatTarget.describe('WeChat group ID (e.g. 123456@chatroom) or exact group name') }),
    async run(context, { chat }) {
      const limit = Math.min(context.maxItems, 200)
      const rows = await wechatauto.readGroup(chat, { account: wechatautoAccountOf(context), limit }, context.signal)
      return {
        data: rows.slice(0, context.maxItems).map(m => ({
          id: m.id,
          name: m.name,
          nickname: m.nickname,
          remark: m.remark,
          origNickname: m.origNickname ?? '',
          owner: m.owner,
        })),
        more: rows.length >= limit,
      }
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent messages', zh: '最近消息' },
    description: 'Read recent WeChat messages of all types (text, image, sticker, voice, video, file, link, mini-program, channel, location, card, quote, merged forward, transfer, redpacket, pat, recall) from a friend or group.',
    effect: 'read',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, filehelper, or contact/group name'),
      limit: z.number().int().min(1).max(200).optional().describe('Maximum messages to return (default 50)'),
      offset: z.number().int().min(0).optional().describe('Message pagination offset'),
    }),
    async run(context, { chat, limit, offset }) {
      const maxRows = Math.min(limit ?? context.maxItems, context.maxItems, 200)
      const res = await wechatauto.listMessages(chat, {
        account: wechatautoAccountOf(context),
        limit: maxRows,
        ...(offset === undefined ? {} : { offset }),
      }, context.signal)
      return {
        data: res.items.slice(0, context.maxItems).map(m => ({
          id: m.id,
          localId: m.localId,
          shard: m.shard,
          author: m.senderName,
          senderId: m.senderId,
          fromSelf: m.fromSelf,
          text: clip(m.text, 4000),
          messageType: m.messageType,
          rawType: m.rawType,
          at: m.occurredAt,
          ...mapAutomationMessageExtras(m),
        })),
        more: res.items.length >= maxRows,
      }
    },
  })

  const mediaDownloadOp = operation({
    id: 'media.download',
    title: { en: 'Download decrypted media', zh: '解密并下载微信媒体' },
    description: 'Decrypt and export a WeChat image, SILK voice (as WAV), video, file, or merged-forward archive using wechatauto MediaDownloader.',
    effect: 'read',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, or display name'),
      localId: z.number().int().min(1).describe('Message localId returned by messages.list'),
      kind: z.enum(['auto', 'image', 'voice', 'audio', 'video', 'file', 'forward']).optional(),
      shard: z.string().max(128).optional().describe('Optional shard name from messages.list'),
      saveDir: z.string().max(512).optional().describe('Optional target directory on disk'),
      original: z.boolean().optional().describe('Download full original image via GUI when not already cached'),
    }),
    async run(context, input) {
      const res = await wechatauto.downloadMedia({
        account: wechatautoAccountOf(context),
        chat: input.chat,
        localId: input.localId,
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.shard === undefined ? {} : { shard: input.shard }),
        ...(input.saveDir === undefined ? {} : { saveDir: input.saveDir }),
        ...(input.original === undefined ? {} : { original: input.original }),
      }, context.signal)
      return {
        data: {
          path: res.path ?? null,
          exists: res.exists ?? false,
          bytes: res.bytes ?? 0,
          ...(res.manifest === undefined ? {} : { manifest: res.manifest }),
        },
      }
    },
  })

  const recalledOp = operation({
    id: 'recalled.list',
    title: { en: 'Recalled messages', zh: '防撤回消息记录' },
    description: 'Read recalled WeChat messages and preserved original text/media captured by wechatauto RecallGuard.',
    effect: 'read',
    input: z.strictObject({
      chat: wechatChatTarget.optional().describe('Optional wxid, @chatroom ID, or display name to filter'),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async run(context, { chat, limit }) {
      const maxRows = Math.min(limit ?? context.maxItems, context.maxItems, 200)
      const items = await wechatauto.listRecalled({
        account: wechatautoAccountOf(context),
        ...(chat === undefined ? {} : { chat }),
        limit: maxRows,
      }, context.signal)
      return { data: [...items.slice(0, context.maxItems)] }
    },
  })

  const momentsOp = operation({
    id: 'moments.list',
    title: { en: 'WeChat Moments', zh: '微信朋友圈' },
    description: 'Read recent WeChat Moments feed posts, likes, and comments from MomentDB (optionally downloading decrypted images).',
    effect: 'read',
    input: z.strictObject({
      limit: z.number().int().min(1).max(100).optional(),
      downloadMedia: z.boolean().optional(),
    }),
    async run(context, { limit, downloadMedia }) {
      const maxRows = Math.min(limit ?? Math.min(context.maxItems, 20), context.maxItems, 100)
      const items = await wechatauto.listMoments({
        account: wechatautoAccountOf(context),
        limit: maxRows,
        ...(downloadMedia ? { downloadMedia: true } : {}),
      }, context.signal)
      return {
        data: items.slice(0, context.maxItems).map(item => ({
          id: item.id,
          publisher: item.publisher,
          username: item.username,
          text: clip(item.text, 1000),
          at: item.at,
          images: [...item.images],
          likes: [...item.likes],
          comments: item.comments.map(c => ({ author: c.author, text: c.text })),
          ...(item.savedMedia === undefined ? {} : { savedMedia: [...item.savedMedia] }),
        })),
      }
    },
  })

  const labelsOp = operation({
    id: 'labels.list',
    title: { en: 'Contact labels', zh: '微信联系人标签' },
    description: 'List WeChat contact labels from the database or query members of a specific label.',
    effect: 'read',
    input: z.strictObject({
      label: z.string().trim().min(1).max(128).optional().describe('Optional label name to list members for'),
    }),
    async run(context, { label }) {
      const res = await wechatauto.listLabels({
        account: wechatautoAccountOf(context),
        ...(label === undefined ? {} : { label }),
      }, context.signal)
      const rec = asRecord(res)
      if (rec && Array.isArray(rec['items'])) {
        return { data: rec['items'].slice(0, context.maxItems) as JsonValue[] }
      }
      return { data: [res] }
    },
  })

  const sendMessageOp = operation({
    id: 'messages.send',
    title: { en: 'Send WeChat message', zh: '发送微信消息' },
    description: 'Send a WeChat text message via wechatauto-replica to a friend, group, or File Transfer Assistant, with optional @mention or quote reply.',
    effect: 'send',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, filehelper, or exact contact/group name'),
      text: z.string().min(1).max(4096).regex(/\S/u),
      at: z.union([wechatChatTarget, z.array(wechatChatTarget).min(1).max(20)]).optional().describe('Optional member(s) to @mention in a group chat'),
      replyTo: z.string().trim().min(1).max(256).optional().describe('Optional message snippet to quote-reply via quick_reply'),
    }),
    preview: ({ chat, text, at, replyTo }) => {
      const mention = at === undefined ? '' : ` (@${Array.isArray(at) ? at.join(', @') : at})`
      const quote = replyTo === undefined ? '' : `\n> ${replyTo}`
      return `WeChat · ${chat}${mention}${quote}\n\n${text}`
    },
    async run(context, { chat, text, at, replyTo }) {
      sendLimit.take(context.connection.id, chat, 'text')
      const res = await wechatauto.sendMessage({
        account: wechatautoAccountOf(context),
        chat,
        text,
        ...(at === undefined ? {} : { at }),
        ...(replyTo === undefined ? {} : { replyTo }),
      }, context.signal)
      return { data: res }
    },
  })

  const sendMediaOp = operation({
    id: 'messages.media',
    title: { en: 'Send files or images', zh: '发送图片或文件' },
    description: 'Send one or more local image, video, or document files to a WeChat chat via wechatauto SendFiles.',
    effect: 'send',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, filehelper, or contact/group name'),
      paths: z.array(z.string().trim().min(1).max(1024)).min(1).max(20).describe('Absolute local file paths to send'),
    }),
    preview: ({ chat, paths }) => `WeChat (files) · ${chat}\n\n${paths.join('\n')}`,
    async run(context, { chat, paths }) {
      sendLimit.take(context.connection.id, chat, 'other')
      const res = await wechatauto.sendMedia({
        account: wechatautoAccountOf(context),
        chat,
        paths,
      }, context.signal)
      return { data: { chat: res.chat, target: res.target, files: [...res.files], receipt: res.receipt } }
    },
  })

  const forwardOp = operation({
    id: 'messages.forward',
    title: { en: 'Forward message', zh: '转发微信消息' },
    description: 'Forward a chat message or favorite item to one or more WeChat recipients via wechatauto.',
    effect: 'send',
    input: z.strictObject({
      to: z.array(wechatChatTarget).min(1).max(20).describe('Recipient wxids, @chatroom IDs, or display names'),
      chat: wechatChatTarget.optional().describe('Source chat when forwarding a chat message'),
      match: z.string().trim().min(1).max(256).optional().describe('Text substring identifying the message or favorite item'),
      favorite: z.boolean().optional().describe('Set true to forward from WeChat Favorites'),
    }),
    preview: ({ to, chat, match, favorite }) => `WeChat forward -> ${to.join(', ')}${favorite ? ' (favorite)' : chat ? ` from ${chat}` : ''}${match ? `\n${match}` : ''}`,
    async run(context, { to, chat, match, favorite }) {
      sendLimit.take(context.connection.id, to[0] ?? 'forward', 'other')
      const res = await wechatauto.forwardMessage({
        account: wechatautoAccountOf(context),
        to,
        ...(chat === undefined ? {} : { chat }),
        ...(match === undefined ? {} : { match }),
        ...(favorite ? { favorite: true } : {}),
      }, context.signal)
      return { data: { to: [...res.to], receipt: res.receipt } }
    },
  })

  const patOp = operation({
    id: 'messages.pat',
    title: { en: 'Send WeChat pat', zh: '微信拍一拍' },
    description: 'Send a WeChat pat (拍一拍) in a direct or group chat via wechatauto Poke.',
    effect: 'send',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, or display name'),
    }),
    preview: ({ chat }) => `WeChat pat · ${chat}`,
    async run(context, { chat }) {
      sendLimit.take(context.connection.id, chat, 'other')
      const res = await wechatauto.pat({
        account: wechatautoAccountOf(context),
        chat,
      }, context.signal)
      return { data: res }
    },
  })

  const recallOp = operation({
    id: 'messages.recall',
    title: { en: 'Recall last message', zh: '撤回上一条消息' },
    description: 'Recall the most recently sent message in a WeChat chat via wechatauto RecallLastMessage.',
    effect: 'delete',
    input: z.strictObject({
      chat: wechatChatTarget.describe('WeChat wxid, @chatroom ID, or display name'),
    }),
    preview: ({ chat }) => `WeChat recall last message · ${chat}`,
    async run(context, { chat }) {
      const res = await wechatauto.recallLast({
        account: wechatautoAccountOf(context),
        chat,
      }, context.signal)
      return { data: res }
    },
  })

  const momentsInteractOp = operation({
    id: 'moments.interact',
    title: { en: 'Like or comment on Moments', zh: '朋友圈点赞或评论' },
    description: 'Like, unlike, or comment on a matching WeChat Moments post via wechatauto.',
    effect: 'write',
    input: z.strictObject({
      action: z.enum(['like', 'unlike', 'comment']),
      publisher: z.string().trim().min(1).max(128).optional().describe('Moments author display name or wxid'),
      keyword: z.string().trim().min(1).max(256).optional().describe('Keyword in the Moments post text'),
      text: z.string().trim().min(1).max(1024).optional().describe('Comment text (required when action is comment)'),
      replyTo: z.string().trim().min(1).max(128).optional().describe('Optional commenter name to reply to'),
    }),
    preview: ({ action, publisher, keyword, text }) => `WeChat Moments (${action})${publisher ? ` · ${publisher}` : ''}${keyword ? ` · "${keyword}"` : ''}${text ? `\n\n${text}` : ''}`,
    async run(context, input) {
      if (input.action === 'comment' && !input.text) {
        throw new IntegrationError('Comment text is required for Moments comments.', 'INTEGRATION_INVALID_INPUT')
      }
      const res = await wechatauto.interactMoment({
        account: wechatautoAccountOf(context),
        action: input.action,
        ...(input.publisher === undefined ? {} : { publisher: input.publisher }),
        ...(input.keyword === undefined ? {} : { keyword: input.keyword }),
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
      }, context.signal)
      return { data: res }
    },
  })

  const renameContactOp = operation({
    id: 'contacts.remark',
    title: { en: 'Rename contact remark', zh: '修改好友备注名' },
    description: 'Update a WeChat friend remark name via wechatauto RenameMember.',
    effect: 'write',
    input: z.strictObject({
      who: wechatChatTarget.describe('WeChat friend wxid or current display name'),
      remark: z.string().max(128).describe('New remark name'),
      allowEmpty: z.boolean().optional().describe('Allow clearing the remark when remark is empty'),
    }),
    preview: ({ who, remark }) => `WeChat remark · ${who} -> ${remark || '(clear)'}`,
    async run(context, { who, remark, allowEmpty }) {
      const res = await wechatauto.renameContact({
        account: wechatautoAccountOf(context),
        who,
        remark,
        ...(allowEmpty ? { allowEmpty: true } : {}),
      }, context.signal)
      return { data: res }
    },
  })

  const events: EventSource = {
    observe(connection, changed) {
      const saved = connection.account.trim()
      const paren = /\((wxid_[^)]+)\)$/u.exec(saved)
      const acct = paren?.[1] ?? (saved.startsWith('wxid_') ? saved : undefined)
      return wechatauto.observe(acct, changed)
    },
    triggers: [
      { id: 'message.received', title: { en: 'New WeChat message', zh: '收到微信新消息' }, fields: messageTriggerFields },
      { id: 'message.recalled', title: { en: 'WeChat message recalled', zh: '微信消息被撤回' }, fields: messageTriggerFields },
      { id: 'directory.updated', title: { en: 'WeChat groups or friends updated', zh: '微信群聊或好友名单更新' }, fields: directoryTriggerFields },
    ],
    async poll(context, cursor) {
      return pollAutomationWorkerEvents({
        mode: 'wechatauto',
        account: wechatautoAccountOf(context),
        cursor,
        signal: context.signal,
        client: wechatauto,
        mapEvent: (entry) => {
          const row = entry.data
          const at = parseTimestampMs(row.occurredAt)
          if (entry.kind === 'recalled') {
            return [{
              id: `wechatauto-recalled:${entry.seq}:${row.id}`,
              trigger: 'message.recalled',
              title: row.chatName,
              subject: row.chat,
              actor: row.senderName || row.senderId,
              at,
              data: {
                chat: row.chat,
                chatName: row.chatName,
                author: row.senderName || row.senderId,
                text: clip(row.originalText || row.text, 2000),
                messageId: row.id,
                messageType: 'recall',
              },
            }]
          }
          if (row.fromSelf) return []
          return buildAutomationInboundEvents('wechatauto', entry.seq, row, row.senderId, row.senderName, at)
        },
      })
    },
  }

  return defineApp({
    id: 'wechat',
    name: 'WeChat',
    family: 'messages',
    cost: 'own-account',
    mark: 'wechat',
    summary: {
      en: 'Local WeChat via embedded wechatauto-replica — real-time all-type messages, media decryption, groups, friends, Moments, anti-recall & replies',
      zh: '内置 wechatauto-replica 本机微信全自动接入：实时全类型消息监听、媒体解密、群聊好友、朋友圈、防撤回与自动回复',
    },
    server: { kind: 'fixed', url: 'https://local.wechat.orsus' },
    auth: [wechatautoAuth],
    operations: [
      accountOp,
      chatsOp,
      groupsOp,
      contactsOp,
      groupMembersOp,
      messagesOp,
      mediaDownloadOp,
      recalledOp,
      momentsOp,
      labelsOp,
      sendMessageOp,
      sendMediaOp,
      forwardOp,
      patOp,
      recallOp,
      momentsInteractOp,
      renameContactOp,
    ],
    events,
    presentation: {
      accent: '#07c160',
      views: [
        { id: 'chats', title: { en: 'Conversations', zh: '最近会话' }, operation: 'chats.list', input: {}, empty: { en: 'No WeChat conversations yet', zh: '暂无微信会话' } },
        { id: 'groups', title: { en: 'Groups', zh: '群聊名单' }, operation: 'groups.list', input: {}, empty: { en: 'No WeChat groups found', zh: '暂无微信群聊' } },
        { id: 'contacts', title: { en: 'Friends', zh: '好友名单' }, operation: 'contacts.list', input: {}, empty: { en: 'No WeChat friends found', zh: '暂无微信好友' } },
      ],
      results: {
        'account.get': { kind: 'items', title: 'account', details: ['wxid', 'keysLoaded', 'mode'] },
        'chats.list': { kind: 'items', title: 'name', details: ['preview', 'id'], at: 'at' },
        'groups.list': { kind: 'items', title: 'name', details: ['id', 'memberCount'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['origNickname', 'alias', 'id'] },
        'groups.read': { kind: 'items', title: 'name', details: ['origNickname', 'id'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
        'media.download': { kind: 'table' },
        'recalled.list': { kind: 'messages', author: 'revoker', text: 'original_content', at: 'revoke_time' },
        'moments.list': { kind: 'messages', author: 'publisher', text: 'text', at: 'at' },
        'labels.list': { kind: 'items', title: 'name', details: ['label_id'] },
      },
      drafts: {
        'messages.send': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.media': { kind: 'message', to: ['chat'], text: 'paths' },
        'messages.forward': { kind: 'message', to: ['to'], text: 'match' },
        'messages.pat': { kind: 'message', to: ['chat'], text: 'chat' },
      },
    },
    examples: [
      { en: 'Show all my WeChat groups and recent unread messages', zh: '查看我所有的微信群聊名单和最新消息' },
      { en: 'Summarize today\'s messages from my project WeChat group', zh: '总结今天微信项目群里的所有聊天内容' },
      { en: 'Check recent WeChat Moments and any recalled messages', zh: '查看最新微信朋友圈和被撤回的消息记录' },
    ],
    tested: 'Embedded wechatauto-replica (Windows WeChat 4.x) & JSON-RPC fixtures',
    async check(context) {
      const status = await wechatauto.status(wechatautoAccountOf(context), context.signal)
      return { account: status.account }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  2. QQ — OneBot v11 (NapCat/LLOneBot/Lagrange) + Local QQ + Official Bot   */
/* -------------------------------------------------------------------------- */

type QqMode = 'onebot' | 'local-qq' | 'bot'

function detectQqMode(context: AppContext): QqMode {
  if (context.secret('appId') && context.secret('appSecret')) return 'bot'
  if (context.secret('localQqAccount') !== undefined || context.connection.baseUrl.includes('local.qq.orsus')) return 'local-qq'
  return 'onebot'
}

const onebotEnvelope = z.object({
  status: z.string().optional(),
  retcode: z.number().optional(),
  data: z.unknown().optional(),
})

const LOOPBACK_URL = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/u

function unwrapOnebotResult(action: string, raw: z.infer<typeof onebotEnvelope>): unknown {
  if (raw.status === 'failed' || (raw.retcode !== undefined && raw.retcode !== 0)) {
    throw new IntegrationError(`OneBot action ${action} failed (retcode ${String(raw.retcode ?? 'unknown')})`, 'INTEGRATION_FAILED')
  }
  return raw.data ?? raw
}

function createOnebotCaller() {
  const discoveredByConnection = new Map<string, LocalOneBotEndpoint>()
  return async function onebotCall(
    context: AppContext,
    action: string,
    params?: Readonly<Record<string, JsonValue>>,
  ): Promise<unknown> {
    const explicitToken = context.secret('onebotToken')?.trim() || undefined
    const cached = discoveredByConnection.get(context.connection.id)
    if (cached !== undefined && LOOPBACK_URL.test(context.connection.baseUrl)) {
      try {
        const raw = onebotEnvelope.parse(
          await callDiscoveredLoopbackOneBot(cached.baseUrl, action, params, explicitToken ?? cached.token, context.signal),
        )
        return unwrapOnebotResult(action, raw)
      } catch (err: unknown) {
        if (err instanceof IntegrationError && err.problem === 'unreachable') {
          discoveredByConnection.delete(context.connection.id)
        } else {
          throw err
        }
      }
    }
    try {
      const raw = await context.http.json(onebotEnvelope, {
        method: params === undefined ? 'GET' : 'POST',
        path: action,
        ...(params === undefined ? {} : { json: params }),
      })
      return unwrapOnebotResult(action, raw)
    } catch (error: unknown) {
      if (
        error instanceof IntegrationError
        && (error.problem === 'unreachable' || (error.problem === 'signed-out' && explicitToken === undefined))
        && LOOPBACK_URL.test(context.connection.baseUrl)
      ) {
        const discovered = await probeActiveLocalOneBot({
          preferredUrl: context.connection.baseUrl,
          expectedUserId: savedQqNumber(context.connection.account),
          explicitToken,
          signal: context.signal,
        })
        if (discovered !== undefined) {
          const raw = onebotEnvelope.parse(
            await callDiscoveredLoopbackOneBot(discovered.baseUrl, action, params, explicitToken ?? discovered.token, context.signal),
          )
          if (discoveredByConnection.size >= 64) {
            const oldest = discoveredByConnection.keys().next().value
            if (oldest !== undefined) discoveredByConnection.delete(oldest)
          }
          discoveredByConnection.set(context.connection.id, discovered)
          return unwrapOnebotResult(action, raw)
        }
      }
      throw error
    }
  }
}

function parseNumericQqId(raw: string): number {
  const stripped = raw.replace(/^(?:qq:)?(?:group|private):/u, '')
  const num = Number(stripped)
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new IntegrationError(`Expected numeric QQ user or group ID, received "${raw}"`, 'INTEGRATION_INVALID_INPUT')
  }
  return num
}

/**
 * Normalize a OneBot v11 `get_group_member_list` response payload into a bounded member page.
 * @param data - raw OneBot `get_group_member_list` response value.
 * @param maxItems - maximum items to include in the returned page.
 * @returns normalized group member rows and pagination flag.
 */
function mapOnebotGroupMemberPage(
  data: unknown,
  maxItems: number,
): { readonly data: Record<string, JsonValue>[]; readonly more: boolean } {
  const arr = Array.isArray(data) ? data : []
  const rows = arr.slice(0, maxItems).flatMap((raw) => {
    const row = asRecord(raw)
    const uid = asStr(row?.['user_id'])
    if (uid === '') return []
    const card = asStr(row?.['card'])
    const nickname = asStr(row?.['nickname'])
    return [{ id: uid, name: card || nickname || uid, nickname, card, role: asStr(row?.['role']) || 'member' }]
  })
  return { data: rows, more: arr.length > maxItems }
}

function buildQqApp(
  hostOf: LocalMessageHostResolver,
  qqTokenCache: QqBotTokenCache,
  qqGateway: QqBotGatewaySupervisor,
  qqauto?: QqautoClient,
): AppDefinition {
  const activeQqauto = (): QqautoClient | undefined => (qqauto?.isSupportedPlatform() ? qqauto : undefined)
  const qqBotHeaders = (context: AppContext) => qqTokenCache.getHeaders(context)
  const onebotCall = createOnebotCaller()
  const replies = new QqReplySequence()
  const reply = (messageId: string) => ({ messageId, seq: replies.next(messageId) })
  type ProbedLocalOneBot = LocalOneBotEndpoint & { readonly userId?: string; readonly nickname?: string }
  let unavailable: { readonly checkedAt: number; readonly account: string | undefined } | undefined
  const findAutoLocalOneBot = async (context: AppContext): Promise<ProbedLocalOneBot | undefined> => {
    context.signal.throwIfAborted()
    const account = qqAccount(context)
    if (context.connection.account && !account) return undefined
    if (unavailable && unavailable.account === account && Date.now() - unavailable.checkedAt < 5000) return undefined
    const endpoint = await probeActiveLocalOneBot({ expectedUserId: account, signal: context.signal })
    context.signal.throwIfAborted()
    unavailable = endpoint ? undefined : { checkedAt: Date.now(), account }
    return endpoint
  }
  const autoOnebotAction = async (
    ep: LocalOneBotEndpoint,
    action: string,
    params: Readonly<Record<string, JsonValue>> | undefined,
    signal: AbortSignal,
  ): Promise<unknown> => {
    const raw = onebotEnvelope.parse(await callDiscoveredLoopbackOneBot(ep.baseUrl, action, params, ep.token, signal))
    return unwrapOnebotResult(action, raw)
  }

  const officialBotAuth: AuthMethod = {
    id: 'bot',
    label: { en: 'QQ Official Bot v2', zh: 'QQ 官方机器人 v2' },
    kind: 'fields',
    fields: [
      field('appId', 'AppID', 'AppID'),
      field('appSecret', 'AppSecret', '应用密钥 AppSecret', { kind: 'secret' }),
    ],
    help: {
      en: [
        '1. Open q.qq.com, pick your bot, and copy its AppID and AppSecret from the development settings.',
        '2. Turn on "Watch for changes" on the app page to receive messages. Orsus keeps a connection to QQ open while it runs; no public address is needed.',
        '3. QQ limits how often a bot may write and reply, and recall works for two minutes.',
      ].join('\n'),
      zh: [
        '1. 打开 QQ 开放平台（q.qq.com），在机器人的开发设置里复制 AppID 和 AppSecret。',
        '2. 在应用页面打开「关注新消息」才能收到消息。Orsus 运行时保持与 QQ 的连接，不需要公网地址。',
        '3. QQ 限制机器人发送和回复的次数，撤回只在两分钟内有效。',
      ].join('\n'),
    },
    authorize: request => request,
  }

  const localQqAuth: AuthMethod = {
    id: 'local-qq',
    watchOnConnect: values => activeQqauto() !== undefined ? true : values['desktopPreview'] === 'enabled',
    label: { en: 'Local QQ on this computer (Silent, Recommended)', zh: '一键连接本机 QQ（静默模式，推荐）' },
    kind: 'fields',
    get fields(): readonly AuthField[] {
      const qa = activeQqauto()
      const qaDisc = qa?.discovered()
      const qaAccounts = qaDisc?.accounts ?? []
      const qaReady = qaAccounts.length > 0 ? qaAccounts.map(a => a.uin) : (qa?.discoveredAccounts() ?? [])
      const info = hostOf().discovered?.()
      const ready = qaReady.length > 0 ? qaReady : (info?.qqAccounts ?? [])
      const liveSync = qaReady.length > 0
        ? (qaAccounts[0]?.liveSync ?? 'active')
        : info?.qqLiveSync
      const suffix = liveSync === undefined ? '' : `|liveSync=${liveSync}`
      return [
        field('localQqAccount', 'QQ number filter (optional)', 'QQ 号筛选（留空读取全部）', {
          required: false,
          placeholder: ready.length > 0 ? `orsus-ready:${ready[0]}${suffix}` : '123456789',
        }),
        ...(qa !== undefined ? [] : desktopFields(hostOf)),
      ]
    },
    help: {
      en: 'Sign in to QQ on this computer. On Windows NTQQ, Orsus automatically reads local conversations, groups, friends, and live messages in read-only mode without modifying QQ.',
      zh: '请先在本机登录电脑版 QQ（NTQQ）。Orsus 自动以只读方式实时同步最近会话、群聊、好友与全类型消息，无需修改 QQ 安装目录或额外配置。',
    },
    authorize: request => request,
  }

  const onebotAuth: AuthMethod = {
    id: 'onebot',
    label: { en: 'NapCat / OneBot Bridge (Custom Address)', zh: 'NapCat / OneBot 桥接（自定义地址）' },
    kind: 'fields',
    fields: [
      field('onebotToken', 'Access Token (optional)', 'Access Token（可选，未设鉴权留空）', { kind: 'secret', required: false }),
      field('watch', 'Groups/friends to poll (optional, * for all)', '轮询群聊/好友（留空或 * 监听全部）', { required: false, placeholder: '*' }),
    ],
    help: {
      en: [
        '1. Run headless NapCatQQ, LLOneBot (PMHQ), or Lagrange.OneBot silently in the background with OneBot v11 HTTP enabled (default 127.0.0.1:3000; Orsus automatically probes 3000, 3001, 3002, 5700, 5701, and 30000).',
        '2. Leave the access token empty if local loopback auth is not set.',
        'These bridges are third-party software; Orsus neither ships nor checks them. QQ may restrict accounts that use them.',
      ].join('\n'),
      zh: [
        '1. 在后台静默运行 NapCatQQ、LLOneBot（PMHQ）或 Lagrange.OneBot 并开启 OneBot v11 HTTP 服务（默认 127.0.0.1:3000；Orsus 自动探测 3000 / 3001 / 3002 / 5700 / 5701 / 30000 端口）。',
        '2. 未设置访问密钥时留空直接点击连接即可，支持实时接收消息、完整历史、群聊好友名单及静默自动发送。',
        '这类桥接程序由第三方开发，Orsus 不提供也未检验；QQ 可能限制使用它们的账号。',
      ].join('\n'),
    },
    authorize(request, values) {
      const tok = values['onebotToken']
      if (!tok) return request
      return { ...request, headers: { ...request.headers, authorization: `Bearer ${tok}` } }
    },
  }

  async function checkQq(context: AppContext): Promise<ChatAccount> {
    const mode = detectQqMode(context)
    if (mode === 'bot') {
      await qqBotHeaders(context)
      return { account: required(context, 'appId') }
    }
    if (mode === 'local-qq') {
      const ep = await findAutoLocalOneBot(context)
      if (ep?.userId) {
        const account = ep.nickname ? `${ep.nickname} (${ep.userId})` : ep.userId
        return { account, liveSync: 'active-onebot', stockQqRunning: false }
      }
      const qa = activeQqauto()
      let qqautoErr: Error | undefined
      if (qa !== undefined) {
        try {
          const st = await qa.status(qqAccount(context), context.signal)
          return {
            account: st.account,
            uin: st.uin,
            nickname: st.nickname,
            keysLoaded: st.keysLoaded,
            dbTotal: st.dbTotal,
            qqRunning: st.qqRunning,
            listening: st.listening,
            liveSync: st.liveSync,
            ...(st.latestMessageAt === null ? {} : { latestMessageAt: st.latestMessageAt }),
          }
        } catch (err: unknown) {
          context.signal.throwIfAborted()
          qqautoErr = err instanceof Error ? err : new IntegrationError(String(err), 'INTEGRATION_FAILED')
        }
      }
      const host = hostOf()
      const desktop = await desktopSnapshot(host, 'qq', context)
      if (desktop) return previewStatus(desktop)
      const requested = qqAccount(context)
      const accounts = host.discovered?.().qqAccounts ?? []
      const acct = requested || (accounts.length === 1 ? accounts[0] : undefined)
      const liveDiag = await host.diagnoseQqLive?.(acct)
      const available = liveDiag?.liveSync === 'active-bridge' || liveDiag?.liveSync === 'history-only'
      const convs = host.runtime ? await listLocalQqConversations(host, requested, 10) : []
      if (!available && convs.length === 0) {
        if (qqautoErr !== undefined) throw qqautoErr
        throw new IntegrationError('Local QQ has no readable conversations.', 'INTEGRATION_FAILED', {
          problem: 'unreachable',
          local: { en: 'Sign in to desktop QQ and reconnect after the local reader is available.', zh: '未读到 QQ 会话。请确认电脑 QQ 已登录且本机读取器可用。' },
        })
      }
      const account = acct ? `QQ ${acct}` : `Local QQ (${convs.length} chats)`
      return { account, ...qqDiagJson(liveDiag), ...(convs[0]?.lastAt ? { latestMessageAt: convs[0].lastAt } : {}) }
    }
    const data = asRecord(await onebotCall(context, 'get_login_info'))
    const uid = asStr(data?.['user_id'])
    const nick = asStr(data?.['nickname'])
    if (uid === '' && nick === '') throw new IntegrationError('Invalid OneBot get_login_info answer', 'INTEGRATION_BAD_ANSWER')
    return { account: nick !== '' && uid !== '' ? `${nick} (${uid})` : (uid || nick) }
  }

  function mapOnebotGroups(data: unknown): {
    readonly id: string
    readonly groupId: string
    readonly name: string
    readonly memberCount: number
  }[] {
    const arr = Array.isArray(data) ? data : []
    return arr.flatMap((raw) => {
      const row = asRecord(raw)
      const gid = asStr(row?.['group_id'])
      if (gid === '') return []
      return [{
        id: `group:${gid}`,
        groupId: gid,
        name: asStr(row?.['group_name']) || `Group ${gid}`,
        memberCount: Number(row?.['member_count'] ?? 0) || 0,
      }]
    })
  }

  function mapOnebotFriends(data: unknown): {
    readonly id: string
    readonly userId: string
    readonly name: string
    readonly nickname: string
    readonly remark: string
  }[] {
    const arr = Array.isArray(data) ? data : []
    return arr.flatMap((raw) => {
      const row = asRecord(raw)
      const uid = asStr(row?.['user_id'])
      if (uid === '') return []
      const nickname = asStr(row?.['nickname'])
      const remark = asStr(row?.['remark'])
      return [{ id: `private:${uid}`, userId: uid, name: remark || nickname || uid, nickname, remark }]
    })
  }

  function onebotAttachments(message: unknown) {
    if (!Array.isArray(message)) return []
    return message.flatMap((segment) => {
      const row = asRecord(segment)
      const type = asStr(row?.['type'])
      if (!['image', 'record', 'video', 'file', 'mface'].includes(type)) return []
      const data = asRecord(row?.['data'])
      if (!data) return []
      const kind = type === 'record' ? 'audio' : type === 'mface' ? 'sticker' : type
      const file = asStr(data['name']) || asStr(data['file'])
      const name = file && !/^(?:base64|https?|file):/iu.test(file) ? file.split(/[\\/]/u).at(-1) || null : null
      const mediaId = asStr(data['file_id'])
      return [{ kind, name, ...(mediaId ? { mediaId } : {}), state: 'reference' }]
    })
  }

  function mapOnebotMessages(data: unknown): Message[] {
    const rec = asRecord(data)
    const list = Array.isArray(data) ? data : Array.isArray(rec?.['messages']) ? rec['messages'] : []
    return list.flatMap((raw) => {
      const row = asRecord(raw)
      if (row === undefined) return []
      const mid = asStr(row['message_id'] ?? row['message_seq'])
      if (mid === '') return []
      const sender = asRecord(row['sender']) ?? {}
      const self = asStr(row['self_id'])
      const author = asStr(sender['card'] ?? sender['nickname'] ?? row['user_id']) || 'QQ'
      const attachments = onebotAttachments(row['message'])
      const decoded = decodeOneBotMessage(row['message'], typeof row['raw_message'] === 'string' ? row['raw_message'] : undefined)
      return [{
        id: mid,
        author,
        text: clip(decoded.text, 2000),
        messageType: decoded.messageType,
        at: chatTimestamp(row['time']),
        ...(attachments.length ? { attachments } : {}),
        ...(decoded.replyTo ? { quotedMessageId: decoded.replyTo } : {}),
        ...(row['post_type'] === 'message_sent' || (self !== '' && asStr(row['user_id'] ?? sender['user_id']) === self) ? { own: true } : {}),
      }]
    })
  }

  async function recentOnebotChats(context: AppContext, endpoint: LocalOneBotEndpoint) {
    let result: unknown
    try {
      result = await autoOnebotAction(endpoint, 'get_recent_contact', { count: Math.min(100, context.maxItems) }, context.signal)
    } catch (error: unknown) {
      context.signal.throwIfAborted()
      // OneBot providers without this extension still expose their group and friend lists.
      if (error instanceof IntegrationError && (error.problem === 'rejected' || error.problem === undefined)) return undefined
      throw error
    }
    if (!Array.isArray(result)) return undefined
    const seen = new Set<string>()
    const chats = result.flatMap((raw) => {
      const row = asRecord(raw)
      const kind = Number(row?.['chatType'])
      const peer = asStr(row?.['peerUin'])
      if (!row || (kind !== 1 && kind !== 2) || !/^[1-9]\d*$/u.test(peer) || !Number.isSafeInteger(Number(peer))) return []
      const id = (kind === 2 ? 'group:' : 'private:') + peer
      const last = asRecord(row['lastestMsg'] ?? row['latestMsg'])
      const message = last && mapOnebotMessages([last])[0]
      const preview = message?.text ?? asStr(last?.['raw_message'])
      const at = message?.at || chatTimestamp(row['msgTime'])
      return [{ id, name: asStr(row['peerName']) || peer, at, preview: clip(preview, 160) }]
    }).sort((a, b) => b.at.localeCompare(a.at)).filter((item) => {
      if (seen.has(item.id)) return false
      seen.add(item.id)
      return true
    })
    return chats.length || !result.length ? chats : undefined
  }

  async function listOnebotGroups(context: AppContext) {
    return mapOnebotGroups(await onebotCall(context, 'get_group_list'))
  }

  async function listOnebotFriends(context: AppContext) {
    return mapOnebotFriends(await onebotCall(context, 'get_friend_list'))
  }

  async function onebotDirectory(context: AppContext, endpoint?: LocalOneBotEndpoint) {
    return endpoint
      ? Promise.all([
        autoOnebotAction(endpoint, 'get_group_list', undefined, context.signal).then(mapOnebotGroups),
        autoOnebotAction(endpoint, 'get_friend_list', undefined, context.signal).then(mapOnebotFriends),
      ])
      : Promise.all([listOnebotGroups(context), listOnebotFriends(context)])
  }

  async function readOnebotHistory(
    context: AppContext, chat: string, endpoint?: LocalOneBotEndpoint, limit = context.maxItems,
  ): Promise<Message[]> {
    const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
    const numericId = parseNumericQqId(chat)
    const action = isGroup ? 'get_group_msg_history' : 'get_friend_msg_history'
    const count = Math.min(limit, 50)
    const params = isGroup ? { group_id: numericId, count } : { user_id: numericId, count }
    const data = endpoint
      ? await autoOnebotAction(endpoint, action, params, context.signal)
      : await onebotCall(context, action, params)
    const messages = mapOnebotMessages(data)
    return endpoint ? messages.sort((a, b) => b.at.localeCompare(a.at)) : messages
  }

  async function onebotSummaries(context: AppContext, endpoint: LocalOneBotEndpoint, directory: readonly ChatRow[]) {
    const rows = directory.slice(0, context.maxItems).map(({ id, name }) => ({ id, name, at: '', preview: '' }))
    const remaining = rows.values()
    const read = async (): Promise<void> => {
      for (const item of remaining) {
        context.signal.throwIfAborted()
        try {
          const [last] = await readOnebotHistory(context, item.id, endpoint, 1)
          if (last) {
            item.at = last.at
            item.preview = clip(last.text, 160)
          }
        } catch (error: unknown) {
          context.signal.throwIfAborted()
          // Some bridges list contacts whose history they cannot read. Keep their dates empty.
          if (!(error instanceof IntegrationError) || (error.problem && error.problem !== 'rejected')) throw error
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(rows.length, 4) }, read))
    return { data: rows.sort((a, b) => b.at.localeCompare(a.at)), more: directory.length > rows.length }
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active QQ connection (OneBot v11, local QQ bridge, or Official Bot) and return its account identifier.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      return { data: [{ ...(await checkQq(context)), mode: detectQqMode(context) }] }
    },
  })

  const qqLiveSyncOp = operation({
    id: 'live.sync',
    title: { en: 'Activate live silent QQ sync', zh: '开启 QQ 实时静默同步' },
    description: 'Automatically switch from stock desktop QQ to the silent NTQQ bridge copy, launch the bridge, focus login, or rescan.',
    effect: 'write',
    input: z.strictObject({
      action: z.enum(['switch-qq-bridge', 'start-qq-bridge', 'focus-qq-login', 'resync']),
    }),
    preview: ({ action }) => `QQ live sync · ${action}`,
    async run(context, { action }) {
      const acct = qqAccount(context) || hostOf().discovered?.().qqAccounts[0] || undefined
      const diag = await hostOf().runQqLiveAction?.(action, acct)
      return { data: diag === undefined ? { liveSync: 'history-only', stockQqRunning: false } : qqDiagJson(diag) }
    },
  })

  const chatsOp = operation({
    id: 'chats.list',
    title: { en: 'Recent QQ conversations', zh: 'QQ 最近会话' },
    description: 'List local QQ conversations and available previews. A Windows preview ID is read-only.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectQqMode(context)
      if (mode === 'bot') return { data: [] }
      const endpoint = mode === 'local-qq' ? await findAutoLocalOneBot(context) : undefined
      if (mode === 'local-qq' && !endpoint) {
        const qa = activeQqauto()
        if (qa !== undefined) {
          return listAutomationChats(qa, context, qqAccount(context))
        }
        const desktop = await desktopSnapshot(hostOf(), 'qq', context)
        if (desktop) return desktopRows(desktop, context.maxItems)
        const chats = await listLocalQqConversations(hostOf(), qqAccount(context), context.maxItems)
        return { data: chats.slice(0, context.maxItems).map(item => ({
          id: item.id, name: item.name, preview: item.lastText ?? '', at: item.lastAt ?? '',
        })) }
      }
      const recent = endpoint && await recentOnebotChats(context, endpoint)
      if (recent) return { data: recent.slice(0, context.maxItems), more: recent.length >= context.maxItems }
      const [groups, friends] = await onebotDirectory(context, endpoint)
      const directory = [...groups, ...friends]
      if (endpoint) return onebotSummaries(context, endpoint, directory)
      return { data: directory.slice(0, context.maxItems).map(({ id, name }) => ({ id, name, at: '', preview: '' })) }
    },
  })

  /**
   * Resolve a QQ directory listing via explicit OneBot or an auto-discovered local OneBot endpoint when available.
   * @param context - integration operation execution context.
   * @param mode - detected QQ connection mode.
   * @param listExplicit - fetcher used in explicit `'onebot'` mode.
   * @param autoAction - OneBot action name invoked when `'local-qq'` discovers a local endpoint.
   * @param mapAuto - mapper applied to the raw auto-OneBot response.
   * @returns paged directory result when handled by OneBot, or `undefined` to continue local/bot fallbacks.
   */
  async function tryListQqOnebotDirectory<TRow extends Record<string, JsonValue>>(
    context: AppContext,
    mode: QqMode,
    listExplicit: (ctx: AppContext) => Promise<readonly TRow[]>,
    autoAction: string,
    mapAuto: (raw: unknown) => readonly TRow[],
  ): Promise<{ readonly data: TRow[]; readonly more: boolean } | undefined> {
    if (mode === 'onebot') {
      const rows = await listExplicit(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    }
    if (mode === 'local-qq') {
      const ep = await findAutoLocalOneBot(context)
      if (ep !== undefined) {
        const rows = mapAuto(await autoOnebotAction(ep, autoAction, undefined, context.signal))
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      }
    }
    return undefined
  }

  const groupsOp = operation({
    id: 'groups.list',
    title: { en: 'QQ groups', zh: 'QQ 群聊名单' },
    description: 'List all QQ groups with real-time group names and member counts.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectQqMode(context)
      const onebotRes = await tryListQqOnebotDirectory(context, mode, listOnebotGroups, 'get_group_list', mapOnebotGroups)
      if (onebotRes !== undefined) return onebotRes
      if (mode === 'local-qq') {
        const qa = activeQqauto()
        if (qa !== undefined) {
          return listPagedAutomationRows(
            context,
            qqAccount(context),
            undefined,
            (opts, sig) => qa.listGroups(opts, sig),
            g => ({
              id: g.id,
              groupId: g.groupId,
              name: g.name,
              memberCount: g.memberCount,
            }),
          )
        }
        const convs = await listLocalQqConversations(hostOf(), qqAccount(context), Math.max(context.maxItems, 200))
        const groups = convs.filter(c => c.kind === 'group').map(c => ({ id: c.id, groupId: c.id.replace(/^qq:group:/u, ''), name: c.name, memberCount: 0 }))
        return { data: groups.slice(0, context.maxItems) }
      }
      try {
        const headers = await qqBotHeaders(context)
        const guilds = await context.http.json(
          z.array(z.object({ id, name: z.string(), member_count: z.number().optional() })),
          { path: 'users/@me/guilds', headers },
        )
        return {
          data: guilds.slice(0, context.maxItems).map(g => ({
            id: `guild:${g.id}`,
            groupId: g.id,
            name: g.name,
            memberCount: g.member_count ?? 0,
          })),
        }
      } catch (error: unknown) {
        // A bot without the guild permission still works in groups and private chats.
        if (error instanceof IntegrationError && (error.problem === 'forbidden' || error.problem === 'rejected')) return { data: [] }
        throw error
      }
    },
  })

  const contactsOp = operation({
    id: 'contacts.list',
    title: { en: 'QQ friends', zh: 'QQ 好友名单' },
    description: 'List all QQ friends with real-time remarks and nicknames.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectQqMode(context)
      const onebotRes = await tryListQqOnebotDirectory(context, mode, listOnebotFriends, 'get_friend_list', mapOnebotFriends)
      if (onebotRes !== undefined) return onebotRes
      if (mode === 'local-qq') {
        const qa = activeQqauto()
        if (qa !== undefined) {
          return listPagedAutomationRows(
            context,
            qqAccount(context),
            undefined,
            (opts, sig) => qa.listContacts(opts, sig),
            f => ({
              id: f.id,
              userId: f.userId,
              name: f.name,
              remark: f.remark,
              nickname: f.nickname,
              origNickname: f.origNickname,
            }),
          )
        }
        const convs = await listLocalQqConversations(hostOf(), qqAccount(context), Math.max(context.maxItems, 200))
        const friends = convs.filter(c => c.kind === 'friend').map(c => ({ id: c.id, userId: c.id.replace(/^qq:private:/u, ''), name: c.name, nickname: c.name, remark: '' }))
        return { data: friends.slice(0, context.maxItems) }
      }
      return { data: [] }
    },
  })

  const groupMembersOp = operation({
    id: 'groups.members',
    title: { en: 'QQ group members', zh: 'QQ 群成员名单' },
    description: 'List members of one QQ group via local NTQQ (qqauto) or OneBot v11 including friend remarks, group cards, nicknames, and roles.',
    effect: 'read',
    input: z.strictObject({ chat: qqChatTarget.describe('QQ group ID (e.g. group:123456 or 123456) or group name') }),
    async run(context, { chat }) {
      const mode = detectQqMode(context)
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context)
        if (ep !== undefined) {
          const data = await autoOnebotAction(ep, 'get_group_member_list', { group_id: parseNumericQqId(chat) }, context.signal)
          return mapOnebotGroupMemberPage(data, context.maxItems)
        }
        const qa = activeQqauto()
        if (qa !== undefined) {
          const limit = Math.min(context.maxItems, 200)
          const rows = await qa.listGroupMembers(chat, { account: qqAccount(context), limit }, context.signal)
          return {
            data: rows.slice(0, context.maxItems).map(m => ({
              id: m.id,
              userId: m.userId,
              name: m.name,
              remark: m.remark,
              card: m.card,
              nickname: m.nickname,
              origNickname: m.origNickname,
              role: m.role,
            })),
            more: rows.length >= limit,
          }
        }
        throw new IntegrationError('QQ group member listing requires local NTQQ (qqauto) or OneBot v11 bridge mode.', 'INTEGRATION_NOT_ALLOWED')
      }
      if (mode !== 'onebot') {
        throw new IntegrationError('QQ group member listing requires local NTQQ (qqauto) or OneBot v11 bridge mode.', 'INTEGRATION_NOT_ALLOWED')
      }
      const data = await onebotCall(context, 'get_group_member_list', { group_id: parseNumericQqId(chat) })
      return mapOnebotGroupMemberPage(data, context.maxItems)
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent QQ messages', zh: 'QQ 历史消息' },
    description: 'Read complete historical and latest QQ messages (all message types) for a group (`group:<id>`) or friend (`private:<id>`).',
    effect: 'read',
    input: z.strictObject({ chat: qqChatTarget.describe('group:<id>, private:<id>, qq:group:<id>, or group/friend name') }),
    async run(context, { chat }) {
      const mode = detectQqMode(context)
      if (mode === 'onebot') {
        const rows = await readOnebotHistory(context, chat)
        return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
      }
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context)
        if (ep !== undefined) {
          return { data: (await readOnebotHistory(context, chat, ep)).slice(0, context.maxItems) }
        }
        const qa = activeQqauto()
        if (qa !== undefined) {
          const limit = Math.min(context.maxItems, 200)
          const res = await qa.listMessages(chat, { account: qqAccount(context), limit }, context.signal)
          return {
            data: res.items.slice(0, context.maxItems).map(m => ({
              id: m.id,
              author: m.author,
              text: clip(m.text, 4000),
              messageType: m.messageType,
              at: m.at,
              own: m.own,
              ...mapAutomationMessageExtras(m),
            })),
            more: res.items.length >= limit,
          }
        }
        const desktop = await desktopSnapshot(hostOf(), 'qq', context)
        if (desktop) return desktopRows(desktop, context.maxItems, chat)
        const rows = await listLocalQqMessages(hostOf(), chat, qqAccount(context), context.maxItems)
        return { data: rows.slice(0, context.maxItems) }
      }
      if (qqGateway.status(context.connection.id) === undefined) {
        throw new IntegrationError('A QQ bot only sees messages that arrive while it is watched.', 'INTEGRATION_NOT_ALLOWED', {
          local: {
            en: 'A QQ bot keeps no history. Turn on "Watch for changes"; messages arriving from then on appear here.',
            zh: 'QQ 机器人读不到历史消息。请打开「关注新消息」，之后收到的消息会显示在这里。',
          },
        })
      }
      const recent = qqGateway.listRecentMessages(context.connection.id, chat, context.maxItems)
      return {
        data: recent.map(row => ({
          id: row.id,
          author: row.authorName ?? row.author,
          text: row.text,
          messageType: row.messageType,
          at: row.isoAt,
          ...(row.quotedMessageId === undefined ? {} : { quotedMessageId: row.quotedMessageId }),
        })),
      }
    },
  })

  const mediaDownloadOp = operation({
    id: 'media.download',
    title: { en: 'Resolve or download QQ media', zh: '获取或下载 QQ 媒体文件' },
    description: 'Resolve the local cached file path (or download remote image/sticker to disk) for a QQ message returned by messages.list.',
    effect: 'read',
    input: z.strictObject({
      chat: qqChatTarget.describe('QQ group:<id>, private:<id>, or group/friend name'),
      messageId: id.max(512).regex(/^\S+$/u).describe('Message id returned by messages.list'),
      saveDir: z.string().max(512).optional().describe('Optional local directory for downloaded files'),
    }),
    async run(context, input) {
      const qa = activeQqauto()
      if (qa === undefined || qa.downloadMedia === undefined) {
        throw new IntegrationError('QQ media download requires Windows NTQQ (qqauto) mode.', 'INTEGRATION_NOT_ALLOWED')
      }
      const res = await qa.downloadMedia({
        account: qqAccount(context),
        chat: input.chat,
        messageId: input.messageId,
        ...(input.saveDir === undefined ? {} : { saveDir: input.saveDir }),
      }, context.signal)
      return {
        data: {
          path: res.path ?? null,
          exists: res.exists ?? false,
          bytes: res.bytes ?? 0,
          ...(res.kind === undefined ? {} : { kind: res.kind }),
          ...(res.name === undefined ? {} : { name: res.name }),
          ...(res.url === undefined ? {} : { url: res.url }),
        },
      }
    },
  })

  const sendMessageOp = operation({
    id: 'messages.send',
    title: { en: 'Send QQ message', zh: '发送 QQ 消息' },
    description: 'Proactively send a QQ group (`group:<id>`) or private (`private:<id>`) message via QQ Official Bot v2 (text or Markdown) or OneBot v11.',
    effect: 'send',
    input: z.strictObject({
      chat: target.describe('group:<id>, private:<id>, QQ number, or Official Bot openid'),
      text: z.string().min(1).max(4000).regex(/\S/u),
      messageId: id.max(512).regex(/^\S+$/u).optional().describe('Optional original message ID for passive reply'),
      referenceMessageId: id.max(512).regex(/^\S+$/u).optional().describe('Optional quoted message ID'),
      markdown: z.boolean().optional().describe('Send using QQ Bot v2 Markdown format (msg_type: 2)'),
    }),
    preview: ({ chat, text }) => `QQ · ${chat}\n\n${text}`,
    async run(context, { chat, text, messageId, referenceMessageId, markdown }) {
      const mode = detectQqMode(context)
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context)
        if (ep !== undefined) {
          const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
          const numericId = parseNumericQqId(chat)
          const body = messageId ? `[CQ:reply,id=${messageId}]${text}` : text
          const data = asRecord(await autoOnebotAction(
            ep,
            isGroup ? 'send_group_msg' : 'send_private_msg',
            isGroup ? { group_id: numericId, message: body } : { user_id: numericId, message: body },
            context.signal,
          ))
          return { data: { chat, receipt: asStr(data?.['message_id']) || 'sent' } }
        }
        throw new IntegrationError('Local QQ capture mode is read-only. Start local NapCat/LLOneBot or switch to QQ Official Bot v2 to send QQ messages.', 'INTEGRATION_NOT_ALLOWED')
      }
      if (mode === 'bot') {
        const route = qqBotRoute(chat)
        const receipt = await context.http.json(z.object({ id }), {
          headers: await qqBotHeaders(context),
          method: 'POST',
          path: route.path,
          params: { chat: route.id },
          json: buildQqBotMessagePayload(route, {
            text,
            ...(markdown === undefined ? {} : { markdown }),
            ...(messageId === undefined ? {} : { reply: reply(messageId) }),
            ...(referenceMessageId === undefined ? {} : { referenceMessageId }),
          }),
        })
        return { data: { chat, receipt: receipt.id } }
      }
      const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
      const numericId = parseNumericQqId(chat)
      const body = messageId ? `[CQ:reply,id=${messageId}]${text}` : text
      const data = asRecord(await onebotCall(
        context,
        isGroup ? 'send_group_msg' : 'send_private_msg',
        isGroup ? { group_id: numericId, message: body } : { user_id: numericId, message: body },
      ))
      return { data: { chat, receipt: asStr(data?.['message_id']) || 'sent' } }
    },
  })

  const sendMediaOp = operation({
    id: 'messages.media',
    title: { en: 'Send QQ image, voice, video or file', zh: '发送 QQ 图片/语音/视频/文件' },
    description: 'Upload and send rich media to a QQ user or group via Official Bot v2 or OneBot v11.',
    effect: 'send',
    input: z.strictObject({
      chat: target.describe('group:<id>, private:<id>, or Official Bot openid'),
      mediaType: z.enum(['image', 'video', 'voice', 'file']),
      url: z.url({ protocol: /^https?$/u }).max(2048).describe('Web address of the file'),
      caption: z.string().max(1000).optional(),
      messageId: id.max(512).regex(/^\S+$/u).optional(),
    }),
    preview: ({ chat, mediaType, url }) => `QQ (${mediaType}) · ${chat}\n\n${url}`,
    async run(context, { chat, mediaType, url, caption, messageId }) {
      const mode = detectQqMode(context)
      if (mode === 'local-qq') {
        throw new IntegrationError('Local QQ capture mode is read-only.', 'INTEGRATION_NOT_ALLOWED')
      }
      const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
      if (mode === 'bot') {
        const receipt = await sendQqBotMedia(context, await qqBotHeaders(context), {
          chat,
          mediaType,
          url,
          ...(caption === undefined ? {} : { caption }),
          ...(messageId === undefined ? {} : { reply: reply(messageId) }),
        })
        return { data: { chat, mediaType, receipt } }
      }
      const numericId = parseNumericQqId(chat)
      const cqKind = mediaType === 'voice' ? 'record' : mediaType
      // Message segments, unlike CQ text, cannot be extended by the content of the address or the caption.
      const body: JsonValue[] = [
        { type: cqKind, data: { file: url } },
        ...(caption === undefined ? [] : [{ type: 'text', data: { text: caption } }]),
      ]
      const data = asRecord(await onebotCall(
        context,
        isGroup ? 'send_group_msg' : 'send_private_msg',
        isGroup ? { group_id: numericId, message: body } : { user_id: numericId, message: body },
      ))
      return { data: { chat, mediaType, receipt: asStr(data?.['message_id']) || 'sent' } }
    },
  })

  const recallOp = operation({
    id: 'messages.recall',
    title: { en: 'Recall QQ message', zh: '撤回 QQ 消息' },
    description: 'Recall a recently sent QQ message within the platform 2-minute recall window via Official Bot v2 or OneBot v11.',
    effect: 'delete',
    input: z.strictObject({
      chat: target.describe('group:<id>, private:<id>, or Official Bot openid'),
      messageId: id.max(512).regex(/^\S+$/u),
    }),
    preview: ({ chat, messageId }) => `QQ recall · ${chat} · #${messageId}`,
    async run(context, { chat, messageId }) {
      const mode = detectQqMode(context)
      if (mode === 'local-qq') {
        throw new IntegrationError('Local QQ capture mode is read-only.', 'INTEGRATION_NOT_ALLOWED')
      }
      if (mode === 'bot') {
        await recallQqBotMessage(context, await qqBotHeaders(context), {
          chat,
          messageId,
        })
        return { data: { chat, messageId, recalled: true } }
      }
      const numericMsgId = Number(messageId)
      await onebotCall(context, 'delete_msg', { message_id: Number.isSafeInteger(numericMsgId) ? numericMsgId : messageId })
      return { data: { chat, messageId, recalled: true } }
    },
  })

  function qqReplyOp(group: boolean): OperationDefinition {
    return operation({
      id: group ? 'messages.group' : 'messages.reply',
      title: group ? { en: 'Reply in QQ group', zh: '回复 QQ 群消息' } : { en: 'Reply privately', zh: '回复 QQ 私聊' },
      description: 'Reply to a QQ ' + (group ? 'group' : 'private') + ' message via Official Bot or OneBot v11.',
      effect: 'send',
      input: z.strictObject({ chat: target, messageId: id.max(512).regex(/^\S+$/u), text: id.max(1500).regex(/\S/u) }),
      preview: ({ chat, messageId, text }) => (group ? 'QQ group ' : 'QQ user ') + chat + ' · ' + messageId + '\n\n' + text,
      async run(context, { chat, messageId, text }) {
        const mode = detectQqMode(context)
        if (mode === 'onebot') {
          const numericId = parseNumericQqId(chat)
          const body = `[CQ:reply,id=${messageId}]${text}`
          const data = asRecord(await onebotCall(
            context,
            group ? 'send_group_msg' : 'send_private_msg',
            group ? { group_id: numericId, message: body } : { user_id: numericId, message: body },
          ))
          return { data: { chat, receipt: asStr(data?.['message_id']) || 'sent' } }
        }
        const receipt = await context.http.json(z.object({ id }), {
          headers: await qqBotHeaders(context),
          method: 'POST',
          path: group ? 'v2/groups/{chat}/messages' : 'v2/users/{chat}/messages',
          params: { chat },
          json: buildQqBotMessagePayload(qqBotRoute(`${group ? 'group' : 'private'}:${chat}`), { text, reply: reply(messageId) }),
        })
        return { data: { chat, receipt: receipt.id } }
      },
    })
  }

  const events: EventSource = {
    observe(connection, changed) {
      const qa = activeQqauto()
      if (connection.method === 'local-qq' && qa !== undefined) {
        return qa.observe(savedQqNumber(connection.account), changed)
      }
      return desktopObserver(hostOf(), 'qq').observe?.(connection, changed)
    },
    triggers: [
      ...(hostOf().windowsPreviews ? [previewTrigger] : []),
      { id: 'message.received', title: { en: 'New QQ message', zh: '收到 QQ 新消息' }, fields: messageTriggerFields },
      { id: 'directory.updated', title: { en: 'QQ groups or friends updated', zh: 'QQ 群聊或好友名单更新' }, fields: directoryTriggerFields },
    ],
    webhook: readChatWebhook('QQ', {
      en: 'Point OneBot v11 HTTP POST (NapCat/LLOneBot/Lagrange, x-signature: sha1=...) or QQ Official Bot webhook to Orsus Webhook URL.',
      zh: '将 OneBot v11（NapCat/LLOneBot/Lagrange，支持 x-signature: sha1=...）或 QQ 官方机器人回调指向 Orsus 推送地址。',
    }),
    async poll(context, cursor) {
      const mode = detectQqMode(context)
      if (mode === 'bot') {
        await qqGateway.ensureStarted(context, () => qqBotHeaders(context))
        const failed = qqGateway.failure(context.connection.id)
        if (failed !== undefined) {
          // A fresh token and gateway are tried at the next poll.
          if (failed.problem === 'signed-out') qqTokenCache.clear(context.connection.id)
          if (failed.problem !== 'unreachable') qqGateway.stop(context.connection.id)
          throw failed
        }
        const eventsFromGw = qqGateway.drainEvents(context.connection.id)
        const gwState = qqGateway.status(context.connection.id)
        return { events: eventsFromGw, cursor: gwState?.seq === null || gwState?.seq === undefined ? (cursor ?? '') : String(gwState.seq) }
      }

      const endpoint = mode === 'local-qq' ? await findAutoLocalOneBot(context) : undefined
      if (mode === 'local-qq' && endpoint === undefined) {
        const qa = activeQqauto()
        if (qa !== undefined) {
          return pollAutomationWorkerEvents({
            mode: 'qqauto',
            account: qqAccount(context),
            cursor,
            signal: context.signal,
            client: qa,
            mapEvent: (entry) => {
              const row = entry.data
              if (row.own) return []
              return buildAutomationInboundEvents(
                'qqauto',
                entry.seq,
                row,
                row.senderId || row.author,
                row.author,
                parseTimestampMs(row.at),
              )
            },
          })
        }
        const desktop = await desktopSnapshot(hostOf(), 'qq', context, true)
        if (desktop) return desktopUpdates(desktop, cursor)
        const convs = await listLocalQqConversations(hostOf(), qqAccount(context), 80)
        const position = watchPosition(cursor, 'local-qq')
        const emitted: AppEvent[] = []
        for (const conv of convs.slice(0, 15)) {
          const msgs = await listLocalQqMessages(hostOf(), conv.id, qqAccount(context), 15)
          for (const msg of [...msgs].reverse()) {
            const key = `${conv.id}/${msg.id}`
            const at = Date.parse(msg.at)
            if (!Number.isFinite(at) || !position.isNew(conv.id, key, at) || msg.own === true) continue
            emitted.push(...buildInboundEvent({
              id: `local-qq:${key}`,
              chat: conv.id,
              chatName: conv.name,
              author: msg.author,
              authorName: msg.author,
              text: msg.text,
              messageType: msg.messageType,
              at,
              messageId: msg.id,
              group: conv.kind === 'group',
            }))
          }
        }
        const dirDigest = directoryDigest(convs.map(c => ({ id: c.id, name: c.name })))
        if (position.dirDigest !== undefined && position.dirDigest !== dirDigest) {
          const groups = convs.filter(c => c.kind === 'group').length
          const friends = convs.filter(c => c.kind === 'friend').length
          emitted.push(buildDirectoryUpdatedEvent(dirDigest, groups, friends))
        }
        emitted.sort((a, b) => a.at - b.at)
        return { events: emitted, cursor: position.cursor(dirDigest) }
      }

      // OneBot v11 live polling across groups + friends + directory digest
      const [groups, friends] = await onebotDirectory(context, endpoint)
      const rawWatch = context.secret('watch')?.trim() ?? ''
      const automatic = rawWatch === '' || rawWatch === '*'
      const recent = automatic && endpoint ? await recentOnebotChats(context, endpoint) : undefined
      const watchList = automatic
        ? recent?.map(item => ({ id: item.id, name: item.name, group: item.id.startsWith('group:') })) ?? [
          ...groups.slice(0, 10).map(g => ({ id: g.id, name: g.name, group: true })),
          ...friends.slice(0, 5).map(f => ({ id: f.id, name: f.name, group: false })),
        ]
        : rawWatch.split(',').map(item => item.trim()).filter(Boolean).map(chatId => ({
          id: chatId.includes(':') ? chatId : `group:${chatId}`,
          name: groups.find(g => g.id === chatId || g.groupId === chatId)?.name
            ?? friends.find(f => f.id === chatId || f.userId === chatId)?.name ?? chatId,
          group: chatId.startsWith('group:') || !chatId.startsWith('private:'),
        }))

      const position = watchPosition(cursor, 'onebot')
      const emitted: AppEvent[] = []
      let unread = 0

      for (const item of watchList) {
        let rows: Message[]
        try {
          rows = await readOnebotHistory(context, item.id, endpoint)
        } catch (err: unknown) {
          // One refused chat must not hold up the others; when none can be read, the connection has a problem.
          unread += 1
          if (unread === watchList.length) throw err
          continue
        }
        for (const row of rows) {
          const key = `${item.id}/${row.id}`
          const at = Date.parse(row.at)
          if (!Number.isFinite(at) || !position.isNew(item.id, key, at) || row.own === true) continue
          emitted.push(...buildInboundEvent({
            id: `onebot:${key}`,
            chat: item.id,
            chatName: item.name,
            author: row.author,
            authorName: row.author,
            text: row.text,
            ...(row.messageType === undefined ? {} : { messageType: row.messageType }),
            at,
            messageId: row.id,
            group: item.group,
          }))
        }
      }

      const dirDigest = directoryDigest([
        ...groups.map(g => ({ id: g.id, name: g.name })),
        ...friends.map(f => ({ id: f.id, name: f.name })),
      ])
      if (position.dirDigest !== undefined && position.dirDigest !== dirDigest) {
        emitted.push(buildDirectoryUpdatedEvent(dirDigest, groups.length, friends.length))
      }

      emitted.sort((a, b) => a.at - b.at)
      return { events: emitted, cursor: position.cursor(dirDigest) }
    },
  }

  return defineApp({
    id: 'qq',
    name: 'QQ',
    family: 'messages',
    cost: 'own-account',
    mark: 'qq',
    summary: hostOf().windowsPreviews ? {
      en: 'Connect QQ on this PC for private background updates. Without an authorized reader, only Windows chat notifications are available. Automatic sending stays off.',
      zh: '连接本机 QQ后，仅自己可查看后台更新。没有已授权的读取器时，只能读取 Windows 聊天通知。不会自动发送消息。',
    } : {
      en: 'OneBot v11 (NapCat/LLOneBot/Lagrange), local QQ bridge & Official Bot — live messages, history, groups & friends',
      zh: '支持 OneBot v11（NapCat/LLOneBot/Lagrange）、本地 QQ 桥接与官方机器人：实时消息、完整历史、群聊与好友名单',
    },
    server: { kind: 'fixed', url: 'https://local.qq.orsus', editable: true },
    auth: [localQqAuth, onebotAuth, officialBotAuth],
    operations: [
      accountOp, qqLiveSyncOp, chatsOp, groupsOp, contactsOp, groupMembersOp,
      messagesOp, mediaDownloadOp, sendMessageOp, sendMediaOp, recallOp,
      qqReplyOp(false), qqReplyOp(true),
    ],
    events,
    presentation: {
      accent: '#12b7f5',
      views: [
        {
          id: 'chats', title: { en: 'Recent conversations', zh: '最近会话' }, operation: 'chats.list', input: {},
          empty: { en: 'No recent QQ conversations', zh: '暂无 QQ 会话' },
        },
        { id: 'groups', title: { en: 'QQ groups', zh: 'QQ 群聊' }, operation: 'groups.list', input: {}, empty: { en: 'No QQ groups found', zh: '暂无 QQ 群聊' } },
        { id: 'contacts', title: { en: 'QQ friends', zh: 'QQ 好友' }, operation: 'contacts.list', input: {}, empty: { en: 'No QQ friends found', zh: '暂无 QQ 好友' } },
      ],
      results: {
        'account.get': { kind: 'items', title: 'account', details: ['mode'] },
        'chats.list': { kind: 'items', title: 'name', details: ['preview', 'id'], at: 'at' },
        'groups.list': { kind: 'items', title: 'name', details: ['groupId', 'memberCount'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['origNickname', 'userId'] },
        'groups.members': { kind: 'items', title: 'name', details: ['origNickname', 'card', 'id', 'role'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
        'media.download': { kind: 'table' },
      },
      drafts: {
        'messages.send': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.media': { kind: 'message', to: ['chat'], text: 'url' },
        'messages.reply': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.group': { kind: 'message', to: ['chat'], text: 'text' },
      },
    },
    examples: [
      { en: 'List all my QQ groups and friends with recent messages', zh: '列出我所有的 QQ 群聊与好友名单及最新消息' },
      { en: 'Read the latest 30 messages in QQ group 123456', zh: '读取 QQ 群 123456 最近 30 条完整历史消息' },
      { en: 'Send an update to QQ group group:123456', zh: '向 QQ 群 group:123456 发送项目进展通知' },
    ],
    tested: 'QQ Official Bot, OneBot v11 and local bridge fixtures. Windows desktop previews have a separate opt-in check.',
    async check(context) {
      return { account: (await checkQq(context)).account }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  3. Feishu / Lark — App ID/Secret + Group Webhook Bot + Direct Token       */
/* -------------------------------------------------------------------------- */

type FeishuMode = 'app' | 'webhook-bot' | 'token'

function detectFeishuMode(context: AppContext): FeishuMode {
  if (context.secret('token')) return 'token'
  if (context.secret('hookKey')) return 'webhook-bot'
  return 'app'
}

async function feishuBearer(context: AppContext): Promise<{ readonly authorization: string }> {
  const direct = context.secret('token')
  if (direct) return { authorization: `Bearer ${direct}` }
  const appId = required(context, 'appId')
  const appSecret = required(context, 'appSecret')
  const exchanged = await context.http.json(
    success.extend({ tenant_access_token: id }),
    { method: 'POST', path: 'auth/v3/tenant_access_token/internal', json: { app_id: appId, app_secret: appSecret } },
  )
  return { authorization: `Bearer ${exchanged.tenant_access_token}` }
}

function buildFeishuApp(): AppDefinition {
  const appAuth: AuthMethod = {
    id: 'app',
    label: { en: 'App ID & Secret (Recommended)', zh: '飞书自建应用（推荐）' },
    kind: 'fields',
    fields: [
      field('appId', 'App ID', 'App ID（cli_ 开头）', { placeholder: 'cli_a1b2c3d4' }),
      field('appSecret', 'App Secret', 'App Secret', { kind: 'secret' }),
      field('watch', 'Chat IDs to poll (optional, * for all)', '轮询群聊 ID（留空或 * 监听全部群聊）', { required: false, placeholder: '*' }),
    ],
    help: {
      en: [
        'Feishu / Lark setup:',
        '1. Open Feishu Open Platform (open.feishu.cn; for Lark change URL above to https://open.larksuite.com/open-apis) and create a Custom App.',
        '2. Add the Bot capability and copy App ID & App Secret from Credentials & Basic Info.',
        '3. Enable permissions: im:chat:readonly, im:message, im:message:send_as_bot, im:message.group_msg, contact:user.base:readonly.',
        '4. Publish a version, add the bot to your groups, and Orsus automatically exchanges tokens, polls all chats & contacts, decodes every message type, and supports webhook push.',
      ].join('\n'),
      zh: [
        '飞书 / Lark 自建应用接入引导：',
        '1. 打开飞书开放平台（open.feishu.cn；国际版 Lark 请将上方地址改为 https://open.larksuite.com/open-apis），创建企业自建应用。',
        '2. 开启「机器人」能力，在「凭证与基础信息」复制 App ID 与 App Secret。',
        '3. 开通权限：im:chat:readonly、im:message、im:message:send_as_bot、im:message.group_msg、contact:user.base:readonly。',
        '4. 发布应用版本并将机器人拉入群聊。Orsus 会自动刷新 tenant_access_token，实时读取全类型消息、群聊与通讯录，并支持自动发送。',
      ].join('\n'),
    },
    authorize: request => request,
  }

  const webhookBotAuth: AuthMethod = {
    id: 'webhook-bot',
    label: { en: 'Group Webhook Bot', zh: '自定义群机器人' },
    kind: 'fields',
    fields: [
      field('hookKey', 'Webhook Key (after /hook/)', 'Webhook Key（/hook/ 后的一段密钥）', { kind: 'secret' }),
      field('signSecret', 'Signature Secret (optional)', '签名校验密钥（可选）', { kind: 'secret', required: false }),
    ],
    help: {
      en: 'In any Feishu group: Settings -> Bots -> Add Custom Bot -> copy the token after /open-apis/bot/v2/hook/ and optional signature secret.',
      zh: '在飞书群设置 -> 群机器人 -> 添加自定义机器人 -> 复制 /open-apis/bot/v2/hook/ 之后的密钥（若勾选签名校验，一并填写密钥）。',
    },
    authorize: request => request,
  }

  const directTokenAuth: AuthMethod = {
    ...tokenAuth({
      help: {
        en: 'Use a Feishu user_access_token or tenant_access_token with chat list and message read/send permissions.',
        zh: '直接填写具备群列表与消息收发权限的飞书 user_access_token 或 tenant_access_token。',
      },
    }),
    label: { en: 'Direct Access Token', zh: '直接填写 Token' },
    fields: [
      field('token', 'Access token', '访问令牌', { kind: 'secret' }),
      field('watch', 'Conversation ID to monitor (optional)', '订阅会话 ID（可选）', { required: false }),
    ],
  }

  async function checkFeishu(context: AppContext): Promise<string> {
    const mode = detectFeishuMode(context)
    if (mode === 'webhook-bot') {
      required(context, 'hookKey')
      return 'Feishu Webhook Bot'
    }
    const headers = await feishuBearer(context)
    if (mode === 'token') {
      return (await context.http.json(success.extend({ data: z.object({ open_id: id }) }), { path: 'authen/v1/user_info', headers })).data.open_id
    }
    try {
      const info = await context.http.json(z.object({
        code: z.literal(0), bot: z.object({ app_name: id.optional(), open_id: id.optional() }).optional(),
      }), {
        path: 'bot/v3/info', headers,
      })
      return info.bot?.app_name ?? info.bot?.open_id ?? required(context, 'appId')
    } catch (err: unknown) {
      void err
      return required(context, 'appId')
    }
  }

  async function listFeishuChats(context: AppContext): Promise<ChatRow[]> {
    if (detectFeishuMode(context) === 'webhook-bot') return [{ id: 'webhook', name: 'Feishu Group Webhook Bot' }]
    const headers = await feishuBearer(context)
    const chat = z.object({ chat_id: id, name: z.string() })
    const result = await context.http.json(success.extend({ data: z.object({ items: z.array(chat).optional() }) }), {
      path: 'im/v1/chats', headers, query: { page_size: Math.min(context.maxItems, 50) },
    })
    return (result.data.items ?? []).map(item => ({ id: item.chat_id, name: item.name || item.chat_id }))
  }

  async function listFeishuContacts(context: AppContext): Promise<ContactRow[]> {
    if (detectFeishuMode(context) === 'webhook-bot') return []
    const headers = await feishuBearer(context)
    try {
      const res = await context.http.json(success.extend({
        data: z.object({ items: z.array(z.object({ open_id: id, name: z.string().optional(), email: z.string().optional() })).optional() }),
      }), { path: 'contact/v3/users', headers, query: { page_size: Math.min(context.maxItems, 50) } })
      const users = (res.data.items ?? []).map(u => ({ id: u.open_id, name: u.name || u.open_id, ...(u.email ? { detail: u.email } : {}) }))
      if (users.length > 0) return users
    } catch (err: unknown) {
      // The app may lack the address book scope; the members of its groups follow instead.
      void err
    }
    const chats = await listFeishuChats(context)
    const people = new Map<string, ContactRow>()
    for (const c of chats.slice(0, 5)) {
      try {
        const members = await context.http.json(success.extend({
          data: z.object({ items: z.array(z.object({ member_id: id, name: z.string().optional() })).optional() }),
        }), { path: 'im/v1/chats/{chat}/members', params: { chat: c.id }, headers, query: { page_size: 50 } })
        for (const m of members.data.items ?? []) {
          people.set(m.member_id, { id: m.member_id, name: m.name || m.member_id, detail: c.name })
        }
      } catch (err: unknown) {
        void err
      }
    }
    return [...people.values()]
  }

  async function readFeishuHistory(context: AppContext, chat: string): Promise<Message[]> {
    if (detectFeishuMode(context) === 'webhook-bot') return []
    const headers = await feishuBearer(context)
    const result = await context.http.json(success.extend({
      data: z.object({
        items: z.array(z.object({
          message_id: id,
          sender: z.object({ id }),
          create_time: z.string().regex(/^\d{1,14}$/u),
          msg_type: id,
          body: z.object({ content: z.string() }),
          mentions: z.array(z.object({ key: z.string().optional(), name: z.string().optional() })).optional(),
        })).optional(),
      }),
    }), {
      path: 'im/v1/messages',
      headers,
      query: { container_id_type: 'chat', container_id: chat, page_size: Math.min(context.maxItems, 50), sort_type: 'ByCreateTimeDesc', user_id_type: 'open_id' },
    })
    return (result.data.items ?? []).map((row) => {
      const decoded = decodeFeishuMessage(row.msg_type, row.body.content, row.mentions)
      return {
        id: row.message_id,
        author: row.sender.id,
        at: new Date(Number(row.create_time)).toISOString(),
        text: clip(decoded.text, 2000),
        messageType: decoded.messageType,
      }
    })
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active Feishu / Lark connection and return its bot or user identifier.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) { return { data: [{ account: await checkFeishu(context) }] } },
  })

  const chatsOp = operation({
    id: 'chats.list',
    title: { en: 'Conversations', zh: '群聊与会话' },
    description: 'List accessible Feishu / Lark group chats and conversation IDs.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await listFeishuChats(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
    },
  })

  const contactsOp = operation({
    id: 'contacts.list',
    title: { en: 'Contacts', zh: '飞书通讯录' },
    description: 'List Feishu directory contacts or members across accessible groups.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await listFeishuContacts(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
    },
  })

  const membersOp = operation({
    id: 'groups.members',
    title: { en: 'Group members', zh: '群成员名单' },
    description: 'List members of one Feishu / Lark group chat by chat_id.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('Feishu chat_id (oc_...)') }),
    async run(context, { chat }) {
      const headers = await feishuBearer(context)
      const res = await context.http.json(success.extend({
        data: z.object({ items: z.array(z.object({ member_id: id, name: z.string().optional() })).optional() }),
      }), { path: 'im/v1/chats/{chat}/members', params: { chat }, headers, query: { page_size: Math.min(context.maxItems, 50) } })
      return { data: (res.data.items ?? []).map(m => ({ id: m.member_id, name: m.name || m.member_id })) }
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent messages', zh: '最近消息' },
    description: 'Read recent Feishu / Lark messages of all types (text, rich post, image, file, audio, video, sticker, card, forward) from a conversation.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('Feishu chat_id') }),
    async run(context, { chat }) {
      const rows = await readFeishuHistory(context, chat)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
    },
  })

  const sendMessageOp = sendOp('Feishu', 'chat_id, open_id or email', 4000, async (context, chat, text) => {
    if (detectFeishuMode(context) === 'webhook-bot') {
      const hookKey = required(context, 'hookKey')
      const signSecret = context.secret('signSecret')
      const body: Record<string, JsonValue> = { msg_type: 'text', content: { text } }
      if (signSecret) {
        const timestamp = String(Math.floor(Date.now() / 1000))
        body['timestamp'] = timestamp
        body['sign'] = createHmac('sha256', `${timestamp}\n${signSecret}`).update('').digest('base64')
      }
      await context.http.json(success, { method: 'POST', path: 'bot/v2/hook/{hookKey}', params: { hookKey }, json: body })
      return 'webhook-sent'
    }
    const headers = await feishuBearer(context)
    const receiveIdType = chat.startsWith('ou_') ? 'open_id'
      : chat.startsWith('on_') ? 'union_id'
        : chat.includes('@') ? 'email'
          : 'chat_id'
    return (await context.http.json(success.extend({ data: z.object({ message_id: id }) }), {
      method: 'POST',
      path: 'im/v1/messages',
      headers,
      query: { receive_id_type: receiveIdType },
      json: { receive_id: chat, msg_type: 'text', content: JSON.stringify({ text }) },
    })).data.message_id
  })

  return defineApp({
    id: 'feishu',
    name: 'Feishu',
    family: 'messages',
    cost: 'own-account',
    mark: 'feishu',
    summary: {
      en: 'Feishu / Lark Custom App & Group Bot — real-time all-type messages, groups, contacts & auto-send',
      zh: '飞书 / Lark 自建应用与群机器人：全类型消息实时同步、群聊与通讯录及自动发送',
    },
    server: { kind: 'fixed', url: 'https://open.feishu.cn/open-apis', editable: true },
    auth: [appAuth, webhookBotAuth, directTokenAuth],
    operations: [accountOp, chatsOp, contactsOp, membersOp, messagesOp, sendMessageOp],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New Feishu message', zh: '收到飞书新消息' }, fields: messageTriggerFields },
        { id: 'directory.updated', title: { en: 'Feishu groups or contacts updated', zh: '飞书群聊或通讯录更新' }, fields: directoryTriggerFields },
      ],
      webhook: readChatWebhook('Feishu'),
      poll: multiChatPoll({
        history: readFeishuHistory,
        chats: listFeishuChats,
        contacts: listFeishuContacts,
        pollAllWhenEmpty: context => detectFeishuMode(context) === 'app',
      }),
    },
    presentation: {
      accent: '#3370ff',
      views: [
        { id: 'chats', title: { en: 'Conversations', zh: '群聊与会话' }, operation: 'chats.list', input: {}, empty: { en: 'No Feishu chats yet', zh: '暂无飞书会话' } },
        { id: 'contacts', title: { en: 'Contacts', zh: '通讯录' }, operation: 'contacts.list', input: {}, empty: { en: 'No Feishu contacts loaded', zh: '暂无飞书联系人' } },
        accountView,
      ],
      results: {
        ...directoryResults,
        'groups.members': { kind: 'items', title: 'name', details: ['id'] },
      },
      drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
    },
    examples: [
      { en: 'List all Feishu groups and summarize recent messages', zh: '列出所有飞书群聊并总结最新消息' },
      { en: 'Send a daily standup update to our Feishu project group', zh: '向飞书项目群发送今日站会进展' },
    ],
    tested: 'Feishu App ID/Secret, Webhook Bot & Direct Token HTTP fixtures',
    async check(context) {
      const accountId = await checkFeishu(context)
      const watch = context.secret('watch')?.trim()
      if (watch && watch !== '*' && !watch.includes(',')) await readFeishuHistory(context, target.parse(watch))
      return { account: accountId }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  4. WeCom — CorpID + App Secret + Group Robot + Direct Token               */
/* -------------------------------------------------------------------------- */

type WecomMode = 'app' | 'webhook-bot' | 'token'

function detectWecomMode(context: AppContext): WecomMode {
  if (context.secret('token')) return 'token'
  if (context.secret('webhookKey')) return 'webhook-bot'
  return 'app'
}

async function sendWecomRobot(context: AppContext, content: string): Promise<string> {
  const key = required(context, 'webhookKey')
  await context.http.json(accepted, { method: 'POST', path: 'webhook/send', query: { key }, json: { msgtype: 'text', text: { content } } })
  return 'webhook-sent'
}

async function wecomAccessToken(context: AppContext): Promise<string> {
  const direct = context.secret('token')
  if (direct) return direct
  const corpid = required(context, 'corpId')
  const corpsecret = required(context, 'corpSecret')
  const res = await context.http.json(accepted.extend({ access_token: id }), {
    path: 'gettoken', query: { corpid, corpsecret },
  })
  return res.access_token
}

function buildWecomApp(): AppDefinition {
  const appAuth: AuthMethod = {
    id: 'app',
    label: { en: 'CorpID & App Secret (Recommended)', zh: '企业自建应用（推荐）' },
    kind: 'fields',
    fields: [
      field('corpId', 'CorpID', '企业 ID（CorpID）', { placeholder: 'ww1234567890abcdef' }),
      field('corpSecret', 'App Secret', '应用 Secret', { kind: 'secret' }),
      field('agentId', 'AgentId', '应用 AgentId', { placeholder: '1000002' }),
      field('openKfId', 'WeCom KF open_kfid (optional, for message polling)', '微信客服 open_kfid（可选，用于轮询微信客服消息）', { required: false, placeholder: 'wk...' }),
    ],
    help: {
      en: [
        'WeCom (Enterprise WeChat) setup:',
        '1. Open work.weixin.qq.com -> My Company -> copy CorpID.',
        '2. Go to App Management -> create or select an Internal App -> copy AgentId and Secret.',
        '3. Add this machine\'s egress IP to the app\'s Trusted IP List.',
        '4. Optional: set Receive Messages callback URL to Orsus Webhook URL for real-time XML/JSON inbound events, or fill open_kfid for WeCom KF polling.',
      ].join('\n'),
      zh: [
        '企业微信自建应用接入引导：',
        '1. 登录企业微信管理后台（work.weixin.qq.com）-> 我的企业 -> 复制企业 ID（CorpID）。',
        '2. 进入「应用管理 -> 自建应用」，复制应用 AgentId 与 Secret。',
        '3. 在应用设置中将当前出口 IP 加入「企业可信 IP」。',
        '4. 可选：在「接收消息」配置 Orsus 推送地址以实时接收文本/图片/语音/视频/文件消息，或填写微信客服 open_kfid 开启自动轮询。',
      ].join('\n'),
    },
    authorize: request => request,
  }

  const webhookBotAuth: AuthMethod = {
    id: 'webhook-bot',
    label: { en: 'Group Robot Webhook', zh: '企业微信群机器人' },
    kind: 'fields',
    fields: [
      field('webhookKey', 'Webhook Key (?key=...)', '群机器人 Key（Webhook URL 中 key= 后的部分）', { kind: 'secret' }),
    ],
    help: {
      en: 'In any WeCom group -> Group Bots -> Add Bot -> copy the key= value from the Webhook URL.',
      zh: '在企业微信群 -> 群机器人 -> 添加机器人 -> 复制 Webhook 地址中 key= 后的密钥即可发送群消息。',
    },
    authorize: request => request,
  }

  const directTokenAuth = queryTokenAuth(
    {
      en: 'Use a direct access_token and numeric AgentId of a WeCom internal application.',
      zh: '直接填写企业微信自建应用的 access_token 与数字 AgentId。',
    },
    [field('agentId', 'AgentId', '应用 AgentId')],
    { en: 'Direct Access Token', zh: '直接填写 Token' },
  )

  async function checkWecom(context: AppContext): Promise<string> {
    const mode = detectWecomMode(context)
    if (mode === 'webhook-bot') {
      required(context, 'webhookKey')
      return 'WeCom Group Robot'
    }
    const token = await wecomAccessToken(context)
    const agentid = z.string().regex(/^\d{1,15}$/u).parse(required(context, 'agentId'))
    return (await context.http.json(accepted.extend({ name: id }), { path: 'agent/get', query: { agentid, access_token: token } })).name
  }

  async function listWecomContacts(context: AppContext): Promise<ContactRow[]> {
    if (detectWecomMode(context) === 'webhook-bot') return []
    const token = await wecomAccessToken(context)
    try {
      const users = await context.http.json(accepted.extend({
        userlist: z.array(z.object({ userid: id, name: z.string().optional() })).optional(),
      }), { path: 'user/simplelist', query: { department_id: 1, fetch_child: 1, access_token: token } })
      const list = users.userlist ?? []
      if (list.length > 0) return list.map(u => ({ id: u.userid, name: u.name || u.userid }))
    } catch (err: unknown) {
      void err
    }
    try {
      const ids = await context.http.json(accepted.extend({
        dept_user: z.array(z.object({ userid: id, department: z.number().optional() })).optional(),
      }), { method: 'POST', path: 'user/list_id', query: { access_token: token }, json: { limit: Math.min(context.maxItems, 100) } })
      return (ids.dept_user ?? []).map(u => ({ id: u.userid, name: u.userid }))
    } catch (err: unknown) {
      void err
      return []
    }
  }

  async function listWecomChats(context: AppContext): Promise<ChatRow[]> {
    if (detectWecomMode(context) === 'webhook-bot') return [{ id: 'group-bot', name: 'WeCom Group Robot' }]
    const token = await wecomAccessToken(context)
    try {
      const kf = await context.http.json(accepted.extend({
        account_list: z.array(z.object({ open_kfid: id, name: z.string().optional() })).optional(),
      }), { method: 'POST', path: 'kf/account/list', query: { access_token: token }, json: { offset: 0, limit: 50 } })
      const list = kf.account_list ?? []
      if (list.length > 0) return list.map(a => ({ id: a.open_kfid, name: a.name || a.open_kfid }))
    } catch (err: unknown) {
      void err
    }
    const openKfId = context.secret('openKfId')
    if (openKfId) return [{ id: openKfId, name: `WeCom KF (${openKfId})` }]
    return [{ id: context.secret('agentId') ?? 'wecom', name: `WeCom App #${context.secret('agentId') ?? ''}` }]
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active WeCom connection and return the application name.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) { return { data: [{ account: await checkWecom(context) }] } },
  })

  const contactsOp = operation({
    id: 'contacts.list',
    title: { en: 'Directory members', zh: '企业通讯录成员' },
    description: 'List WeCom company directory members (UserID and name).',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await listWecomContacts(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    },
  })

  const chatsOp = operation({
    id: 'chats.list',
    title: { en: 'Customer service & apps', zh: '客服与会话入口' },
    description: 'List WeCom Customer Service (微信客服) accounts or app channels.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const rows = await listWecomChats(context)
      return { data: rows.slice(0, context.maxItems) }
    },
  })

  const groupReadOp = operation({
    id: 'groups.read',
    title: { en: 'Group chat details', zh: '企业微信群聊信息' },
    description: 'Read group chat name, owner, and member UserIDs for one WeCom appchat chatid.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('WeCom appchat chatid') }),
    async run(context, { chat }) {
      const token = await wecomAccessToken(context)
      const res = await context.http.json(accepted.extend({
        chat_info: z.object({ chatid: id, name: z.string().optional(), owner: z.string().optional(), userlist: z.array(id).optional() }),
      }), { path: 'appchat/get', query: { chatid: chat, access_token: token } })
      const members = res.chat_info.userlist ?? []
      return { data: members.map(uid => ({ id: uid, name: uid, group: res.chat_info.name ?? chat })) }
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent KF messages', zh: '最近微信客服消息' },
    description: 'Sync recent WeCom Customer Service messages of all types (text, image, voice, video, file, link, miniprogram, forward).',
    effect: 'read',
    input: z.strictObject({ chat: target.optional().describe('Optional open_kfid; defaults to configured openKfId') }),
    async run(context, { chat }) {
      const kfId = chat ?? context.secret('openKfId')
      if (!kfId || detectWecomMode(context) === 'webhook-bot') return { data: [] }
      const token = await wecomAccessToken(context)
      const res = await context.http.json(accepted.extend({
        msg_list: z.array(z.record(z.string(), z.unknown())).optional(),
      }), { method: 'POST', path: 'kf/sync_msg', query: { access_token: token }, json: { open_kfid: kfId, limit: Math.min(context.maxItems, 100) } })
      const rows = (res.msg_list ?? []).map((row) => {
        const decoded = decodeWecomKfMessage(row)
        return {
          id: asStr(row['msgid']),
          author: asStr(row['external_userid'] ?? row['servicer_userid']) || kfId,
          text: clip(decoded.text, 2000),
          messageType: decoded.messageType,
          at: new Date(parseTimestampMs(row['send_time'])).toISOString(),
        }
      })
      return { data: rows.slice(0, context.maxItems) }
    },
  })

  // Keeps strict single-recipient UserID validation: rejects `@all` and `a|b`.
  const sendMemberOp = sendOp('WeCom', 'member UserID', 2048, async (context, touser, content) => {
    if (detectWecomMode(context) === 'webhook-bot') {
      return await sendWecomRobot(context, content)
    }
    const token = await wecomAccessToken(context)
    const result = await context.http.json(accepted.extend({
      msgid: id, invaliduser: z.literal('').optional(), unlicenseduser: z.literal('').optional(),
    }), {
      method: 'POST',
      path: 'message/send',
      query: { access_token: token },
      json: { agentid: Number(required(context, 'agentId')), touser, msgtype: 'text', text: { content } },
    })
    return result.msgid
  }, 'send', z.string().regex(/^[a-zA-Z0-9][\w.@-]{0,63}$/u))

  const sendGroupOp = sendOp('WeCom', 'appchat chatid or group robot', 2048, async (context, chatid, content) => {
    if (detectWecomMode(context) === 'webhook-bot') {
      return await sendWecomRobot(context, content)
    }
    const token = await wecomAccessToken(context)
    await context.http.json(accepted, {
      method: 'POST',
      path: 'appchat/send',
      query: { access_token: token },
      json: { chatid, msgtype: 'text', text: { content } },
    })
    return 'group-sent'
  }, 'group')

  return defineApp({
    id: 'wecom',
    name: 'WeCom',
    family: 'messages',
    cost: 'own-account',
    mark: 'wecom',
    summary: {
      en: 'WeCom Internal App, Customer Service & Group Robot — contacts, groups, all-type messages & auto-send',
      zh: '企业微信自建应用、微信客服与群机器人：通讯录、群聊、全类型消息接收及自动发送',
    },
    server: { kind: 'fixed', url: 'https://qyapi.weixin.qq.com/cgi-bin', editable: true },
    auth: [appAuth, webhookBotAuth, directTokenAuth],
    operations: [accountOp, contactsOp, chatsOp, groupReadOp, messagesOp, sendMemberOp, sendGroupOp],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New WeCom message', zh: '收到企业微信新消息' }, fields: messageTriggerFields },
        { id: 'directory.updated', title: { en: 'WeCom contacts updated', zh: '企业微信通讯录更新' }, fields: directoryTriggerFields },
      ],
      webhook: readChatWebhook('WeCom'),
      async poll(context, cursor) {
        if (detectWecomMode(context) === 'webhook-bot') return { events: [], cursor: cursor ?? '' }
        const kfId = context.secret('openKfId')
        const prev = cursor
          ? z.object({ kfCursor: z.string().optional(), dirDigest: z.string().optional() }).safeParse(JSON.parse(cursor))
          : undefined
        const prevState = prev?.success ? prev.data : undefined
        const emitted: AppEvent[] = []
        let nextKfCursor = prevState?.kfCursor

        if (kfId) {
          const token = await wecomAccessToken(context)
          const res = await context.http.json(accepted.extend({
            next_cursor: z.string().optional(),
            msg_list: z.array(z.record(z.string(), z.unknown())).optional(),
          }), {
            method: 'POST',
            path: 'kf/sync_msg',
            query: { access_token: token },
            json: { open_kfid: kfId, ...(prevState?.kfCursor ? { cursor: prevState.kfCursor } : {}), limit: 100 },
          })
          nextKfCursor = res.next_cursor ?? prevState?.kfCursor
          if (prevState !== undefined) {
            for (const row of res.msg_list ?? []) {
              const decoded = decodeWecomKfMessage(row)
              const mid = asStr(row['msgid'])
              const from = asStr(row['external_userid'] ?? row['servicer_userid']) || kfId
              emitted.push(...buildInboundEvent({
                id: `wecom-kf:${mid}`,
                chat: from,
                author: from,
                text: decoded.text,
                messageType: decoded.messageType,
                at: parseTimestampMs(row['send_time']),
                messageId: mid,
              }))
            }
          }
        }

        const contacts = await listWecomContacts(context).catch(() => [])
        let nextDigest = prevState?.dirDigest
        if (contacts.length > 0) {
          const digest = directoryDigest(contacts.map(c => ({ id: c.id, name: c.name })))
          if (prevState?.dirDigest !== undefined && prevState.dirDigest !== digest) {
            emitted.push(buildDirectoryUpdatedEvent(digest, 0, contacts.length))
          }
          nextDigest = digest
        }

        return {
          events: emitted,
          cursor: JSON.stringify({
            ...(nextKfCursor === undefined ? {} : { kfCursor: nextKfCursor }),
            ...(nextDigest === undefined ? {} : { dirDigest: nextDigest }),
          }),
        }
      },
    },
    presentation: {
      accent: '#267ef0',
      views: [
        { id: 'contacts', title: { en: 'Members', zh: '企业成员' }, operation: 'contacts.list', input: {}, empty: { en: 'No WeCom members loaded', zh: '暂无企业成员' } },
        { id: 'chats', title: { en: 'Channels', zh: '客服与入口' }, operation: 'chats.list', input: {}, empty: { en: 'No WeCom channels', zh: '暂无会话入口' } },
        accountView,
      ],
      results: {
        'account.get': { kind: 'items', title: 'account' },
        'contacts.list': { kind: 'items', title: 'name', details: ['id'] },
        'chats.list': { kind: 'items', title: 'name', details: ['id'] },
        'groups.read': { kind: 'items', title: 'name', details: ['id', 'group'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
      },
      drafts: {
        'messages.send': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.group': { kind: 'message', to: ['chat'], text: 'text' },
      },
    },
    examples: [
      { en: 'List company members in WeCom and send a notice to Zhang San', zh: '查看企业微信通讯录并给指定成员发送通知' },
      { en: 'Sync recent customer messages from WeCom KF', zh: '同步企业微信客服的最新消息' },
    ],
    tested: 'WeCom CorpID/Secret, Group Robot & Direct Token HTTP fixtures',
    async check(context) { return { account: await checkWecom(context) } },
  })
}

/* -------------------------------------------------------------------------- */
/*  5. Slack — Full conversations, users directory, rich messages & polling   */
/* -------------------------------------------------------------------------- */

function buildSlackApp(): AppDefinition {
  async function checkSlack({ http }: AppContext): Promise<string> {
    return (await http.json(okEnvelope.extend({ user_id: id }), { path: 'auth.test' })).user_id
  }
  async function listSlackChats({ http, maxItems }: AppContext): Promise<ChatRow[]> {
    const result = await http.json(okEnvelope.extend({ channels: z.array(z.object({ id, name: id.optional(), user: id.optional() })) }), {
      path: 'users.conversations', query: { types: 'public_channel,private_channel,im,mpim', exclude_archived: true, limit: Math.min(maxItems, 50) },
    })
    return result.channels.map(item => ({ id: item.id, name: item.name ?? item.user ?? item.id }))
  }
  async function listSlackContacts({ http, maxItems }: AppContext): Promise<ContactRow[]> {
    const res = await http.json(okEnvelope.extend({
      members: z.array(z.object({
        id, name: z.string().optional(), real_name: z.string().optional(), deleted: z.boolean().optional(),
      })).optional(),
    }), { path: 'users.list', query: { limit: Math.min(maxItems, 100) } })
    return (res.members ?? []).filter(m => m.deleted !== true).map(m => ({ id: m.id, name: m.real_name || m.name || m.id, ...(m.name ? { detail: `@${m.name}` } : {}) }))
  }
  async function readSlackHistory({ http, maxItems }: AppContext, channel: string): Promise<Message[]> {
    const result = await http.json(okEnvelope.extend({
      messages: z.array(z.record(z.string(), z.unknown())),
    }), { path: 'conversations.history', query: { channel, limit: Math.min(maxItems, 50) } })
    return result.messages.flatMap((row) => {
      const ts = asStr(row['ts'])
      if (!/^\d{1,11}\.\d+$/u.test(ts)) return []
      const decoded = decodeSlackMessage(row)
      return [{
        id: ts,
        author: asStr(row['user'] ?? row['bot_id']) || 'Slack',
        text: clip(decoded.text, 2000),
        messageType: decoded.messageType,
        at: new Date(Number(ts) * 1000).toISOString(),
      }]
    })
  }

  return defineApp({
    id: 'slack',
    name: 'Slack',
    family: 'messages',
    cost: 'own-account',
    mark: 'slack',
    summary: {
      en: 'Slack workspace — channels, DMs, members directory, rich files/cards & real-time events',
      zh: 'Slack 工作区：频道、私信、成员通讯录、文件与卡片消息及实时同步',
    },
    server: { kind: 'fixed', url: 'https://slack.com/api', editable: true },
    auth: [{
      ...tokenAuth({
        help: {
          en: [
            '1. Open api.slack.com/apps -> Create New App -> OAuth & Permissions.',
            '2. Add Bot Token Scopes: channels:read, groups:read, im:read, mpim:read, channels:history, groups:history, im:history, users:read, chat:write.',
            '3. Install to workspace and paste the xoxb-... Bot User OAuth Token below. Set Watch to * to poll all channels automatically.',
          ].join('\n'),
          zh: [
            '1. 打开 api.slack.com/apps 创建应用 -> 进入 OAuth & Permissions。',
            '2. 添加机器人权限：channels:read、groups:read、im:read、mpim:read、channels:history、groups:history、im:history、users:read、chat:write。',
            '3. 安装到工作区后粘贴 xoxb-... 机器人令牌；监听会话填 * 可自动轮询全部频道与成员。',
          ].join('\n'),
        },
      }),
      fields: [
        field('token', 'Bot token (xoxb-...)', '机器人令牌（xoxb-...）', { kind: 'secret' }),
        field('watch', 'Channel IDs to monitor (optional, * for all)', '监听频道 ID（可选，* 监听全部）', { required: false, placeholder: '*' }),
      ],
    }],
    operations: [
      operation({ id: 'account.get', title: accountTitle, description: 'Check the current Slack connection and return its bot user ID.', effect: 'read', input: z.strictObject({}), async run(ctx) { return { data: [{ account: await checkSlack(ctx) }] } } }),
      operation({ id: 'chats.list', title: { en: 'Conversations', zh: '频道与私信' }, description: 'List accessible Slack public/private channels, group DMs, and direct messages.', effect: 'read', input: z.strictObject({}), async run(ctx) { const rows = await listSlackChats(ctx); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      operation({ id: 'contacts.list', title: { en: 'Members', zh: '工作区成员' }, description: 'List Slack workspace members with display names and handles.', effect: 'read', input: z.strictObject({}), async run(ctx) { const rows = await listSlackContacts(ctx); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      operation({ id: 'messages.list', title: { en: 'Recent messages', zh: '最近消息' }, description: 'Read recent Slack messages including uploaded files and attachment cards from one channel or DM.', effect: 'read', input: z.strictObject({ chat: target.describe('Slack channel or DM ID') }), async run(ctx, { chat }) { const rows = await readSlackHistory(ctx, chat); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      sendOp('Slack', 'channel ID', 4000, async ({ http }, channel, text) =>
        (await http.json(okEnvelope.extend({ ts: id }), { method: 'POST', path: 'chat.postMessage', json: { channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false } })).ts),
    ],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New Slack message', zh: '收到 Slack 新消息' }, fields: messageTriggerFields },
        { id: 'directory.updated', title: { en: 'Slack channels or members updated', zh: 'Slack 频道或成员更新' }, fields: directoryTriggerFields },
      ],
      webhook: readChatWebhook('Slack'),
      poll: multiChatPoll({ history: readSlackHistory, chats: listSlackChats, contacts: listSlackContacts }),
    },
    presentation: {
      accent: '#611f69',
      views: [
        { id: 'chats', title: { en: 'Channels & DMs', zh: '频道与私信' }, operation: 'chats.list', input: {}, empty: { en: 'No Slack conversations', zh: '暂无 Slack 会话' } },
        { id: 'contacts', title: { en: 'Members', zh: '成员名单' }, operation: 'contacts.list', input: {}, empty: { en: 'No Slack members', zh: '暂无成员' } },
        accountView,
      ],
      results: directoryResults,
      drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
    },
    examples: [
      { en: 'List all Slack channels and summarize today\'s discussions', zh: '列出 Slack 所有频道并总结今天的讨论' },
      { en: 'Draft a project update for Slack', zh: '为 Slack 起草一条项目进度消息' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) {
      const accountId = await checkSlack(context)
      const watch = context.secret('watch')?.trim()
      if (watch && watch !== '*' && !watch.includes(',')) await readSlackHistory(context, target.parse(watch))
      return { account: accountId }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  6. Telegram — Live getUpdates polling, all media types & chat discovery   */
/* -------------------------------------------------------------------------- */

function buildTelegramApp(): AppDefinition {
  async function checkTelegram({ http }: AppContext): Promise<string> {
    return (await http.json(okEnvelope.extend({ result: z.object({ username: id }) }), { path: 'getMe' })).result.username
  }

  async function fetchTelegramUpdates({ http }: AppContext, offset?: number): Promise<readonly Record<string, unknown>[]> {
    const res = await http.json(okEnvelope.extend({ result: z.array(z.record(z.string(), z.unknown())) }), {
      path: 'getUpdates',
      query: { ...(offset === undefined ? {} : { offset }), limit: 100, timeout: 0 },
    })
    return res.result
  }

  return defineApp({
    id: 'telegram',
    name: 'Telegram',
    family: 'messages',
    cost: 'own-account',
    mark: 'telegram',
    summary: {
      en: 'Telegram Bot — real-time getUpdates polling & webhook, all message types, groups & auto-reply',
      zh: 'Telegram 机器人：实时 getUpdates 轮询与回调、全类型消息、群组发现及自动回复',
    },
    server: { kind: 'fixed', url: 'https://api.telegram.org', editable: true },
    auth: [{
      ...tokenAuth({
        help: {
          en: [
            'Telegram Bot setup:',
            '1. Message @BotFather on Telegram and send /newbot to get your HTTP API token (123456:ABC...).',
            '2. To read all group messages (not just @mentions), send /setprivacy -> Disable in @BotFather.',
            '3. Start a chat with your bot or invite it to groups. Orsus polls getUpdates automatically — no public webhook required.',
          ].join('\n'),
          zh: [
            'Telegram 机器人接入引导：',
            '1. 在 Telegram 中联系 @BotFather 发送 /newbot 创建机器人并复制令牌（格式 123456:ABC...）。',
            '2. 如需读取群内全部消息，请在 @BotFather 发送 /setprivacy 并设为 Disable。',
            '3. 给机器人发一条消息或将其拉入群组，Orsus 会通过 getUpdates 自动实时轮询全类型消息，无需公网域名。',
          ].join('\n'),
        },
      }),
      authorize(request, values) {
        const url = new URL(request.url)
        const token = values['token']
        if (!token || !/^\d+:[\w-]+$/u.test(token)) throw new IntegrationError('Invalid Telegram bot token', 'INTEGRATION_INVALID_INPUT')
        const slash = url.pathname.lastIndexOf('/')
        url.pathname = `${url.pathname.slice(0, slash)}/bot${token}${url.pathname.slice(slash)}`
        return { ...request, url: url.href }
      },
    }],
    operations: [
      operation({ id: 'account.get', title: accountTitle, description: 'Check the current Telegram bot connection and return its username.', effect: 'read', input: z.strictObject({}), async run(ctx) { return { data: [{ account: await checkTelegram(ctx) }] } } }),
      operation({
        id: 'chats.list',
        title: { en: 'Active chats & groups', zh: '活跃会话与群组' },
        description: 'Discover recent Telegram private chats, groups, and channels from pending updates.',
        effect: 'read',
        input: z.strictObject({}),
        async run(ctx) {
          const updates = await fetchTelegramUpdates(ctx)
          const chats = new Map<string, { readonly id: string; readonly name: string; readonly type: string }>()
          for (const upd of updates) {
            const msg = asRecord(upd['message']) ?? asRecord(upd['edited_message']) ?? asRecord(upd['channel_post'])
            const chat = asRecord(msg?.['chat'])
            const cid = asStr(chat?.['id'])
            if (cid === '') continue
            const name = asStr(chat?.['title']) || [asStr(chat?.['first_name']), asStr(chat?.['last_name'])].filter(Boolean).join(' ') || asStr(chat?.['username']) || cid
            chats.set(cid, { id: cid, name, type: asStr(chat?.['type']) || 'private' })
          }
          return { data: [...chats.values()].slice(0, ctx.maxItems) }
        },
      }),
      operation({
        id: 'groups.members',
        title: { en: 'Group administrators', zh: '群管理员列表' },
        description: 'List administrators of one Telegram group or supergroup chat.',
        effect: 'read',
        input: z.strictObject({ chat: z.string().regex(/^(?:-?\d{1,16}|@\w{1,32})$/u).describe('Telegram group chat_id or @username') }),
        async run(ctx, { chat }) {
          const res = await ctx.http.json(okEnvelope.extend({ result: z.array(z.record(z.string(), z.unknown())) }), {
            path: 'getChatAdministrators', query: { chat_id: chat },
          })
          const rows = res.result.flatMap((row) => {
            const user = asRecord(row['user'])
            const uid = asStr(user?.['id'])
            if (uid === '') return []
            const name = [asStr(user?.['first_name']), asStr(user?.['last_name'])].filter(Boolean).join(' ') || asStr(user?.['username']) || uid
            return [{ id: uid, name, role: asStr(row['status']) || 'administrator' }]
          })
          return { data: rows }
        },
      }),
      operation({
        id: 'messages.list',
        title: { en: 'Recent messages', zh: '最近消息' },
        description: 'Read recent Telegram messages (text, photo, voice, audio, video, document, sticker, location, poll) from updates for a chat.',
        effect: 'read',
        input: z.strictObject({ chat: z.string().regex(/^(?:-?\d{1,16}|@\w{1,32})$/u).optional().describe('Optional Telegram chat_id filter') }),
        async run(ctx, { chat }) {
          const updates = await fetchTelegramUpdates(ctx)
          const rows: Message[] = []
          for (const upd of updates) {
            const msg = asRecord(upd['message']) ?? asRecord(upd['edited_message']) ?? asRecord(upd['channel_post'])
            if (msg === undefined) continue
            const cid = asStr(asRecord(msg['chat'])?.['id'])
            if (chat && cid !== chat) continue
            const from = asRecord(msg['from'])
            const author = [asStr(from?.['first_name']), asStr(from?.['last_name'])].filter(Boolean).join(' ') || asStr(from?.['username']) || cid
            const decoded = decodeTelegramMessage(msg)
            rows.push({
              id: asStr(msg['message_id'] ?? upd['update_id']),
              author,
              text: clip(decoded.text, 2000),
              messageType: decoded.messageType,
              at: new Date(parseTimestampMs(msg['date'])).toISOString(),
            })
          }
          return { data: rows.slice(-ctx.maxItems).reverse() }
        },
      }),
      sendOp('Telegram', 'numeric chat ID or @channel', 4096, async ({ http }, chat, text) =>
        String((await http.json(okEnvelope.extend({ result: z.object({ message_id: z.number().int() }) }),
          { method: 'POST', path: 'sendMessage', json: { chat_id: chat, text } })).result.message_id),
      'send', z.string().regex(/^(?:-?\d{1,16}|@\w{1,32})$/u)),
    ],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New Telegram message', zh: '收到 Telegram 新消息' }, fields: messageTriggerFields },
      ],
      webhook: readChatWebhook('Telegram'),
      async poll(context, cursor) {
        const parsed = cursor ? z.object({ offset: z.number().int() }).safeParse(JSON.parse(cursor)) : undefined
        const offset = parsed?.success ? parsed.data.offset : undefined
        const updates = await fetchTelegramUpdates(context, offset)
        let maxUpdate = offset !== undefined ? offset - 1 : -1
        const events: AppEvent[] = []
        for (const upd of updates) {
          const uid = Number(upd['update_id'])
          if (Number.isSafeInteger(uid) && uid > maxUpdate) maxUpdate = uid
          if (offset === undefined || (Number.isSafeInteger(uid) && uid < offset)) continue
          const msg = asRecord(upd['message']) ?? asRecord(upd['edited_message']) ?? asRecord(upd['channel_post'])
          if (msg === undefined) continue
          const chatObj = asRecord(msg['chat']) ?? {}
          const fromObj = asRecord(msg['from']) ?? {}
          const cid = asStr(chatObj['id'])
          const chatTitleVal = asStr(chatObj['title']) || asStr(chatObj['username']) || undefined
          const authorName = [asStr(fromObj['first_name']), asStr(fromObj['last_name'])].filter(Boolean).join(' ')
            || asStr(fromObj['username']) || asStr(fromObj['id']) || 'telegram-user'
          const decoded = decodeTelegramMessage(msg)
          const chatType = asStr(chatObj['type'])
          events.push(...buildInboundEvent({
            id: `tg:${String(uid)}`,
            chat: cid,
            ...(chatTitleVal ? { chatName: chatTitleVal } : {}),
            author: asStr(fromObj['id']) || authorName,
            authorName,
            text: decoded.text,
            messageType: decoded.messageType,
            at: parseTimestampMs(msg['date']),
            messageId: asStr(msg['message_id']) || String(uid),
            group: chatType === 'group' || chatType === 'supergroup',
          }))
        }
        return {
          events,
          cursor: maxUpdate >= 0 ? JSON.stringify({ offset: maxUpdate + 1 }) : (cursor ?? JSON.stringify({ offset: 0 })),
        }
      },
    },
    presentation: {
      accent: '#229ed9',
      views: [
        { id: 'chats', title: { en: 'Active chats', zh: '活跃会话' }, operation: 'chats.list', input: {}, empty: { en: 'Send a message to your bot to appear here', zh: '向机器人发送消息后将在此显示会话' } },
        accountView,
      ],
      results: {
        'account.get': { kind: 'items', title: 'account' },
        'chats.list': { kind: 'items', title: 'name', details: ['id', 'type'] },
        'groups.members': { kind: 'items', title: 'name', details: ['id', 'role'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
      },
      drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
    },
    examples: [
      { en: 'Show active Telegram chats and read recent messages', zh: '查看活跃 Telegram 会话并读取最新消息' },
      { en: 'Send a summary to my Telegram group', zh: '向我的 Telegram 群组发送摘要通知' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) { return { account: await checkTelegram(context) } },
  })
}

/* -------------------------------------------------------------------------- */
/*  7. Discord — Guilds/channels discovery, rich embeds/attachments & polling */
/* -------------------------------------------------------------------------- */

function buildDiscordApp(): AppDefinition {
  async function checkDiscord({ http }: AppContext): Promise<string> {
    return (await http.json(z.object({ id }), { path: 'users/@me' })).id
  }
  async function listDiscordChats({ http, maxItems }: AppContext): Promise<ChatRow[]> {
    const guilds = await http.json(z.array(z.object({ id, name: z.string() })), { path: 'users/@me/guilds', query: { limit: 20 } })
    const rows: ChatRow[] = []
    for (const guild of guilds.slice(0, 8)) {
      try {
        const channels = await http.json(z.array(z.object({ id, name: z.string().optional(), type: z.number().optional() })), {
          path: 'guilds/{guild}/channels', params: { guild: guild.id },
        })
        for (const ch of channels) {
          if (ch.type === 0 || ch.type === 5 || ch.type === 15 || ch.type === undefined) {
            rows.push({ id: ch.id, name: `${guild.name} #${ch.name ?? ch.id}` })
          }
        }
      } catch (err: unknown) {
        void err
        rows.push({ id: guild.id, name: guild.name })
      }
      if (rows.length >= maxItems) break
    }
    return rows.slice(0, maxItems)
  }
  async function readDiscordHistory({ http, maxItems }: AppContext, chat: string): Promise<Message[]> {
    const rows = await http.json(z.array(z.record(z.string(), z.unknown())), {
      path: 'channels/{chat}/messages', params: { chat }, query: { limit: Math.min(maxItems, 50) },
    })
    return rows.flatMap((row) => {
      const mid = asStr(row['id'])
      const authorObj = asRecord(row['author'])
      const author = asStr(authorObj?.['id'] ?? authorObj?.['username'])
      const ts = asStr(row['timestamp'])
      if (mid === '' || author === '' || ts === '') return []
      const decoded = decodeDiscordMessage(row)
      return [{ id: mid, author, text: clip(decoded.text, 2000), messageType: decoded.messageType, at: ts }]
    })
  }

  return defineApp({
    id: 'discord',
    name: 'Discord',
    family: 'messages',
    cost: 'own-account',
    mark: 'discord',
    summary: {
      en: 'Discord Bot — servers, text channels, rich attachments/embeds/stickers & auto-reply',
      zh: 'Discord 机器人：服务器与频道列表、附件/卡片/贴纸全类型消息及自动回复',
    },
    server: { kind: 'fixed', url: 'https://discord.com/api/v10', editable: true },
    auth: [{
      ...tokenAuth({
        prefix: 'Bot ',
        help: {
          en: [
            'Discord Bot setup:',
            '1. Open discord.com/developers/applications -> New Application -> Bot -> Reset Token to copy your Bot Token.',
            '2. Enable "Message Content Intent" and "Server Members Intent" under Privileged Gateway Intents.',
            '3. Invite the bot with View Channels, Read Message History, and Send Messages. Set Watch to * to poll all server text channels.',
          ].join('\n'),
          zh: [
            'Discord 机器人接入引导：',
            '1. 打开 discord.com/developers/applications 创建应用 -> Bot -> 复制 Bot Token。',
            '2. 开启 Privileged Gateway Intents 中的 Message Content Intent 与 Server Members Intent。',
            '3. 邀请机器人进服并授予查看频道、读取历史与发送消息权限；监听频道填 * 可自动轮询全部频道。',
          ].join('\n'),
        },
      }),
      fields: [
        field('token', 'Bot token', '机器人令牌', { kind: 'secret' }),
        field('watch', 'Channel IDs to monitor (optional, * for all)', '监听频道 ID（可选，* 监听全部）', { required: false, placeholder: '*' }),
      ],
    }],
    operations: [
      operation({ id: 'account.get', title: accountTitle, description: 'Check the current Discord bot connection and return its user ID.', effect: 'read', input: z.strictObject({}), async run(ctx) { return { data: [{ account: await checkDiscord(ctx) }] } } }),
      operation({ id: 'chats.list', title: { en: 'Server channels', zh: '服务器频道' }, description: 'List Discord servers and text channels accessible to the bot.', effect: 'read', input: z.strictObject({}), async run(ctx) { const rows = await listDiscordChats(ctx); return { data: rows } } }),
      operation({ id: 'messages.list', title: { en: 'Recent messages', zh: '最近消息' }, description: 'Read recent Discord messages including attachments, embeds, stickers, and forwards.', effect: 'read', input: z.strictObject({ chat: target.describe('Discord channel ID') }), async run(ctx, { chat }) { const rows = await readDiscordHistory(ctx, chat); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      sendOp('Discord', 'channel ID', 2000, async ({ http }, chat, content) =>
        (await http.json(z.object({ id }), { method: 'POST', path: 'channels/{chat}/messages', params: { chat }, json: { content, allowed_mentions: { parse: [] } } })).id),
    ],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New Discord message', zh: '收到 Discord 新消息' }, fields: messageTriggerFields },
        { id: 'directory.updated', title: { en: 'Discord channels updated', zh: 'Discord 频道更新' }, fields: directoryTriggerFields },
      ],
      webhook: readChatWebhook('Discord'),
      poll: multiChatPoll({ history: readDiscordHistory, chats: listDiscordChats }),
    },
    presentation: {
      accent: '#5865f2',
      views: [
        { id: 'chats', title: { en: 'Channels', zh: '频道列表' }, operation: 'chats.list', input: {}, empty: { en: 'No Discord channels found', zh: '暂无 Discord 频道' } },
        accountView,
      ],
      results: chatResults,
      drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
    },
    examples: [
      { en: 'List Discord channels and summarize recent messages', zh: '列出 Discord 频道并总结最新消息' },
      { en: 'Post a release note to a Discord channel', zh: '向 Discord 频道发布更新公告' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) {
      const accountId = await checkDiscord(context)
      const watch = context.secret('watch')?.trim()
      if (watch && watch !== '*' && !watch.includes(',')) await readDiscordHistory(context, target.parse(watch))
      return { account: accountId }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  8. Microsoft Teams — Chats, people directory, HTML/attachments & polling  */
/* -------------------------------------------------------------------------- */

function buildTeamsApp(): AppDefinition {
  async function checkTeams({ http }: AppContext): Promise<string> {
    return (await http.json(z.object({ id }), { path: 'me' })).id
  }
  async function listTeamsChats({ http, maxItems }: AppContext): Promise<ChatRow[]> {
    const result = await http.json(z.object({ value: z.array(z.object({ id, topic: z.string().nullish(), chatType: id })) }), {
      path: 'me/chats', query: { $top: Math.min(maxItems, 50) },
    })
    return result.value.map(item => ({ id: item.id, name: item.topic || item.chatType }))
  }
  async function listTeamsContacts({ http, maxItems }: AppContext): Promise<ContactRow[]> {
    const res = await http.json(z.object({
      value: z.array(z.object({ id, displayName: z.string().nullish(), userPrincipalName: z.string().nullish() })),
    }), { path: 'me/people', query: { $top: Math.min(maxItems, 50) } })
    return res.value.map(p => ({ id: p.id, name: p.displayName || p.id, ...(p.userPrincipalName ? { detail: p.userPrincipalName } : {}) }))
  }
  async function readTeamsHistory({ http, maxItems }: AppContext, chat: string): Promise<Message[]> {
    const result = await http.json(z.object({ value: z.array(z.record(z.string(), z.unknown())) }), {
      path: 'chats/{chat}/messages', params: { chat }, query: { $top: Math.min(maxItems, 50) },
    })
    return result.value.flatMap((row) => {
      const mid = asStr(row['id'])
      const at = asStr(row['createdDateTime'])
      if (mid === '' || at === '') return []
      const fromObj = asRecord(row['from'])
      const author = asStr(asRecord(fromObj?.['user'])?.['id'] ?? asRecord(fromObj?.['application'])?.['id']) || 'Teams'
      const decoded = decodeTeamsMessage(row)
      return [{ id: mid, author, text: clip(decoded.text, 2000), messageType: decoded.messageType, at }]
    })
  }

  return defineApp({
    id: 'teams',
    name: 'Microsoft Teams',
    family: 'messages',
    cost: 'own-account',
    mark: 'teams',
    summary: {
      en: 'Microsoft Teams — 1:1/group/meeting chats, people directory, rich HTML/attachments & live polling',
      zh: 'Microsoft Teams：单聊/群聊/会议消息、联系人目录、附件解析与实时同步',
    },
    server: { kind: 'fixed', url: 'https://graph.microsoft.com/v1.0', editable: true },
    auth: [{
      ...tokenAuth({
        help: {
          en: 'Use a delegated Microsoft Graph token with User.Read, Chat.Read, People.Read, and ChatMessage.Send permissions. Set Watch to * to poll all chats.',
          zh: '使用包含 User.Read、Chat.Read、People.Read 与 ChatMessage.Send 权限的 Microsoft Graph 委托令牌；监听会话填 * 可自动轮询全部聊天。',
        },
      }),
      fields: [
        field('token', 'Graph access token', 'Microsoft Graph 访问令牌', { kind: 'secret' }),
        field('watch', 'Chat IDs to monitor (optional, * for all)', '监听会话 ID（可选，* 监听全部）', { required: false, placeholder: '*' }),
      ],
    }],
    operations: [
      operation({ id: 'account.get', title: accountTitle, description: 'Check the current Microsoft Teams Graph connection and return its user ID.', effect: 'read', input: z.strictObject({}), async run(ctx) { return { data: [{ account: await checkTeams(ctx) }] } } }),
      operation({ id: 'chats.list', title: { en: 'Conversations', zh: '会话列表' }, description: 'List accessible Microsoft Teams one-to-one, group, and meeting chats.', effect: 'read', input: z.strictObject({}), async run(ctx) { const rows = await listTeamsChats(ctx); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      operation({ id: 'contacts.list', title: { en: 'People', zh: '联系人' }, description: 'List Microsoft Teams people and collaborators via Microsoft Graph.', effect: 'read', input: z.strictObject({}), async run(ctx) { const rows = await listTeamsContacts(ctx); return { data: rows.slice(0, ctx.maxItems) } } }),
      operation({ id: 'messages.list', title: { en: 'Recent messages', zh: '最近消息' }, description: 'Read recent Microsoft Teams messages including HTML content and file attachments.', effect: 'read', input: z.strictObject({ chat: target.describe('Teams chat ID') }), async run(ctx, { chat }) { const rows = await readTeamsHistory(ctx, chat); return { data: rows.slice(0, ctx.maxItems), more: rows.length >= Math.min(ctx.maxItems, 50) } } }),
      sendOp('Teams', 'chat ID', 4000, async ({ http }, chat, content) =>
        (await http.json(z.object({ id }), { method: 'POST', path: 'chats/{chat}/messages', params: { chat }, json: { body: { contentType: 'text', content } } })).id),
    ],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New Teams message', zh: '收到 Teams 新消息' }, fields: messageTriggerFields },
        { id: 'directory.updated', title: { en: 'Teams chats or contacts updated', zh: 'Teams 会话或联系人更新' }, fields: directoryTriggerFields },
      ],
      webhook: readChatWebhook('Microsoft Teams'),
      poll: multiChatPoll({ history: readTeamsHistory, chats: listTeamsChats, contacts: listTeamsContacts }),
    },
    presentation: {
      accent: '#5059c9',
      views: [
        { id: 'chats', title: { en: 'Chats', zh: '会话列表' }, operation: 'chats.list', input: {}, empty: { en: 'No Teams chats', zh: '暂无 Teams 会话' } },
        { id: 'contacts', title: { en: 'People', zh: '联系人' }, operation: 'contacts.list', input: {}, empty: { en: 'No contacts loaded', zh: '暂无联系人' } },
        accountView,
      ],
      results: directoryResults,
      drafts: { 'messages.send': { kind: 'message', to: ['chat'], text: 'text' } },
    },
    examples: [
      { en: 'List my Teams chats and summarize the latest thread', zh: '查看我的 Teams 会话并总结最新讨论' },
      { en: 'Send a status update in Microsoft Teams', zh: '在 Microsoft Teams 中发送项目进度更新' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) {
      const accountId = await checkTeams(context)
      const watch = context.secret('watch')?.trim()
      if (watch && watch !== '*' && !watch.includes(',')) await readTeamsHistory(context, target.parse(watch))
      return { account: accountId }
    },
  })
}

/* -------------------------------------------------------------------------- */
/*  9. DingTalk — Enterprise Robot App + Custom Webhook Bot + Rich Webhook    */
/* -------------------------------------------------------------------------- */

async function dingToken(context: AppContext): Promise<string> {
  return (await context.http.json(z.object({ accessToken: id }), {
    method: 'POST', path: 'oauth2/accessToken', json: { appKey: required(context, 'appKey'), appSecret: required(context, 'appSecret') },
  })).accessToken
}

function dingSend(group: boolean): OperationDefinition {
  return sendOp('DingTalk', group ? 'group openConversationId' : 'userId', 2000, async (context, chat, content) => {
    const hookToken = context.secret('webhookToken')
    if (hookToken) {
      const signSecret = context.secret('signSecret')
      const query: Record<string, string> = { access_token: hookToken }
      if (signSecret) {
        const ts = String(Date.now())
        query['timestamp'] = ts
        query['sign'] = createHmac('sha256', signSecret).update(`${ts}\n${signSecret}`).digest('base64')
      }
      await context.http.json(accepted, { method: 'POST', path: 'robot/send', query, json: { msgtype: 'text', text: { content } } })
      return 'webhook-sent'
    }
    const receipt = await context.http.json(z.object({
      processQueryKey: id,
      invalidStaffIdList: z.array(id).max(0).optional(),
      flowControlledStaffIdList: z.array(id).max(0).optional(),
    }), {
      method: 'POST', path: group ? 'robot/groupMessages/send' : 'robot/oToMessages/batchSend',
      headers: { 'x-acs-dingtalk-access-token': await dingToken(context) },
      json: {
        robotCode: required(context, 'robotCode'), msgKey: 'sampleText', msgParam: JSON.stringify({ content }),
        ...group ? { openConversationId: chat } : { userIds: [chat] },
      },
    })
    return receipt.processQueryKey
  }, group ? 'group' : 'send', z.string().regex(/^[\w+/=-]{1,256}$/u))
}

function buildDingtalkApp(): AppDefinition {
  const robotAuth: AuthMethod = {
    id: 'robot',
    label: { en: 'Internal App Robot (Recommended)', zh: '企业内部应用机器人（推荐）' },
    kind: 'fields',
    fields: [
      field('appKey', 'Client ID / AppKey', 'Client ID / AppKey'),
      field('appSecret', 'Client Secret / AppSecret', '应用密钥 AppSecret', { kind: 'secret' }),
      field('robotCode', 'RobotCode', '机器人编码 RobotCode'),
    ],
    help: {
      en: [
        'DingTalk setup:',
        '1. Open open-dev.dingtalk.com -> Create Enterprise Internal App -> Add Robot capability.',
        '2. Copy Client ID (AppKey), Client Secret (AppSecret), and RobotCode, then publish the app.',
        '3. Configure Message Receiving URL to Orsus Webhook URL to receive text, richText, image, voice (with ASR), video, file, and forward messages.',
      ].join('\n'),
      zh: [
        '钉钉机器人接入引导：',
        '1. 打开钉钉开放平台（open-dev.dingtalk.com）创建企业内部应用并添加机器人能力。',
        '2. 复制 Client ID（AppKey）、Client Secret（AppSecret）与 RobotCode 并发布版本。',
        '3. 将消息接收地址设为 Orsus 推送地址，即可实时接收文本、富文本、图片、语音转文字、视频、文件与转发记录。',
      ].join('\n'),
    },
    authorize: request => request,
  }

  const webhookAuth: AuthMethod = {
    id: 'webhook-bot',
    label: { en: 'Custom Group Webhook Bot', zh: '自定义群机器人' },
    kind: 'fields',
    fields: [
      field('webhookToken', 'Webhook access_token', '群机器人 access_token', { kind: 'secret' }),
      field('signSecret', 'Sign Secret (SEC..., optional)', '加签密钥（SEC...，可选）', { kind: 'secret', required: false }),
    ],
    help: {
      en: 'Set server URL to https://oapi.dingtalk.com and paste the access_token (and optional SEC... secret) from your DingTalk group custom bot.',
      zh: '将上方地址改为 https://oapi.dingtalk.com，粘贴钉钉自定义群机器人的 access_token（以及可选加签密钥 SEC...）。',
    },
    authorize: request => request,
  }

  // Keep decodeDingTalkMessage referenced cleanly in tests and direct decode helper.
  void decodeDingTalkMessage

  return defineApp({
    id: 'dingtalk',
    name: 'DingTalk',
    family: 'messages',
    cost: 'own-account',
    mark: 'dingtalk',
    summary: {
      en: 'DingTalk Internal Robot & Group Webhook — all-type message callbacks, 1:1 & group auto-send',
      zh: '钉钉企业机器人与群 Webhook：全类型消息回调、单聊与群聊自动发送',
    },
    server: { kind: 'fixed', url: 'https://api.dingtalk.com/v1.0', editable: true },
    auth: [robotAuth, webhookAuth],
    operations: [
      operation({
        id: 'account.get',
        title: accountTitle,
        description: 'Check the current DingTalk connection and return its AppKey or webhook status.',
        effect: 'read',
        input: z.strictObject({}),
        async run(ctx) {
          if (ctx.secret('webhookToken')) return { data: [{ account: 'DingTalk Group Webhook' }] }
          await dingToken(ctx)
          return { data: [{ account: required(ctx, 'appKey') }] }
        },
      }),
      dingSend(false),
      dingSend(true),
    ],
    events: {
      triggers: [
        { id: 'message.received', title: { en: 'New DingTalk message', zh: '收到钉钉新消息' }, fields: messageTriggerFields, deliveryOnly: true },
      ],
      webhook: readChatWebhook('DingTalk'),
    },
    presentation: {
      accent: '#0089ff',
      views: [accountView],
      results: { 'account.get': { kind: 'items', title: 'account' } },
      drafts: {
        'messages.send': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.group': { kind: 'message', to: ['chat'], text: 'text' },
      },
    },
    examples: [
      { en: 'Send a standup summary to our DingTalk group', zh: '向钉钉项目群发送每日站会汇总' },
      { en: 'Notify a colleague on DingTalk', zh: '通过钉钉给同事发送提醒消息' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) {
      if (context.secret('webhookToken')) return { account: 'DingTalk Group Webhook' }
      await dingToken(context)
      return { account: required(context, 'appKey') }
    },
  })
}

/**
 * Create the nine core chat service definitions wired to the Host's optional local WeChat/QQ runtime bridge
 * and effect-scoped WeChat/QQ automation services.
 * @param host - lazy resolver returning the mounted Host local message runtime and WeChat onboarding provider.
 * @param runtime - optional effect-scoped token cache, QQ WebSocket gateway supervisor, and WeChat rate guard.
 * @returns core chat `AppDefinition` entries (`qq`, `wechat`, `wecom`, `slack`, `telegram`, `discord`, `feishu`, `teams`, `dingtalk`).
 */
export function createChatApps(
  host: LocalMessageHostResolver = EMPTY_HOST,
  runtime: ChatRuntimeServices = {},
): readonly AppDefinition[] {
  const qqTokenCache = runtime.qqTokenCache ?? new QqBotTokenCache()
  const qqGateway = runtime.qqGateway ?? new QqBotGatewaySupervisor()
  const wechatSendLimit = runtime.wechatSendLimit ?? new WechatSendLimit()
  const wechatauto = runtime.wechatauto ?? new WechatautoSupervisor()
  return [
    buildQqApp(host, qqTokenCache, qqGateway, runtime.qqauto),
    buildWechatApp(wechatauto, wechatSendLimit),
    buildWecomApp(),
    buildSlackApp(),
    buildTelegramApp(),
    buildDiscordApp(),
    buildFeishuApp(),
    buildTeamsApp(),
    buildDingtalkApp(),
  ]
}

/** Default static core chat app definitions for tests and offline catalogue inspection. */
export const chatApps: readonly AppDefinition[] = createChatApps()
