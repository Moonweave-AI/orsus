/** Chat, community and notification APIs. Each mutation targets one explicit destination. */
import { basicAuth, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppCost, AppDefinition, AuthField, AuthMethod, LocalText,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const id = z.string().min(1)
const shortId = z.string().regex(/^[\w-]{1,256}$/u)
const encodedId = z.string().regex(/^[\w+/=-]{1,512}$/u)
const numeric = z.string().regex(/^[1-9]\d{0,29}$/u)
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/u)
const field = (key: string, en: string, zh: string): AuthField => ({ key, label: label(en, zh), kind: 'text' })

function value(context: AppContext, key: string) {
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
}

function messaging(spec: Provider) {
  const { name, destination, list } = spec
  return defineApp({
    id: spec.id, name, family: 'messages', cost: spec.cost, summary: {
      en: list.en + ' · Send to ' + destination.en, zh: list.zh + ' · 发送至' + destination.zh,
    },
    server: spec.url ? { kind: 'fixed', url: spec.url } : { kind: 'self-hosted', placeholder: 'https://chat.example.org' },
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
      operation({
        id: 'messages.send', title: label('Send message', '发送消息'), effect: 'send',
        description: 'Send one ' + name + ' message to ' + destination.en + ' after approval.',
        input: z.strictObject({ to: spec.address.describe(destination.en), text: id.max(spec.limit).regex(/\S/u) }),
        preview: ({ to, text }) => name + ' · ' + destination.en + ' · ' + to + '\n\n' + text,
        async run(context, { to, text }) {
          return { data: { to, receipt: await spec.send(context, to, text) } }
        },
      }),
    ],
    presentation: {
      accent: spec.accent, views: [{ id: 'connection', operation: 'connection.list', input: {}, title: list, empty: label('No results', '暂无结果') }],
      results: { 'connection.list': { kind: 'items', title: 'name', details: ['id'] } },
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
  auth: token(label('Enter a Messaging API channel access token. Push quotas and charges apply.', '填写消息 API 渠道访问令牌，推送受配额和计费规则限制。')),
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
  auth: token(label('Use OAuth with chat.spaces.readonly and chat.messages.create.', '使用具有 chat.spaces.readonly 和 chat.messages.create 权限的 OAuth 令牌。')),
  list: label('Joined spaces', '已加入的空间'), destination: label('space resource name (spaces/ID)', '空间资源名称（spaces/ID）'),
  address: z.string().regex(/^spaces\/[\w-]+$/u), limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ spaces: z.array(z.object({ name: id, displayName: z.string().optional() })).optional() }),
      { path: 'spaces', query: { pageSize: Math.min(50, maxItems) } })
    return (result.spaces ?? []).map(space => ({ id: space.name, name: space.displayName || space.name }))
  },
  async send({ http }, to, text) {
    return (await http.json(z.object({ name: id }), { method: 'POST', path: '{+to}/messages', params: { to }, json: { text } })).name
  },
})

const webex = messaging({
  id: 'webex', name: 'Webex', accent: '#006c8c', url: 'https://webexapis.com/v1', cost: 'own-account',
  auth: token(label('Enter an access token with spark:rooms_read and spark:messages_write.', '填写具有 spark:rooms_read 和 spark:messages_write 权限的访问令牌。')),
  list: label('Rooms', '聊天室'), destination: label('Webex room ID', 'Webex 聊天室 ID'), address: encodedId, limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ items: z.array(z.object({ id, title: id })) }), { path: 'rooms', query: { max: Math.min(maxItems, 50) } })
    return result.items.map(room => ({ id: room.id, name: room.title }))
  },
  async send({ http }, roomId, text) {
    return (await http.json(z.object({ id }), { method: 'POST', path: 'messages', json: { roomId, text } })).id
  },
})

const zoom = messaging({
  id: 'zoom', name: 'Zoom Team Chat', accent: '#0b5cff', url: 'https://api.zoom.us/v2', cost: 'own-account',
  auth: token(label('Use a user OAuth token allowed to list Team Chat channels and send messages.', '使用获准列出团队聊天频道并发送消息的用户 OAuth 令牌。')),
  list: channels, destination: label('Zoom channel ID', 'Zoom 频道 ID'), address: encodedId, limit: 2000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ channels: z.array(z.object({ id, name: id })) }),
      { path: 'chat/users/me/channels', query: { page_size: Math.min(50, maxItems) } })
    return result.channels
  },
  async send({ http }, to, message) {
    return (await http.json(z.object({ id }), { method: 'POST', path: 'chat/users/me/messages', json: { to_channel: to, message } })).id
  },
})

const rocket = messaging({
  id: 'rocket-chat', name: 'Rocket.Chat', accent: '#f5455c', cost: 'free',
  auth: token(label('Use a personal access token and its user ID.', '填写个人访问令牌和对应用户 ID。'),
    [field('userId', 'User ID', '用户 ID')], 'x-auth-token', ['x-user-id', 'userId']),
  list: label('Joined channels', '已加入的频道'), destination: label('room ID', '聊天室 ID'), address: shortId, limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({ success: z.literal(true), channels: z.array(z.object({ _id: id, name: id })) }),
      { path: 'api/v1/channels.list.joined', query: { count: Math.min(50, maxItems) } })
    return result.channels.map(channel => ({ id: channel._id, name: channel.name }))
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
    help: label('Use a client token to list messages and an application token for pushes. Only sending tests the application token.', '使用客户端令牌列出消息，使用应用令牌推送。仅发送时验证应用令牌。'),
    authorize: (request, values) => ({ ...request, headers: { ...request.headers, 'x-gotify-key': values[request.method === 'POST' ? 'app' : 'client'] ?? '' } }),
  },
  list: label('Recent notification titles', '近期通知标题'), destination: label('configured application (use self)', '已配置应用（填 self）'), address: z.literal('self'), limit: 4000,
  async read({ http, maxItems }) {
    const result = await http.json(z.object({
      messages: z.array(z.object({ id: z.number(), title: z.string().optional(), appid: z.number() })),
    }), { path: 'message', query: { limit: Math.min(50, maxItems) } })
    return result.messages.map(row => ({ id: String(row.id), name: row.title || 'App ' + String(row.appid) }))
  },
  async send({ http }, _to, message) {
    return String((await http.json(z.object({ id: z.number() }), { method: 'POST', path: 'message', json: { message } })).id)
  },
})

const viber = messaging({
  id: 'viber', name: 'Viber Bot', accent: '#7354a0', url: 'https://chatapi.viber.com/pa', cost: 'metered',
  auth: token(label('Enter your commercial bot token. Only message subscribers.', '填写商业机器人令牌，仅向订阅者发送。'), [], 'x-viber-auth-token'),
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
  auth: token(label('Use a Page token with pages_messaging. Reply only inside the allowed messaging window.', '使用具有 pages_messaging 权限的主页令牌，仅在允许的时限内回复。')),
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
  auth: token(label('Use a Business Cloud API token with phone number read and message permissions. Only reply during customer service windows.', '填写获准读取号码和收发消息的商业云 API 令牌，仅在客服时限内回复。'),
    [field('phoneId', 'Phone number ID', '电话号码 ID')]),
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
      help: label('Enter Account SID, Auth Token and your SMS sender number in E.164 format. Charges apply per segment.', '填写账号 SID、认证令牌和 E.164 格式的短信发送号码，按短信分段计费。'),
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
