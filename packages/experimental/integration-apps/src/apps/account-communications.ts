/** Enterprise communication APIs and owner-operated messaging bridges with live polling, contacts, and rich message reception. */
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppCost, AppDefinition, AppEvent, AuthField, AuthMethod, EventSource, LocalText, OperationDefinition, OutgoingRequest,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { buildInboundEvent, parseTimestampMs, readChatWebhook } from './messaging-protocol.ts'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const field = (key: string, en: string, zh: string, kind: AuthField['kind'] = 'text', required = true): AuthField =>
  ({ key, label: label(en, zh), kind, required })
const id = z.string().min(1)
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/u)
const chatId = z.string().regex(/^[\w-]{1,256}$/u)
const imessageId = z.string().regex(/^iMessage;[-+];[^;\s/\\]{1,256}$/u)
const signalId = z.string().regex(/^(?:\+[1-9]\d{6,14}|group\.[\w+/=-]{1,256})$/u)

const messageTriggerFields: Readonly<Record<string, LocalText>> = {
  chat: label('Conversation ID', '会话 ID'),
  text: label('Message text', '消息正文'),
  author: label('Sender', '发送人'),
  messageId: label('Message ID', '消息 ID'),
  messageType: label('Message type', '消息类型'),
}

function invalid(message: string): never {
  throw new IntegrationError(message, 'INTEGRATION_INVALID_INPUT')
}

function configured(context: AppContext, key: string, schema: z.ZodType<string>): string {
  const parsed = schema.safeParse(context.secret(key))
  if (!parsed.success) invalid('Check the configured ' + key + ' for this connection.')
  return parsed.data
}

function requestPath(request: OutgoingRequest): string {
  const url = new URL(request.url)
  return url.pathname + url.search
}

function checkBridge(request: OutgoingRequest): void {
  const url = new URL(request.url)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    invalid('Use HTTPS for remote messaging bridges or connect through loopback.')
  }
}

type Entry = { id: string; name: string; author?: string }
interface Channel {
  id: string
  name: string
  cost: AppCost
  url?: string
  accent: string
  auth: AuthMethod
  summary: LocalText
  list: LocalText
  target: LocalText
  schema: z.ZodType<string>
  limit: number
  binding?: string
  read(context: AppContext): Promise<Entry[]>
  send(context: AppContext, to: string, text: string): Promise<string>
  extraOps?: readonly OperationDefinition[]
  extraResults?: Readonly<Record<string, { readonly kind: 'items'; readonly title: string; readonly details?: readonly string[] }>>
  extraViews?: readonly {
    readonly id: string
    readonly title: LocalText
    readonly operation: string
    readonly input: Readonly<Record<string, never>>
    readonly empty: LocalText
  }[]
  poll?: NonNullable<EventSource['poll']>
}

function channel(spec: Channel): AppDefinition {
  const { name, binding } = spec
  const hasPoll = spec.poll !== undefined
  return defineApp({
    id: spec.id,
    name,
    family: 'messages',
    cost: spec.cost,
    summary: spec.summary,
    server: spec.url ? { kind: 'fixed', url: spec.url, editable: true } : { kind: 'self-hosted', placeholder: 'https://bridge.example.org' },
    auth: [spec.auth],
    operations: [
      operation({
        id: 'connection.list', effect: 'read', title: spec.list,
        description: 'Read ' + spec.list.en + ' on the configured ' + name + ' connection. Results include identifiers.',
        input: z.strictObject({}),
        async run(context) {
          const rows = await spec.read(context)
          const limit = Math.min(context.maxItems, 50)
          return { data: rows.slice(0, limit), more: rows.length >= limit }
        },
      }),
      ...(spec.extraOps ?? []),
      operation({
        id: 'messages.send', effect: 'send', title: label('Send text', '发送文本'),
        description: 'Send approved text via ' + name + ' to ' + spec.target.en + (binding ? '. The ID must match the configured destination.' : '.') + ' Accepts `to` or `chat`.',
        input: z.strictObject({
          to: spec.schema.optional().describe(spec.target.en),
          chat: spec.schema.optional().describe('Alias for destination (`to`) used by automated chat bridges'),
          text: id.max(spec.limit).regex(/\S/u),
        }).refine(input => input.to !== undefined || input.chat !== undefined, 'Provide `to` or `chat`'),
        preview: ({ to, chat, text }) => name + ' · ' + (to ?? chat ?? '') + '\n\n' + text,
        async run(context, { to, chat, text }) {
          const recipient = to ?? chat
          if (recipient === undefined) invalid('Provide a destination.')
          if (binding && recipient !== configured(context, binding, spec.schema)) invalid('Use the destination configured for this connection.')
          return { data: { to: recipient, chat: recipient, receipt: await spec.send(context, recipient, text) } }
        },
      }),
    ],
    events: {
      triggers: [{
        id: 'message.received',
        title: label(`New ${name} message`, `收到 ${name} 新消息`),
        fields: messageTriggerFields,
        ...(hasPoll ? {} : { deliveryOnly: true }),
      }],
      webhook: readChatWebhook(name),
      ...(spec.poll === undefined ? {} : { poll: spec.poll }),
    },
    presentation: {
      accent: spec.accent,
      views: [
        { id: 'recent', title: spec.list, operation: 'connection.list', input: {}, empty: label('No results', '暂无结果') },
        ...(spec.extraViews ?? []),
      ],
      results: {
        'connection.list': { kind: 'items', title: 'name', details: ['id'], ...spec.id === 'rcs' || !binding ? {} : { person: 'author' } },
        ...(spec.extraResults ?? {}),
      },
      drafts: { 'messages.send': { kind: 'message', to: ['to'], text: 'text' } },
    },
    examples: [
      label('Show ' + spec.list.en + ' on ' + name, '查看 ' + name + ' 的' + spec.list.zh),
      label('Draft a service update for ' + name, '在 ' + name + ' 中起草一条服务通知'),
    ],
    tested: 'Local HTTP fixtures',
    async check(context) {
      await spec.read(context)
      return { account: binding ? configured(context, binding, spec.schema) : configured(context, 'number', phone) }
    },
  })
}

const signal = channel({
  id: 'signal', name: 'Signal', cost: 'free', accent: '#3a76f0',
  summary: label('Live Signal groups, contacts, inbound messages & sends via signal-cli-rest-api', '通过 signal-cli-rest-api 实时读取 Signal 群组、联系人、消息与自动发送'),
  auth: {
    id: 'bridge', kind: 'fields', label: label('Linked bridge', '已关联桥接器'),
    fields: [field('number', 'Linked E.164 phone number', '已关联的 E.164 号码'), field('token', 'Gateway bearer token', '网关令牌', 'secret', false)],
    help: label(
      '1. Run signal-cli-rest-api locally (e.g. http://127.0.0.1:8080) and link your Signal account via QR code.\n2. Enter your linked E.164 phone number (+1...). Remote bridges require HTTPS + bearer token.\n3. Orsus lists groups & contacts, polls v1/receive for text and media attachments, and sends via v2/send.',
      '1. 本地运行 signal-cli-rest-api（如 http://127.0.0.1:8080）并扫码关联 Signal 账号。\n2. 填写已关联的 E.164 号码（如 +86...）；远程连接需 HTTPS 及网关令牌。\n3. 支持读取群组与好友联系人、实时轮询文本与附件消息及自动发送。',
    ),
    authorize(request, values) {
      checkBridge(request)
      const token = values['token']
      if (!token) {
        if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(request.url).hostname)) invalid('A remote Signal bridge requires a gateway token.')
        return request
      }
      return { ...request, headers: { ...request.headers, authorization: 'Bearer ' + token } }
    },
  },
  list: label('Signal groups', 'Signal 群组'), target: label('E.164 recipient or group.* ID', 'E.164 号码或 group.* 群 ID'),
  schema: signalId, limit: 2000,
  async read(context) {
    const groups = await context.http.json(z.array(z.object({ id, name: z.string() })),
      { path: 'v1/groups/{number}', params: { number: configured(context, 'number', phone) } })
    return groups.map(group => ({ id: group.id, name: group.name || group.id }))
  },
  extraOps: [
    operation({
      id: 'contacts.list', effect: 'read', title: label('Signal contacts', 'Signal 联系人'),
      description: 'List Signal contacts linked to this phone number via signal-cli-rest-api.',
      input: z.strictObject({}),
      async run(context) {
        const rows = await context.http.json(z.array(z.object({
          number: z.string().optional(), uuid: z.string().optional(), name: z.string().optional(), profile_name: z.string().optional(),
        })), { path: 'v1/contacts/{number}', params: { number: configured(context, 'number', phone) } })
        return {
          data: rows.slice(0, context.maxItems).map(c => ({
            id: c.number || c.uuid || 'unknown',
            name: c.name || c.profile_name || c.number || c.uuid || 'Signal Contact',
          })),
        }
      },
    }),
  ],
  extraResults: { 'contacts.list': { kind: 'items', title: 'name', details: ['id'] } },
  extraViews: [{ id: 'contacts', title: label('Contacts', '联系人'), operation: 'contacts.list', input: {}, empty: label('No Signal contacts', '暂无 Signal 联系人') }],
  async poll(context, cursor) {
    const raw = await context.http.json(z.array(z.object({
      envelope: z.object({
        sourceNumber: z.string().optional(),
        sourceName: z.string().optional(),
        timestamp: z.number().optional(),
        dataMessage: z.object({
          timestamp: z.number().optional(),
          message: z.string().nullish(),
          groupInfo: z.object({ groupId: z.string() }).optional(),
          attachments: z.array(z.object({ contentType: z.string().optional(), filename: z.string().nullish() })).optional(),
        }).optional(),
      }).optional(),
    })), { path: 'v1/receive/{number}', params: { number: configured(context, 'number', phone) } })
    const emitted: AppEvent[] = []
    for (const item of raw) {
      const env = item.envelope
      const dm = env?.dataMessage
      if (!env || !dm) continue
      const at = parseTimestampMs(dm.timestamp ?? env.timestamp)
      const groupId = dm.groupInfo?.groupId
      const from = env.sourceNumber || 'signal-user'
      const chat = groupId ? (groupId.startsWith('group.') ? groupId : `group.${groupId}`) : from
      const attPart = (dm.attachments ?? []).map(a => `[附件: ${a.filename ?? a.contentType ?? 'media'}]`).join(' ')
      const text = [dm.message ?? '', attPart].filter(Boolean).join(' ') || '[Signal消息]'
      emitted.push(...buildInboundEvent({
        id: `signal:${chat}:${String(at)}`,
        chat,
        author: from,
        ...(env.sourceName ? { authorName: env.sourceName } : {}),
        text,
        messageType: attPart && !dm.message ? 'media' : 'text',
        at,
        messageId: String(at),
        group: groupId !== undefined,
      }))
    }
    return { events: emitted, cursor: String(emitted.at(-1)?.at ?? (cursor || Date.now())) }
  },
  async send(context, to, message) {
    const result = await context.http.json(z.object({ timestamp: z.union([z.string().regex(/^\d+$/u), z.number().int().positive()]) }),
      { method: 'POST', path: 'v2/send', json: { number: configured(context, 'number', phone), recipients: [to], message } })
    return String(result.timestamp)
  },
})

const imessage = channel({
  id: 'imessage', name: 'iMessage', cost: 'free', accent: '#007aff',
  summary: label('Live BlueBubbles iMessage conversations, contacts, attachments & auto-reply', '通过 BlueBubbles 实时同步 iMessage 会话、联系人、附件消息并自动回复'),
  auth: {
    id: 'bluebubbles', kind: 'fields', label: label('BlueBubbles Server', 'BlueBubbles 服务器'),
    fields: [field('password', 'Server password', '服务器密码', 'secret'), field('chat', 'iMessage chat GUID', 'iMessage 会话 GUID')],
    help: label(
      '1. Run BlueBubbles Server on your Mac and enable API access.\n2. Enter the server URL (e.g. http://127.0.0.1:1234), server password, and target chat GUID (iMessage;-;+1...).\n3. Supports listing all chats & handles, polling messages & attachments, BlueBubbles webhooks, and sending via AppleScript.',
      '1. 在 Mac 上运行 BlueBubbles Server 并开启接口访问。\n2. 填写服务器地址（如 http://127.0.0.1:1234）、服务器密码和 iMessage 会话 GUID（iMessage;-;+86...）。\n3. 支持读取全部会话与联系人、实时轮询文字/附件消息、BlueBubbles Webhook 与 AppleScript 自动回复。',
    ),
    authorize(request, values) {
      checkBridge(request)
      const url = new URL(request.url)
      url.searchParams.set('guid', values['password'] ?? '')
      return { ...request, url: url.href }
    },
  },
  list: label('Recent iMessages', '最近的 iMessage 消息'), target: label('iMessage chat GUID', 'iMessage 会话 GUID'),
  binding: 'chat', schema: imessageId, limit: 4000,
  async read(context) {
    const row = z.object({ guid: id, text: z.string().nullish(), isFromMe: z.boolean(), handle: z.object({ address: id }).nullish() })
    const result = await context.http.json(z.object({ status: z.literal(200), data: z.array(row) }), {
      path: 'api/v1/chat/{chat}/message', params: { chat: configured(context, 'chat', imessageId) },
      query: { sort: 'DESC', limit: Math.min(50, context.maxItems), with: 'handle' },
    })
    return result.data.filter(item => item.text).map(item => ({
      id: item.guid, name: clip(item.text), author: item.isFromMe ? 'self' : item.handle?.address ?? 'iMessage',
    }))
  },
  extraOps: [
    operation({
      id: 'chats.list', effect: 'read', title: label('All iMessage chats', '全部 iMessage 会话'),
      description: 'Query all iMessage direct and group chats from BlueBubbles Server.',
      input: z.strictObject({}),
      async run(context) {
        const res = await context.http.json(z.object({
          status: z.literal(200),
          data: z.array(z.object({ guid: id, displayName: z.string().nullish(), chatIdentifier: z.string().nullish() })),
        }), { method: 'POST', path: 'api/v1/chat/query', json: { limit: Math.min(50, context.maxItems), offset: 0, sort: 'lastmessage' } })
        return { data: res.data.map(c => ({ id: c.guid, name: c.displayName || c.chatIdentifier || c.guid })) }
      },
    }),
    operation({
      id: 'contacts.list', effect: 'read', title: label('iMessage contacts', 'iMessage 联系人'),
      description: 'Query iMessage handles and addresses from BlueBubbles Server.',
      input: z.strictObject({}),
      async run(context) {
        const res = await context.http.json(z.object({
          status: z.literal(200),
          data: z.array(z.object({ address: id, originalROWID: z.number().optional() })),
        }), { method: 'POST', path: 'api/v1/handle/query', json: { limit: Math.min(50, context.maxItems), offset: 0 } })
        return { data: res.data.map(h => ({ id: h.address, name: h.address })) }
      },
    }),
  ],
  extraResults: {
    'chats.list': { kind: 'items', title: 'name', details: ['id'] },
    'contacts.list': { kind: 'items', title: 'name', details: ['id'] },
  },
  extraViews: [
    { id: 'chats', title: label('All chats', '全部会话'), operation: 'chats.list', input: {}, empty: label('No iMessage chats', '暂无 iMessage 会话') },
    { id: 'contacts', title: label('Contacts', '联系人'), operation: 'contacts.list', input: {}, empty: label('No handles', '暂无联系人') },
  ],
  async poll(context, cursor) {
    const chat = configured(context, 'chat', imessageId)
    const row = z.object({
      guid: id, text: z.string().nullish(), isFromMe: z.boolean(), dateCreated: z.number().optional(),
      handle: z.object({ address: id }).nullish(),
      attachments: z.array(z.object({ transferName: z.string().nullish(), mimeType: z.string().nullish() })).optional(),
    })
    const res = await context.http.json(z.object({ status: z.literal(200), data: z.array(row) }), {
      path: 'api/v1/chat/{chat}/message', params: { chat },
      query: { sort: 'DESC', limit: 30, with: 'handle,attachment' },
    })
    const prev = cursor ? z.object({ keys: z.array(z.string()) }).safeParse(JSON.parse(cursor)) : undefined
    const isSeed = prev === undefined || !prev.success
    const seen = new Set(prev?.success ? prev.data.keys : [])
    const nextKeys: string[] = []
    const emitted: AppEvent[] = []
    for (const item of [...res.data].reverse()) {
      nextKeys.push(item.guid)
      if (isSeed || seen.has(item.guid) || item.isFromMe) continue
      seen.add(item.guid)
      const att = (item.attachments ?? []).map(a => `[附件: ${a.transferName ?? a.mimeType ?? 'media'}]`).join(' ')
      const text = [item.text ?? '', att].filter(Boolean).join(' ') || '[iMessage]'
      emitted.push(...buildInboundEvent({
        id: `imessage:${item.guid}`,
        chat,
        author: item.handle?.address ?? 'iMessage',
        text,
        messageType: att && !item.text ? 'media' : 'text',
        at: parseTimestampMs(item.dateCreated),
        messageId: item.guid,
        group: chat.includes(';+;'),
      }))
    }
    const keys = [...new Set([...nextKeys, ...(prev?.success ? prev.data.keys : [])])].slice(0, 400)
    return { events: emitted, cursor: JSON.stringify({ keys }) }
  },
  async send({ http }, chatGuid, message) {
    const result = await http.json(z.object({ status: z.literal(200), data: z.object({ guid: id }) }), {
      method: 'POST', path: 'api/v1/message/text', json: { chatGuid, message, method: 'apple-script', tempGuid: randomUUID() },
    })
    return result.data.guid
  },
})

const rcsToken = tokenAuth({ help: label(
  'Use a Google RCS for Business OAuth token and transactional agent. Checking the connection queries capabilities for the consenting recipient.',
  '使用 Google RCS 商业消息 OAuth 令牌及交易类代理。连接检查会查询已同意接收消息的用户设备能力。',
) })
const rcs = channel({
  id: 'rcs', name: 'Google RCS for Business', url: 'https://rcsbusinessmessaging.googleapis.com/v1', cost: 'metered', accent: '#1a73e8',
  summary: label('Check reachability and send a transactional RCS text', '检查可达性并发送交易类 RCS 文本'),
  auth: { ...rcsToken, fields: [...rcsToken.fields, field('agentId', 'RCS agent ID', 'RCS 代理 ID'), field('recipient', 'Opted-in E.164 number', '已同意接收的 E.164 号码')] },
  list: label('RCS device capabilities', 'RCS 设备能力'), target: label('opted-in E.164 number (transactional only)', '已同意接收的 E.164 号码（仅限交易类）'),
  binding: 'recipient', schema: phone, limit: 1500,
  async read(context) {
    const result = await context.http.json(z.object({ features: z.array(id) }), {
      path: 'phones/{to}/capabilities', params: { to: configured(context, 'recipient', phone) },
      query: { agentId: configured(context, 'agentId', id), requestId: randomUUID() },
    })
    return result.features.map(feature => ({ id: feature, name: feature }))
  },
  async send(context, to, text) {
    const result = await context.http.json(z.object({ name: id }), {
      method: 'POST', path: 'phones/{to}/agentMessages', params: { to },
      query: { messageId: randomUUID(), agentId: configured(context, 'agentId', id) },
      json: { contentMessage: { text }, messageTrafficType: 'TRANSACTION' },
    })
    return result.name
  },
})

const wpsAuth: AuthMethod = {
  id: 'kso', kind: 'fields', label: label('WPS 365 app', 'WPS 365 应用'),
  fields: [
    field('token', 'App access token', '应用访问令牌', 'secret'), field('appId', 'App ID', '应用 ID'),
    field('appKey', 'App key', '应用密钥', 'secret'), field('chat', 'Chat ID', '会话 ID'),
  ],
  help: label('Grant app:kso.chat_message.readwrite. The bot must belong to the chat. Renew the token on expiry.',
    '授权 app:kso.chat_message.readwrite，机器人需已加入该会话。令牌过期后请更新。'),
  authorize(request, values) {
    const date = new Date().toUTCString()
    const contentType = 'application/json'
    const hash = request.body ? createHash('sha256').update(request.body).digest('hex') : ''
    const material = 'KSO-1' + request.method + requestPath(request) + contentType + date + hash
    const signature = createHmac('sha256', values['appKey'] ?? '').update(material).digest('hex')
    return {
      ...request,
      headers: {
        ...request.headers, 'content-type': contentType, 'x-kso-date': date,
        authorization: 'Bearer ' + (values['token'] ?? ''), 'x-kso-authorization': 'KSO-1 ' + (values['appId'] ?? '') + ':' + signature,
      },
    }
  },
}

const wps = channel({
  id: 'wps-collaboration', name: 'WPS 365', cost: 'own-account', url: 'https://openapi.wps.cn/v7', accent: '#e8323a',
  auth: wpsAuth, summary: label('Live WPS Collaboration chat messages, members & replies', '实时读取 WPS 协作群消息、成员列表并自动回复'),
  list: label('Recent WPS chat messages', '近期协作消息'), target: label('WPS chat ID', 'WPS 会话 ID'),
  binding: 'chat', schema: chatId, limit: 2000,
  async read(context) {
    const item = z.object({
      id, chat_id: id, type: id, sender: z.object({ id }),
      content: z.object({ text: z.object({ content: z.string() }).optional() }).nullish(),
    })
    const chat = configured(context, 'chat', chatId)
    const result = await context.http.json(z.object({ code: z.literal(0), data: z.object({ items: z.array(item) }) }), {
      path: 'chats/{chat}/messages', params: { chat }, query: { page_size: Math.min(50, context.maxItems), order: 'desc' },
    })
    return result.data.items.filter(row => row.chat_id === chat && row.type === 'text' && row.content?.text)
      .map(row => ({ id: row.id, name: clip(row.content?.text?.content), author: row.sender.id }))
  },
  extraOps: [
    operation({
      id: 'groups.members', effect: 'read', title: label('Chat members', 'WPS 群成员'),
      description: 'List members in the configured WPS Collaboration chat.',
      input: z.strictObject({}),
      async run(context) {
        const chat = configured(context, 'chat', chatId)
        const res = await context.http.json(z.object({
          code: z.literal(0),
          data: z.object({ items: z.array(z.object({ id, name: z.string().optional() })).optional() }),
        }), { path: 'chats/{chat}/members', params: { chat }, query: { page_size: Math.min(50, context.maxItems) } })
        return { data: (res.data.items ?? []).map(m => ({ id: m.id, name: m.name || m.id })) }
      },
    }),
  ],
  extraResults: { 'groups.members': { kind: 'items', title: 'name', details: ['id'] } },
  extraViews: [{ id: 'members', title: label('Members', '群成员'), operation: 'groups.members', input: {}, empty: label('No members', '暂无成员') }],
  async poll(context, cursor) {
    const chat = configured(context, 'chat', chatId)
    const item = z.object({
      id, chat_id: id, type: id, sender: z.object({ id }), create_time: z.union([z.number(), z.string()]).optional(),
      content: z.object({ text: z.object({ content: z.string() }).optional() }).nullish(),
    })
    const result = await context.http.json(z.object({ code: z.literal(0), data: z.object({ items: z.array(item) }) }), {
      path: 'chats/{chat}/messages', params: { chat }, query: { page_size: 30, order: 'desc' },
    })
    const prev = cursor ? z.object({ keys: z.array(z.string()) }).safeParse(JSON.parse(cursor)) : undefined
    const isSeed = prev === undefined || !prev.success
    const seen = new Set(prev?.success ? prev.data.keys : [])
    const nextKeys: string[] = []
    const emitted: AppEvent[] = []
    for (const row of [...result.data.items].reverse()) {
      if (row.chat_id !== chat) continue
      nextKeys.push(row.id)
      if (isSeed || seen.has(row.id)) continue
      seen.add(row.id)
      const text = row.type === 'text' && row.content?.text?.content ? row.content.text.content : `[${row.type}]`
      emitted.push(...buildInboundEvent({
        id: `wps:${row.id}`,
        chat,
        author: row.sender.id,
        text,
        messageType: row.type,
        at: parseTimestampMs(row.create_time),
        messageId: row.id,
        group: true,
      }))
    }
    const keys = [...new Set([...nextKeys, ...(prev?.success ? prev.data.keys : [])])].slice(0, 400)
    return { events: emitted, cursor: JSON.stringify({ keys }) }
  },
  async send({ http }, to, text) {
    const result = await http.json(z.object({ code: z.literal(0), data: z.object({ message_id: id }) }), {
      method: 'POST', path: 'messages/create',
      json: { type: 'text', content: { text: { content: text } }, receiver: { receiver_id: to, type: 'chat' } },
    })
    return result.data.message_id
  },
})

const meetingAuth: AuthMethod = {
  id: 'enterprise', kind: 'fields', label: label('Enterprise app', '企业自建应用'),
  fields: [
    field('appId', 'AppId', '企业 AppId'), field('sdkId', 'SdkId if assigned', 'SdkId（如有）', 'text', false),
    field('secretId', 'SecretId', '密钥 ID'), field('secretKey', 'SecretKey', '密钥', 'secret'),
    field('userid', 'Enterprise user ID', '企业用户 ID'),
  ],
  help: label('Use an internal app with permission to list and schedule meetings for the selected enterprise user.',
    '使用有权为指定企业用户查询和预约会议的内部应用。'),
  authorize(request, values) {
    const nonce = String(randomInt(1, 2147483647))
    const timestamp = String(Math.floor(Date.now() / 1000))
    const secretId = values['secretId'] ?? ''
    const signed = 'X-TC-Key=' + secretId + '&X-TC-Nonce=' + nonce + '&X-TC-Timestamp=' + timestamp
    const auth = createHmac('sha256', values['secretKey'] ?? '')
      .update([request.method, signed, requestPath(request), ''].join('\n')).update(request.body ?? '').digest('hex')
    return {
      ...request, headers: {
        ...request.headers, 'content-type': 'application/json', appid: values['appId'] ?? '',
        ...values['sdkId'] ? { sdkid: values['sdkId'] } : {},
        'x-tc-registered': '1', 'x-tc-key': secretId, 'x-tc-timestamp': timestamp, 'x-tc-nonce': nonce,
        'x-tc-signature': Buffer.from(auth).toString('base64'),
      },
    }
  },
}

const meetingList = label('Current and upcoming meetings', '进行中和即将开始的会议')
const meeting = z.object({
  meeting_id: id, subject: id, start_time: z.string().regex(/^\d{1,11}$/u), end_time: z.string().regex(/^\d{1,11}$/u),
})
async function appointments(context: AppContext) {
  return context.http.json(z.object({ meeting_info_list: z.array(meeting), remaining: z.number().optional() }), {
    path: 'meetings', query: { userid: configured(context, 'userid', id), instanceid: 1 },
  })
}

const tencent = defineApp({
  id: 'tencent-meeting', name: 'Tencent Meeting', family: 'messages', cost: 'own-account',
  summary: label('List and schedule meetings for one enterprise user', '为指定企业用户查询及预约腾讯会议'),
  server: { kind: 'fixed', url: 'https://api.meeting.qq.com/v1' }, auth: [meetingAuth],
  operations: [
    operation({
      id: 'meetings.list', title: meetingList, effect: 'read', input: z.strictObject({}),
      description: 'List the first page of current and upcoming meetings for the configured Tencent Meeting user.',
      async run(context) {
        const result = await appointments(context)
        return {
          data: result.meeting_info_list.slice(0, context.maxItems).map(row => ({
            id: row.meeting_id, subject: row.subject,
            start: new Date(Number(row.start_time) * 1000).toISOString(), end: new Date(Number(row.end_time) * 1000).toISOString(),
          })),
          more: (result.remaining ?? 0) > 0 || result.meeting_info_list.length > context.maxItems,
        }
      },
    }),
    operation({
      id: 'meetings.schedule', title: label('Schedule meeting', '预约会议'), effect: 'write',
      description: 'Schedule one Tencent Meeting for the connected host with explicit time zone offsets. No invitees are added.',
      input: z.strictObject({
        subject: id.max(128).regex(/\S/u),
        start: z.iso.datetime({ offset: true, precision: 0 }), end: z.iso.datetime({ offset: true, precision: 0 }),
      }),
      preview: ({ subject, start, end }) => 'Tencent Meeting · ' + start + ' → ' + end + '\n\n' + subject,
      async run(context, { subject, start, end }) {
        const from = Math.floor(Date.parse(start) / 1000)
        const until = Math.floor(Date.parse(end) / 1000)
        if (!(from > Date.now() / 1000 && until > from)) invalid('Choose a future start and a later end time.')
        const result = await context.http.json(z.object({ meeting_info_list: z.tuple([z.object({ meeting_id: id })]) }), {
          method: 'POST', path: 'meetings', json: {
            userid: configured(context, 'userid', id), instanceid: 1, subject, type: 0, start_time: String(from), end_time: String(until),
          },
        })
        return { data: { id: result.meeting_info_list[0].meeting_id, subject, start, end } }
      },
    }),
  ],
  presentation: {
    accent: '#006eff',
    views: [{ id: 'upcoming', operation: 'meetings.list', input: {}, title: meetingList, empty: label('No upcoming meetings', '暂无会议') }],
    results: { 'meetings.list': { kind: 'agenda', title: 'subject', start: 'start', end: 'end' } },
    drafts: { 'meetings.schedule': { kind: 'event', title: 'subject', start: 'start', end: 'end' } },
  },
  examples: [label('List my upcoming meetings', '列出即将开始的会议'), label('Schedule a project review for tomorrow', '为明天预约项目评审会议')],
  tested: 'Local signed HTTP fixtures',
  async check(context) {
    await appointments(context)
    return { account: configured(context, 'userid', id) }
  },
})

/** Account-bound services with direct vendor APIs or explicitly provisioned local bridges. */
export const accountCommunicationsApps: readonly AppDefinition[] = [signal, imessage, rcs, wps, tencent]
