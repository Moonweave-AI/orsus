/** Room-scoped Matrix gateways, JMAP Mail and stateful Apprise notifications. */

import { randomUUID } from 'node:crypto'
import { basicAuth, clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AppEvent, AuthField, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { buildInboundEvent, readChatWebhook } from './messaging-protocol.ts'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const field = (key: string, name: LocalText, placeholder: string): AuthField => ({ key, label: name, kind: 'text', placeholder })
const text = z.string().regex(/\S/u)
const empty = z.strictObject({})
const id = z.string().min(1)
const offset = z.number().int().nonnegative().default(0)

function invalid(en: string, zh: string): never {
  throw new IntegrationError(en, 'INTEGRATION_INVALID_INPUT', { local: label(en, zh) })
}

function badAnswer(uncertain = false): never {
  const local = uncertain
    ? label('No confirmed receipt. Check the destination before retrying.', '未收到有效回执，请在重试前核对目标。')
    : label('Unexpected server response. Check the configured API and permissions.', '服务器响应异常，请检查 API 地址和权限。')
  throw new IntegrationError(local.en, 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', local, uncertain })
}

async function delivery<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'INTEGRATION_BAD_ANSWER') badAnswer(true)
    if (error instanceof IntegrationError && error.status === 424) {
      const local = label('Some deliveries may have failed. Check the tag and recipients before retrying.',
        '部分通知可能发送失败，重试前请检查标签和收件人。')
      throw new IntegrationError(local.en, 'INTEGRATION_FAILED', { status: 424, problem: 'rejected', local, uncertain: true })
    }
    throw error
  }
}

const links = {
  xmpp: {
    name: 'XMPP', bridge: 'Bifrost', example: '#xmpp_team_conference.example.org:matrix.example.org', accent: '#316a9b',
    pattern: /^#(?:xmpp_|_bifrost_)([^\s:/@]+)_([a-z0-9.-]+):[^/\s]+$/iu,
    address: (room: string, domain: string) => room + '@' + domain,
  },
  irc: {
    name: 'IRC', bridge: 'matrix-appservice-irc', example: '#_oftc_#team:matrix.example.org', accent: '#6672b5',
    pattern: /^#_([a-z0-9.-]+)_(#[^\s,:/]+):[^/\s]+$/iu,
    address: (network: string, channel: string) => network + '/' + channel,
  },
  gitter: {
    name: 'Gitter', bridge: 'Matrix', example: '#community_room:gitter.im', accent: '#d8446b',
    pattern: /^#([^\s:/_]+)_([^\s:/]+):gitter\.im$/u,
    address: (community: string, room: string) => community + '/' + room,
  },
}

function gateway(kind: keyof typeof links): AppDefinition {
  const { name, bridge, example, pattern, address, accent } = links[kind]
  const auth = tokenAuth({ help: label(
    'Join the ' + name + ' room via ' + bridge + ' first. Enter a Matrix access token, the alias and the matching internal room ID.',
    '请先通过 ' + bridge + ' 加入 ' + name + ' 房间，再填写 Matrix 访问令牌、房间别名和对应的内部房间 ID。',
  ) })
  async function room(context: AppContext) {
    const alias = context.secret('alias') ?? ''
    const roomId = context.secret('roomId') ?? ''
    const parts = pattern.exec(alias)
    if (!parts?.[1] || !parts[2] || !/^![^\s/]+$/u.test(roomId)) {
      invalid('Check the Matrix alias and internal room ID.', '请检查 Matrix 别名和内部房间 ID。')
    }
    const path = '_matrix/client/v3/'
    const match = await context.http.json(z.object({ room_id: id }), { path: path + 'directory/room/{alias}', params: { alias } })
    if (match.room_id !== roomId) invalid('The room alias points to another room.', '此房间别名已指向其他房间。')
    const joined = await context.http.json(z.object({ joined_rooms: z.array(id) }), { path: path + 'joined_rooms' })
    if (!joined.joined_rooms.includes(roomId)) invalid('Join this room in Matrix first.', '请先在 Matrix 中加入这个房间。')
    return { alias, roomId, address: address(parts[1], parts[2]) }
  }
  const rooms = label('Connected room', '已连接房间')
  return defineApp({
    id: kind, name, family: 'messages', cost: 'free',
    summary: label('Read and send in a ' + name + ' room via ' + bridge, '通过 ' + bridge + ' 在 ' + name + ' 房间收发消息'),
    server: { kind: 'self-hosted', placeholder: 'https://matrix.example.org' },
    auth: [{
      ...auth,
      fields: [...auth.fields, field('alias', label('Matrix room alias', 'Matrix 房间别名'), example),
        field('roomId', label('Internal room ID', '内部房间 ID'), '!team:matrix.example.org')],
    }],
    operations: [
      operation({
        id: 'rooms.list', title: rooms, effect: 'read', input: empty,
        description: 'Resolve the configured alias and return the joined room ID and ' + name + ' address.',
        async run(context) { return { data: [await room(context)] } },
      }),
      operation({
        id: 'contacts.list', title: label('Room members', '房间成员'), effect: 'read', input: empty,
        description: 'List joined members of the connected ' + name + ' room via Matrix Client-Server API.',
        async run(context) {
          const { roomId } = await room(context)
          const res = await context.http.json(
            z.object({ joined: z.record(z.string(), z.object({ display_name: z.string().nullish() })) }),
            { path: '_matrix/client/v3/rooms/{roomId}/joined_members', params: { roomId } },
          )
          return {
            data: Object.entries(res.joined).slice(0, context.maxItems).map(([userId, info]) => ({
              id: userId, name: info.display_name || userId,
            })),
          }
        },
      }),
      operation({
        id: 'messages.list', title: label('Read messages', '读取消息'), effect: 'read',
        description: 'Read one backwards page from the connected room (all Matrix message types). Pass next as from to continue, including on an empty filtered page.',
        input: z.strictObject({ from: id.optional() }),
        async run(context, { from }) {
          const { roomId } = await room(context)
          const page = await context.http.json(z.object({
            end: id.nullish(),
            chunk: z.array(z.object({
              type: id, event_id: id, sender: id, origin_server_ts: z.number(),
              content: z.object({ body: z.string().optional(), msgtype: z.string().optional() }),
            })).max(context.maxItems),
          }), {
            path: '_matrix/client/v3/rooms/{roomId}/messages', params: { roomId },
            query: { dir: 'b', from, limit: context.maxItems, filter: JSON.stringify({ types: ['m.room.message'] }) },
          })
          if (page.end !== undefined && page.end === from) badAnswer()
          const messages = page.chunk.flatMap((event) => {
            if (event.type !== 'm.room.message') return []
            const kind = event.content.msgtype ?? 'm.text'
            const rawBody = event.content.body ?? (kind !== 'm.text' ? `[${kind}]` : undefined)
            if (rawBody === undefined) return []
            return [{ id: event.event_id, sender: event.sender, at: event.origin_server_ts, body: clip(rawBody) }]
          })
          return { data: { messages, next: page.end ?? null }, more: page.end != null }
        },
      }),
      operation({
        id: 'messages.send', title: label('Send message', '发送消息'), effect: 'send',
        description: 'Send one plain text message to the exact address returned by rooms.list (accepts `address`/`body` or `chat`/`text`). Requires an unencrypted room.',
        input: z.strictObject({
          address: id.optional(),
          chat: id.optional(),
          body: text.optional(),
          text: text.optional(),
        }).refine(input => (input.address !== undefined || input.chat !== undefined) && (input.body !== undefined || input.text !== undefined), 'Provide destination and message body'),
        preview: input => name + ' · ' + (input.address ?? input.chat ?? '') + '\n\n' + (input.body ?? input.text ?? ''),
        async run(context, input) {
          const target = await room(context)
          const dest = input.address ?? input.chat ?? ''
          const content = input.body ?? input.text ?? ''
          if (dest !== target.address && dest !== target.roomId) invalid('Select the connected room address.', '请选择已连接的房间地址。')
          const params = { roomId: target.roomId }
          const state = await context.http.json(z.array(z.object({ type: id })).nonempty(), {
            path: '_matrix/client/v3/rooms/{roomId}/state', params,
          })
          if (state.some(event => event.type === 'm.room.encryption')) invalid('Encrypted rooms are unsupported.', '暂不支持加密房间。')
          const result = await delivery(context.http.json(z.object({ event_id: id }), {
            method: 'PUT', path: '_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txn}',
            params: { ...params, txn: randomUUID() }, json: { msgtype: 'm.text', body: content },
          }))
          return { data: { address: target.address, eventId: result.event_id } }
        },
      }),
    ],
    events: {
      triggers: [{
        id: 'message.received',
        title: label(`New ${name} message`, `收到 ${name} 新消息`),
        fields: { chat: label('Room', '房间'), text: label('Message', '消息内容'), author: label('Sender', '发送人'), messageId: label('Event ID', '事件 ID') },
      }],
      webhook: readChatWebhook(name),
      async poll(context, cursor) {
        const target = await room(context)
        const page = await context.http.json(z.object({
          chunk: z.array(z.object({
            type: id, event_id: id, sender: id, origin_server_ts: z.number(),
            content: z.object({ body: z.string().optional(), msgtype: z.string().optional() }),
          })),
        }), {
          path: '_matrix/client/v3/rooms/{roomId}/messages', params: { roomId: target.roomId },
          query: { dir: 'b', limit: 30, filter: JSON.stringify({ types: ['m.room.message'] }) },
        })
        const prev = cursor ? z.object({ keys: z.array(z.string()) }).safeParse(JSON.parse(cursor)) : undefined
        const isSeed = prev === undefined || !prev.success
        const seen = new Set(prev?.success ? prev.data.keys : [])
        const nextKeys: string[] = []
        const emitted: AppEvent[] = []
        for (const ev of [...page.chunk].reverse()) {
          if (ev.type !== 'm.room.message') continue
          nextKeys.push(ev.event_id)
          if (isSeed || seen.has(ev.event_id)) continue
          seen.add(ev.event_id)
          const msgtype = ev.content.msgtype ?? 'm.text'
          const bodyText = ev.content.body ?? `[${msgtype}]`
          emitted.push(...buildInboundEvent({
            id: `${kind}:${ev.event_id}`,
            chat: target.address,
            chatName: target.alias,
            author: ev.sender,
            text: bodyText,
            messageType: msgtype,
            at: ev.origin_server_ts,
            messageId: ev.event_id,
            group: true,
          }))
        }
        const keys = [...new Set([...nextKeys, ...(prev?.success ? prev.data.keys : [])])].slice(0, 400)
        return { events: emitted, cursor: JSON.stringify({ keys }) }
      },
    },
    presentation: {
      accent,
      views: [
        { id: 'rooms', operation: 'rooms.list', input: {}, title: rooms, empty: label('No room', '暂无房间') },
        { id: 'contacts', operation: 'contacts.list', input: {}, title: label('Members', '成员'), empty: label('No members', '暂无成员') },
      ],
      results: {
        'rooms.list': { kind: 'items', title: 'address', details: ['alias', 'roomId'] },
        'contacts.list': { kind: 'items', title: 'name', details: ['id'] },
        'messages.list': { kind: 'messages', rows: 'messages', author: 'sender', text: 'body', at: 'at' },
      },
      drafts: { 'messages.send': { kind: 'message', to: ['address'], text: 'body' } },
    },
    examples: [
      label('Summarize recent ' + name + ' messages', '总结最近的 ' + name + ' 消息'),
      label('Draft an update for the connected room', '为已连接的房间起草一则更新'),
    ],
    tested: 'Matrix Client-Server v3 HTTP fixtures',
    async check(context) {
      const me = await context.http.json(z.object({ user_id: id }), { path: '_matrix/client/v3/account/whoami' })
      return { account: me.user_id + ' · ' + (await room(context)).address }
    },
  })
}

const core = 'urn:ietf:params:jmap:core'
const mail = 'urn:ietf:params:jmap:mail'
const submission = 'urn:ietf:params:jmap:submission'
const jmapServer = z.object({
  apiUrl: id, username: id, primaryAccounts: z.record(id, id),
  accounts: z.record(id, z.object({ isReadOnly: z.boolean(), accountCapabilities: z.record(id, z.unknown()) })),
})
const responses = z.object({ methodResponses: z.array(z.tuple([id, z.record(z.string(), z.unknown()), id])) })

async function session(context: AppContext, sending = false) {
  const path = context.secret('sessionPath') || '.well-known/jmap'
  if (!/^[\w.-]+(?:\/[\w.-]+)*\/?$/u.test(path) || path.split('/').some(segment => segment === '..' || segment === '.')) {
    invalid('Use a relative JMAP session path.', '请填写 JMAP 会话相对路径。')
  }
  const info = await context.http.json(jmapServer, { path })
  const accountId = info.primaryAccounts[mail]
  const account = accountId && info.accounts[accountId]
  if (!accountId || !account || !Object.hasOwn(account.accountCapabilities, mail)) badAnswer()
  if (sending && (account.isReadOnly || !Object.hasOwn(account.accountCapabilities, submission))) {
    invalid('This mail account cannot submit email.', '此邮箱没有发信权限。')
  }
  const base = new URL(context.connection.baseUrl.replace(/\/+$/u, '') + '/')
  if (!URL.canParse(info.apiUrl)) badAnswer()
  const api = new URL(info.apiUrl)
  if (api.origin !== base.origin || !api.pathname.startsWith(base.pathname) || api.search || api.hash || api.username || api.password) {
    invalid('Use a JMAP API on the configured server.', '请使用位于当前服务器内的 JMAP API。')
  }
  return { accountId, username: info.username, path: api.pathname.slice(base.pathname.length) }
}

type MailSession = Awaited<ReturnType<typeof session>>

async function call<T>(context: AppContext, target: MailSession, method: string, args: Record<string, JsonValue>, schema: z.ZodType<T>) {
  const using = method === 'Identity/get' ? [core, mail, submission] : [core, mail]
  const result = await context.http.json(responses, {
    method: 'POST', path: target.path, json: { using, methodCalls: [[method, { accountId: target.accountId, ...args }, 'read']] },
  })
  const first = result.methodResponses[0]
  if (!first || first[2] !== 'read' || first[0] !== method || first[1]['accountId'] !== target.accountId) badAnswer()
  const parsed = schema.safeParse(first[1])
  if (!parsed.success) badAnswer()
  return parsed.data
}

const boxes = z.object({ list: z.array(z.object({ id, name: id, role: id.nullable(), unreadEmails: z.number().optional() })) })
const identities = z.object({ list: z.array(z.object({ id, email: id, name: z.string() })) })
const envelope = z.object({
  id, subject: z.string().nullish(), receivedAt: id, from: z.array(z.object({ email: id })).nullish(),
})
const body = envelope.extend({
  textBody: z.array(z.object({ partId: id })), bodyValues: z.record(id, z.object({ value: z.string(), isTruncated: z.boolean() })),
})
const readBoxes = (context: AppContext, target: MailSession) =>
  call(context, target, 'Mailbox/get', { properties: ['id', 'name', 'role', 'unreadEmails'] }, boxes)
const readIdentities = (context: AppContext, target: MailSession) =>
  call(context, target, 'Identity/get', { properties: ['id', 'name', 'email'] }, identities)
const metadata = (row: z.infer<typeof envelope>) => ({
  id: row.id, from: row.from?.map(address => address.email).join(', ') ?? '', subject: row.subject ?? '', receivedAt: row.receivedAt,
})
const jmapHelp = label('Use a JMAP mail account with API access. Sending requires submission access.', '使用支持 JMAP 的邮箱，发信需要提交邮件权限。')
const mailboxes = label('Mailboxes', '邮箱文件夹')
const jmap = defineApp({
  id: 'jmap', name: 'JMAP', family: 'office', cost: 'free', mark: 'jmap',
  summary: label('Read mail and submit plain text email over JMAP', '通过 JMAP 读取邮件和发送纯文本邮件'),
  server: { kind: 'self-hosted', placeholder: 'https://mail.example.org' },
  auth: [tokenAuth({ help: jmapHelp }), basicAuth({ help: jmapHelp })].map(auth => ({
    ...auth, fields: [...auth.fields, { ...field('sessionPath', label('Session path', '会话路径'), '.well-known/jmap'), required: false }],
  })),
  operations: [
    operation({
      id: 'mailboxes.list', title: mailboxes, effect: 'read', input: z.strictObject({ offset }),
      description: 'List mailbox IDs, names, roles and unread counts. Continue at the next offset.',
      async run(context, { offset }) {
        const { list } = await readBoxes(context, await session(context))
        return {
          data: list.slice(offset, offset + context.maxItems).map(row => ({ ...row, unreadEmails: row.unreadEmails ?? null })),
          more: offset + context.maxItems < list.length,
        }
      },
    }),
    operation({
      id: 'identities.list', title: label('Sender identities', '发件身份'), effect: 'read', input: z.strictObject({ offset }),
      description: 'List sender IDs and addresses permitted by the JMAP submission account.',
      async run(context, { offset }) {
        const { list } = await readIdentities(context, await session(context, true))
        return { data: list.slice(offset, offset + context.maxItems), more: offset + context.maxItems < list.length }
      },
    }),
    operation({
      id: 'messages.list', title: label('List email', '邮件列表'), effect: 'read',
      description: 'List newest mail, optionally in a mailbox, returning a next offset for another page.',
      input: z.strictObject({ mailboxId: id.optional(), offset }),
      async run(context, input) {
        const target = await session(context)
        const page = await call(context, target, 'Email/query', {
          position: input.offset, limit: context.maxItems, calculateTotal: true, sort: [{ property: 'receivedAt', isAscending: false }],
          ...(input.mailboxId === undefined ? {} : { filter: { inMailbox: input.mailboxId } }),
        }, z.object({ ids: z.array(id).max(context.maxItems), position: z.number().int(), total: z.number().int().nonnegative() }))
        if (page.position !== input.offset || (page.ids.length === 0 && page.position < page.total)) badAnswer()
        const next = page.position + page.ids.length
        const result = page.ids.length === 0 ? { list: [] } : await call(context, target, 'Email/get', {
          ids: page.ids, properties: ['id', 'subject', 'receivedAt', 'from'],
        }, z.object({ list: z.array(envelope) }))
        const byId = new Map(result.list.map(row => [row.id, metadata(row)]))
        return {
          data: { messages: page.ids.map(key => byId.get(key) ?? badAnswer()), next: next < page.total ? next : null },
          more: next < page.total,
        }
      },
    }),
    operation({
      id: 'messages.read', title: label('Read email', '读取邮件'), effect: 'read',
      description: 'Read one email by ID, with its text body and truncation indicator.',
      input: z.strictObject({ id }),
      async run(context, input) {
        const response = await call(context, await session(context), 'Email/get', {
          ids: [input.id], properties: ['id', 'subject', 'receivedAt', 'from', 'textBody', 'bodyValues'], fetchTextBodyValues: true,
        }, z.object({ list: z.array(body) }))
        const message = response.list.find(item => item.id === input.id)
        if (!message) badAnswer()
        const parts = message.textBody.map(part => message.bodyValues[part.partId] ?? badAnswer())
        return {
          data: { ...metadata(message), body: parts.map(part => part.value).join('\n') },
          more: parts.some(part => part.isTruncated),
        }
      },
    }),
    operation({
      id: 'messages.send', title: label('Submit email', '提交邮件'), effect: 'send',
      description: 'Submit plain text email from one listed identity to one address. A failed submission may leave a draft.',
      input: z.strictObject({ identityId: id, from: z.email(), to: z.email(), subject: text.regex(/^[^\r\n]+$/u), body: text }),
      preview: input => input.from + ' → ' + input.to + '\n' + input.subject + '\n\n' + input.body,
      async run(context, input) {
        const target = await session(context, true)
        const { accountId, path } = target
        const sender = (await readIdentities(context, target)).list.find(row => row.id === input.identityId && row.email === input.from)
        if (!sender) invalid('Choose a listed sender and its matching email.', '请使用列表中的发件身份及对应邮箱。')
        const folders = (await readBoxes(context, target)).list
        const drafts = folders.find(row => row.role === 'drafts')
        const sent = folders.find(row => row.role === 'sent')
        if (!drafts || !sent) invalid('Configure Drafts and Sent mailboxes first.', '请先配置草稿箱和已发送文件夹。')
        const draft = {
          mailboxIds: { [drafts.id]: true }, keywords: { $draft: true, $seen: true },
          from: [{ email: sender.email }], to: [{ email: input.to }], subject: input.subject,
          textBody: [{ partId: 'plain', type: 'text/plain' }], bodyValues: { plain: { value: input.body } },
        }
        const answer = await delivery(context.http.json(responses, {
          method: 'POST', path,
          json: {
            using: [core, mail, submission],
            methodCalls: [
              ['Email/set', { accountId, create: { draft } }, 'create'],
              ['EmailSubmission/set', {
                accountId, create: { outgoing: { identityId: sender.id, emailId: '#draft' } },
                onSuccessUpdateEmail: { '#outgoing': { mailboxIds: { [sent.id]: true }, 'keywords/$draft': null } },
              }, 'submit'],
            ],
          },
        }))
        const [created, submitted] = answer.methodResponses
        const receipt = z.object({ accountId: z.literal(accountId), created: z.record(id, z.object({ id })) })
        const creation = receipt.safeParse(created?.[1])
        const result = receipt.safeParse(submitted?.[1])
        const emailId = creation.data?.created['draft']?.id
        const submissionId = result.data?.created['outgoing']?.id
        if (created?.[0] !== 'Email/set' || created[2] !== 'create' || !emailId
          || submitted?.[0] !== 'EmailSubmission/set' || submitted[2] !== 'submit' || !submissionId) badAnswer(true)
        const filed = answer.methodResponses.slice(2).some(([method, data]) =>
          method === 'Email/set' && data['accountId'] === accountId && typeof data['updated'] === 'object'
          && data['updated'] !== null && Object.hasOwn(data['updated'], emailId))
        return { data: { emailId, submissionId, submitted: true, filed } }
      },
    }),
  ],
  presentation: {
    accent: '#337cb3', views: [{ id: 'folders', title: mailboxes, operation: 'mailboxes.list', input: {}, empty: label('No folders', '暂无文件夹') }],
    results: {
      'mailboxes.list': { kind: 'items', title: 'name', details: ['role', 'unreadEmails'] },
      'identities.list': { kind: 'items', title: 'email', details: ['name', 'id'] },
      'messages.list': { kind: 'items', rows: 'messages', title: 'subject', person: 'from', at: 'receivedAt' },
      'messages.read': { kind: 'document', title: 'subject', text: 'body', format: 'plain' },
    },
    drafts: { 'messages.send': { kind: 'mail', to: 'to', subject: 'subject', text: 'body' } },
  },
  examples: [
    label('Summarize my latest mail', '总结最近收到的邮件'),
    label('Draft an email from my work address', '用工作邮箱起草一封邮件'),
  ],
  tested: 'RFC 8620 and RFC 8621 HTTP fixtures',
  async check(context) {
    const target = await session(context)
    await readBoxes(context, target)
    return { account: target.username }
  },
})

const access = basicAuth({ help: label(
  'Enter your Apprise API credentials and a saved configuration ID. Set up tags for the intended recipients on the server.',
  '填写 Apprise API 账号、密码和已保存的配置 ID。在服务端为接收人设置标签。',
) })
const health = label('Server status', '服务器状态')
async function status(context: AppContext) {
  const state = await context.http.json(z.object({ stateful_enabled: z.boolean(), degraded: z.boolean() }), {
    path: 'status', headers: { accept: 'application/json' },
  })
  if (!state.stateful_enabled) invalid('Enable saved configurations on the server.', '请在服务器启用保存配置功能。')
  return { name: 'Apprise', degraded: state.degraded }
}

const apprise = defineApp({
  id: 'apprise', name: 'Apprise', family: 'messages', cost: 'free', mark: 'apprise',
  summary: label('Check Apprise and notify one configured tag', '查看 Apprise 状态并向指定标签发送通知'),
  server: { kind: 'self-hosted', placeholder: 'https://notify.example.org' },
  auth: [{
    ...access, fields: [...access.fields, { key: 'config', label: label('Configuration ID', '配置 ID'), kind: 'secret' }],
    async authorize(request, values) {
      const config = values['config']
      if (!config || !/^[A-Za-z0-9_-]+$/u.test(config)) invalid('Check the configuration ID.', '请检查配置 ID。')
      const signed = await access.authorize(request, values)
      return { ...signed, headers: { ...signed.headers, 'x-apprise-config-id': config } }
    },
  }],
  operations: [
    operation({
      id: 'server.status', title: health, effect: 'read', input: empty,
      description: 'Check the stateful notification service without retrieving private destinations.',
      async run(context) { return { data: [await status(context)] } },
    }),
    operation({
      id: 'notifications.send', title: label('Send notification', '发送通知'), effect: 'send',
      description: 'Notify all destinations under one named tag in the saved Apprise configuration.',
      input: z.strictObject({ tag: z.string().regex(/^[a-z\d_-]+$/iu).refine(value => value.toLowerCase() !== 'all'), body: text }),
      preview: input => 'Apprise · ' + input.tag + '\n\n' + input.body,
      async run({ http }, input) {
        const response = await delivery(http.send({
          method: 'POST', path: 'notify', json: { tag: input.tag, body: input.body, format: 'text' },
        }))
        if (response.status !== 200 || response.headers['content-type']?.includes('text/html')) badAnswer(true)
        return { data: { tag: input.tag, accepted: true } }
      },
    }),
  ],
  presentation: {
    accent: '#459164', views: [{ id: 'status', title: health, operation: 'server.status', input: {}, empty: label('No status', '暂无状态') }],
    results: { 'server.status': { kind: 'items', title: 'name', details: ['degraded'] } },
    drafts: { 'notifications.send': { kind: 'message', to: ['tag'], text: 'body' } },
  },
  examples: [
    label('Check Apprise server health', '检查 Apprise 服务器状态'),
    label('Prepare a notification for the operations tag', '为运维标签起草一条通知'),
  ],
  tested: 'Apprise API stateful HTTP fixtures',
  async check(context) { return { account: (await status(context)).name } },
})

/** Matrix rooms for open messaging networks, JMAP mail and tagged Apprise notifications. */
export const openMessagingApps: readonly AppDefinition[] = [gateway('xmpp'), gateway('irc'), gateway('gitter'), jmap, apprise]
