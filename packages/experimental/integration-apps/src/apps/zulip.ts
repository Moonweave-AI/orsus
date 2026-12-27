/**
 * Zulip: channels, topics, messages, and reactions through REST API v1.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, operation, secretMatches } from '@moonweaveai/orsus-experimental-integrations/define'
import type {
  AppContext, AppEvent, EventSource, LocalText, OperationDefinition, PageStyle, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { parseWebhookJson } from './shared.ts'

const Subscription = z.object({
  stream_id: z.number(),
  name: z.string(),
  description: z.string().nullish(),
  invite_only: z.boolean().default(false),
})
const Topic = z.object({
  name: z.string(),
  max_id: z.number(),
})
const Message = z.object({
  id: z.number(),
  sender_full_name: z.string(),
  sender_email: z.string(),
  type: z.string(),
  display_recipient: z.union([z.string(), z.array(z.object({ email: z.string(), full_name: z.string().nullish() }))]),
  subject: z.string().nullish(),
  content: z.string(),
  timestamp: z.number(),
})
const MessagesResponse = z.object({
  messages: z.array(Message),
  found_newest: z.boolean().default(true),
  found_oldest: z.boolean().default(true),
})

const BACKWARD_PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'anchor',
  read(body) {
    const parsed = MessagesResponse.parse(body)
    if (parsed.found_oldest || parsed.messages.length === 0) return undefined
    const oldest = parsed.messages[0]
    return oldest === undefined ? undefined : String(oldest.id)
  },
}

const FORWARD_PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'anchor',
  read(body) {
    const parsed = MessagesResponse.parse(body)
    if (parsed.found_newest || parsed.messages.length === 0) return undefined
    const newest = parsed.messages.at(-1)
    return newest === undefined ? undefined : String(newest.id)
  },
}

function channelNameOf(message: z.infer<typeof Message>): string {
  return typeof message.display_recipient === 'string' ? message.display_recipient : ''
}

const messageRow = (message: z.infer<typeof Message>) => {
  const channel = channelNameOf(message)
  const topic = message.subject ?? ''
  const place = channel === '' ? 'Direct' : topic === '' ? `#${channel}` : `#${channel} › ${topic}`
  return {
    id: message.id,
    type: message.type,
    channel,
    topic,
    place,
    sender: message.sender_full_name,
    senderEmail: message.sender_email,
    content: clip(message.content),
    at: new Date(message.timestamp * 1_000).toISOString(),
  }
}

function messageEvent(message: z.infer<typeof Message>): AppEvent {
  const channel = channelNameOf(message)
  const topic = message.subject ?? ''
  const subject = channel === '' ? `DM from ${message.sender_email}` : `#${channel} › ${topic}`
  return {
    id: `message.received/${message.id}`,
    trigger: 'message.received',
    title: clip(message.content, 120),
    subject,
    at: message.timestamp * 1_000,
    actor: message.sender_email,
    data: {
      id: message.id,
      chat: channel === '' ? message.sender_email : `${channel}#${topic}`,
      channel,
      topic,
      sender: message.sender_full_name,
      senderEmail: message.sender_email,
      text: clip(message.content),
    },
  }
}

const messageId = z.number().int().positive().describe('Zulip message id')

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'channels.list',
    title: { en: 'List channels', zh: '列出频道' },
    description: 'List Zulip channels the account is subscribed to. Returns channel id, name, description, and privacy flag.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const { subscriptions } = await http.json(z.object({ subscriptions: z.array(Subscription) }), { path: 'api/v1/users/me/subscriptions' })
      return {
        more: subscriptions.length > maxItems,
        data: subscriptions.slice(0, maxItems).map(item => ({
          id: item.stream_id,
          name: item.name,
          description: clip(item.description, 200),
          private: item.invite_only,
        })),
      }
    },
  }),
  operation({
    id: 'topics.list',
    title: { en: 'List topics', zh: '列出主题' },
    description: 'List topics in one Zulip channel with the latest message id in each topic.',
    effect: 'read',
    input: z.strictObject({
      channel: z.string().min(1).describe('Channel name'),
    }),
    async run({ http, maxItems }, input) {
      const { stream_id } = await http.json(z.object({ stream_id: z.number() }), {
        path: 'api/v1/get_stream_id',
        query: { stream: input.channel },
      })
      const { topics } = await http.json(z.object({ topics: z.array(Topic) }), {
        path: 'api/v1/users/me/{channelId}/topics',
        params: { channelId: stream_id },
      })
      return {
        more: topics.length > maxItems,
        data: topics.slice(0, maxItems).map(topic => ({ channel: input.channel, topic: topic.name, latestMessageId: topic.max_id })),
      }
    },
  }),
  operation({
    id: 'messages.list',
    title: { en: 'List or search messages', zh: '列出或搜索消息' },
    description: 'Read recent Zulip messages across pages, optionally narrowed by unread or mention state, channel, topic, or search words.',
    effect: 'read',
    input: z.strictObject({
      filter: z.enum(['unread', 'mentioned']).optional().describe('Limit to unread messages or personal mentions'),
      channel: z.string().min(1).optional().describe('Channel name to narrow by'),
      topic: z.string().min(1).optional().describe('Topic name to narrow by'),
      query: z.string().min(1).optional().describe('Search words to narrow by'),
    }),
    async run({ http, maxItems }, input) {
      const narrow: Array<{ readonly operator: string; readonly operand: string }> = []
      if (input.filter !== undefined) narrow.push({ operator: 'is', operand: input.filter })
      if (input.channel !== undefined) narrow.push({ operator: 'stream', operand: input.channel })
      if (input.topic !== undefined) narrow.push({ operator: 'topic', operand: input.topic })
      if (input.query !== undefined) narrow.push({ operator: 'search', operand: input.query })
      const { items, more } = await http.list(
        body => [...MessagesResponse.parse(body).messages].reverse(),
        {
          path: 'api/v1/messages',
          query: {
            anchor: 'newest',
            num_before: 50,
            num_after: 0,
            include_anchor: false,
            apply_markdown: false,
            ...narrow.length === 0 ? {} : { narrow: JSON.stringify(narrow) },
          },
        },
        BACKWARD_PAGES,
        maxItems,
      )
      return { more, data: items.map(messageRow) }
    },
  }),
  operation({
    id: 'messages.send-channel',
    title: { en: 'Send a channel message', zh: '发送频道消息' },
    description: 'Send a Markdown message to a Zulip channel and topic.',
    effect: 'send',
    input: z.strictObject({
      channel: z.string().min(1).describe('Channel name'),
      topic: z.string().min(1).max(60).describe('Topic name inside the channel'),
      content: z.string().min(1).describe('Message text in Markdown'),
    }),
    preview: input => `Send a Zulip message to #${input.channel} › ${input.topic}\n\n${input.content}`,
    async run({ http }, input) {
      const result = await http.json(z.object({ id: z.number() }), {
        method: 'POST',
        path: 'api/v1/messages',
        form: { type: 'stream', to: input.channel, topic: input.topic, content: input.content },
      })
      return { data: { id: result.id } }
    },
  }),
  operation({
    id: 'messages.send-direct',
    title: { en: 'Send a direct message', zh: '发送私信' },
    description: 'Send a direct message to one or more Zulip users by email address.',
    effect: 'send',
    input: z.strictObject({
      to: z.array(z.email()).min(1).describe('Recipient email addresses'),
      content: z.string().min(1).describe('Message text in Markdown'),
    }),
    preview: input => `Send a Zulip direct message to ${input.to.join(', ')}\n\n${input.content}`,
    async run({ http }, input) {
      const result = await http.json(z.object({ id: z.number() }), {
        method: 'POST',
        path: 'api/v1/messages',
        form: { type: 'direct', to: JSON.stringify(input.to), content: input.content },
      })
      return { data: { id: result.id } }
    },
  }),
  operation({
    id: 'messages.edit',
    title: { en: 'Edit a message', zh: '编辑消息' },
    description: 'Update the content or topic of an existing Zulip message.',
    effect: 'send',
    input: z.strictObject({
      messageId,
      content: z.string().min(1).optional().describe('Updated Markdown text'),
      topic: z.string().min(1).max(60).optional().describe('New topic name'),
    }).refine(value => value.content !== undefined || value.topic !== undefined, 'Provide content or topic'),
    preview(input) {
      const lines = [`Edit Zulip message ${input.messageId}`]
      if (input.topic !== undefined) lines.push(`Topic: ${input.topic}`)
      if (input.content !== undefined) lines.push('', input.content)
      return lines.join('\n')
    },
    async run({ http }, input) {
      const form: Record<string, string> = {}
      if (input.content !== undefined) form['content'] = input.content
      if (input.topic !== undefined) form['topic'] = input.topic
      await http.json(z.object({ result: z.string() }), {
        method: 'PATCH',
        path: 'api/v1/messages/{messageId}',
        params: { messageId: input.messageId },
        form,
      })
      return { data: { id: input.messageId } }
    },
  }),
  operation({
    id: 'messages.delete',
    title: { en: 'Delete a message', zh: '删除消息' },
    description: 'Permanently delete a Zulip message.',
    effect: 'delete',
    input: z.strictObject({ messageId }),
    preview: input => `Delete Zulip message ${input.messageId}`,
    async run({ http }, input) {
      await http.json(z.object({ result: z.string() }), {
        method: 'DELETE',
        path: 'api/v1/messages/{messageId}',
        params: { messageId: input.messageId },
      })
      return { data: { deleted: input.messageId } }
    },
  }),
  operation({
    id: 'reactions.add',
    title: { en: 'Add a reaction', zh: '添加表情回应' },
    description: 'Add an emoji reaction to a Zulip message.',
    effect: 'send',
    input: z.strictObject({
      messageId,
      emojiName: z.string().regex(/^[\w+-]+$/u).describe('Emoji name without colons, such as thumbs_up'),
    }),
    preview: input => `React with :${input.emojiName}: on Zulip message ${input.messageId}`,
    async run({ http }, input) {
      await http.json(z.object({ result: z.string() }), {
        method: 'POST',
        path: 'api/v1/messages/{messageId}/reactions',
        params: { messageId: input.messageId },
        form: { emoji_name: input.emojiName },
      })
      return { data: { messageId: input.messageId, emojiName: input.emojiName } }
    },
  }),
]

const FIELDS = {
  id: { en: 'Message ID', zh: '消息 ID' },
  channel: { en: 'Channel', zh: '频道' },
  topic: { en: 'Topic', zh: '主题' },
  sender: { en: 'Sender', zh: '发送者' },
  senderEmail: { en: 'Sender email', zh: '发送者邮箱' },
  text: { en: 'Message', zh: '消息内容' },
} as const satisfies Record<string, LocalText>

const WebhookPayload = z.object({
  token: z.string().optional(),
  message: Message,
})

const events: EventSource = {
  triggers: [
    { id: 'message.received', title: { en: 'A message is received', zh: '收到新消息' }, fields: FIELDS },
  ],
  async poll(context: AppContext, cursor) {
    if (cursor === undefined) {
      const latest = await context.http.json(MessagesResponse, {
        path: 'api/v1/messages',
        query: { anchor: 'newest', num_before: 1, num_after: 0, apply_markdown: false },
      })
      const newest = latest.messages.at(-1)?.id ?? 0
      return { events: [], cursor: String(newest) }
    }
    const lastId = Number(cursor)
    const { items } = await context.http.list(
      body => MessagesResponse.parse(body).messages,
      {
        path: 'api/v1/messages',
        query: {
          anchor: lastId === 0 ? 'oldest' : String(lastId),
          num_before: 0,
          num_after: 100,
          include_anchor: lastId === 0,
          apply_markdown: false,
        },
      },
      FORWARD_PAGES,
      500,
    )
    const newer = items.filter(message => message.id > lastId).sort((left, right) => left.id - right.id)
    const latest = newer.at(-1)?.id
    return { events: newer.map(messageEvent), cursor: latest === undefined ? cursor : String(latest) }
  },
  webhook: {
    setup: {
      en: 'In Zulip create an Outgoing webhook bot under Personal settings › Bots, set its endpoint URL to this address, and copy the bot token as the secret.',
      zh: '在 Zulip 中打开「个人设置 › 机器人」创建传出 Webhook 机器人，将回调地址设为此处地址，并将机器人令牌填作密钥。',
    },
    verify(delivery, secret) {
      try {
        const parsed = z.object({ token: z.string() }).safeParse(JSON.parse(new TextDecoder().decode(delivery.body)))
        return parsed.success && secretMatches(secret, parsed.data.token)
      } catch (_error: unknown) {
        // Malformed delivery bodies cannot carry a valid token.
        return false
      }
    },
    read(delivery: WebhookDelivery) {
      const payload = parseWebhookJson(WebhookPayload, delivery)
      return [messageEvent(payload.message)]
    },
  },
}

const presentation: AppPresentation = {
  accent: '#6492fe',
  views: [
    {
      id: 'unread',
      title: { en: 'Unread', zh: '未读' },
      operation: 'messages.list',
      input: { filter: 'unread' },
      empty: { en: 'No unread messages', zh: '没有未读消息' },
    },
    {
      id: 'mentions',
      title: { en: 'Mentions', zh: '提及我' },
      operation: 'messages.list',
      input: { filter: 'mentioned' },
      empty: { en: 'No mentions', zh: '没有提及你的消息' },
    },
    {
      id: 'channels',
      title: { en: 'Channels', zh: '频道' },
      operation: 'channels.list',
      input: {},
      empty: { en: 'No subscribed channels', zh: '没有已订阅的频道' },
    },
  ],
  results: {
    'channels.list': { kind: 'items', title: 'name', details: ['description'] },
    'topics.list': { kind: 'items', title: 'topic', details: ['channel'] },
    'messages.list': { kind: 'messages', author: 'sender', text: 'content', at: 'at', place: 'place' },
  },
  drafts: {
    'messages.send-channel': { kind: 'message', to: ['channel', 'topic'], text: 'content' },
    'messages.send-direct': { kind: 'message', to: ['to'], text: 'content' },
    'messages.edit': { kind: 'message', to: ['messageId'], text: 'content' },
    'reactions.add': { kind: 'message', to: ['messageId'], text: 'emojiName' },
  },
  scope: {
    title: { en: 'Channels', zh: '频道' },
    operation: 'channels.list',
    input: {},
    value: 'name',
    parameter: 'channel',
  },
}

/** The Zulip app. */
export const zulip = defineApp({
  id: 'zulip',
  name: 'Zulip',
  summary: { en: 'Channels, topics, and messages on your Zulip server', zh: 'Zulip 服务器上的频道、主题与消息' },
  family: 'messages',
  cost: 'free',
  mark: 'zulip',
  server: { kind: 'self-hosted', placeholder: 'https://chat.example.com' },
  auth: [basicAuth({
    user: { key: 'email', label: { en: 'Email address', zh: '邮箱地址' }, kind: 'text', placeholder: 'bot@example.com' },
    password: { key: 'apiKey', label: { en: 'API key', zh: 'API 密钥' }, kind: 'secret' },
    helpPath: '#settings/account-and-privacy',
    help: {
      en: '1. Open Zulip -> Personal settings -> Account and privacy -> API key (or Bots -> Add a new bot).\n2. Paste the email address and API key below.\n3. Orsus polls all streams & DMs in real time and supports Zulip outgoing webhooks.',
      zh: '1. 打开 Zulip「个人设置 -> 账户与隐私 -> API 密钥」（或在「机器人」中新建机器人）。\n2. 粘贴邮箱地址与 API 密钥。\n3. Orsus 将实时轮询全部频道话题与私信，同时支持传出 Webhook。',
    },
  })],
  operations,
  events,
  presentation,
  examples: [
    { en: 'What did I miss across topics in #engineering since yesterday?', zh: '昨天以来我在 #engineering 频道错过了哪些主题讨论？' },
    { en: 'Draft a kind answer to the last question in #general', zh: '为 #general 频道里的最后一个问题起草友善回复' },
    { en: 'Summarize unread mentions and group them by topic', zh: '按主题整理并总结未读的提及消息' },
  ],
  tested: 'API v1 (documentation of December 2026)',
  async check({ http }) {
    const me = await http.json(z.object({ email: z.string() }), { path: 'api/v1/users/me' })
    const settings = await http.json(z.object({ zulip_version: z.string() }), { path: 'api/v1/server_settings' })
    return { account: me.email, version: settings.zulip_version }
  },
})
