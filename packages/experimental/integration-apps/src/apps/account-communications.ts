/** Enterprise communication APIs and explicitly configured, owner-operated messaging bridges. */
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppCost, AppDefinition, AuthField, AuthMethod, LocalText, OutgoingRequest,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const field = (key: string, en: string, zh: string, kind: AuthField['kind'] = 'text', required = true): AuthField =>
  ({ key, label: label(en, zh), kind, required })
const id = z.string().min(1)
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/u)
const chatId = z.string().regex(/^[\w-]{1,256}$/u)
const imessageId = z.string().regex(/^iMessage;[-+];[^;\s/\\]{1,256}$/u)
const signalId = z.string().regex(/^(?:\+[1-9]\d{6,14}|group\.[\w+/=-]{1,256})$/u)

function invalid(message: string): never {
  throw new IntegrationError(message, 'INTEGRATION_INVALID_INPUT')
}

function configured(context: AppContext, key: string, schema: z.ZodType<string>): string {
  const parsed = schema.safeParse(context.secret(key))
  if (!parsed.success) invalid('Check the configured ' + key + ' for this connection.')
  return parsed.data
}

function requestPath(request: OutgoingRequest) {
  const url = new URL(request.url)
  return url.pathname + url.search
}

function checkBridge(request: OutgoingRequest) {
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
}

function channel(spec: Channel): AppDefinition {
  const { name, binding } = spec
  return defineApp({
    id: spec.id, name, family: 'messages', cost: spec.cost, summary: spec.summary,
    server: spec.url ? { kind: 'fixed', url: spec.url } : { kind: 'self-hosted', placeholder: 'https://bridge.example.org' },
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
      operation({
        id: 'messages.send', effect: 'send', title: label('Send text', '发送文本'),
        description: 'Send approved text via ' + name + ' to ' + spec.target.en + (binding ? '. The ID must match the configured destination.' : '.'),
        input: z.strictObject({ to: spec.schema.describe(spec.target.en), text: id.max(spec.limit).regex(/\S/u) }),
        preview: ({ to, text }) => name + ' · ' + to + '\n\n' + text,
        async run(context, { to, text }) {
          if (binding && to !== configured(context, binding, spec.schema)) invalid('Use the destination configured for this connection.')
          return { data: { to, receipt: await spec.send(context, to, text) } }
        },
      }),
    ],
    presentation: {
      accent: spec.accent,
      views: [{ id: 'recent', title: spec.list, operation: 'connection.list', input: {}, empty: label('No results', '暂无结果') }],
      results: { 'connection.list': { kind: 'items', title: 'name', details: ['id'], ...spec.id === 'rcs' || !binding ? {} : { person: 'author' } } },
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
  summary: label('List groups and send via signal-cli-rest-api', '通过 signal-cli-rest-api 列出群组并发消息'),
  auth: {
    id: 'bridge', kind: 'fields', label: label('Linked bridge', '已关联桥接器'),
    fields: [field('number', 'Linked E.164 phone number', '已关联的 E.164 号码'), field('token', 'Gateway bearer token', '网关令牌', 'secret', false)],
    help: label('Use your linked signal-cli-rest-api instance. Remote bridges require an HTTPS bearer gateway.', '使用已关联的 signal-cli-rest-api 实例。远程连接需要 HTTPS 令牌网关。'),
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
  async send(context, to, message) {
    const result = await context.http.json(z.object({ timestamp: z.union([z.string().regex(/^\d+$/u), z.number().int().positive()]) }),
      { method: 'POST', path: 'v2/send', json: { number: configured(context, 'number', phone), recipients: [to], message } })
    return String(result.timestamp)
  },
})

const imessage = channel({
  id: 'imessage', name: 'iMessage', cost: 'free', accent: '#007aff',
  summary: label('Read and reply in one existing BlueBubbles iMessage chat', '通过 BlueBubbles 读取和回复一个已有的 iMessage 会话'),
  auth: {
    id: 'bluebubbles', kind: 'fields', label: label('BlueBubbles Server', 'BlueBubbles 服务器'),
    fields: [field('password', 'Server password', '服务器密码', 'secret'), field('chat', 'iMessage chat GUID', 'iMessage 会话 GUID')],
    help: label('Enter the server root and an existing iMessage GUID. AppleScript mode requires authorized Messages access on your Mac.', '填写服务器根地址及已有的 iMessage 会话 GUID。AppleScript 模式需在 Mac 上获得信息应用授权。'),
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
  auth: wpsAuth, summary: label('Read and send text in a WPS Collaboration chat', '读取和发送 WPS 协作会话文本'),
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
