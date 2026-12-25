/** ntfy: HTTP pub-sub push notifications and cached topic messages. */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const Health = z.object({ healthy: z.boolean(), role: z.string().nullish() })

const Account = z.object({
  username: z.string().nullish(),
  role: z.string().nullish(),
  sync_topic: z.string().nullish(),
  limits: z.object({
    basis: z.string().nullish(),
    messages: z.number().nullish(),
    messages_expiry_duration: z.number().nullish(),
    emails: z.number().nullish(),
  }).nullish(),
  stats: z.object({
    messages: z.number().nullish(),
    messages_remaining: z.number().nullish(),
    emails: z.number().nullish(),
    emails_remaining: z.number().nullish(),
  }).nullish(),
})

const NtfyMessage = z.object({
  id: z.string(),
  time: z.number(),
  expires: z.number().nullish(),
  event: z.string(),
  topic: z.string(),
  sequence_id: z.string().nullish(),
  title: z.string().nullish(),
  message: z.string().nullish(),
  priority: z.number().nullish(),
  tags: z.array(z.string()).nullish(),
  click: z.string().nullish(),
})

const topic = z.string().regex(/^[\w-]+$/u).max(64).describe('Single ntfy topic name')
const topics = z.string().regex(/^[\w-]+(?:,[\w-]+)*$/u).describe('One topic name or a comma-separated list of topic names')
const sequenceId = z.string().regex(/^[\w-]+$/u).max(64).describe('Notification message id or sequence id')

function formatMessage(item: z.infer<typeof NtfyMessage>) {
  return {
    id: item.id,
    topic: item.topic,
    at: new Date(item.time * 1000).toISOString(),
    title: item.title ?? '',
    message: clip(item.message),
    priority: item.priority ?? 3,
    tags: item.tags ?? [],
    ...item.sequence_id == null ? {} : { sequenceId: item.sequence_id },
    ...item.click == null ? {} : { click: item.click },
  }
}

function parseNdjson(raw: string): readonly z.infer<typeof NtfyMessage>[] {
  const results: z.infer<typeof NtfyMessage>[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      results.push(NtfyMessage.parse(JSON.parse(trimmed)))
    } catch (error: unknown) {
      throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { cause: error, problem: 'bad-answer' })
    }
  }
  return results
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'messages.poll',
    title: { en: 'Read topic messages', zh: '读取主题消息' },
    description: 'Read cached notifications from one or more ntfy topics without streaming. Returns message ids, titles, text, priorities, tags, and times, oldest first; '
      + 'when there are too many, the newest are kept.',
    effect: 'read',
    input: z.strictObject({
      topic: topics,
      since: z.string().min(1).default('all').describe('How far back to read: all, latest, a duration like 30m, a Unix timestamp, or a message id'),
      scheduled: z.boolean().default(false).describe('Include scheduled messages waiting to be delivered'),
    }),
    async run({ http, maxItems }, input) {
      const response = await http.send({
        path: '{topic}/json',
        params: { topic: input.topic },
        query: { poll: 1, since: input.since, ...input.scheduled ? { sched: 1 } : {} },
        headers: { accept: 'application/x-ndjson' },
      })
      const messages = parseNdjson(response.text()).filter(item => item.event === 'message')
      return {
        more: messages.length > maxItems || response.headers['x-messages-truncated'] === '1',
        // The server lists the oldest first, so the newest are at the end.
        data: messages.slice(-maxItems).map(formatMessage),
      }
    },
  }),
  operation({
    id: 'server.health',
    title: { en: 'Check server health', zh: '检查服务健康状态' },
    description: 'Read the ntfy server health status. Returns whether the server reports healthy.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http }) {
      const health = await http.json(Health, { path: 'v1/health' })
      return { data: { healthy: health.healthy, ...health.role == null ? {} : { role: health.role } } }
    },
  }),
  operation({
    id: 'account.read',
    title: { en: 'Read account limits', zh: '读取账户限额' },
    description: 'Read the signed-in ntfy account name, role, message limits, and remaining quota.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http }) {
      const account = await http.json(Account, { path: 'v1/account' })
      const rawUsername = account.username?.trim() ?? ''
      return {
        data: {
          username: rawUsername === '' || rawUsername === '*' ? 'anonymous' : rawUsername,
          role: account.role ?? '',
          messagesLimit: account.limits?.messages ?? null,
          messagesUsed: account.stats?.messages ?? null,
          messagesRemaining: account.stats?.messages_remaining ?? null,
        },
      }
    },
  }),
  operation({
    id: 'messages.publish',
    title: { en: 'Send a notification', zh: '发送通知' },
    description: 'Publish a push notification to an ntfy topic with optional title, priority, tags, click address, delay, and sequence id.',
    effect: 'send',
    input: z.strictObject({
      topic,
      message: z.string().min(1).describe('Notification body text'),
      title: z.string().max(255).optional().describe('Notification title'),
      priority: z.number().int().min(1).max(5).optional().describe('Priority from 1 (min) to 5 (urgent); defaults to 3'),
      tags: z.array(z.string().min(1)).max(20).optional().describe('Tags or emoji shortcodes, such as warning or white_check_mark'),
      click: z.url().optional().describe('Address opened when the notification is clicked'),
      delay: z.string().min(1).optional().describe('Delay duration or timestamp for scheduled delivery, such as 30m'),
      sequenceId: sequenceId.optional().describe('Stable id to later update, clear, or delete this notification'),
    }),
    preview: input => [
      `Send notification to topic "${input.topic}"`,
      ...input.title === undefined ? [] : [`Title: ${input.title}`],
      ...input.priority === undefined ? [] : [`Priority: ${input.priority}`],
      ...input.tags === undefined || input.tags.length === 0 ? [] : [`Tags: ${input.tags.join(', ')}`],
      ...input.click === undefined ? [] : [`Click: ${input.click}`],
      ...input.delay === undefined ? [] : [`Delay: ${input.delay}`],
      ...input.sequenceId === undefined ? [] : [`Sequence: ${input.sequenceId}`],
      '',
      input.message,
    ].join('\n'),
    async run({ http }, input) {
      const sent = await http.json(NtfyMessage, {
        method: 'POST',
        path: '',
        json: {
          topic: input.topic,
          message: input.message,
          ...input.title === undefined ? {} : { title: input.title },
          ...input.priority === undefined ? {} : { priority: input.priority },
          ...input.tags === undefined ? {} : { tags: input.tags },
          ...input.click === undefined ? {} : { click: input.click },
          ...input.delay === undefined ? {} : { delay: input.delay },
          ...input.sequenceId === undefined ? {} : { sequence_id: input.sequenceId },
        },
      })
      return { data: formatMessage(sent) }
    },
  }),
  operation({
    id: 'messages.clear',
    title: { en: 'Clear a notification', zh: '清除通知' },
    description: 'Mark a notification as read and dismiss it on subscribed devices using its topic and sequence id.',
    effect: 'write',
    input: z.strictObject({ topic, sequenceId }),
    preview: input => `Clear notification ${input.sequenceId} on topic "${input.topic}"`,
    async run({ http }, input) {
      const cleared = await http.json(NtfyMessage, {
        method: 'PUT',
        path: '{topic}/{sequenceId}/clear',
        params: { topic: input.topic, sequenceId: input.sequenceId },
      })
      return { data: { id: cleared.id, topic: cleared.topic, event: cleared.event, sequenceId: cleared.sequence_id ?? input.sequenceId } }
    },
  }),
  operation({
    id: 'messages.delete',
    title: { en: 'Delete a notification', zh: '删除通知' },
    description: 'Delete a notification or cancel a scheduled notification using its topic and sequence id.',
    effect: 'delete',
    input: z.strictObject({ topic, sequenceId }),
    preview: input => `Delete notification ${input.sequenceId} on topic "${input.topic}"`,
    async run({ http }, input) {
      const deleted = await http.json(NtfyMessage, {
        method: 'DELETE',
        path: '{topic}/{sequenceId}',
        params: { topic: input.topic, sequenceId: input.sequenceId },
      })
      return { data: { id: deleted.id, topic: deleted.topic, event: deleted.event, sequenceId: deleted.sequence_id ?? input.sequenceId } }
    },
  }),
]

const PRIORITY_STATE: StateField = {
  field: 'priority',
  values: {
    '5': { label: { en: 'Urgent', zh: '紧急' }, tone: 'bad' },
    '4': { label: { en: 'High', zh: '高' }, tone: 'warning' },
    '3': { label: { en: 'Default', zh: '普通' }, tone: 'neutral' },
    '2': { label: { en: 'Low', zh: '低' }, tone: 'neutral' },
    '1': { label: { en: 'Min', zh: '最低' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#317f6f',
  views: [
    {
      id: 'account',
      title: { en: 'Account', zh: '账户配额' },
      operation: 'account.read',
      input: {},
      empty: { en: 'No account details available', zh: '暂无账户配额信息' },
    },
    {
      id: 'health',
      title: { en: 'Server health', zh: '服务状态' },
      operation: 'server.health',
      input: {},
      empty: { en: 'No health status reported', zh: '未报告服务状态' },
    },
  ],
  results: {
    'messages.poll': { kind: 'items', title: 'message', details: ['topic', 'title'], state: PRIORITY_STATE, at: 'at', tags: 'tags' },
    'server.health': {
      kind: 'table',
      columns: [
        { field: 'healthy', label: { en: 'Healthy', zh: '健康' } },
        { field: 'role', label: { en: 'Role', zh: '角色' } },
      ],
    },
    'account.read': {
      kind: 'table',
      columns: [
        { field: 'username', label: { en: 'Account', zh: '账户' } },
        { field: 'role', label: { en: 'Role', zh: '角色' } },
        { field: 'messagesUsed', label: { en: 'Sent', zh: '已发送' } },
        { field: 'messagesRemaining', label: { en: 'Remaining', zh: '剩余' } },
        { field: 'messagesLimit', label: { en: 'Limit', zh: '上限' } },
      ],
    },
  },
  drafts: {
    'messages.publish': { kind: 'message', to: ['topic'], text: 'message' },
  },
}

/** The ntfy app. */
export const ntfy = defineApp({
  id: 'ntfy',
  name: 'ntfy',
  summary: { en: 'Simple HTTP push notifications and topic alerts on your own server', zh: '自有服务器上的轻量 HTTP 推送通知与主题告警' },
  family: 'messages',
  cost: 'free',
  mark: 'ntfy',
  server: { kind: 'self-hosted', placeholder: 'https://ntfy.example.com', defaultUrl: 'https://ntfy.sh' },
  auth: [
    tokenAuth({
      help: {
        en: 'Create an access token (starting with tk_) on your ntfy server or via the ntfy CLI and paste it here.',
        zh: '在 ntfy 服务器或通过 ntfy 命令行创建以 tk_ 开头的访问令牌并粘贴到这里。',
      },
    }),
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter your ntfy user name and password.',
        zh: '输入你的 ntfy 用户名和密码。',
      },
    }),
    noAuth(),
  ],
  operations,
  presentation,
  examples: [
    { en: 'Send an urgent alert to the ops topic when a deploy fails', zh: '部署失败时向 ops 主题发送紧急告警' },
    { en: 'Read notifications from the deploys topic in the last hour', zh: '读取 deploys 主题最近一小时的通知' },
    { en: 'Schedule a reminder on the backups topic in 30 minutes', zh: '在 backups 主题预约 30 分钟后的提醒通知' },
  ],
  tested: 'ntfy 2.39.0',
  async check({ connection, http }) {
    const health = await http.json(Health, { path: 'v1/health' })
    if (!health.healthy) {
      throw new IntegrationError('The ntfy server reported itself unhealthy', 'INTEGRATION_FAILED', { problem: 'server-error' })
    }
    const response = await http.send({ path: 'v1/account', accept: [404] })
    const host = new URL(connection.baseUrl).host
    if (response.status === 404) return { account: host }
    let parsed: z.infer<typeof Account>
    try {
      parsed = Account.parse(JSON.parse(response.text()))
    } catch (error: unknown) {
      throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
        cause: error, problem: 'bad-answer', status: response.status,
      })
    }
    const username = parsed.username?.trim() ?? ''
    return { account: username === '' || username === '*' ? host : username }
  },
})
