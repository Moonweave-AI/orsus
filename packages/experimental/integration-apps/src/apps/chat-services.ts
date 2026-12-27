/** Fixed-origin chat clients. Only the connection owner can select an automatic history subscription. */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { clip, defineApp, hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppDefinition, AppEvent, AuthField, AuthMethod, EventSource, LocalText, OperationDefinition, WebhookDelivery, WebhookSource,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'

const id = z.string().min(1)
const target = z.string().regex(/^[\w:@.+=-]{1,256}$/u)
const accountTitle = { en: 'Connected account', zh: '已连接账号' }
const textTitle = { en: 'Message text', zh: '消息正文' }
const chatTitle = { en: 'Conversation ID', zh: '会话 ID' }

type Message = { id: string; author: string; text: string; at: string }
type History = (context: AppContext, chat: string) => Promise<Message[]>
type Send = (context: AppContext, chat: string, text: string) => Promise<string>
interface Chat {
  id: string
  name: string
  url: string
  accent: string
  auth: AuthMethod
  destination: LocalText
  check: (context: AppContext) => Promise<string>
  sends: OperationDefinition[]
  history?: History
  chats?: (context: AppContext) => Promise<{ id: string; name: string }[]>
}

function send(name: string, destination: string, max: number, deliver: Send, action = 'send', recipient = target) {
  return operation({
    id: 'messages.' + action,
    title: action === 'group' ? { en: 'Send to group', zh: '发送群消息' } : { en: 'Send message', zh: '发送消息' },
    description: 'Send text via ' + name + ' to ' + destination + '. Requires approval.',
    effect: 'send',
    input: z.strictObject({ chat: recipient.describe(destination), text: z.string().min(1).max(max).regex(/\S/u) }),
    preview: ({ chat, text }) => name + ' · ' + destination + ' · ' + chat + '\n\n' + text,
    async run(context, { chat, text }) {
      return { data: { chat, receipt: await deliver(context, chat, text) } }
    },
  })
}

function verifyChatDelivery(delivery: WebhookDelivery, secret: string): boolean {
  const sig = delivery.headers['x-orsus-signature']
    ?? delivery.headers['x-hub-signature-256']
    ?? delivery.headers['x-lark-signature']
    ?? delivery.headers['x-qq-signature']
    ?? delivery.headers['x-wechat-signature']
  if (sig !== undefined && hmacMatches(delivery.body, secret, sig)) return true
  const slackSig = delivery.headers['x-slack-signature']
  const slackTs = delivery.headers['x-slack-request-timestamp']
  if (slackSig?.startsWith('v0=') && slackTs !== undefined && /^\d{9,12}$/u.test(slackTs)) {
    const hex = slackSig.slice(3)
    if (/^[0-9a-f]{64}$/iu.test(hex)) {
      const mac = createHmac('sha256', secret).update(`v0:${slackTs}:`).update(delivery.body).digest()
      if (timingSafeEqual(mac, Buffer.from(hex, 'hex'))) return true
    }
  }
  return false
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 10_000_000_000 ? Math.trunc(raw * 1000) : Math.trunc(raw)
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    if (/^\d+(?:\.\d+)?$/u.test(raw.trim())) {
      const n = Number(raw.trim())
      return n < 10_000_000_000 ? Math.trunc(n * 1000) : Math.trunc(n)
    }
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return Date.now()
}

function buildInboundEvent(params: {
  readonly id: string
  readonly chat: string
  readonly author: string
  readonly text: string
  readonly at: number
  readonly messageId?: string
  readonly group?: boolean
}): AppEvent[] {
  const cleanChat = params.chat.trim()
  const cleanText = clip(params.text.trim(), 4000)
  const cleanAuthor = params.author.trim() || 'member'
  const msgId = (params.messageId ?? params.id).trim()
  if (cleanChat === '' || cleanText === '' || msgId === '') return []
  return [{
    id: params.id.trim() || msgId,
    trigger: 'message.received',
    title: clip(cleanText, 100) || cleanChat,
    subject: cleanChat,
    actor: cleanAuthor,
    at: params.at,
    data: {
      chat: cleanChat,
      text: cleanText,
      author: cleanAuthor,
      messageId: msgId,
      ...(params.group === true ? { group: true } : {}),
    },
  }]
}

function readChatWebhook(name: string): WebhookSource {
  return {
    setup: {
      en: `Configure your ${name} callback URL and sign webhook deliveries with HMAC-SHA256 using the connection secret (x-orsus-signature or platform signature header).`,
      zh: `在 ${name} 回调设置中填写推送地址，并使用连接密钥对推送负载进行 HMAC-SHA256 签名（x-orsus-signature 或平台签名头）。`,
    },
    verify: verifyChatDelivery,
    read(delivery) {
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(delivery.body).trim()
      if (raw === '') throw new IntegrationError('Empty chat webhook payload', 'INTEGRATION_BAD_ANSWER')
      if (raw.startsWith('<')) {
        if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(raw)) {
          throw new IntegrationError('Rejected XML DTD in chat webhook', 'INTEGRATION_BAD_ANSWER')
        }
        const parsed: unknown = new XMLParser({ ignoreAttributes: true, parseTagValue: false, processEntities: false }).parse(raw)
        const xml = z.object({
          xml: z.object({
            FromUserName: z.string().min(1),
            MsgType: z.string().optional(),
            Content: z.string().optional(),
            MsgId: z.string().optional(),
            CreateTime: z.string().optional(),
          }),
        }).parse(parsed).xml
        if (xml.MsgType !== undefined && xml.MsgType !== 'text') return []
        const msgId = xml.MsgId ?? `${xml.FromUserName}-${xml.CreateTime ?? Date.now()}`
        return buildInboundEvent({
          id: msgId,
          chat: xml.FromUserName,
          author: xml.FromUserName,
          text: xml.Content ?? '',
          at: parseTimestampMs(xml.CreateTime),
          messageId: msgId,
        })
      }
      let payload: unknown
      try {
        payload = JSON.parse(raw)
      } catch (error: unknown) {
        throw new IntegrationError('Malformed JSON in chat webhook', 'INTEGRATION_BAD_ANSWER', { cause: error })
      }
      if (typeof payload !== 'object' || payload === null) {
        throw new IntegrationError('Expected JSON object in chat webhook', 'INTEGRATION_BAD_ANSWER')
      }
      const record = payload as Record<string, unknown>
      // Slack Events API: { type: 'event_callback', event_id, event: { type: 'message', channel, user, text, ts } }
      if (record['type'] === 'url_verification') return []
      if (record['type'] === 'event_callback' && typeof record['event'] === 'object' && record['event'] !== null) {
        const ev = record['event'] as Record<string, unknown>
        if (ev['type'] !== 'message' || typeof ev['subtype'] === 'string') return []
        const ts = typeof ev['ts'] === 'string' ? ev['ts'] : String(Date.now() / 1000)
        return buildInboundEvent({
          id: typeof record['event_id'] === 'string' ? record['event_id'] : ts,
          chat: typeof ev['channel'] === 'string' ? ev['channel'] : '',
          author: typeof ev['user'] === 'string' ? ev['user'] : 'slack-user',
          text: typeof ev['text'] === 'string' ? ev['text'] : '',
          at: parseTimestampMs(ts),
          messageId: ts,
        })
      }
      // Feishu Events v2: { header: { event_id, event_type: 'im.message.receive_v1' }, event: { sender, message } }
      if (typeof record['header'] === 'object' && record['header'] !== null && typeof record['event'] === 'object' && record['event'] !== null) {
        const header = record['header'] as Record<string, unknown>
        if (header['event_type'] !== 'im.message.receive_v1') return []
        const ev = record['event'] as Record<string, unknown>
        const msg = typeof ev['message'] === 'object' && ev['message'] !== null ? ev['message'] as Record<string, unknown> : {}
        const sender = typeof ev['sender'] === 'object' && ev['sender'] !== null ? ev['sender'] as Record<string, unknown> : {}
        const senderId = typeof sender['sender_id'] === 'object' && sender['sender_id'] !== null
          ? sender['sender_id'] as Record<string, unknown>
          : {}
        let contentText = typeof msg['content'] === 'string' ? msg['content'] : ''
        if (contentText.startsWith('{')) {
          try {
            const parsedContent = JSON.parse(contentText) as { readonly text?: unknown }
            if (typeof parsedContent.text === 'string') contentText = parsedContent.text
          } catch (parseErr: unknown) {
            void parseErr
          }
        }
        const msgId = typeof msg['message_id'] === 'string' ? msg['message_id'] : ''
        return buildInboundEvent({
          id: typeof header['event_id'] === 'string' ? header['event_id'] : msgId,
          chat: typeof msg['chat_id'] === 'string' ? msg['chat_id'] : '',
          author: typeof senderId['open_id'] === 'string' ? senderId['open_id'] : 'feishu-user',
          text: contentText,
          at: parseTimestampMs(msg['create_time']),
          messageId: msgId,
          group: msg['chat_type'] === 'group',
        })
      }
      // QQ Official Bot webhook: { id, t: 'C2C_MESSAGE_CREATE' | 'GROUP_AT_MESSAGE_CREATE',
      // d: { id, content, author, group_openid, timestamp } }
      if (typeof record['t'] === 'string' && typeof record['d'] === 'object' && record['d'] !== null) {
        const eventType = record['t']
        if (eventType !== 'C2C_MESSAGE_CREATE' && eventType !== 'GROUP_AT_MESSAGE_CREATE' && eventType !== 'AT_MESSAGE_CREATE') {
          return []
        }
        const d = record['d'] as Record<string, unknown>
        const authorObj = typeof d['author'] === 'object' && d['author'] !== null ? d['author'] as Record<string, unknown> : {}
        const authorId = typeof authorObj['user_openid'] === 'string'
          ? authorObj['user_openid']
          : typeof authorObj['member_openid'] === 'string'
            ? authorObj['member_openid']
            : typeof authorObj['id'] === 'string' ? authorObj['id'] : 'qq-user'
        const isGroup = eventType === 'GROUP_AT_MESSAGE_CREATE' || typeof d['group_openid'] === 'string'
        const chat = isGroup && typeof d['group_openid'] === 'string' ? d['group_openid'] : authorId
        const msgId = typeof d['id'] === 'string' ? d['id'] : (typeof record['id'] === 'string' ? record['id'] : '')
        return buildInboundEvent({
          id: typeof record['id'] === 'string' ? record['id'] : msgId,
          chat,
          author: authorId,
          text: typeof d['content'] === 'string' ? d['content'] : '',
          at: parseTimestampMs(d['timestamp']),
          messageId: msgId,
          group: isGroup,
        })
      }
      // Documented direct JSON envelope: { id, chat, author, text, timestamp?, group? }
      const direct = z.object({
        id: z.union([z.string().min(1), z.number()]).transform(String),
        chat: z.string().min(1),
        author: z.string().min(1).default('member'),
        text: z.string().min(1),
        timestamp: z.union([z.string(), z.number()]).optional(),
        group: z.boolean().optional(),
      }).safeParse(record)
      if (!direct.success) {
        throw new IntegrationError('Unrecognized chat webhook event payload', 'INTEGRATION_BAD_ANSWER')
      }
      return buildInboundEvent({
        id: direct.data.id,
        chat: direct.data.chat,
        author: direct.data.author,
        text: direct.data.text,
        at: parseTimestampMs(direct.data.timestamp),
        messageId: direct.data.id,
        ...(direct.data.group === true ? { group: true } : {}),
      })
    },
  }
}

function chatEvents(name: string, history?: History): EventSource {
  const trigger = {
    id: 'message.received',
    title: { en: 'New chat message', zh: '收到新消息' },
    fields: {
      chat: chatTitle,
      text: textTitle,
      author: { en: 'Sender', zh: '发送人' },
      messageId: { en: 'Message ID', zh: '消息 ID' },
    },
    ...(history === undefined ? { deliveryOnly: true } : {}),
  }
  const webhook = readChatWebhook(name)
  if (history === undefined) {
    return { triggers: [trigger], webhook }
  }
  return {
    triggers: [trigger],
    webhook,
    async poll(context, cursor) {
      const chat = context.secret('watch')
      if (!chat) return { events: [], cursor: '' }
      const rows = await history(context, target.parse(chat))
      const keys = rows.map(row => chat + '/' + row.id)
      const position = cursor ? z.object({ chat: id, keys: z.array(id) }).parse(JSON.parse(cursor)) : undefined
      const previous = position?.chat === chat ? position.keys : []
      const seen = new Set(previous)
      const events = position?.chat !== chat ? [] : rows.flatMap((row, index) => {
        const key = keys[index]
        if (!key || seen.has(key) || row.author === context.connection.account) return []
        seen.add(key)
        return [{
          id: key, trigger: 'message.received', title: clip(row.text, 100) || chat, subject: chat,
          actor: row.author, at: Date.parse(row.at), data: { chat, text: row.text, author: row.author, messageId: row.id },
        }]
      }).sort((a, b) => a.at - b.at)
      return { events, cursor: JSON.stringify({ chat, keys: [...new Set([...keys, ...previous])].slice(0, 200) }) }
    },
  }
}

function chatApp(spec: Chat): AppDefinition {
  const { name, destination, history, chats } = spec
  const listTitle = { en: 'Conversations', zh: '会话列表' }
  const listings = chats === undefined ? [] : [operation({
    id: 'chats.list', title: listTitle,
    description: 'List the first page of accessible ' + name + ' conversations and IDs. Direct messages may require a known ID.',
    effect: 'read', input: z.strictObject({}),
    async run(context) {
      const rows = await chats(context)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
    },
  })]
  const account = operation({
    id: 'account.get', title: accountTitle, description: 'Check the current ' + name + ' connection and return its account identifier.',
    effect: 'read', input: z.strictObject({}),
    async run(context) { return { data: [{ account: await spec.check(context) }] } },
  })
  const reads = history === undefined ? [] : [operation({
    id: 'messages.list', title: { en: 'Recent messages', zh: '最近消息' },
    description: 'Read recent ' + name + ' messages from a single authorized conversation.',
    effect: 'read', input: z.strictObject({ chat: target.describe(destination.en) }),
    async run(context, { chat }) {
      const rows = await history(context, chat)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
    },
  })]
  return defineApp({
    id: spec.id, name, family: 'messages', cost: 'own-account',
    summary: { en: name + ' messaging · ' + destination.en, zh: name + ' 消息 · ' + destination.zh },
    server: { kind: 'fixed', url: spec.url, editable: true },
    auth: [history === undefined ? spec.auth : {
      ...spec.auth, fields: [...spec.auth.fields, {
        key: 'watch', kind: 'text', label: { en: 'Conversation ID to monitor (optional)', zh: '订阅会话 ID（可选）' }, required: false,
      }],
    }],
    operations: [account, ...listings, ...reads, ...spec.sends],
    events: chatEvents(name, history),
    presentation: {
      accent: spec.accent,
      views: [...chats === undefined ? [] : [{
        id: 'chats', title: listTitle, operation: 'chats.list', input: {}, empty: { en: 'No conversations', zh: '暂无会话' },
      }], { id: 'account', title: accountTitle, operation: 'account.get', input: {}, empty: { en: 'No account', zh: '暂无账号' } }],
      results: {
        'account.get': { kind: 'items', title: 'account' },
        ...chats === undefined ? {} : { 'chats.list': { kind: 'items' as const, title: 'name', details: ['id'] } },
        ...history === undefined ? {} : { 'messages.list': { kind: 'messages' as const, author: 'author', text: 'text', at: 'at' } },
      },
      drafts: Object.fromEntries(spec.sends.map(item => [item.id, { kind: 'message' as const, to: ['chat'], text: 'text' }])),
    },
    examples: [
      { en: 'Which ' + name + ' account is connected?', zh: '当前连接的是哪个 ' + name + ' 账号？' },
      { en: 'Draft a project update for ' + name, zh: '为 ' + name + ' 起草一条项目进度消息' },
    ],
    tested: 'HTTP API fixtures',
    async check(context) {
      const accountId = await spec.check(context)
      const watch = context.secret('watch')
      if (watch && history) await history(context, target.parse(watch))
      return { account: accountId }
    },
  })
}

function field(key: string, label: string): AuthField {
  return { key, kind: 'text', label: { en: label, zh: label } }
}

function required(context: AppContext, key: string): string {
  const value = context.secret(key)
  if (!value) throw new IntegrationError('Missing chat credential field: ' + key, 'INTEGRATION_INVALID_INPUT')
  return value
}

const okEnvelope = z.object({ ok: z.literal(true) })
const slack = chatApp({
  id: 'slack', name: 'Slack', accent: '#611f69', url: 'https://slack.com/api',
  destination: { en: 'DM or channel ID', zh: '私信或频道 ID' },
  auth: tokenAuth({ help: { en: 'Install a Slack app with chat:write, conversation listing and history permissions. Enter its bot token.', zh: '安装具有 chat:write、会话列表和历史权限的 Slack 应用，填写机器人令牌。' } }),
  async check({ http }) { return (await http.json(okEnvelope.extend({ user_id: id }), { path: 'auth.test' })).user_id },
  async chats({ http, maxItems }) {
    const result = await http.json(okEnvelope.extend({ channels: z.array(z.object({ id, name: id.optional(), user: id.optional() })) }), {
      path: 'users.conversations', query: { types: 'public_channel,private_channel,im,mpim', exclude_archived: true, limit: Math.min(maxItems, 50) },
    })
    return result.channels.map(item => ({ id: item.id, name: item.name ?? item.user ?? item.id }))
  },
  sends: [send('Slack', 'channel ID', 4000, async ({ http }, channel, text) =>
    (await http.json(okEnvelope.extend({ ts: id }), { method: 'POST', path: 'chat.postMessage', json: { channel, text, mrkdwn: false, unfurl_links: false, unfurl_media: false } })).ts)],
  async history({ http, maxItems }, channel) {
    const result = await http.json(okEnvelope.extend({ messages: z.array(z.object({
      ts: z.string().regex(/^\d{1,11}\.\d+$/u), text: z.string().optional(), user: id.optional(), bot_id: id.optional(),
    })) }), { path: 'conversations.history', query: { channel, limit: Math.min(maxItems, 50) } })
    return result.messages.map(row => ({
      id: row.ts, author: row.user ?? row.bot_id ?? 'Slack', text: clip(row.text), at: new Date(Number(row.ts) * 1000).toISOString(),
    }))
  },
})

const discord = chatApp({
  id: 'discord', name: 'Discord', accent: '#5865f2', url: 'https://discord.com/api/v10',
  destination: { en: 'DM or server channel ID', zh: '私信或服务器频道 ID' },
  auth: tokenAuth({ prefix: 'Bot ', help: { en: 'Enter a Discord bot token with channel access, Read Message History and Send Messages. Enable Message Content when needed.', zh: '填写有权查看频道、读取历史及发送消息的 Discord 机器人令牌，按需开启消息内容权限。' } }),
  async check({ http }) { return (await http.json(z.object({ id }), { path: 'users/@me' })).id },
  sends: [send('Discord', 'channel ID', 2000, async ({ http }, chat, content) =>
    (await http.json(z.object({ id }), { method: 'POST', path: 'channels/{chat}/messages', params: { chat }, json: { content, allowed_mentions: { parse: [] } } })).id)],
  async history({ http, maxItems }, chat) {
    const message = z.object({ id, author: z.object({ id }), content: z.string(), timestamp: z.iso.datetime({ offset: true }) })
    const rows = await http.json(z.array(message),
      { path: 'channels/{chat}/messages', params: { chat }, query: { limit: Math.min(maxItems, 50) } })
    return rows.map(row => ({ id: row.id, author: row.author.id, text: clip(row.content), at: row.timestamp }))
  },
})

const teams = chatApp({
  id: 'teams', name: 'Microsoft Teams', accent: '#5059c9', url: 'https://graph.microsoft.com/v1.0',
  destination: { en: 'one-to-one, group or meeting chat ID', zh: '单聊、群聊或会议聊天 ID' },
  auth: tokenAuth({ help: { en: 'Use a delegated Microsoft Graph token with User.Read, Chat.Read and ChatMessage.Send. Replace it on expiry.', zh: '使用具有 User.Read、Chat.Read 和 ChatMessage.Send 权限的 Microsoft Graph 委托令牌，过期后更换。' } }),
  async check({ http }) { return (await http.json(z.object({ id }), { path: 'me' })).id },
  async chats({ http, maxItems }) {
    const result = await http.json(z.object({ value: z.array(z.object({ id, topic: z.string().nullish(), chatType: id })) }), {
      path: 'me/chats', query: { $top: Math.min(maxItems, 50) },
    })
    return result.value.map(item => ({ id: item.id, name: item.topic || item.chatType }))
  },
  sends: [send('Teams', 'chat ID', 4000, async ({ http }, chat, content) =>
    (await http.json(z.object({ id }), { method: 'POST', path: 'chats/{chat}/messages', params: { chat }, json: { body: { contentType: 'text', content } } })).id)],
  async history({ http, maxItems }, chat) {
    const identity = z.object({ id: id.nullish() })
    const result = await http.json(z.object({ value: z.array(z.object({
      id, from: z.object({ user: identity.nullish(), application: identity.nullish() }).nullish(),
      createdDateTime: z.iso.datetime({ offset: true }), body: z.object({ content: z.string().nullish() }),
    })) }), { path: 'chats/{chat}/messages', params: { chat }, query: { $top: Math.min(maxItems, 50) } })
    return result.value.map(row => ({ id: row.id, author: row.from?.user?.id ?? row.from?.application?.id ?? 'Teams', text: clip(row.body.content), at: row.createdDateTime }))
  },
})

const success = z.object({ code: z.literal(0) })
const feishu = chatApp({
  id: 'feishu', name: 'Feishu', accent: '#3370ff', url: 'https://open.feishu.cn/open-apis',
  destination: { en: 'direct or group chat_id', zh: '单聊或群聊 chat_id' },
  auth: tokenAuth({ help: { en: 'Use a Feishu user_access_token with profile, group list and chat message read/send permissions. Renew on expiry.', zh: '填写有权读取个人信息和群列表、收发会话消息的飞书 user_access_token，过期后更换。' } }),
  async check({ http }) {
    return (await http.json(success.extend({ data: z.object({ open_id: id }) }), { path: 'authen/v1/user_info' })).data.open_id
  },
  async chats({ http, maxItems }) {
    const chat = z.object({ chat_id: id, name: z.string() })
    const result = await http.json(success.extend({ data: z.object({ items: z.array(chat).optional() }) }), {
      path: 'im/v1/chats', query: { page_size: Math.min(maxItems, 50) },
    })
    return (result.data.items ?? []).map(item => ({ id: item.chat_id, name: item.name || item.chat_id }))
  },
  sends: [send('Feishu', 'chat_id', 4000, async ({ http }, chat, text) =>
    (await http.json(success.extend({ data: z.object({ message_id: id }) }), {
      method: 'POST', path: 'im/v1/messages', query: { receive_id_type: 'chat_id' },
      json: { receive_id: chat, msg_type: 'text', content: JSON.stringify({ text }) },
    })).data.message_id)],
  async history({ http, maxItems }, chat) {
    const result = await http.json(success.extend({ data: z.object({ items: z.array(z.object({
      message_id: id, sender: z.object({ id }), create_time: z.string().regex(/^\d{1,14}$/u),
      msg_type: id, body: z.object({ content: z.string() }),
    })).optional() }) }), {
      path: 'im/v1/messages',
      query: { container_id_type: 'chat', container_id: chat, page_size: Math.min(maxItems, 50), sort_type: 'ByCreateTimeDesc', user_id_type: 'open_id' },
    })
    return (result.data.items ?? []).map(row => ({
      id: row.message_id, author: row.sender.id, at: new Date(Number(row.create_time)).toISOString(),
      text: row.msg_type === 'text' ? clip(z.object({ text: z.string() }).parse(JSON.parse(row.body.content)).text) : '[' + row.msg_type + ']',
    }))
  },
})

const telegram = chatApp({
  id: 'telegram', name: 'Telegram', accent: '#229ed9', url: 'https://api.telegram.org',
  destination: { en: 'private, group or channel chat ID', zh: '私聊、群组或频道 ID' },
  auth: {
    ...tokenAuth({ help: { en: 'Get a bot token from @BotFather. Start a chat or invite the bot first.', zh: '填写 @BotFather 颁发的机器人令牌，先发起聊天或邀请机器人。' } }),
    authorize(request, values) {
      const url = new URL(request.url)
      const token = values['token']
      if (!token || !/^\d+:[\w-]+$/u.test(token)) throw new IntegrationError('Invalid Telegram bot token', 'INTEGRATION_INVALID_INPUT')
      url.pathname = '/bot' + token + url.pathname
      return { ...request, url: url.href }
    },
  },
  async check({ http }) {
    return (await http.json(okEnvelope.extend({ result: z.object({ username: id }) }), { path: 'getMe' })).result.username
  },
  sends: [send('Telegram', 'numeric chat ID or @channel', 4096, async ({ http }, chat, text) =>
    String((await http.json(okEnvelope.extend({ result: z.object({ message_id: z.number().int() }) }),
      { method: 'POST', path: 'sendMessage', json: { chat_id: chat, text } })).result.message_id),
  'send', z.string().regex(/^(?:-?\d{1,16}|@\w{1,32})$/u))],
})

async function qqToken(context: AppContext) {
  const appId = required(context, 'appId')
  const token = await context.http.json(z.object({ access_token: id }), {
    path: 'app/getAppAccessToken', method: 'POST', json: { appId, clientSecret: required(context, 'appSecret') },
  })
  return { authorization: 'QQBot ' + token.access_token, 'x-union-appid': appId }
}

function qqReply(group: boolean) {
  return operation({
    id: group ? 'messages.group' : 'messages.reply',
    title: group ? { en: 'Reply in QQ group', zh: '回复 QQ 群消息' } : { en: 'Reply privately', zh: '回复 QQ 私聊' },
    description: 'Reply once to a recent QQ bot message. Use the original message ID and matching ' + (group ? 'group' : 'user') + ' openid.',
    effect: 'send',
    input: z.strictObject({ chat: target, messageId: id.max(512).regex(/^\S+$/u), text: id.max(1500).regex(/\S/u) }),
    preview: ({ chat, messageId, text }) => (group ? 'QQ group ' : 'QQ user ') + chat + ' · ' + messageId + '\n\n' + text,
    async run(context, { chat, messageId, text }) {
      const receipt = await context.http.json(z.object({ id }), {
        headers: await qqToken(context),
        method: 'POST', path: group ? 'v2/groups/{chat}/messages' : 'v2/users/{chat}/messages', params: { chat },
        json: { msg_id: messageId, msg_seq: 1, msg_type: 0, content: text },
      })
      return { data: { chat, receipt: receipt.id } }
    },
  })
}

const qq = chatApp({
  id: 'qq', name: 'QQ', url: 'https://api.bot.qq.com', accent: '#12b7f5',
  destination: { en: 'user or group reply by openid', zh: '按 openid 回复用户或群聊' },
  auth: {
    id: 'bot', label: { en: 'QQ bot', zh: 'QQ 机器人' }, kind: 'fields',
    fields: [field('appId', 'AppID'), { key: 'appSecret', label: { en: 'AppSecret', zh: '应用密钥' }, kind: 'secret' }],
    help: {
      en: 'Use the AppID and AppSecret of an authorized QQ bot. Replies need the original inbound message ID and openid.',
      zh: '填写已授权 QQ 机器人的 AppID 和 AppSecret。回复时需要原消息 ID 和 openid。',
    },
    authorize: request => request,
  },
  async check(context) {
    await qqToken(context)
    return required(context, 'appId')
  },
  sends: [qqReply(false), qqReply(true)],
})

function queryToken(help: LocalText, fields: AuthField[] = []): AuthMethod {
  const method = tokenAuth({ help })
  return {
    ...method, fields: [...method.fields, ...fields],
    authorize(request, values) {
      const url = new URL(request.url)
      url.searchParams.set('access_token', values['token'] ?? '')
      return { ...request, url: url.href }
    },
  }
}

const accepted = z.object({ errcode: z.literal(0) })
const wechat = chatApp({
  id: 'wechat', name: 'WeChat Official Account', url: 'https://api.weixin.qq.com/cgi-bin', accent: '#07c160',
  destination: { en: 'customer service replies by openid', zh: '公众号客服回复，按 openid 发送' },
  auth: queryToken({ en: 'Enter a current Official Account access_token with customer service permissions. Replies require an open interaction window.', zh: '填写具有客服消息权限的公众号 access_token，仅可在有效互动时限内回复。' }),
  async check({ http }) {
    await http.json(z.object({ ip_list: z.array(id).min(1) }), { path: 'getcallbackip' })
    return 'WeChat Official Account'
  },
  sends: [send('WeChat Official Account', 'openid', 600, async ({ http }, touser, content) => {
    await http.json(accepted, { method: 'POST', path: 'message/custom/send', json: { touser, msgtype: 'text', text: { content } } })
    return 'accepted'
  })],
})

const wecom = chatApp({
  id: 'wecom', name: 'WeCom', url: 'https://qyapi.weixin.qq.com/cgi-bin', accent: '#267ef0',
  destination: { en: 'individual member by UserID', zh: '按 UserID 发送成员消息' },
  auth: queryToken({ en: 'Use the access_token and numeric AgentId of a WeCom internal application. Renew on expiry.', zh: '填写企业微信自建应用的 access_token 和数字 AgentId，过期后更换。' }, [field('agentId', 'AgentId')]),
  async check(context) {
    const agentid = z.string().regex(/^\d{1,15}$/u).parse(required(context, 'agentId'))
    return (await context.http.json(accepted.extend({ name: id }), { path: 'agent/get', query: { agentid } })).name
  },
  sends: [send('WeCom', 'member UserID', 600, async (context, touser, content) => {
    const result = await context.http.json(accepted.extend({ msgid: id, invaliduser: z.literal('').optional(), unlicenseduser: z.literal('').optional() }), {
      method: 'POST', path: 'message/send', json: { agentid: Number(required(context, 'agentId')), touser, msgtype: 'text', text: { content } },
    })
    return result.msgid
  }, 'send', z.string().regex(/^[a-zA-Z0-9][\w.@-]{0,63}$/u))],
})

async function dingToken(context: AppContext) {
  return (await context.http.json(z.object({ accessToken: id }), {
    method: 'POST', path: 'oauth2/accessToken', json: { appKey: required(context, 'appKey'), appSecret: required(context, 'appSecret') },
  })).accessToken
}

function dingSend(group: boolean) {
  return send('DingTalk', group ? 'group openConversationId' : 'userId', 1000, async (context, chat, content) => {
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

const ding = chatApp({
  id: 'dingtalk', name: 'DingTalk', url: 'https://api.dingtalk.com/v1.0', accent: '#0089ff',
  destination: { en: 'employee or group via robot', zh: '机器人单聊或群发' },
  auth: {
    id: 'robot', label: { en: 'Internal app', zh: '企业内部应用' }, kind: 'fields',
    fields: [field('appKey', 'AppKey'), { key: 'appSecret', label: { en: 'AppSecret', zh: '应用密钥' }, kind: 'secret' }, field('robotCode', 'RobotCode')],
    help: { en: 'Use the credentials and robot code of an internal app with robot send access. Add the robot to the group first.', zh: '使用有机器人发送权限的内部应用凭据和机器人编码，群聊需先添加机器人。' },
    authorize: request => request,
  },
  async check(context) { await dingToken(context); return required(context, 'appKey') },
  sends: [dingSend(false), dingSend(true)],
})

/** Account-backed messaging apps for the plugin manager and integration tools. */
export const chatApps: readonly AppDefinition[] = [qq, wechat, wecom, slack, telegram, discord, feishu, teams, ding]
