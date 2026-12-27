/** Chat, community and notification APIs with inbound webhooks, live polling where available, and guides. */
import { basicAuth, clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppCost, AppDefinition, AppEvent, AuthField, AuthMethod, EventSource, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { buildInboundEvent, parseTimestampMs, readChatWebhook } from './messaging-protocol.ts'
import { watchPosition } from './watch-position.ts'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const id = z.string().min(1)
const shortId = z.string().regex(/^[\w-]{1,256}$/u)
const encodedId = z.string().regex(/^[\w+/=-]{1,512}$/u)
const numeric = z.string().regex(/^[1-9]\d{0,29}$/u)
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/u)
const field = (key: string, en: string, zh: string): AuthField => ({ key, label: label(en, zh), kind: 'text' })

const messageTriggerFields: Readonly<Record<string, LocalText>> = {
  chat: label('Conversation ID', '会话 ID'),
  text: label('Message text', '消息正文'),
  author: label('Sender', '发送人'),
  messageId: label('Message ID', '消息 ID'),
  messageType: label('Message type', '消息类型'),
}

function value(context: AppContext, key: string): string {
  const current = context.secret(key)
  if (!current) throw new IntegrationError('Missing connection field: ' + key, 'INTEGRATION_INVALID_INPUT')
  return current
}

function token(help: LocalText, fields: AuthField[] = [], header?: string, extra?: [string, string]): AuthMethod {
  const method = tokenAuth({ help, ...header === undefined ? {} : { header } })
  return {
    ...method,
    fields: [...method.fields, ...fields],
    async authorize(request, values) {
      const signed = await method.authorize(request, values)
      if (extra === undefined) return signed
      return { ...signed, headers: { ...signed.headers, [extra[0]]: values[extra[1]] ?? '' } }
    },
  }
}

type HistoryMessage = {
  readonly id: string
  readonly author: string
  readonly text: string
  readonly at: string
  readonly messageType?: string
}

interface Provider {
  id: string
  name: string
  accent: string
  url?: string
  cost: AppCost
  auth: AuthMethod
  list: LocalText
  destination: LocalText
  address: z.ZodType<string>
  limit: number
  read(context: AppContext): Promise<{ id: string; name: string }[]>
  send(context: AppContext, to: string, text: string): Promise<string>
  history?: (context: AppContext, chat: string) => Promise<readonly HistoryMessage[]>
  contacts?: (context: AppContext) => Promise<readonly { readonly id: string; readonly name: string }[]>
  pollGlobal?: (context: AppContext) => Promise<readonly {
    readonly id: string
    readonly chat: string
    readonly author: string
    readonly text: string
    readonly at: number
  }[]>
  webhookSetup?: LocalText
}

function messaging(spec: Provider): AppDefinition {
  const { name, destination, list } = spec
  const extraOps: OperationDefinition[] = []
  const extraResults: Record<string, { readonly kind: 'items'; readonly title: string; readonly details?: readonly string[] } | { readonly kind: 'messages'; readonly author: string; readonly text: string; readonly at: string }> = {}
  const views: {
    readonly id: string
    readonly operation: string
    readonly input: Readonly<Record<string, never>>
    readonly title: LocalText
    readonly empty: LocalText
  }[] = [
    { id: 'connection', operation: 'connection.list', input: {}, title: list, empty: label('No results', '暂无结果') },
  ]

  if (spec.contacts !== undefined) {
    const readContacts = spec.contacts
    extraOps.push(operation({
      id: 'contacts.list',
      title: label('Contacts', '联系人名单'),
      effect: 'read',
      input: z.strictObject({}),
      description: 'List ' + name + ' directory users and members accessible to this connection.',
      async run(context) {
        const rows = await readContacts(context)
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      },
    }))
    extraResults['contacts.list'] = { kind: 'items', title: 'name', details: ['id'] }
    views.push({ id: 'contacts', operation: 'contacts.list', input: {}, title: label('Contacts', '联系人'), empty: label('No contacts', '暂无联系人') })
  }

  if (spec.history !== undefined) {
    const readHistory = spec.history
    extraOps.push(operation({
      id: 'messages.list',
      title: label('Recent messages', '最近消息'),
      effect: 'read',
      input: z.strictObject({ chat: spec.address.describe(destination.en) }),
      description: 'Read recent ' + name + ' messages (including media and file attachments) from one conversation.',
      async run(context, { chat }) {
        const rows = await readHistory(context, chat)
        return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
      },
    }))
    extraResults['messages.list'] = { kind: 'messages', author: 'author', text: 'text', at: 'at' }
  }

  const canPoll = spec.history !== undefined || spec.pollGlobal !== undefined
  const events: EventSource = {
    triggers: [{
      id: 'message.received',
      title: label(`New ${name} message`, `收到 ${name} 新消息`),
      fields: messageTriggerFields,
      ...(canPoll ? {} : { deliveryOnly: true }),
    }],
    webhook: readChatWebhook(name, spec.webhookSetup),
    ...(canPoll
      ? {
        async poll(context: AppContext, cursor: string | undefined) {
          const position = watchPosition(cursor, spec.id)
          const emitted: AppEvent[] = []
          if (spec.pollGlobal !== undefined) {
            const items = await spec.pollGlobal(context)
            for (const item of items) {
              const key = `${item.chat}/${item.id}`
              if (!position.isNew(item.chat, key, item.at)) continue
              emitted.push(...buildInboundEvent({
                id: `${spec.id}:${key}`, chat: item.chat, author: item.author, text: item.text, at: item.at, messageId: item.id,
              }))
            }
          } else if (spec.history !== undefined) {
            const rooms = (await spec.read(context)).slice(0, 10).flatMap((room) => {
              const parsed = spec.address.safeParse(room.id)
              return parsed.success ? [{ room, parsed }] : []
            })
            let unread = 0
            for (const { room, parsed } of rooms) {
              let rows: readonly HistoryMessage[]
              try {
                rows = await spec.history(context, parsed.data)
              } catch (err: unknown) {
                // One refused chat must not hold up the others; when none can be read, the connection has a problem.
                unread += 1
                if (unread === rooms.length) throw err
                continue
              }
              for (const row of rows) {
                const key = `${room.id}/${row.id}`
                const at = parseTimestampMs(row.at)
                if (!position.isNew(room.id, key, at)) continue
                emitted.push(...buildInboundEvent({
                  id: `${spec.id}:${key}`,
                  chat: room.id,
                  chatName: room.name,
                  author: row.author,
                  text: row.text,
                  ...(row.messageType === undefined ? {} : { messageType: row.messageType }),
                  at,
                  messageId: row.id,
                }))
              }
            }
          }
          emitted.sort((a, b) => a.at - b.at)
          return { events: emitted, cursor: position.cursor() }
        },
      }
      : {}),
  }

  return defineApp({
    id: spec.id,
    name,
    family: 'messages',
    cost: spec.cost,
    summary: {
      en: list.en + ' · Real-time receive & send to ' + destination.en,
      zh: list.zh + ' · 实时接收并发送至' + destination.zh,
    },
    server: spec.url ? { kind: 'fixed', url: spec.url, editable: true } : { kind: 'self-hosted', placeholder: 'https://chat.example.org' },
    auth: [spec.auth],
    operations: [
      operation({
        id: 'connection.list', title: list, effect: 'read', input: z.strictObject({}),
        description: 'Read ' + name + ' data on this connection: ' + list.en + '. Returns IDs and names.',
        async run(context) {
          const rows = await spec.read(context)
          return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 50) }
        },
      }),
      ...extraOps,
      operation({
        id: 'messages.send', title: label('Send message', '发送消息'), effect: 'send',
        description: 'Send one ' + name + ' message to ' + destination.en + ' (accepts `to` or `chat`).',
        input: z.strictObject({
          to: spec.address.optional().describe(destination.en),
          chat: spec.address.optional().describe('Alias for destination (`to`) used by automated chat bridges'),
          text: id.max(spec.limit).regex(/\S/u),
        }).refine(input => input.to !== undefined || input.chat !== undefined, 'Provide `to` or `chat`'),
        preview: ({ to, chat, text }) => name + ' · ' + destination.en + ' · ' + (to ?? chat ?? '') + '\n\n' + text,
        async run(context, { to, chat, text }) {
          const recipient = to ?? chat
          if (recipient === undefined) throw new IntegrationError('Missing destination', 'INTEGRATION_INVALID_INPUT')
          return { data: { to: recipient, chat: recipient, receipt: await spec.send(context, recipient, text) } }
        },
      }),
    ],
    events,
    presentation: {
      accent: spec.accent,
      views,
      results: { 'connection.list': { kind: 'items', title: 'name', details: ['id'] }, ...extraResults },
      drafts: { 'messages.send': { kind: 'message', to: ['to'], text: 'text' } },
    },
    examples: [
      label('Show ' + name + ' · ' + list.en, '查看 ' + name + ' 的' + list.zh),
      label('Draft a short update for ' + name, '为 ' + name + ' 起草一则简短通知'),
    ],
    tested: 'Local HTTP fixtures',
    async check(context) {
      const rows = await spec.read(context)
      return { account: spec.list === account ? rows[0]?.name ?? name : name }
    },
  })
}

const account = label('Account', '账号')
const channels = label('Channels', '频道列表')
const line = messaging({
  id: 'line', name: 'LINE', accent: '#06c755', url: 'https://api.line.me/v2/bot', cost: 'metered',
  auth: token(label(
    '1. Open LINE Developers Console -> Messaging API channel -> issue a Channel Access Token.\n2. Configure your Webhook URL in LINE Console and paste the Channel Secret as Orsus webhook secret to receive text, image, audio, video, file, location & sticker messages.',
    '1. 打开 LINE Developers 控制台 -> Messaging API 渠道 -> 生成 Channel Access Token。\n2. 在 LINE 控制台填入 Orsus 推送地址，并将 Channel Secret 设为连接密钥，即可实时接收文本、图片、语音、视频、文件、位置和贴纸消息。',
  )),
  list: account, destination: label('LINE user, group or room ID', 'LINE 用户、群组或聊天室 ID'),
  address: z.string().regex(/^[UCR][0-9a-f]{32}$/u), limit: 5000,
  async read({ http }) {
    const bot = await http.json(z.object({ userId: id, displayName: id }), { path: 'info' })
    return [{ id: bot.userId, name: bot.displayName }]
  },
  async send({ http }, to, text) {
    const receipt = await http.json(z.object({ sentMessages: z.array(z.object({ id })).length(1) }), {
      method: 'POST', path: 'message/push', json: { to, messages: [{ type: 'text', text }] },
    })
    return receipt.sentMessages.map(row => row.id).join()
  },
})

const google = messaging({
  id: 'google-chat', name: 'Google Chat', accent: '#00897b', url: 'https://chat.googleapis.com/v1', cost: 'own-account',
  auth: token(label(
    '1. Enable Google Chat API in Google Cloud Console and obtain an OAuth token with chat.spaces.readonly, chat.messages.readonly, and chat.messages.create.\n2. Paste the bearer token below to list joined spaces, poll recent messages, and send replies.',
    '1. 在 Google Cloud Console 启用 Google Chat API，获取具备 chat.spaces.readonly、chat.messages.readonly 和 chat.messages.create 权限的 OAuth 令牌。\n2. 粘贴令牌即可读取已加入空间、轮询消息并自动回复。',
  )),
  list: label('Joined spaces', '已加入的空间'), destination: label('space resource name (spaces/ID)', '空间资源名称（spaces/ID）'),
  address: z.string().regex(/^spaces\/[\w-]+$/u), limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ spaces: z.array(z.object({ name: id, displayName: z.string().optional() })).optional() }),
      { path: 'spaces', query: { pageSize: Math.min(50, maxItems) } })
    return (result.spaces ?? []).map(space => ({ id: space.name, name: space.displayName || space.name }))
  },
  async history({ http, maxItems }, space) {
    const res = await http.json(z.object({
      messages: z.array(z.object({
        name: id, text: z.string().optional(), createTime: z.string().optional(),
        sender: z.object({ displayName: z.string().optional(), name: z.string().optional() }).optional(),
        attachment: z.array(z.object({ contentName: z.string().optional() })).optional(),
      })).optional(),
    }), { path: '{+space}/messages', params: { space }, query: { pageSize: Math.min(50, maxItems) } })
    return (res.messages ?? []).map((m) => {
      const att = (m.attachment ?? []).map(a => `[附件: ${a.contentName ?? 'file'}]`).join(' ')
      return {
        id: m.name,
        author: m.sender?.displayName || m.sender?.name || 'Google Chat',
        text: clip([m.text ?? '', att].filter(Boolean).join(' ') || '[消息]', 2000),
        messageType: att && !m.text ? 'file' : 'text',
        at: m.createTime ?? new Date().toISOString(),
      }
    })
  },
  async send({ http }, to, text) {
    return (await http.json(z.object({ name: id }), { method: 'POST', path: '{+to}/messages', params: { to }, json: { text } })).name
  },
})

const webex = messaging({
  id: 'webex', name: 'Webex', accent: '#006c8c', url: 'https://webexapis.com/v1', cost: 'own-account',
  auth: token(label(
    'Create a Webex Bot or OAuth integration at developer.webex.com with spark:rooms_read, spark:messages_read, spark:people_read, and spark:messages_write.',
    '在 developer.webex.com 创建 Webex 机器人或集成，授予 spark:rooms_read、spark:messages_read、spark:people_read 与 spark:messages_write 权限后粘贴令牌。',
  )),
  list: label('Rooms', '聊天室'), destination: label('Webex room ID', 'Webex 聊天室 ID'), address: encodedId, limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ items: z.array(z.object({ id, title: id })) }), { path: 'rooms', query: { max: Math.min(maxItems, 50) } })
    return result.items.map(room => ({ id: room.id, name: room.title }))
  },
  async contacts({ http, maxItems }) {
    const res = await http.json(z.object({
      items: z.array(z.object({ id, displayName: z.string().optional(), emails: z.array(z.string()).optional() })),
    }), {
      path: 'people', query: { max: Math.min(maxItems, 50) },
    })
    return res.items.map(p => ({ id: p.id, name: p.displayName || p.emails?.[0] || p.id }))
  },
  async history({ http, maxItems }, roomId) {
    const res = await http.json(z.object({
      items: z.array(z.object({
        id, text: z.string().optional(), personEmail: z.string().optional(), personId: z.string().optional(),
        created: z.string().optional(), files: z.array(z.string()).optional(),
      })),
    }), { path: 'messages', query: { roomId, max: Math.min(maxItems, 50) } })
    return res.items.map((m) => {
      const files = (m.files ?? []).length > 0 ? ` [附件×${String(m.files?.length ?? 0)}]` : ''
      return {
        id: m.id,
        author: m.personEmail || m.personId || 'Webex',
        text: clip(`${m.text ?? ''}${files}`.trim() || '[消息]', 2000),
        messageType: files && !m.text ? 'file' : 'text',
        at: m.created ?? new Date().toISOString(),
      }
    })
  },
  async send({ http }, roomId, text) {
    return (await http.json(z.object({ id }), { method: 'POST', path: 'messages', json: { roomId, text } })).id
  },
})

const zoom = messaging({
  id: 'zoom', name: 'Zoom Team Chat', accent: '#0b5cff', url: 'https://api.zoom.us/v2', cost: 'own-account',
  auth: token(label('Use a Zoom Team Chat OAuth token with chat_channel:read, chat_message:read, and chat_message:write.', '使用具备 chat_channel:read、chat_message:read 和 chat_message:write 权限的 Zoom 团队聊天 OAuth 令牌。')),
  list: channels, destination: label('Zoom channel ID', 'Zoom 频道 ID'), address: encodedId, limit: 2000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ channels: z.array(z.object({ id, name: id })) }),
      { path: 'chat/users/me/channels', query: { page_size: Math.min(50, maxItems) } })
    return result.channels
  },
  async history({ http, maxItems }, channel) {
    const res = await http.json(z.object({
      messages: z.array(z.object({
        id, message: z.string().optional(), sender: z.string().optional(), date_time: z.string().optional(),
      })).optional(),
    }), { path: 'chat/users/me/messages', query: { to_channel: channel, page_size: Math.min(50, maxItems) } })
    return (res.messages ?? []).map(m => ({
      id: m.id, author: m.sender || 'Zoom', text: clip(m.message || '[消息]', 2000), at: m.date_time ?? new Date().toISOString(),
    }))
  },
  async send({ http }, to, message) {
    return (await http.json(z.object({ id }), { method: 'POST', path: 'chat/users/me/messages', json: { to_channel: to, message } })).id
  },
})

const rocket = messaging({
  id: 'rocket-chat', name: 'Rocket.Chat', accent: '#f5455c', cost: 'free',
  auth: token(label(
    'In Rocket.Chat open My Account -> Personal Access Tokens -> generate a token and paste both Token and User ID below.',
    '在 Rocket.Chat 中打开「我的账号 -> 个人访问令牌」，生成并粘贴令牌及对应的 User ID。',
  ), [field('userId', 'User ID', '用户 ID')], 'x-auth-token', ['x-user-id', 'userId']),
  list: label('Joined channels', '已加入的频道'), destination: label('room ID', '聊天室 ID'), address: shortId, limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ success: z.literal(true), channels: z.array(z.object({ _id: id, name: id })) }),
      { path: 'api/v1/channels.list.joined', query: { count: Math.min(50, maxItems) } })
    return result.channels.map(channel => ({ id: channel._id, name: channel.name }))
  },
  async contacts({ http, maxItems }) {
    const res = await http.json(z.object({
      success: z.literal(true),
      users: z.array(z.object({ _id: id, name: z.string().optional(), username: z.string().optional() })),
    }), {
      path: 'api/v1/users.list', query: { count: Math.min(50, maxItems) },
    })
    return res.users.map(u => ({ id: u._id, name: u.name || u.username || u._id }))
  },
  async history({ http, maxItems }, roomId) {
    const res = await http.json(z.object({
      success: z.literal(true),
      messages: z.array(z.object({
        _id: id, msg: z.string().optional(), ts: z.string().optional(),
        u: z.object({ username: z.string().optional(), name: z.string().optional() }).optional(),
        file: z.object({ name: z.string().optional() }).optional(),
      })),
    }), { path: 'api/v1/channels.history', query: { roomId, count: Math.min(50, maxItems) } })
    return res.messages.map((m) => {
      const filePart = m.file ? ` [文件: ${m.file.name ?? 'file'}]` : ''
      return {
        id: m._id,
        author: m.u?.name || m.u?.username || 'Rocket.Chat',
        text: clip(`${m.msg ?? ''}${filePart}`.trim() || '[消息]', 2000),
        messageType: filePart && !m.msg ? 'file' : 'text',
        at: m.ts ?? new Date().toISOString(),
      }
    })
  },
  async send({ http }, rid, msg) {
    return (await http.json(z.object({ success: z.literal(true), message: z.object({ _id: id }) }), {
      method: 'POST', path: 'api/v1/chat.sendMessage', json: { message: { rid, msg } },
    })).message._id
  },
})

const discourse = messaging({
  id: 'discourse', name: 'Discourse', accent: '#3676a7', cost: 'free',
  auth: token(label('Use an API key restricted to this forum user and allowed to list and reply to topics.', '使用限于此论坛用户、可列出和回复主题的 API 密钥。'),
    [field('username', 'Username', '用户名')], 'api-key', ['api-username', 'username']),
  list: label('Latest forum topics', '最新论坛主题'), destination: label('forum topic ID', '论坛主题 ID'), address: z.string().regex(/^[1-9]\d{0,13}$/u), limit: 4000,
  async read({ http }) {
    const result = await http.json(z.object({ topic_list: z.object({ topics: z.array(z.object({ id: z.number().int(), title: id })) }) }), { path: 'latest.json' })
    return result.topic_list.topics.map(row => ({ id: String(row.id), name: row.title }))
  },
  async send({ http }, to, raw) {
    return String((await http.json(z.object({ id: z.number().int() }), { method: 'POST', path: 'posts.json', json: { topic_id: Number(to), raw } })).id)
  },
})

const gotify = messaging({
  id: 'gotify', name: 'Gotify', accent: '#0979bf', cost: 'free',
  auth: {
    id: 'tokens', label: label('Client and application', '客户端和应用'), kind: 'fields',
    fields: [{ key: 'client', kind: 'secret', label: label('Client token', '客户端令牌') },
      { key: 'app', kind: 'secret', label: label('Application token', '应用令牌') }],
    help: label('Use a client token to list & poll messages and an application token for pushes.', '使用客户端令牌列出与实时轮询消息，使用应用令牌推送通知。'),
    authorize: (request, values) => ({ ...request, headers: { ...request.headers, 'x-gotify-key': values[request.method === 'POST' ? 'app' : 'client'] ?? '' } }),
  },
  list: label('Recent notification titles', '近期通知标题'), destination: label('configured application (use self)', '已配置应用（填 self）'), address: z.literal('self'), limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({
      messages: z.array(z.object({ id: z.number(), title: z.string().optional(), appid: z.number() })),
    }), { path: 'message', query: { limit: Math.min(50, maxItems) } })
    return result.messages.map(row => ({ id: String(row.id), name: row.title || 'App ' + String(row.appid) }))
  },
  async pollGlobal({ http }) {
    const result = await http.json(z.object({
      messages: z.array(z.object({
        id: z.number(), title: z.string().optional(), message: z.string().optional(), appid: z.number(), date: z.string().optional(),
      })),
    }), { path: 'message', query: { limit: 50 } })
    return result.messages.map(row => ({
      id: String(row.id),
      chat: 'self',
      author: 'App ' + String(row.appid),
      text: [row.title ?? '', row.message ?? ''].filter(Boolean).join(': ') || 'Notification',
      at: parseTimestampMs(row.date),
    }))
  },
  async send({ http }, _to, message) {
    return String((await http.json(z.object({ id: z.number() }), { method: 'POST', path: 'message', json: { message } })).id)
  },
})

const viber = messaging({
  id: 'viber', name: 'Viber Bot', accent: '#7354a0', url: 'https://chatapi.viber.com/pa', cost: 'metered',
  auth: token(label('1. Create a Viber Bot at partners.viber.com and paste its Auth Token below.\n2. Register Orsus Webhook URL via set_webhook to receive text, picture, video, file, location, and contact callbacks.', '1. 在 partners.viber.com 创建 Viber 机器人并粘贴 Auth Token。\n2. 通过 set_webhook 注册 Orsus 推送地址以实时接收文本、图片、视频、文件和位置消息。'), [], 'x-viber-auth-token'),
  list: account, destination: label('subscriber ID', '订阅者 ID'), address: encodedId, limit: 4000,
  async read({ http }) {
    const bot = await http.json(z.object({ status: z.literal(0), id, name: id }), { method: 'POST', path: 'get_account_info', json: {} })
    return [{ id: bot.id, name: bot.name }]
  },
  async send({ http }, receiver, text) {
    await http.json(z.object({ status: z.literal(0) }), {
      method: 'POST', path: 'send_message', json: { receiver, type: 'text', sender: { name: 'Orsus' }, text },
    })
    return 'accepted'
  },
})

const graphUrl = 'https://graph.facebook.com/v25.0'
const messenger = messaging({
  id: 'messenger', name: 'Messenger', accent: '#0866ff', url: graphUrl, cost: 'own-account',
  auth: token(label('1. Open Meta for Developers -> Messenger -> generate a Page Access Token with pages_messaging.\n2. Subscribe the Page webhook to Orsus Webhook URL to receive text and media attachments.', '1. 打开 Meta 开发者平台 -> Messenger -> 生成具有 pages_messaging 权限的主页令牌。\n2. 将主页 Webhook 指向 Orsus 推送地址以实时接收文本与媒体消息。')),
  list: account, destination: label('Page-scoped user ID', '主页范围内用户 ID'), address: numeric, limit: 2000,
  async read({ http }) {
    return [await http.json(z.object({ id, name: id }), { path: 'me', query: { fields: 'id,name' } })]
  },
  async send({ http }, to, text) {
    return (await http.json(z.object({ message_id: id }), {
      method: 'POST', path: 'me/messages', json: { recipient: { id: to }, messaging_type: 'RESPONSE', message: { text } },
    })).message_id
  },
})

const whatsapp = messaging({
  id: 'whatsapp', name: 'WhatsApp Business', accent: '#008069', url: graphUrl, cost: 'metered',
  auth: token(label(
    '1. Open Meta Business -> WhatsApp Cloud API -> copy your permanent access token and Phone Number ID.\n2. Configure Meta Webhook to Orsus Webhook URL (HMAC-SHA256 x-hub-signature-256) to receive text, image, audio, document, and location messages.',
    '1. 打开 Meta 商务平台 -> WhatsApp Cloud API -> 复制永久访问令牌与电话号码 ID。\n2. 在 Meta Webhook 中配置 Orsus 推送地址（支持 x-hub-signature-256 验签），实时接收文本、图片、语音、文档和位置消息。',
  ), [field('phoneId', 'Phone number ID', '电话号码 ID')]),
  list: account, destination: label('customer international number without +', '客户国际号码（不含加号）'), address: z.string().regex(/^[1-9]\d{6,14}$/u), limit: 4096,
  async read(context) {
    const row = await context.http.json(z.object({ id, display_phone_number: id }), {
      path: '{phone}', params: { phone: numeric.parse(value(context, 'phoneId')) }, query: { fields: 'display_phone_number' },
    })
    return [{ id: row.id, name: row.display_phone_number }]
  },
  async send(context, to, body) {
    const result = await context.http.json(z.object({ messages: z.tuple([z.object({ id })]) }), {
      method: 'POST', path: '{phone}/messages', params: { phone: numeric.parse(value(context, 'phoneId')) },
      json: { messaging_product: 'whatsapp', to, type: 'text', text: { body } },
    })
    return result.messages[0].id
  },
})

const twilio = messaging({
  id: 'twilio-sms', name: 'Twilio SMS', accent: '#f22f46', url: 'https://api.twilio.com/2010-04-01/Accounts', cost: 'metered',
  auth: (() => {
    const credentials = basicAuth({
      user: field('sid', 'Account SID', '账号 SID'), password: { key: 'token', kind: 'secret', label: label('Auth token', '认证令牌') },
      help: label('1. Copy Account SID, Auth Token, and your E.164 sender number from Twilio Console.\n2. Optionally point your Twilio Messaging Webhook to Orsus to receive inbound SMS/MMS.', '1. 从 Twilio 控制台复制 Account SID、Auth Token 和 E.164 发送号码。\n2. 可选将入站短信 Webhook 指向 Orsus 以实时接收短信/彩信。'),
    })
    return { ...credentials, fields: [...credentials.fields, field('from', 'Sender number', '发送号码')] }
  })(),
  list: account, destination: label('consenting recipient in E.164 format', '已同意接收短信的 E.164 号码'), address: phone, limit: 1600,
  async read(context) {
    const sender = phone.parse(value(context, 'from'))
    const result = await context.http.json(z.object({
      incoming_phone_numbers: z.array(z.object({
        sid: id, phone_number: id, capabilities: z.object({ sms: z.literal(true) }),
      })).min(1),
    }), {
      path: '{sid}/IncomingPhoneNumbers.json', params: { sid: value(context, 'sid') }, query: { PhoneNumber: sender },
    })
    return result.incoming_phone_numbers.map(row => ({ id: row.sid, name: row.phone_number }))
  },
  async send(context, To, Body) {
    return (await context.http.json(z.object({ sid: id, status: z.enum(['queued', 'accepted', 'sending', 'sent', 'delivered']) }), {
      method: 'POST', path: '{sid}/Messages.json', params: { sid: value(context, 'sid') }, form: { To, Body, From: phone.parse(value(context, 'from')) },
    })).sid
  },
})

const kakao = messaging({
  id: 'kakaotalk', name: 'KakaoTalk', accent: '#ffcd00', url: 'https://kapi.kakao.com/v2', cost: 'own-account',
  auth: token(label('Use Kakao Login with talk_message. The text template needs a registered HTTPS product link.', '使用具有 talk_message 权限的 Kakao 登录令牌。文本模板需要已注册的 HTTPS 产品链接。')),
  list: account, destination: label('self with registered HTTPS link', '自己（填写已注册的 HTTPS 链接）'),
  address: z.string().max(300).regex(/^https:\/\/[a-zA-Z0-9.-]+(?:\/[\w./-]*)?$/u), limit: 200,
  async read({ http }) {
    const row = await http.json(z.object({ id: z.number().int() }), { path: 'user/me' })
    return [{ id: String(row.id), name: 'KakaoTalk ' + String(row.id) }]
  },
  async send({ http }, link, text) {
    await http.json(z.object({ result_code: z.literal(0) }), {
      method: 'POST', path: 'api/talk/memo/default/send',
      form: { template_object: JSON.stringify({ object_type: 'text', text, link: { web_url: link, mobile_web_url: link } }) },
    })
    return 'accepted'
  },
})

const discussion = z.object({ id, title: id, number: z.number().int() })
function repository(context: AppContext) {
  return { owner: value(context, 'owner'), name: value(context, 'repo') }
}

const github = messaging({
  id: 'github-discussions', name: 'GitHub Discussions', accent: '#24292f', url: 'https://api.github.com', cost: 'own-account',
  auth: token(label('Use a token restricted to the selected repository with Discussions read and write access.', '使用仅限指定仓库且可读写讨论区的令牌。'),
    [field('owner', 'Repository owner', '仓库所有者'), field('repo', 'Repository name', '仓库名')]),
  list: label('Recent discussions', '近期讨论'), destination: label('discussion number in this repository', '此仓库的讨论编号'),
  address: z.string().regex(/^[1-9]\d{0,8}$/u), limit: 4000,
  async read(context) {
    const page = await context.http.json(z.object({
      errors: z.never().optional(),
      data: z.object({ repository: z.object({ discussions: z.object({ nodes: z.array(discussion) }) }) }),
    }), {
      method: 'POST', path: 'graphql', json: {
        query: 'query($owner:String!,$name:String!,$size:Int!){repository(owner:$owner,name:$name){discussions(first:$size,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{id title number}}}}',
        variables: { ...repository(context), size: Math.min(50, context.maxItems) },
      },
    })
    return page.data.repository.discussions.nodes.map(row => ({ id: String(row.number), name: row.title }))
  },
  async send(context, to, body) {
    const found = await context.http.json(z.object({
      errors: z.never().optional(),
      data: z.object({ repository: z.object({ discussion: z.object({ id }) }) }),
    }), {
      method: 'POST', path: 'graphql', json: {
        query: 'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){discussion(number:$number){id}}}',
        variables: { ...repository(context), number: Number(to) },
      },
    })
    const saved = await context.http.json(z.object({
      errors: z.never().optional(),
      data: z.object({ addDiscussionComment: z.object({ comment: z.object({ id }) }) }),
    }), {
      method: 'POST', path: 'graphql', json: {
        query: 'mutation($id:ID!,$body:String!){addDiscussionComment(input:{discussionId:$id,body:$body}){comment{id}}}',
        variables: { id: found.data.repository.discussion.id, body },
      },
    })
    return saved.data.addDiscussionComment.comment.id
  },
})

/** Supported messaging and discussion connections, including gated metered sends. */
export const moreMessagingApps: readonly AppDefinition[] = [
  line, google, webex, zoom, rocket, discourse, gotify, viber, messenger, whatsapp, twilio, kakao, github,
]
