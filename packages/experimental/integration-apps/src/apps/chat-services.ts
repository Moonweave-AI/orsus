/**
 * Core messaging integrations: WeChat (Local DB + WeChat Hook PC Bridge + Official Account), QQ (OneBot v11 /
 * NapCat / LLOneBot / Lagrange + Local QQ Bridge + Official Bot), Feishu / Lark, WeCom, DingTalk, Slack, Telegram,
 * Discord, and Microsoft Teams.
 * @module @moonweaveai/orsus-experimental-integration-apps/chat-services
 */

import { createHmac } from 'node:crypto'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppDefinition, AppEvent, AuthField, AuthMethod, EventSource, LocalText, OperationDefinition, OperationResult,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { AppPresentation, LiveView } from '@moonweaveai/orsus-experimental-integrations'
import { z } from 'zod'
import {
  formatLocalWechatMessage, listLocalQqConversations, listLocalQqMessages, resolveLocalWechatAccount,
  type LocalMessageHostResolver, type LocalWechatContact, type QqLiveSyncDiagnosis, type WechatLiveSyncDiagnosis,
} from './local-message-bridge.ts'
import {
  buildDirectoryUpdatedEvent, buildInboundEvent, decodeDingTalkMessage, decodeDiscordMessage, decodeFeishuMessage,
  decodeOneBotMessage, decodeSlackMessage, decodeTeamsMessage, decodeTelegramMessage, decodeWechatHookMessage,
  decodeWecomKfMessage, directoryDigest, parseTimestampMs, readChatWebhook,
} from './messaging-protocol.ts'
import {
  asRecord, asStr, buildQqBotMessagePayload, callDiscoveredLoopbackOneBot, probeActiveLocalOneBot, qqBotRoute,
  QqBotGatewaySupervisor, QqBotTokenCache, QqReplySequence, recallQqBotMessage, sendQqBotMedia, type LocalOneBotEndpoint,
} from './qqbot-v2.ts'
import { watchPosition } from './watch-position.ts'
import { WechatSendLimit } from './send-limit.ts'

const id = z.string().min(1)
const target = z.string().regex(/^[\w:@.+=-]{1,256}$/u)
const nameSearch = z.strictObject({ search: z.string().max(120).optional() })

function wechatDiagJson(diag: WechatLiveSyncDiagnosis | undefined): Record<string, JsonValue> {
  if (diag === undefined) return {}
  return {
    liveSync: diag.liveSync,
    ...(diag.platform === undefined ? {} : { platform: diag.platform }),
    hostAppName: diag.hostAppName,
    ...(diag.hostAppPath === undefined ? {} : { hostAppPath: diag.hostAppPath }),
    ...(diag.latestMessageAt === undefined ? {} : { latestMessageAt: diag.latestMessageAt }),
  }
}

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

/** The WeChat account typed or picked by the member, else the one this connection signed in with, so that it never changes to another. */
function wechatAccount(context: AppContext): string | undefined {
  return context.secret('localAccount')?.trim() || context.connection.account || undefined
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
}

/* -------------------------------------------------------------------------- */
/*  1. WeChat — Local DB (SQLCipher/WCDB4) + WeChat Hook PC + Official Acct   */
/* -------------------------------------------------------------------------- */

type WechatMode = 'local-db' | 'hook' | 'token'

function detectWechatMode(context: AppContext): WechatMode {
  if (context.secret('token')) return 'token'
  if (context.secret('hookToken') !== undefined || context.secret('hookAccount') !== undefined || context.secret('watch') !== undefined) {
    return 'hook'
  }
  if (context.secret('localAccount') !== undefined || context.connection.baseUrl.includes('local.wechat.orsus')) {
    return 'local-db'
  }
  return 'hook'
}

async function hookRequest(context: AppContext, paths: readonly { readonly method: 'GET' | 'POST'; readonly path: string; readonly json?: JsonValue }[]): Promise<unknown> {
  let lastError: unknown
  for (const step of paths) {
    try {
      const res = await context.http.send({
        method: step.method,
        path: step.path,
        ...(step.json === undefined ? {} : { json: step.json }),
        accept: [404, 405],
      })
      if (res.status === 404 || res.status === 405) continue
      const bodyText = res.text().trim()
      if (bodyText === '') return {}
      const parsed: unknown = JSON.parse(bodyText)
      return parsed
    } catch (error: unknown) {
      lastError = error
    }
  }
  if (lastError instanceof IntegrationError) throw lastError
  throw new IntegrationError(
    'WeChat Hook endpoint did not respond. Verify wechat-hook is running (default http://127.0.0.1:30001).',
    'INTEGRATION_FAILED',
    {
      problem: 'unreachable',
      cause: lastError,
      local: {
        en: 'WeChat Hook bridge did not respond. Verify wechat-hook is running on http://127.0.0.1:30001 and desktop WeChat is logged in.',
        zh: 'WeChat Hook 本地桥接未响应。请确认电脑版微信已登录且 wechat-hook 正在运行（默认 http://127.0.0.1:30001）。',
      },
    },
  )
}

function extractHookList(raw: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw.map(asRecord).filter(item => item !== undefined)
  const obj = asRecord(raw)
  if (obj === undefined) return []
  for (const key of ['data', 'items', 'list', 'contacts', 'chatrooms', 'rooms', 'messages', 'sessions']) {
    const val = obj[key]
    if (Array.isArray(val)) return val.map(asRecord).filter(item => item !== undefined)
    const nested = asRecord(val)
    if (nested !== undefined) {
      for (const inner of ['items', 'list', 'contacts', 'chatrooms', 'messages', 'members']) {
        const innerList = nested[inner]
        if (Array.isArray(innerList)) return innerList.map(asRecord).filter(item => item !== undefined)
      }
    }
  }
  return []
}

function buildWechatApp(hostOf: LocalMessageHostResolver, sendLimit: WechatSendLimit): AppDefinition {
  async function localWechatContacts(
    context: AppContext, kind: 'friend' | 'group', search: string | undefined, row: (contact: LocalWechatContact) => JsonValue,
  ): Promise<OperationResult> {
    const { runtime, account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
    const page = await runtime.wechatContacts(account.accountId, {
      kind,
      ...(search ? { search } : {}),
      limit: Math.min(context.maxItems, 200),
    })
    return { data: page.items.slice(0, context.maxItems).map(row), more: page.nextCursor !== null }
  }

  const localDbAuth: AuthMethod = {
    id: 'local-db',
    label: { en: 'Local WeChat on this computer (Silent, Recommended)', zh: '一键连接本机微信（静默模式，推荐）' },
    kind: 'fields',
    get fields(): readonly AuthField[] {
      const info = hostOf().discovered?.()
      const ready = info?.wechatAccounts ?? []
      const meta = [
        ...(info?.wechatLiveSync === undefined ? [] : [`liveSync=${info.wechatLiveSync}`]),
        ...(info?.wechatHostApp === undefined ? [] : [`hostApp=${info.wechatHostApp}`]),
      ]
      const suffix = meta.length > 0 ? `|${meta.join('|')}` : ''
      return [
        field('localAccount', 'Local WeChat account ID (optional — auto-detect)', '本地微信账号 ID（留空自动发现）', {
          required: false,
          placeholder: ready.length > 0 ? `orsus-ready:${ready.join(',')}${suffix}` : 'wxid_... (optional)',
        }),
      ]
    },
    help: {
      en: [
        '1. Sign in to desktop WeChat on this computer (Windows, macOS, or Linux).',
        '2. Orsus silently reads your local WCDB4 database in the background using your OS credential store (Windows Credential Manager, macOS Keychain, or Linux Secret Service) — no keys or screen OCR needed.',
        '3. This built-in mode is read-only; to send messages automatically, connect via the WeChat Hook bridge tab.',
      ].join('\n'),
      zh: [
        '1. 在这台电脑（Windows、macOS 或 Linux）上登录电脑版微信。',
        '2. Orsus 通过系统安全凭据库（Windows 凭据管理器 / macOS 钥匙串 / Linux Secret Service）在后台静默直读本地 WCDB4 数据库，无需填写密钥、无需屏幕 OCR。',
        '3. 内置直读模式为只读实时同步；如需自动发送微信消息，请改用「WeChat Hook 本地桥接」。',
      ].join('\n'),
    },
    authorize: request => request,
  }

  const hookAuth: AuthMethod = {
    id: 'hook',
    label: { en: 'WeChat Hook PC Bridge', zh: 'WeChat Hook 本地桥接' },
    kind: 'fields',
    fields: [
      field('hookToken', 'Hook API token (optional)', 'Hook 接口密钥（可选，未设密码留空）', { kind: 'secret', required: false }),
      field('hookAccount', 'Account label / wxid (optional)', '微信号或备注（可选）', { required: false, placeholder: 'wxid_...' }),
      field('watch', 'Chats to poll (optional, * for all)', '轮询会话（留空或 * 监听全部）', { required: false, placeholder: '*' }),
    ],
    help: {
      en: [
        'Compatible with github.com/shuziyuxingxing-stack/wechat-hook (and WeChatFerry / Gewechat HTTP bridges):',
        '1. Log in to PC WeChat and start wechat-hook (default HTTP API: http://127.0.0.1:30001).',
        '2. Keep http://127.0.0.1:30001 above (or edit the address if running on another port/LAN host).',
        '3. Leave API token empty unless you enabled token auth in your Hook service.',
        '4. Supports real-time full-type message reading, full group & friend lists, plus auto-sending text, images, files, voice, and pats.',
        'These bridges are programs of other authors that change the running WeChat app; Orsus neither ships nor checks them. WeChat may restrict accounts that use them, so decide for yourself and prefer a second account.',
      ].join('\n'),
      zh: [
        '兼容 github.com/shuziyuxingxing-stack/wechat-hook（及同类本地微信 Hook HTTP 桥接）：',
        '1. 登录电脑版微信并启动 wechat-hook（默认本地 HTTP 服务地址 http://127.0.0.1:30001）。',
        '2. 上方服务器地址默认 http://127.0.0.1:30001（如修改端口或局域网部署请直接修改）。',
        '3. 若 Hook 未开启鉴权，密钥留空即可直接连接。',
        '4. 支持实时全类型消息接收、完整群聊与好友名单同步，以及自动发送文字、图片、文件、语音和拍一拍。',
        '这类桥接由第三方开发，会改动正在运行的微信；Orsus 不提供也未检验这些程序。微信可能限制使用它们的账号，请自行判断，建议使用小号。',
      ].join('\n'),
    },
    authorize(request, values) {
      const tok = values['hookToken']
      if (!tok) return request
      return { ...request, headers: { ...request.headers, authorization: `Bearer ${tok}`, 'x-hook-token': tok } }
    },
  }

  const officialTokenAuth = queryTokenAuth(
    {
      en: 'Official Account / Service Account fallback: set server URL to https://api.weixin.qq.com/cgi-bin and paste a current access_token with customer service permissions.',
      zh: '微信公众号客服回退模式：将上方地址改为 https://api.weixin.qq.com/cgi-bin 并填写具有客服消息权限的 access_token。',
    },
    [],
    { en: 'Official Account Token', zh: '微信公众号 Token' },
  )

  async function checkWechat(context: AppContext): Promise<string> {
    const mode = detectWechatMode(context)
    if (mode === 'token') {
      const token = required(context, 'token')
      await context.http.json(z.object({ ip_list: z.array(id).min(1) }), { path: 'getcallbackip', query: { access_token: token } })
      return 'WeChat Official Account'
    }
    if (mode === 'local-db') {
      const { account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
      return account.accountId
    }
    const raw = await hookRequest(context, [
      { method: 'POST', path: 'GetSelfProfile', json: {} },
      { method: 'GET', path: 'GetSelfProfile' },
      { method: 'GET', path: 'api/self' },
      { method: 'GET', path: 'status' },
    ])
    const obj = asRecord(raw)
    if (obj?.['ok'] === false || (typeof obj?.['code'] === 'number' && obj['code'] !== 0 && obj['code'] !== 200)) {
      throw new IntegrationError('WeChat Hook returned an error status', 'INTEGRATION_BAD_ANSWER')
    }
    const data = asRecord(obj?.['data']) ?? obj
    const name = asStr(data?.['nickName'] ?? data?.['nickname'] ?? data?.['name'])
    const wxid = asStr(data?.['wxid'] ?? data?.['account'] ?? data?.['id'])
    const label = name !== '' && wxid !== '' && name !== wxid ? `${name} (${wxid})` : (name || wxid || context.secret('hookAccount') || 'WeChat Hook')
    return label
  }

  async function readHookContactsAndGroups(context: AppContext): Promise<{
    readonly friends: readonly { readonly id: string; readonly name: string; readonly nickname: string; readonly remark: string; readonly kind: 'friend' }[]
    readonly groups: readonly { readonly id: string; readonly name: string; readonly memberCount: number; readonly kind: 'group' }[]
  }> {
    const [contacts, rooms] = await Promise.allSettled([
      hookRequest(context, [
        { method: 'POST', path: 'GetContactList', json: {} },
        { method: 'GET', path: 'GetContactList' },
        { method: 'GET', path: 'api/contacts' },
      ]),
      hookRequest(context, [
        { method: 'POST', path: 'GetChatRoomList', json: {} },
        { method: 'GET', path: 'GetChatRoomList' },
        { method: 'GET', path: 'api/chatrooms' },
      ]),
    ])
    // A bridge may offer one of the two lists; without either there is nothing to show but the error.
    if (contacts.status === 'rejected' && rooms.status === 'rejected') throw contacts.reason
    const contactRaw = contacts.status === 'fulfilled' ? contacts.value : []
    const roomRaw = rooms.status === 'fulfilled' ? rooms.value : []

    const friendsMap = new Map<string, { readonly id: string; readonly name: string; readonly nickname: string; readonly remark: string; readonly kind: 'friend' }>()
    const groupsMap = new Map<string, { readonly id: string; readonly name: string; readonly memberCount: number; readonly kind: 'group' }>()

    for (const row of extractHookList(roomRaw)) {
      const gid = asStr(row['chatroomId'] ?? row['roomid'] ?? row['roomId'] ?? row['wxid'] ?? row['id'])
      if (gid === '') continue
      const gname = asStr(row['nickName'] ?? row['nickname'] ?? row['name'] ?? row['roomName']) || gid
      const countRaw = row['memberCount'] ?? row['member_count'] ?? (Array.isArray(row['members']) ? row['members'].length : 0)
      groupsMap.set(gid, { id: gid, name: gname, memberCount: Number(countRaw) || 0, kind: 'group' })
    }

    for (const row of extractHookList(contactRaw)) {
      const cid = asStr(row['wxid'] ?? row['userName'] ?? row['id'])
      if (cid === '') continue
      const nickname = asStr(row['nickName'] ?? row['nickname'] ?? row['name'])
      const remark = asStr(row['remark'] ?? row['conRemark'])
      const display = remark || nickname || asStr(row['alias']) || cid
      if (cid.endsWith('@chatroom')) {
        if (!groupsMap.has(cid)) {
          groupsMap.set(cid, { id: cid, name: display, memberCount: Number(row['memberCount'] ?? 0) || 0, kind: 'group' })
        }
      } else {
        friendsMap.set(cid, { id: cid, name: display, nickname, remark, kind: 'friend' })
      }
    }

    return { friends: [...friendsMap.values()], groups: [...groupsMap.values()] }
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active WeChat connection (local DB, WeChat Hook, or Official Account) and return its account identifier.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectWechatMode(context)
      const account = await checkWechat(context)
      if (mode === 'local-db') {
        const diag = await hostOf().diagnoseWechatLive?.(wechatAccount(context) ?? account)
        return { data: [{ account, mode, ...wechatDiagJson(diag) }] }
      }
      return { data: [{ account, mode }] }
    },
  })

  const wechatLiveSyncOp = operation({
    id: 'live.sync',
    title: { en: 'Activate live WeChat sync', zh: '开启微信实时同步' },
    description: 'Open macOS Full Disk Access settings, reveal the host application in Finder, or rescan live WeChat 4.2 databases.',
    effect: 'write',
    input: z.strictObject({
      action: z.enum(['open-fda', 'reveal-host-app', 'resync']),
    }),
    preview: ({ action }) => `WeChat live sync · ${action}`,
    async run(context, { action }) {
      const diag = await hostOf().runWechatLiveAction?.(action, wechatAccount(context))
      return { data: diag === undefined ? { liveSync: 'reader-missing', hostAppName: 'Orsus' } : wechatDiagJson(diag) }
    },
  })

  const chatsOp = operation({
    id: 'chats.list',
    title: { en: 'Conversations', zh: '最近会话' },
    description: 'List active WeChat direct and group conversations with latest message previews and real-time timestamps.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectWechatMode(context)
      if (mode === 'local-db') {
        const { runtime, account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
        const page = await runtime.wechatConversations(account.accountId, { limit: Math.min(context.maxItems, 200) })
        const rows = page.items.map((item) => {
          const formatted = formatLocalWechatMessage(item.lastMessage)
          return {
            id: item.conversationId,
            name: item.name ?? item.conversationId,
            kind: item.kind ?? 'other',
            preview: clip(formatted.text, 160),
            at: item.lastMessage.occurredAt,
          }
        })
        return { data: rows.slice(0, context.maxItems), more: page.nextCursor !== null }
      }
      if (mode === 'hook') {
        const sessionRaw = await hookRequest(context, [
          { method: 'POST', path: 'GetSessionList', json: { limit: Math.min(context.maxItems, 200) } },
          { method: 'GET', path: 'GetSessionList' },
        ]).catch(() => undefined)
        const sessions = extractHookList(sessionRaw)
        if (sessions.length > 0) {
          const rows = sessions.slice(0, context.maxItems).map((row) => {
            const cid = asStr(row['talker'] ?? row['wxid'] ?? row['roomid'] ?? row['id'])
            const name = asStr(row['name'] ?? row['nickName'] ?? row['remark'] ?? row['roomName']) || cid
            const preview = asStr(row['lastMessage'] ?? row['content'] ?? row['summary'])
            const at = row['timestamp'] !== undefined ? new Date(parseTimestampMs(row['timestamp'])).toISOString() : ''
            return { id: cid, name, kind: cid.endsWith('@chatroom') ? 'group' : 'friend', preview, at }
          }).filter(row => row.id !== '')
          return { data: rows, more: sessions.length >= context.maxItems }
        }
        const { groups, friends } = await readHookContactsAndGroups(context)
        const merged = [
          ...groups.map(g => ({ id: g.id, name: g.name, kind: 'group', preview: '', at: '' })),
          ...friends.map(f => ({ id: f.id, name: f.name, kind: 'friend', preview: '', at: '' })),
        ]
        return { data: merged.slice(0, context.maxItems), more: merged.length > context.maxItems }
      }
      return { data: [] }
    },
  })

  const groupsOp = operation({
    id: 'groups.list',
    title: { en: 'WeChat groups', zh: '微信群聊名单' },
    description: 'List all WeChat group chats with resolved group names and member counts.',
    effect: 'read',
    input: nameSearch,
    async run(context, { search }) {
      const mode = detectWechatMode(context)
      if (mode === 'local-db') {
        return await localWechatContacts(context, 'group', search, c => ({
          id: c.conversationId, name: c.name, memberCount: c.memberCount ?? 0, kind: 'group',
        }))
      }
      if (mode === 'hook') {
        const { groups } = await readHookContactsAndGroups(context)
        const query = search?.trim().toLowerCase() ?? ''
        const filtered = query === '' ? groups : groups.filter(g => g.name.toLowerCase().includes(query) || g.id.toLowerCase().includes(query))
        return { data: filtered.slice(0, context.maxItems), more: filtered.length > context.maxItems }
      }
      return { data: [] }
    },
  })

  const contactsOp = operation({
    id: 'contacts.list',
    title: { en: 'WeChat friends', zh: '微信好友名单' },
    description: 'List all WeChat friends with resolved remark names, nicknames, and wxids.',
    effect: 'read',
    input: nameSearch,
    async run(context, { search }) {
      const mode = detectWechatMode(context)
      if (mode === 'local-db') {
        return await localWechatContacts(context, 'friend', search, c => ({
          id: c.contactId, name: c.name, nickname: c.nickname ?? '', remark: c.remark ?? '', kind: 'friend',
        }))
      }
      if (mode === 'hook') {
        const { friends } = await readHookContactsAndGroups(context)
        const query = search?.trim().toLowerCase() ?? ''
        const filtered = query === '' ? friends : friends.filter(f =>
          f.name.toLowerCase().includes(query) || f.nickname.toLowerCase().includes(query) || f.id.toLowerCase().includes(query))
        return { data: filtered.slice(0, context.maxItems), more: filtered.length > context.maxItems }
      }
      const token = context.secret('token')
      if (!token) return { data: [] }
      try {
        const res = await context.http.json(z.object({ data: z.object({ openid: z.array(id).optional() }).optional() }), {
          path: 'user/get', query: { access_token: token },
        })
        const ids = res.data?.openid ?? []
        return { data: ids.slice(0, context.maxItems).map(oid => ({ id: oid, name: oid, nickname: '', remark: '', kind: 'follower' })) }
      } catch (err: unknown) {
        void err
        return { data: [] }
      }
    },
  })

  const groupMembersOp = operation({
    id: 'groups.read',
    title: { en: 'Group members', zh: '微信群成员' },
    description: 'Read WeChat group details and member display names for one group chat ID.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('WeChat group ID (e.g. 123456@chatroom)') }),
    async run(context, { chat }) {
      const mode = detectWechatMode(context)
      if (mode === 'local-db') {
        const { runtime, account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
        const page = await runtime.wechatGroup(account.accountId, chat, { limit: Math.min(context.maxItems, 200) })
        const rows = page.members.map(m => ({
          id: m.contactId,
          name: m.name,
          nickname: m.nickname ?? '',
          remark: m.remark ?? '',
          owner: m.owner,
        }))
        return { data: rows.slice(0, context.maxItems), more: page.nextCursor !== null }
      }
      if (mode === 'hook') {
        const raw = await hookRequest(context, [
          { method: 'POST', path: 'GetChatRoomMembers', json: { chatroomId: chat, roomid: chat, wxid: chat } },
          { method: 'POST', path: 'GetChatRoomDetail', json: { chatroomId: chat, roomid: chat, wxid: chat } },
        ])
        const rows = extractHookList(raw).slice(0, context.maxItems).map(m => ({
          id: asStr(m['wxid'] ?? m['userName'] ?? m['id']),
          name: asStr(m['displayName'] ?? m['remark'] ?? m['nickName'] ?? m['nickname'] ?? m['name'] ?? m['wxid']),
          nickname: asStr(m['nickName'] ?? m['nickname']),
          remark: asStr(m['remark']),
          owner: m['isOwner'] === true || m['owner'] === true,
        })).filter(m => m.id !== '')
        return { data: rows }
      }
      throw new IntegrationError('Official Account tokens do not expose personal WeChat group members.', 'INTEGRATION_NOT_ALLOWED')
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent messages', zh: '最近消息' },
    description: 'Read recent WeChat messages of all types (text, image, voice, video, file, card, quote, pat) from one friend or group.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('WeChat wxid or @chatroom ID') }),
    async run(context, { chat }) {
      const mode = detectWechatMode(context)
      if (mode === 'local-db') {
        const { runtime, account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
        const page = await runtime.wechatMessages(account.accountId, chat, { limit: Math.min(context.maxItems, 100) })
        const rows = page.items.map((m) => {
          const decoded = formatLocalWechatMessage(m)
          return {
            id: m.messageId,
            author: m.senderName ?? m.senderId,
            text: clip(decoded.text, 2000),
            messageType: decoded.messageType,
            at: m.occurredAt,
          }
        })
        return { data: rows.slice(0, context.maxItems), more: page.nextCursor !== null }
      }
      if (mode === 'hook') {
        const raw = await hookRequest(context, [
          { method: 'POST', path: 'GetHistoryMsg', json: { talker: chat, wxid: chat, roomid: chat, limit: Math.min(context.maxItems, 100) } },
          { method: 'POST', path: 'GetRecentMsgs', json: { talker: chat, wxid: chat, limit: Math.min(context.maxItems, 100) } },
          { method: 'GET', path: 'api/messages' },
        ])
        const rows = extractHookList(raw).slice(0, context.maxItems).map((row) => {
          const decoded = decodeWechatHookMessage(row)
          const mid = asStr(row['msgId'] ?? row['id'] ?? row['newMsgId']) || String(parseTimestampMs(row['timestamp'] ?? row['createTime']))
          return {
            id: mid,
            author: asStr(row['senderName'] ?? row['nickName'] ?? row['sender'] ?? row['fromUser'] ?? row['wxid']) || chat,
            text: clip(decoded.text, 2000),
            messageType: decoded.messageType,
            at: new Date(parseTimestampMs(row['timestamp'] ?? row['createTime'] ?? row['at'])).toISOString(),
          }
        })
        return { data: rows }
      }
      return { data: [] }
    },
  })

  const sendMessageOp = operation({
    id: 'messages.send',
    title: { en: 'Send WeChat message', zh: '发送微信消息' },
    description: 'Send a WeChat text message via WeChat Hook (friends or groups, with optional @mention/quote) or Official Account customer service API.',
    effect: 'send',
    input: z.strictObject({
      chat: target.describe('WeChat wxid, @chatroom ID, or Official Account openid'),
      text: z.string().min(1).max(2048).regex(/\S/u),
      atUser: target.optional().describe('Optional wxid to @mention in a group chat'),
      replyTo: id.max(128).optional().describe('Optional message ID to quote-reply'),
    }),
    preview: ({ chat, text, atUser }) => `WeChat · ${chat}${atUser ? ` (@${atUser})` : ''}\n\n${text}`,
    async run(context, { chat, text, atUser, replyTo }) {
      const mode = detectWechatMode(context)
      if (mode === 'token') {
        const token = required(context, 'token')
        await context.http.json(accepted, {
          method: 'POST',
          path: 'message/custom/send',
          query: { access_token: token },
          json: { touser: chat, msgtype: 'text', text: { content: text } },
        })
        return { data: { chat, receipt: 'accepted' } }
      }
      if (mode === 'local-db') {
        throw new IntegrationError(
          'Local WeChat DB mode is read-only. Connect WeChat with the WeChat Hook PC Bridge tab (http://127.0.0.1:30001) to send messages automatically.',
          'INTEGRATION_NOT_ALLOWED',
          {
            local: {
              en: 'Local WeChat DB mode is read-only. To send WeChat messages automatically, connect via the WeChat Hook PC Bridge tab (http://127.0.0.1:30001).',
              zh: '本地微信数据库模式为只读实时同步。如需自动发送微信消息，请切换到「WeChat Hook 本地桥接」（http://127.0.0.1:30001）方式连接。',
            },
          },
        )
      }
      sendLimit.take(context.connection.id, chat, 'text')
      const raw = await hookRequest(context, [
        {
          method: 'POST',
          path: 'SendTextMsg',
          json: {
            wxid: chat,
            toWxid: chat,
            ...(chat.endsWith('@chatroom') ? { roomid: chat } : {}),
            msg: text,
            content: text,
            ...(atUser === undefined ? {} : { atWxid: atUser, atList: [atUser] }),
            ...(replyTo === undefined ? {} : { replyMsgId: replyTo }),
          },
        },
      ])
      const obj = asRecord(raw)
      if (obj?.['ok'] === false || (typeof obj?.['code'] === 'number' && obj['code'] !== 0 && obj['code'] !== 200)) {
        throw new IntegrationError('WeChat Hook rejected SendTextMsg', 'INTEGRATION_FAILED')
      }
      const receipt = asStr(obj?.['msgId'] ?? asRecord(obj?.['data'])?.['msgId'] ?? obj?.['id']) || 'sent'
      return { data: { chat, receipt } }
    },
  })

  const sendMediaOp = operation({
    id: 'messages.media',
    title: { en: 'Send image, file or voice', zh: '发送图片/文件/语音' },
    description: 'Send an image, file, or voice message through WeChat Hook PC Bridge.',
    effect: 'send',
    input: z.strictObject({
      chat: target.describe('WeChat wxid or @chatroom ID'),
      mediaType: z.enum(['image', 'file', 'voice']),
      pathOrUrl: z.string().min(1).max(1024).describe('Local file path or URL accessible to WeChat Hook'),
    }),
    preview: ({ chat, mediaType, pathOrUrl }) => `WeChat (${mediaType}) · ${chat}\n\n${pathOrUrl}`,
    async run(context, { chat, mediaType, pathOrUrl }) {
      const mode = detectWechatMode(context)
      if (mode !== 'hook') {
        throw new IntegrationError('Sending WeChat images, files, or voice requires WeChat Hook PC Bridge.', 'INTEGRATION_NOT_ALLOWED')
      }
      sendLimit.take(context.connection.id, chat, 'other')
      const endpoint = mediaType === 'image' ? 'SendImgMsg' : mediaType === 'voice' ? 'SendVoiceMsg' : 'SendFileMsg'
      const raw = await hookRequest(context, [
        { method: 'POST', path: endpoint, json: { wxid: chat, toWxid: chat, path: pathOrUrl, filePath: pathOrUrl, url: pathOrUrl } },
      ])
      const obj = asRecord(raw)
      const receipt = asStr(obj?.['msgId'] ?? asRecord(obj?.['data'])?.['msgId'] ?? obj?.['id']) || 'sent'
      return { data: { chat, mediaType, receipt } }
    },
  })

  const patOp = operation({
    id: 'messages.pat',
    title: { en: 'Send WeChat pat', zh: '微信拍一拍' },
    description: 'Send a WeChat pat (拍一拍) in a group or direct chat via WeChat Hook PC Bridge.',
    effect: 'send',
    input: z.strictObject({
      chat: target.describe('WeChat @chatroom ID or friend wxid'),
      user: target.describe('Target wxid to pat'),
    }),
    preview: ({ chat, user }) => `WeChat pat · ${chat} -> ${user}`,
    async run(context, { chat, user }) {
      const mode = detectWechatMode(context)
      if (mode !== 'hook') {
        throw new IntegrationError('WeChat pat requires WeChat Hook PC Bridge.', 'INTEGRATION_NOT_ALLOWED')
      }
      sendLimit.take(context.connection.id, chat, 'other')
      await hookRequest(context, [
        { method: 'POST', path: 'SendPatMsg', json: { chatroomId: chat, roomid: chat, wxid: user, pattedUser: user } },
      ])
      return { data: { chat, user, receipt: 'patted' } }
    },
  })

  const events: EventSource = {
    triggers: [
      { id: 'message.received', title: { en: 'New WeChat message', zh: '收到微信新消息' }, fields: messageTriggerFields },
      { id: 'directory.updated', title: { en: 'WeChat groups or friends updated', zh: '微信群聊或好友名单更新' }, fields: directoryTriggerFields },
    ],
    webhook: readChatWebhook('WeChat', {
      en: 'Point WeChat Hook HTTP callback or WeChat Official Account callback to Orsus Webhook URL and sign with HMAC-SHA256 (x-orsus-signature / x-wechat-signature) or Bearer secret.',
      zh: '将 WeChat Hook 消息推送回调或微信公众号回调指向 Orsus 推送地址，并使用连接密钥进行 HMAC-SHA256（x-orsus-signature / x-wechat-signature）或 Bearer 密钥认证。',
    }),
    async poll(context, cursor) {
      const mode = detectWechatMode(context)
      if (mode === 'token') return { events: [], cursor: cursor ?? '' }

      if (mode === 'local-db') {
        const { runtime, account } = await resolveLocalWechatAccount(hostOf(), wechatAccount(context), context.signal)
        const marker = await runtime.wechatChangeMarker(account.accountId)
        const prev = cursor ? z.object({
          mode: z.literal('local-db'),
          msgMarker: z.string(),
          contactMarker: z.string().nullable(),
          position: z.string(),
        }).safeParse(JSON.parse(cursor)) : undefined
        const prevState = prev?.success ? prev.data : undefined

        if (prevState === undefined) {
          const [convs, groups, friends] = await Promise.all([
            runtime.wechatConversations(account.accountId, { limit: 60 }),
            runtime.wechatContacts(account.accountId, { kind: 'group', limit: 200 }),
            runtime.wechatContacts(account.accountId, { kind: 'friend', limit: 200 }),
          ])
          const seed = watchPosition(undefined, 'local-db')
          for (const { conversationId, lastMessage } of convs.items) {
            seed.isNew(conversationId, lastMessage.messageId, parseTimestampMs(lastMessage.occurredAt))
          }
          const dirDigest = directoryDigest([
            ...groups.items.map(g => ({ id: g.conversationId, name: g.name })),
            ...friends.items.map(f => ({ id: f.contactId, name: f.name })),
          ])
          return {
            events: [],
            cursor: JSON.stringify({ mode: 'local-db', msgMarker: marker.messages, contactMarker: marker.contacts, position: seed.cursor(dirDigest) }),
          }
        }

        const emitted: AppEvent[] = []
        const position = watchPosition(prevState.position, 'local-db')

        if (marker.messages !== prevState.msgMarker) {
          const convs = await runtime.wechatConversations(account.accountId, { limit: 60 })
          for (const conv of convs.items.filter(c => !position.knows(c.lastMessage.messageId))) {
            const page = await runtime.wechatMessages(account.accountId, conv.conversationId, { limit: 50 })
            const ordered = [...page.items].reverse()
            for (const msg of ordered) {
              const at = parseTimestampMs(msg.occurredAt)
              if (!position.isNew(conv.conversationId, msg.messageId, at) || msg.fromSelf) continue
              const decoded = formatLocalWechatMessage(msg)
              emitted.push(...buildInboundEvent({
                id: `wechat-local:${msg.messageId}`,
                chat: conv.conversationId,
                ...(conv.name ? { chatName: conv.name } : {}),
                author: msg.senderId,
                ...(msg.senderName ? { authorName: msg.senderName } : {}),
                text: decoded.text,
                messageType: decoded.messageType,
                at,
                messageId: msg.messageId,
                group: conv.kind === 'group',
              }))
            }
          }
        }

        let nextDigest = position.dirDigest
        if (marker.contacts !== prevState.contactMarker) {
          const [groups, friends] = await Promise.all([
            runtime.wechatContacts(account.accountId, { kind: 'group', limit: 200 }),
            runtime.wechatContacts(account.accountId, { kind: 'friend', limit: 200 }),
          ])
          const digest = directoryDigest([
            ...groups.items.map(g => ({ id: g.conversationId, name: g.name })),
            ...friends.items.map(f => ({ id: f.contactId, name: f.name })),
          ])
          if (position.dirDigest !== undefined && digest !== position.dirDigest) {
            emitted.push(buildDirectoryUpdatedEvent(digest, groups.items.length, friends.items.length))
          }
          nextDigest = digest
        }

        emitted.sort((a, b) => a.at - b.at)
        return {
          events: emitted,
          cursor: JSON.stringify({
            mode: 'local-db',
            msgMarker: marker.messages,
            contactMarker: marker.contacts,
            position: position.cursor(nextDigest),
          }),
        }
      }

      // WeChat Hook polling mode
      const position = watchPosition(cursor, 'hook')
      const emitted: AppEvent[] = []

      const [recentRaw, directory] = await Promise.all([
        hookRequest(context, [
          { method: 'POST', path: 'GetRecentMsgs', json: { limit: 60 } },
          { method: 'GET', path: 'GetRecentMsgs' },
          { method: 'GET', path: 'api/messages' },
        ]),
        // Names only decorate the messages, so a refused directory does not hold them up.
        readHookContactsAndGroups(context).catch((_unnamed: unknown) => undefined),
      ])

      const nameLookup = new Map<string, string>()
      for (const entry of [...directory?.groups ?? [], ...directory?.friends ?? []]) nameLookup.set(entry.id, entry.name)

      for (const row of extractHookList(recentRaw)) {
        const room = asStr(row['roomid'] ?? row['roomId'] ?? row['chatroom'] ?? row['chatroomId'])
        const sender = asStr(row['sender'] ?? row['fromUser'] ?? row['wxid'] ?? row['talker'])
        const chat = room !== '' ? room : (asStr(row['talker']) || sender)
        const mid = asStr(row['msgId'] ?? row['id'] ?? row['newMsgId'])
        if (chat === '' || mid === '') continue
        const key = `hook:${mid}`
        const at = parseTimestampMs(row['timestamp'] ?? row['createTime'] ?? row['at'])
        if (!position.isNew(chat, key, at) || row['isSelf'] === true || row['fromSelf'] === true) continue
        const decoded = decodeWechatHookMessage(row)
        const chatName = asStr(row['roomName'] ?? row['chatName']) || nameLookup.get(chat)
        const authorName = asStr(row['senderName'] ?? row['nickName']) || nameLookup.get(sender)
        emitted.push(...buildInboundEvent({
          id: key,
          chat,
          ...(chatName ? { chatName } : {}),
          author: sender || chat,
          ...(authorName ? { authorName } : {}),
          text: decoded.text,
          messageType: decoded.messageType,
          at,
          messageId: mid,
          group: room !== '' || chat.endsWith('@chatroom'),
        }))
      }

      const dirDigest = directory === undefined ? undefined : directoryDigest([...directory.groups, ...directory.friends])
      if (directory !== undefined && dirDigest !== undefined && position.dirDigest !== undefined && position.dirDigest !== dirDigest) {
        emitted.push(buildDirectoryUpdatedEvent(dirDigest, directory.groups.length, directory.friends.length))
      }

      emitted.sort((a, b) => a.at - b.at)
      return { events: emitted, cursor: position.cursor(dirDigest) }
    },
  }

  return defineApp({
    id: 'wechat',
    name: 'WeChat',
    family: 'messages',
    cost: 'own-account',
    mark: 'wechat',
    summary: {
      en: 'Live local WeChat DB & WeChat Hook bridge — real-time messages (all types), groups, friends & auto-send',
      zh: '实时读取本地微信数据库与 WeChat Hook 桥接：全类型消息、群聊与好友名单及自动回复',
    },
    server: { kind: 'fixed', url: 'https://local.wechat.orsus', editable: true },
    auth: [localDbAuth, hookAuth, officialTokenAuth],
    operations: [accountOp, wechatLiveSyncOp, chatsOp, groupsOp, contactsOp, groupMembersOp, messagesOp, sendMessageOp, sendMediaOp, patOp],
    events,
    presentation: {
      accent: '#07c160',
      views: [
        { id: 'chats', title: { en: 'Conversations', zh: '最近会话' }, operation: 'chats.list', input: {}, empty: { en: 'No WeChat conversations yet', zh: '暂无微信会话' } },
        { id: 'groups', title: { en: 'Groups', zh: '群聊名单' }, operation: 'groups.list', input: {}, empty: { en: 'No WeChat groups found', zh: '暂无微信群聊' } },
        { id: 'contacts', title: { en: 'Friends', zh: '好友名单' }, operation: 'contacts.list', input: {}, empty: { en: 'No WeChat friends found', zh: '暂无微信好友' } },
      ],
      results: {
        'account.get': { kind: 'items', title: 'account', details: ['mode'] },
        'chats.list': { kind: 'items', title: 'name', details: ['kind', 'preview', 'id'] },
        'groups.list': { kind: 'items', title: 'name', details: ['id', 'memberCount'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['id', 'remark', 'nickname'] },
        'groups.read': { kind: 'items', title: 'name', details: ['id', 'remark', 'nickname'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
      },
      drafts: {
        'messages.send': { kind: 'message', to: ['chat'], text: 'text' },
        'messages.media': { kind: 'message', to: ['chat'], text: 'pathOrUrl' },
        'messages.pat': { kind: 'message', to: ['chat'], text: 'user' },
      },
    },
    examples: [
      { en: 'Show all my WeChat groups and recent unread messages', zh: '查看我所有的微信群聊名单和最新消息' },
      { en: 'Summarize today\'s messages from my project WeChat group', zh: '总结今天微信项目群里的所有聊天内容' },
      { en: 'Reply to a WeChat friend via WeChat Hook', zh: '通过 WeChat Hook 自动回复指定微信好友' },
    ],
    tested: 'Local WeChat DB bridge, WeChat Hook HTTP fixtures & Official Account fixtures',
    async check(context) {
      return { account: await checkWechat(context) }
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

function buildQqApp(
  hostOf: LocalMessageHostResolver,
  qqTokenCache: QqBotTokenCache,
  qqGateway: QqBotGatewaySupervisor,
): AppDefinition {
  const qqBotHeaders = (context: AppContext) => qqTokenCache.getHeaders(context)
  const onebotCall = createOnebotCaller()
  const replies = new QqReplySequence()
  const reply = (messageId: string) => ({ messageId, seq: replies.next(messageId) })
  type ProbedLocalOneBot = LocalOneBotEndpoint & { readonly userId?: string; readonly nickname?: string }
  let autoOnebotCache: { readonly checkedAt: number; readonly endpoint: ProbedLocalOneBot | undefined } | undefined
  const findAutoLocalOneBot = async (signal: AbortSignal): Promise<ProbedLocalOneBot | undefined> => {
    const now = Date.now()
    if (autoOnebotCache !== undefined && now - autoOnebotCache.checkedAt < 5000) return autoOnebotCache.endpoint
    const endpoint = await probeActiveLocalOneBot({ signal })
    autoOnebotCache = { checkedAt: Date.now(), endpoint }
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
    label: { en: 'Local QQ on this computer (Silent, Recommended)', zh: '一键连接本机 QQ（静默模式，推荐）' },
    kind: 'fields',
    get fields(): readonly AuthField[] {
      const info = hostOf().discovered?.()
      const ready = info?.qqAccounts ?? []
      const suffix = info?.qqLiveSync === undefined ? '' : `|liveSync=${info.qqLiveSync}`
      return [
        field('localQqAccount', 'QQ number filter (optional)', 'QQ 号筛选（留空读取全部）', {
          required: false,
          placeholder: ready.length > 0 ? `orsus-ready:${ready[0]}${suffix}` : '123456789',
        }),
      ]
    },
    help: {
      en: 'Automatically connects to local NapCat / LLOneBot (reading local port & token automatically) or Orsus\'s built-in silent NTQQ bridge on this computer. No access keys or URLs required.',
      zh: '自动连接本机已运行的 NapCat / LLOneBot（自动识别端口与本地密钥）或 Orsus 内置本机 NTQQ 静默采集通道，无需填写任何密钥或地址。',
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

  async function checkQq(context: AppContext): Promise<string> {
    const mode = detectQqMode(context)
    if (mode === 'bot') {
      await qqBotHeaders(context)
      return required(context, 'appId')
    }
    if (mode === 'local-qq') {
      const ep = await findAutoLocalOneBot(context.signal)
      if (ep !== undefined) {
        const uid = ep.userId ?? ''
        const nick = ep.nickname ?? ''
        if (nick !== '' && uid !== '') return `${nick} (${uid})`
        if (uid !== '' || nick !== '') return uid || nick
      }
      const acct = context.secret('localQqAccount')?.trim() || hostOf().discovered?.().qqAccounts[0] || ''
      const liveDiag = await hostOf().diagnoseQqLive?.(acct || undefined)
      if (liveDiag?.liveSync === 'bridge-ready-to-start') {
        void hostOf().runQqLiveAction?.('start-qq-bridge', acct || undefined).catch(() => undefined)
      }
      const bridgeAvailable = liveDiag !== undefined && liveDiag.liveSync !== 'history-only'
      let convCount = 0
      try {
        const convs = await listLocalQqConversations(hostOf(), context.secret('localQqAccount'), 10)
        convCount = convs.length
      } catch (err: unknown) {
        if (!bridgeAvailable) throw err
      }
      const resolvedAcct = acct || hostOf().discovered?.().qqAccounts[0] || ''
      return resolvedAcct ? `QQ ${resolvedAcct}` : `Local QQ (${convCount} chats)`
    }
    const data = asRecord(await onebotCall(context, 'get_login_info'))
    const uid = asStr(data?.['user_id'])
    const nick = asStr(data?.['nickname'])
    if (uid === '' && nick === '') throw new IntegrationError('Invalid OneBot get_login_info answer', 'INTEGRATION_BAD_ANSWER')
    return nick !== '' && uid !== '' ? `${nick} (${uid})` : (uid || nick)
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
      const decoded = decodeOneBotMessage(row['message'], typeof row['raw_message'] === 'string' ? row['raw_message'] : undefined)
      return [{
        id: mid,
        author,
        text: clip(decoded.text, 2000),
        messageType: decoded.messageType,
        at: new Date(parseTimestampMs(row['time'])).toISOString(),
        ...(row['post_type'] === 'message_sent' || (self !== '' && asStr(row['user_id'] ?? sender['user_id']) === self) ? { own: true } : {}),
      }]
    })
  }

  async function listOnebotGroups(context: AppContext) {
    return mapOnebotGroups(await onebotCall(context, 'get_group_list'))
  }

  async function listOnebotFriends(context: AppContext) {
    return mapOnebotFriends(await onebotCall(context, 'get_friend_list'))
  }

  async function readOnebotHistory(context: AppContext, chat: string): Promise<Message[]> {
    const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
    const numericId = parseNumericQqId(chat)
    const data = await onebotCall(
      context,
      isGroup ? 'get_group_msg_history' : 'get_friend_msg_history',
      isGroup
        ? { group_id: numericId, count: Math.min(context.maxItems, 50) }
        : { user_id: numericId, count: Math.min(context.maxItems, 50) },
    )
    return mapOnebotMessages(data)
  }

  const accountOp = operation({
    id: 'account.get',
    title: accountTitle,
    description: 'Check the active QQ connection (OneBot v11, local QQ bridge, or Official Bot) and return its account identifier.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectQqMode(context)
      const account = await checkQq(context)
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context.signal)
        if (ep !== undefined) {
          return { data: [{ account, mode, liveSync: 'active-onebot', stockQqRunning: false }] }
        }
        const acct = context.secret('localQqAccount')?.trim() || hostOf().discovered?.().qqAccounts[0] || undefined
        const diag = await hostOf().diagnoseQqLive?.(acct)
        return { data: [{ account, mode, ...qqDiagJson(diag) }] }
      }
      return { data: [{ account, mode }] }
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
      const acct = context.secret('localQqAccount')?.trim() || hostOf().discovered?.().qqAccounts[0] || undefined
      const diag = await hostOf().runQqLiveAction?.(action, acct)
      return { data: diag === undefined ? { liveSync: 'history-only', stockQqRunning: false } : qqDiagJson(diag) }
    },
  })

  const groupsOp = operation({
    id: 'groups.list',
    title: { en: 'QQ groups', zh: 'QQ 群聊名单' },
    description: 'List all QQ groups with real-time group names and member counts.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const mode = detectQqMode(context)
      if (mode === 'onebot') {
        const rows = await listOnebotGroups(context)
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      }
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context.signal)
        if (ep !== undefined) {
          const rows = mapOnebotGroups(await autoOnebotAction(ep, 'get_group_list', undefined, context.signal))
          return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
        }
        const convs = await listLocalQqConversations(hostOf(), context.secret('localQqAccount'), Math.max(context.maxItems, 200))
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
      if (mode === 'onebot') {
        const rows = await listOnebotFriends(context)
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      }
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context.signal)
        if (ep !== undefined) {
          const rows = mapOnebotFriends(await autoOnebotAction(ep, 'get_friend_list', undefined, context.signal))
          return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
        }
        const convs = await listLocalQqConversations(hostOf(), context.secret('localQqAccount'), Math.max(context.maxItems, 200))
        const friends = convs.filter(c => c.kind === 'friend').map(c => ({ id: c.id, userId: c.id.replace(/^qq:private:/u, ''), name: c.name, nickname: c.name, remark: '' }))
        return { data: friends.slice(0, context.maxItems) }
      }
      return { data: [] }
    },
  })

  const groupMembersOp = operation({
    id: 'groups.members',
    title: { en: 'QQ group members', zh: 'QQ 群成员名单' },
    description: 'List members of one QQ group via OneBot v11 including group card names, nicknames, and roles.',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('QQ group ID (e.g. group:123456 or 123456)') }),
    async run(context, { chat }) {
      if (detectQqMode(context) !== 'onebot') {
        throw new IntegrationError('QQ group member listing requires OneBot v11 bridge mode.', 'INTEGRATION_NOT_ALLOWED')
      }
      const data = await onebotCall(context, 'get_group_member_list', { group_id: parseNumericQqId(chat) })
      const arr = Array.isArray(data) ? data : []
      const rows = arr.slice(0, context.maxItems).flatMap((raw) => {
        const row = asRecord(raw)
        const uid = asStr(row?.['user_id'])
        if (uid === '') return []
        const card = asStr(row?.['card'])
        const nickname = asStr(row?.['nickname'])
        return [{ id: uid, name: card || nickname || uid, nickname, card, role: asStr(row?.['role']) || 'member' }]
      })
      return { data: rows, more: arr.length > context.maxItems }
    },
  })

  const messagesOp = operation({
    id: 'messages.list',
    title: { en: 'Recent QQ messages', zh: 'QQ 历史消息' },
    description: 'Read complete historical and latest QQ messages (all message types) for a group (`group:<id>`) or friend (`private:<id>`).',
    effect: 'read',
    input: z.strictObject({ chat: target.describe('group:<id>, private:<id>, or qq:group:<id>') }),
    async run(context, { chat }) {
      const mode = detectQqMode(context)
      if (mode === 'onebot') {
        const rows = await readOnebotHistory(context, chat)
        return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
      }
      if (mode === 'local-qq') {
        const ep = await findAutoLocalOneBot(context.signal)
        if (ep !== undefined) {
          const isGroup = chat.startsWith('group:') || chat.startsWith('qq:group:')
          const numericId = parseNumericQqId(chat)
          const count = Math.min(context.maxItems, 50)
          const data = await autoOnebotAction(
            ep,
            isGroup ? 'get_group_msg_history' : 'get_friend_msg_history',
            isGroup ? { group_id: numericId, count } : { user_id: numericId, count },
            context.signal,
          )
          return { data: mapOnebotMessages(data).slice(0, context.maxItems) }
        }
        const rows = await listLocalQqMessages(hostOf(), chat, context.secret('localQqAccount'), context.maxItems)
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
        const ep = await findAutoLocalOneBot(context.signal)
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
    triggers: [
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

      if (mode === 'local-qq') {
        const convs = await listLocalQqConversations(hostOf(), context.secret('localQqAccount'), 80)
        const position = watchPosition(cursor, 'local-qq')
        const emitted: AppEvent[] = []
        for (const conv of convs.slice(0, 15)) {
          const msgs = await listLocalQqMessages(hostOf(), conv.id, context.secret('localQqAccount'), 15)
          for (const msg of [...msgs].reverse()) {
            const key = `${conv.id}/${msg.id}`
            const at = parseTimestampMs(msg.at)
            if (!position.isNew(conv.id, key, at) || msg.own === true) continue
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
      const [groups, friends] = await Promise.all([listOnebotGroups(context), listOnebotFriends(context)])
      const rawWatch = context.secret('watch')?.trim() ?? ''
      const watchList = rawWatch === '' || rawWatch === '*'
        ? [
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
          rows = await readOnebotHistory(context, item.id)
        } catch (err: unknown) {
          // One refused chat must not hold up the others; when none can be read, the connection has a problem.
          unread += 1
          if (unread === watchList.length) throw err
          continue
        }
        for (const row of rows) {
          const key = `${item.id}/${row.id}`
          const at = parseTimestampMs(row.at)
          if (!position.isNew(item.id, key, at) || row.own === true) continue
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
    summary: {
      en: 'OneBot v11 (NapCat/LLOneBot/Lagrange), local QQ bridge & Official Bot — live messages, history, groups & friends',
      zh: '支持 OneBot v11（NapCat/LLOneBot/Lagrange）、本地 QQ 桥接与官方机器人：实时消息、完整历史、群聊与好友名单',
    },
    server: { kind: 'fixed', url: 'https://local.qq.orsus', editable: true },
    auth: [localQqAuth, onebotAuth, officialBotAuth],
    operations: [
      accountOp, qqLiveSyncOp, groupsOp, contactsOp, groupMembersOp, messagesOp, sendMessageOp, sendMediaOp, recallOp,
      qqReplyOp(false), qqReplyOp(true),
    ],
    events,
    presentation: {
      accent: '#12b7f5',
      views: [
        { id: 'groups', title: { en: 'QQ groups', zh: 'QQ 群聊' }, operation: 'groups.list', input: {}, empty: { en: 'No QQ groups found', zh: '暂无 QQ 群聊' } },
        { id: 'contacts', title: { en: 'QQ friends', zh: 'QQ 好友' }, operation: 'contacts.list', input: {}, empty: { en: 'No QQ friends found', zh: '暂无 QQ 好友' } },
        accountView,
      ],
      results: {
        'account.get': { kind: 'items', title: 'account', details: ['mode'] },
        'groups.list': { kind: 'items', title: 'name', details: ['id', 'memberCount'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['id', 'remark', 'nickname'] },
        'groups.members': { kind: 'items', title: 'name', details: ['id', 'role', 'card'] },
        'messages.list': { kind: 'messages', author: 'author', text: 'text', at: 'at' },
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
    tested: 'QQ Official Bot, OneBot v11, and local QQ bridge fixtures; not tried with a real account',
    async check(context) {
      return { account: await checkQq(context) }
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
  return [
    buildQqApp(host, qqTokenCache, qqGateway),
    buildWechatApp(host, wechatSendLimit),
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
