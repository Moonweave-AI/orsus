/**
 * FreshRSS Google Reader API app definition: subscriptions, unread counts, reading streams, item tags, and polling.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppEvent, AuthMethod, EventSource, LocalText, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

const READING_LIST = 'user/-/state/com.google/reading-list'
const STATE_READ = 'user/-/state/com.google/read'
const STATE_STARRED = 'user/-/state/com.google/starred'

const UserInfo = z.object({
  userName: z.string().min(1),
  userId: z.string().nullish(),
})

const Category = z.object({
  id: z.string(),
  label: z.string().nullish(),
})

const Subscription = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().nullish(),
  htmlUrl: z.string().nullish(),
  categories: z.array(Category).nullish(),
})

const SubscriptionList = z.object({
  subscriptions: z.array(Subscription),
})

const UnreadCount = z.object({
  id: z.string(),
  count: z.number(),
  newestItemTimestampUsec: z.string().nullish(),
})

const UnreadCounts = z.object({
  max: z.number().nullish(),
  unreadcounts: z.array(UnreadCount),
})

const Link = z.object({
  href: z.string(),
})

const StreamItem = z.object({
  id: z.string(),
  title: z.string().nullish(),
  published: z.number(),
  updated: z.number().nullish(),
  crawlTimeMsec: z.string().nullish(),
  timestampUsec: z.string().nullish(),
  author: z.string().nullish(),
  categories: z.array(z.string()).nullish(),
  canonical: z.array(Link).nullish(),
  alternate: z.array(Link).nullish(),
  summary: z.object({ content: z.string().nullish() }).nullish(),
  origin: z.object({
    streamId: z.string().nullish(),
    title: z.string().nullish(),
    htmlUrl: z.string().nullish(),
  }).nullish(),
})

const StreamContents = z.object({
  id: z.string().nullish(),
  title: z.string().nullish(),
  updated: z.number().nullish(),
  continuation: z.union([z.string(), z.number()]).nullish(),
  items: z.array(StreamItem),
})

const STREAM_PAGES: PageStyle = {
  kind: 'cursor',
  parameter: 'c',
  read: (body: JsonValue) => {
    const raw = StreamContents.parse(body).continuation
    const token = raw == null ? '' : String(raw).trim()
    return token === '' ? undefined : token
  },
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u)
const streamPath = z.string().min(1).refine(
  value => !value.split('/').some(part => part === '.' || part === '..'),
  { message: 'Stream id must not contain relative path segments' },
)

/** Per-call ClientLogin tokens; cached only for the lifetime of a single AppContext. */
const loginTokens = new WeakMap<AppContext, Promise<string>>()

function parseAuthToken(body: string, status: number): string {
  for (const line of body.split(/\r?\n/u)) {
    if (line.startsWith('Auth=')) {
      const token = line.slice('Auth='.length).trim()
      if (token !== '') return token
    }
  }
  throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status })
}

function login(context: AppContext): Promise<string> {
  const existing = loginTokens.get(context)
  if (existing !== undefined) return existing
  const user = context.secret('user')?.trim() ?? ''
  const password = context.secret('apiPassword') ?? ''
  if (user === '' || password === '') {
    return Promise.reject(new IntegrationError('The FreshRSS user name and API password are required', 'INTEGRATION_INVALID_INPUT'))
  }
  const pending = context.http.send({
    method: 'POST',
    path: 'api/greader.php/accounts/ClientLogin',
    form: { Email: user, Passwd: password },
    headers: { accept: 'text/plain' },
  }).then(response => parseAuthToken(response.text(), response.status))
  loginTokens.set(context, pending)
  return pending
}

async function authHeaders(context: AppContext, accept = 'application/json'): Promise<Readonly<Record<string, string>>> {
  const token = await login(context)
  return { authorization: `GoogleLogin auth=${token}`, accept }
}

async function actionToken(context: AppContext): Promise<{ readonly headers: Readonly<Record<string, string>>; readonly token: string }> {
  const headers = await authHeaders(context, 'text/plain')
  const response = await context.http.send({ path: 'api/greader.php/reader/api/0/token', headers })
  const token = response.text().trim()
  if (token === '') {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
      problem: 'bad-answer', status: response.status,
    })
  }
  return { headers, token }
}

function assertOkText(body: string, status: number): void {
  if (body.trim() !== 'OK') {
    throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status })
  }
}

function itemUrl(item: z.infer<typeof StreamItem>): string {
  return item.canonical?.[0]?.href ?? item.alternate?.[0]?.href ?? ''
}

function itemArrivedMs(item: z.infer<typeof StreamItem>): number {
  const crawled = item.crawlTimeMsec == null ? Number.NaN : Number(item.crawlTimeMsec)
  return Number.isFinite(crawled) && crawled > 0 ? crawled : item.published * 1000
}

function formatItem(item: z.infer<typeof StreamItem>) {
  const categories = item.categories ?? []
  return {
    id: item.id,
    title: item.title ?? '',
    author: item.author ?? '',
    published: new Date(item.published * 1000).toISOString(),
    url: itemUrl(item),
    feedId: item.origin?.streamId ?? '',
    feedTitle: item.origin?.title ?? '',
    read: categories.includes(STATE_READ),
    starred: categories.includes(STATE_STARRED),
    summary: clip(item.summary?.content, 4_000),
  }
}

const freshrssAuth: AuthMethod = {
  id: 'api-password',
  label: { en: 'API password', zh: 'API 密码' },
  kind: 'fields',
  fields: [
    { key: 'user', label: { en: 'User name', zh: '用户名' }, kind: 'text' },
    { key: 'apiPassword', label: { en: 'API password', zh: 'API 密码' }, kind: 'secret' },
  ],
  help: {
    en: 'Enable API access in Administration › Authentication, set an API password in Profile › API Management, and enter both values here.',
    zh: '在 FreshRSS 的「管理 › 身份验证」中启用 API 访问，在「个人资料 › API 管理」中设置 API 密码，然后在此输入用户名和 API 密码。',
  },
  // Google Reader ClientLogin happens once per call context inside operations; authorize leaves requests unchanged.
  authorize: request => request,
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'subscriptions.list',
    title: { en: 'List subscriptions', zh: '列出订阅源' },
    description: 'List subscribed RSS and Atom feeds in FreshRSS with their stream ids, titles, feed URLs, site URLs, and category labels.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const headers = await authHeaders(context)
      const { subscriptions } = await context.http.json(SubscriptionList, {
        path: 'api/greader.php/reader/api/0/subscription/list',
        query: { output: 'json' },
        headers,
      })
      return {
        more: subscriptions.length > context.maxItems,
        data: subscriptions.slice(0, context.maxItems).map(sub => ({
          id: sub.id,
          title: sub.title,
          ...sub.url == null ? {} : { feedUrl: sub.url },
          ...sub.htmlUrl == null ? {} : { siteUrl: sub.htmlUrl },
          categories: (sub.categories ?? []).map(cat => cat.label ?? cat.id),
        })),
      }
    },
  }),
  operation({
    id: 'unread.counts',
    title: { en: 'Read unread counts', zh: '查看未读数量' },
    description: 'Read unread article counts across FreshRSS feeds, categories, and the reading list.',
    effect: 'read',
    input: z.strictObject({}),
    async run(context) {
      const headers = await authHeaders(context)
      const result = await context.http.json(UnreadCounts, {
        path: 'api/greader.php/reader/api/0/unread-count',
        query: { output: 'json' },
        headers,
      })
      return {
        more: result.unreadcounts.length > context.maxItems,
        data: result.unreadcounts.slice(0, context.maxItems).map(entry => ({
          id: entry.id,
          count: entry.count,
        })),
      }
    },
  }),
  operation({
    id: 'entries.list',
    title: { en: 'List articles', zh: '列出文章' },
    description: 'Read articles from a FreshRSS stream (reading list, starred, label, or feed). Returns ids, titles, dates, links, and clipped summaries.',
    effect: 'read',
    input: z.strictObject({
      stream: streamPath.default(READING_LIST).describe(
        'Stream id, e.g. user/-/state/com.google/reading-list, user/-/state/com.google/starred, user/-/label/Tech, or feed/42',
      ),
      unreadOnly: z.boolean().default(false).describe('Return only unread articles'),
      since: isoDate.optional().describe('Only articles newer than this ISO-8601 timestamp'),
    }),
    async run(context, input) {
      const headers = await authHeaders(context)
      const { items, more } = await context.http.list(
        body => StreamContents.parse(body).items,
        {
          path: 'api/greader.php/reader/api/0/stream/contents/{+stream}',
          params: { stream: input.stream },
          query: {
            output: 'json',
            n: Math.min(context.maxItems, 50),
            ...input.unreadOnly ? { xt: STATE_READ } : {},
            ...input.since === undefined ? {} : { ot: Math.floor(Date.parse(input.since) / 1000) },
          },
          headers,
        },
        STREAM_PAGES,
        context.maxItems,
      )
      return { more, data: items.map(formatItem) }
    },
  }),
  operation({
    id: 'entries.set-state',
    title: { en: 'Mark or star an article', zh: '标记或收藏文章' },
    description: 'Mark a FreshRSS article as read or unread, or add or remove its star.',
    effect: 'write',
    input: z.strictObject({
      itemId: z.string().min(1).describe('Article id from entries.list'),
      action: z.enum(['read', 'unread', 'star', 'unstar']).describe('State change to apply'),
    }),
    preview(input) {
      const labels: Readonly<Record<typeof input.action, string>> = {
        read: 'Mark article as read',
        unread: 'Mark article as unread',
        star: 'Star article',
        unstar: 'Remove star from article',
      }
      return `${labels[input.action]}: ${input.itemId}`
    },
    async run(context, input) {
      const { headers, token } = await actionToken(context)
      const tag = input.action === 'read' || input.action === 'unread' ? STATE_READ : STATE_STARRED
      const field = input.action === 'read' || input.action === 'star' ? 'a' : 'r'
      const response = await context.http.send({
        method: 'POST',
        path: 'api/greader.php/reader/api/0/edit-tag',
        headers,
        form: { T: token, i: input.itemId, [field]: tag },
      })
      assertOkText(response.text(), response.status)
      return { data: { itemId: input.itemId, action: input.action, updated: true } }
    },
  }),
  operation({
    id: 'stream.mark-read',
    title: { en: 'Mark a stream read', zh: '全部标为已读' },
    description: 'Mark all articles in a FreshRSS feed, category, or the entire reading list as read, optionally up to a given ISO-8601 timestamp.',
    effect: 'write',
    input: z.strictObject({
      stream: streamPath.default(READING_LIST).describe('Stream id to mark as read, such as feed/42 or user/-/state/com.google/reading-list'),
      before: isoDate.optional().describe('Only mark articles older than or at this ISO-8601 timestamp'),
    }),
    preview: input => input.before === undefined
      ? `Mark all articles as read in ${input.stream}`
      : `Mark articles up to ${input.before} as read in ${input.stream}`,
    async run(context, input) {
      const { headers, token } = await actionToken(context)
      const ts = input.before === undefined ? undefined : (BigInt(Date.parse(input.before)) * 1_000_000n).toString()
      const response = await context.http.send({
        method: 'POST',
        path: 'api/greader.php/reader/api/0/mark-all-as-read',
        headers,
        form: { T: token, s: input.stream, ...ts === undefined ? {} : { ts } },
      })
      assertOkText(response.text(), response.status)
      return { data: { stream: input.stream, markedRead: true } }
    },
  }),
  operation({
    id: 'subscriptions.add',
    title: { en: 'Subscribe to a feed', zh: '添加订阅源' },
    description: 'Subscribe to a new RSS or Atom feed URL in FreshRSS, optionally with a custom title and category label.',
    effect: 'write',
    input: z.strictObject({
      feedUrl: z.url().describe('RSS or Atom feed URL'),
      title: z.string().min(1).max(255).optional().describe('Custom title for the subscription'),
      category: z.string().min(1).max(120).optional().describe('Category label name to place the feed in'),
    }),
    preview: input => [
      `Subscribe to feed: ${input.feedUrl}`,
      ...input.title === undefined ? [] : [`Title: ${input.title}`],
      ...input.category === undefined ? [] : [`Category: ${input.category}`],
    ].join('\n'),
    async run(context, input) {
      const { headers, token } = await actionToken(context)
      const response = await context.http.send({
        method: 'POST',
        path: 'api/greader.php/reader/api/0/subscription/edit',
        headers,
        form: {
          T: token,
          ac: 'subscribe',
          s: `feed/${input.feedUrl}`,
          ...input.title === undefined ? {} : { t: input.title },
          ...input.category === undefined ? {} : { a: `user/-/label/${input.category}` },
        },
      })
      assertOkText(response.text(), response.status)
      return { data: { feedUrl: input.feedUrl, subscribed: true } }
    },
  }),
  operation({
    id: 'subscriptions.remove',
    title: { en: 'Unsubscribe from a feed', zh: '取消订阅' },
    description: 'Remove an existing feed subscription from FreshRSS by its stream id.',
    effect: 'delete',
    input: z.strictObject({
      streamId: z.string().min(1).describe('Subscription stream id, such as feed/42'),
    }),
    preview: input => `Unsubscribe from FreshRSS feed ${input.streamId}`,
    async run(context, input) {
      const { headers, token } = await actionToken(context)
      const response = await context.http.send({
        method: 'POST',
        path: 'api/greader.php/reader/api/0/subscription/edit',
        headers,
        form: { T: token, ac: 'unsubscribe', s: input.streamId },
      })
      assertOkText(response.text(), response.status)
      return { data: { streamId: input.streamId, unsubscribed: true } }
    },
  }),
]

const EVENT_FIELDS = {
  id: { en: 'Article id', zh: '文章编号' },
  title: { en: 'Title', zh: '标题' },
  feed: { en: 'Feed', zh: '订阅源' },
  author: { en: 'Author', zh: '作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

const freshrssEvents: EventSource = {
  triggers: [
    { id: 'entry.published', title: { en: 'A new article arrives', zh: '收到新文章' }, fields: EVENT_FIELDS },
  ],
  async poll(context, cursor) {
    if (cursor === undefined) return { events: [], cursor: new Date().toISOString() }
    const sinceMs = Date.parse(cursor)
    const headers = await authHeaders(context)
    const { items } = await context.http.list(
      body => StreamContents.parse(body).items,
      {
        path: 'api/greader.php/reader/api/0/stream/contents/{+stream}',
        params: { stream: READING_LIST },
        query: { output: 'json', n: 50, ot: Math.floor(sinceMs / 1000) },
        headers,
      },
      STREAM_PAGES,
      200,
    )
    const events: AppEvent[] = items
      .filter(item => itemArrivedMs(item) > sinceMs)
      .map((item): AppEvent => {
        const at = itemArrivedMs(item)
        const title = item.title ?? ''
        const feed = item.origin?.title ?? ''
        const author = item.author ?? ''
        const url = itemUrl(item)
        return {
          id: `entry.published/${item.id}`,
          trigger: 'entry.published',
          title: title || item.id,
          subject: feed || item.id,
          ...url === '' ? {} : { url },
          at,
          ...author === '' ? {} : { actor: author },
          data: { id: item.id, title, feed, author, url },
        }
      })
      .sort((left, right) => left.at - right.at)
    const nextCursor = events.length === 0 ? cursor : new Date(events.at(-1)?.at ?? sinceMs).toISOString()
    return { events, cursor: nextCursor }
  },
}

const READ_STATE: StateField = {
  field: 'read',
  values: {
    false: { label: { en: 'Unread', zh: '未读' }, tone: 'active' },
    true: { label: { en: 'Read', zh: '已读' }, tone: 'neutral' },
  },
}

const presentation: AppPresentation = {
  accent: '#0062be',
  views: [
    {
      id: 'unread',
      title: { en: 'Unread', zh: '未读' },
      operation: 'entries.list',
      input: { unreadOnly: true },
      empty: { en: 'No unread articles', zh: '没有未读文章' },
      action: {
        operation: 'entries.set-state',
        label: { en: 'Mark read', zh: '标为已读' },
        input: { itemId: '{{id}}', action: 'read' },
      },
    },
    {
      id: 'starred',
      title: { en: 'Starred', zh: '已收藏' },
      operation: 'entries.list',
      input: { stream: STATE_STARRED },
      empty: { en: 'No starred articles', zh: '没有收藏的文章' },
    },
    {
      id: 'feeds',
      title: { en: 'Feeds', zh: '订阅源' },
      operation: 'subscriptions.list',
      input: {},
      empty: { en: 'No subscribed feeds', zh: '暂无订阅源' },
    },
  ],
  results: {
    'subscriptions.list': { kind: 'items', title: 'title', details: ['id'], tags: 'categories' },
    'unread.counts': { kind: 'figures', name: 'id', value: 'count' },
    'entries.list': { kind: 'items', title: 'title', details: ['feedTitle', 'author'], state: READ_STATE, at: 'published', url: 'url' },
  },
  drafts: {
    'subscriptions.add': { kind: 'entry', place: 'category', title: 'feedUrl', details: ['title'] },
  },
}

/** The FreshRSS app. */
export const freshrss = defineApp({
  id: 'freshrss',
  name: 'FreshRSS',
  summary: { en: 'Self-hosted RSS and Atom feeds through the Google Reader interface', zh: '通过 Google Reader 接口访问自有 FreshRSS 订阅源' },
  family: 'feeds',
  cost: 'free',
  mark: 'freshrss',
  server: { kind: 'self-hosted', placeholder: 'https://rss.example.com' },
  auth: [freshrssAuth],
  operations,
  events: freshrssEvents,
  presentation,
  examples: [
    { en: 'Summarize the unread articles from today', zh: '总结今天的未读文章' },
    { en: 'Which feeds have the most unread articles right now?', zh: '现在哪些订阅源的未读文章最多？' },
    { en: 'Subscribe to this release feed under the Tech category', zh: '把这个发布订阅源添加到科技分类下' },
  ],
  tested: 'FreshRSS 1.31.1',
  async check(context) {
    const headers = await authHeaders(context)
    const info = await context.http.json(UserInfo, {
      path: 'api/greader.php/reader/api/0/user-info',
      headers,
    })
    return { account: info.userName }
  },
})
