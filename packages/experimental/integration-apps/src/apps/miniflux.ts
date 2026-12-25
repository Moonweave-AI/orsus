/**
 * Miniflux REST API v1 app definition: feeds, categories, entries, bookmarks, polling, and signed webhooks.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, hmacMatches, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type {
  AppEvent, EventSource, LocalText, OperationDefinition, PageStyle, WebhookDelivery,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { parseWebhookJson } from './shared.ts'

const ENTRY_PAGES: PageStyle = { kind: 'offset', offset: 'offset', size: 'limit', perPage: 100 }

const User = z.object({
  id: z.number().int(),
  username: z.string().min(1),
})

const Version = z.object({
  version: z.string().min(1),
})

const Category = z.object({
  id: z.number().int(),
  title: z.string(),
})

const Feed = z.object({
  id: z.number().int(),
  title: z.string(),
  site_url: z.string().nullish(),
  feed_url: z.string(),
  checked_at: z.string().nullish(),
  parsing_error_count: z.number().nullish(),
  category: Category.nullish(),
})

const Entry = z.object({
  id: z.number().int(),
  feed_id: z.number().int(),
  title: z.string(),
  url: z.string(),
  comments_url: z.string().nullish(),
  author: z.string().nullish(),
  content: z.string().nullish(),
  published_at: z.string(),
  created_at: z.string().nullish(),
  status: z.string(),
  starred: z.boolean().nullish(),
  bookmark: z.boolean().nullish(),
  reading_time: z.number().nullish(),
  tags: z.array(z.string()).nullish(),
  feed: z.object({ id: z.number().int(), title: z.string() }).nullish(),
})

const EntryPage = z.object({
  total: z.number().int(),
  entries: z.array(Entry),
})

const CreatedFeed = z.object({
  feed_id: z.number().int(),
})

const positiveId = z.number().int().positive()

function isStarred(entry: z.infer<typeof Entry>): boolean {
  return entry.starred ?? entry.bookmark ?? false
}

function feedRow(feed: z.infer<typeof Feed>) {
  return {
    id: feed.id,
    title: feed.title,
    feedUrl: feed.feed_url,
    category: feed.category?.title ?? '',
    ...feed.site_url == null ? {} : { siteUrl: feed.site_url },
    ...feed.category == null ? {} : { categoryId: feed.category.id },
    ...feed.checked_at == null ? {} : { checkedAt: feed.checked_at },
    ...feed.parsing_error_count == null ? {} : { errors: feed.parsing_error_count },
  }
}

function entryRow(entry: z.infer<typeof Entry>, includeContent = false) {
  return {
    id: entry.id,
    feedId: entry.feed_id,
    feed: entry.feed?.title ?? '',
    title: entry.title,
    url: entry.url,
    author: entry.author ?? '',
    published: entry.published_at,
    status: entry.status,
    starred: isStarred(entry),
    ...entry.reading_time == null ? {} : { readingTime: entry.reading_time },
    ...entry.tags == null || entry.tags.length === 0 ? {} : { tags: entry.tags },
    ...includeContent ? { content: clip(entry.content, 20_000) } : {},
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'feeds.list',
    title: { en: 'List feeds', zh: '列出订阅源' },
    description: 'List subscribed feeds in Miniflux with their titles, URLs, categories, last check time, and error count.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const feeds = await http.json(z.array(Feed), { path: 'v1/feeds' })
      return {
        more: feeds.length > maxItems,
        data: feeds.slice(0, maxItems).map(feedRow),
      }
    },
  }),
  operation({
    id: 'categories.list',
    title: { en: 'List categories', zh: '列出分类' },
    description: 'List feed categories in Miniflux with their ids and titles.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const categories = await http.json(z.array(Category), { path: 'v1/categories' })
      return {
        more: categories.length > maxItems,
        data: categories.slice(0, maxItems).map(category => ({ id: category.id, title: category.title })),
      }
    },
  }),
  operation({
    id: 'entries.list',
    title: { en: 'List entries', zh: '列出文章' },
    description: 'List or search Miniflux entries, optionally filtered by status, bookmark state, feed, category, or search text.',
    effect: 'read',
    input: z.strictObject({
      status: z.enum(['unread', 'read']).optional().describe('Filter by entry status'),
      starred: z.boolean().optional().describe('Filter by bookmark state: true for bookmarked, false for unbookmarked'),
      search: z.string().min(1).optional().describe('Full-text search query'),
      feedId: positiveId.optional().describe('Only entries from this feed id'),
      categoryId: positiveId.optional().describe('Only entries from this category id'),
      order: z.enum(['published_at', 'created_at', 'id']).default('published_at').describe('Sort field'),
      direction: z.enum(['desc', 'asc']).default('desc').describe('Sort order'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => EntryPage.parse(body).entries,
        {
          path: 'v1/entries',
          query: {
            status: input.status,
            starred: input.starred,
            search: input.search,
            feed_id: input.feedId,
            category_id: input.categoryId,
            order: input.order,
            direction: input.direction,
          },
        },
        ENTRY_PAGES,
        maxItems,
      )
      return { more, data: items.map(item => entryRow(item, false)) }
    },
  }),
  operation({
    id: 'entries.read',
    title: { en: 'Read an entry', zh: '阅读文章' },
    description: 'Read one Miniflux entry by id, returning its metadata and clipped article content.',
    effect: 'read',
    input: z.strictObject({
      entryId: positiveId.describe('Entry id'),
    }),
    async run({ http }, { entryId }) {
      const entry = await http.json(Entry, { path: 'v1/entries/{entryId}', params: { entryId } })
      return { url: entry.url, data: entryRow(entry, true) }
    },
  }),
  operation({
    id: 'entries.set-status',
    title: { en: 'Mark entries read or unread', zh: '标记已读或未读' },
    description: 'Set the status of one or more Miniflux entries to read or unread.',
    effect: 'write',
    input: z.strictObject({
      entryIds: z.array(positiveId).min(1).max(200).describe('Ids of entries to update'),
      status: z.enum(['read', 'unread']).describe('Target status'),
    }),
    preview(input) {
      const noun = input.entryIds.length === 1 ? 'entry' : 'entries'
      return `Mark ${input.entryIds.length} Miniflux ${noun} as ${input.status}: ${input.entryIds.join(', ')}`
    },
    async run({ http }, input) {
      await http.send({
        method: 'PUT',
        path: 'v1/entries',
        json: { entry_ids: input.entryIds, status: input.status },
      })
      return { data: { entryIds: input.entryIds, status: input.status, updated: true } }
    },
  }),
  operation({
    id: 'entries.toggle-bookmark',
    title: { en: 'Toggle entry bookmark', zh: '切换文章收藏' },
    description: 'Toggle the starred bookmark flag of one Miniflux entry.',
    effect: 'write',
    input: z.strictObject({
      entryId: positiveId.describe('Entry id'),
    }),
    preview: input => `Toggle bookmark on Miniflux entry ${input.entryId}`,
    async run({ http }, { entryId }) {
      await http.send({ method: 'PUT', path: 'v1/entries/{entryId}/bookmark', params: { entryId } })
      return { data: { entryId, toggled: true } }
    },
  }),
  operation({
    id: 'feeds.create',
    title: { en: 'Subscribe to a feed', zh: '添加订阅源' },
    description: 'Subscribe to a new RSS, Atom, or JSON feed URL in Miniflux, optionally inside a category. Returns the new feed id.',
    effect: 'write',
    input: z.strictObject({
      feedUrl: z.url().describe('Feed URL to subscribe to'),
      categoryId: positiveId.optional().describe('Category id for the new feed'),
    }),
    preview: input => input.categoryId === undefined
      ? `Subscribe to Miniflux feed: ${input.feedUrl}`
      : `Subscribe to Miniflux feed: ${input.feedUrl}\nCategory: ${input.categoryId}`,
    async run({ http }, input) {
      const created = await http.json(CreatedFeed, {
        method: 'POST',
        path: 'v1/feeds',
        json: {
          feed_url: input.feedUrl,
          ...input.categoryId === undefined ? {} : { category_id: input.categoryId },
        },
      })
      return { data: { feedId: created.feed_id, feedUrl: input.feedUrl } }
    },
  }),
  operation({
    id: 'feeds.refresh',
    title: { en: 'Refresh a feed', zh: '刷新订阅源' },
    description: 'Ask Miniflux to immediately fetch new entries for one feed.',
    effect: 'write',
    input: z.strictObject({
      feedId: positiveId.describe('Feed id to refresh'),
    }),
    preview: input => `Refresh Miniflux feed ${input.feedId}`,
    async run({ http }, { feedId }) {
      await http.send({ method: 'PUT', path: 'v1/feeds/{feedId}/refresh', params: { feedId } })
      return { data: { feedId, refreshed: true } }
    },
  }),
  operation({
    id: 'feeds.delete',
    title: { en: 'Delete a feed', zh: '删除订阅源' },
    description: 'Remove a subscribed feed and its entries from Miniflux.',
    effect: 'delete',
    input: z.strictObject({
      feedId: positiveId.describe('Feed id to delete'),
    }),
    preview: input => `Delete Miniflux feed ${input.feedId}`,
    async run({ http }, { feedId }) {
      await http.send({ method: 'DELETE', path: 'v1/feeds/{feedId}', params: { feedId } })
      return { data: { feedId, deleted: true } }
    },
  }),
]

const EVENT_FIELDS = {
  id: { en: 'Entry id', zh: '文章编号' },
  feedId: { en: 'Feed id', zh: '订阅源编号' },
  feed: { en: 'Feed', zh: '订阅源' },
  title: { en: 'Title', zh: '标题' },
  author: { en: 'Author', zh: '作者' },
  url: { en: 'Address', zh: '地址' },
} as const satisfies Record<string, LocalText>

function entryEvent(trigger: 'entry.created' | 'entry.saved', entry: z.infer<typeof Entry>, feedTitle?: string): AppEvent {
  const feed = feedTitle ?? entry.feed?.title ?? ''
  const author = entry.author ?? ''
  return {
    id: `${trigger}/${entry.id}`,
    trigger,
    title: entry.title,
    subject: feed || `feed:${entry.feed_id}`,
    url: entry.url,
    at: Date.parse(entry.published_at),
    ...author === '' ? {} : { actor: author },
    data: { id: entry.id, feedId: entry.feed_id, feed, title: entry.title, author, url: entry.url },
  }
}

const WebhookPayload = z.object({
  event_type: z.string().optional(),
  feed: z.object({ id: z.number().int(), title: z.string() }).nullish(),
  entries: z.array(Entry).optional(),
  entry: Entry.optional(),
})

function readWebhook(delivery: WebhookDelivery): readonly AppEvent[] {
  const payload = parseWebhookJson(WebhookPayload, delivery)
  const kind = delivery.headers['x-miniflux-event-type'] ?? payload.event_type
  if (kind === 'new_entries' && payload.entries !== undefined) {
    return payload.entries.map(entry => entryEvent('entry.created', entry, payload.feed?.title))
  }
  if (kind === 'save_entry' && payload.entry !== undefined) {
    return [entryEvent('entry.saved', payload.entry, payload.feed?.title)]
  }
  return []
}

const minifluxEvents: EventSource = {
  triggers: [
    { id: 'entry.created', title: { en: 'A new entry arrives', zh: '收到新文章' }, fields: EVENT_FIELDS },
    { id: 'entry.saved', title: { en: 'An entry is saved', zh: '文章被收藏' }, fields: EVENT_FIELDS, deliveryOnly: true },
  ],
  async poll({ http }, cursor) {
    if (cursor === undefined) {
      const latest = await http.json(EntryPage, { path: 'v1/entries', query: { limit: 1, order: 'id', direction: 'desc' } })
      return { events: [], cursor: String(latest.entries[0]?.id ?? 0) }
    }
    const lastId = Number(cursor)
    const { items } = await http.list(
      body => EntryPage.parse(body).entries,
      { path: 'v1/entries', query: { after_entry_id: lastId, order: 'id', direction: 'asc' } },
      ENTRY_PAGES,
      200,
    )
    const fresh = items.filter(entry => entry.id > lastId).sort((left, right) => left.id - right.id)
    const nextCursor = fresh.length === 0 ? cursor : String(fresh.at(-1)?.id ?? lastId)
    return {
      events: fresh.map(entry => entryEvent('entry.created', entry)),
      cursor: nextCursor,
    }
  },
  webhook: {
    setup: {
      en: 'In Miniflux open Settings › Integrations › Webhook, enter the delivery URL and copy the generated webhook secret into Orsus.',
      zh: '在 Miniflux 中打开「设置 › 集成 › Webhook」，填入推送地址并将生成的 Webhook 密钥复制到 Orsus。',
    },
    verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-miniflux-signature']),
    read: readWebhook,
  },
}

const ENTRY_STATE: StateField = {
  field: 'status',
  values: {
    unread: { label: { en: 'Unread', zh: '未读' }, tone: 'active' },
    read: { label: { en: 'Read', zh: '已读' }, tone: 'neutral' },
    removed: { label: { en: 'Removed', zh: '已移除' }, tone: 'bad' },
  },
}

const presentation: AppPresentation = {
  accent: '#000000',
  views: [
    {
      id: 'unread',
      title: { en: 'Unread', zh: '未读' },
      operation: 'entries.list',
      input: { status: 'unread' },
      empty: { en: 'No unread entries', zh: '没有未读文章' },
    },
    {
      id: 'starred',
      title: { en: 'Starred', zh: '收藏' },
      operation: 'entries.list',
      input: { starred: true },
      empty: { en: 'No starred entries', zh: '没有收藏的文章' },
    },
    {
      id: 'feeds',
      title: { en: 'Feeds', zh: '订阅源' },
      operation: 'feeds.list',
      input: {},
      empty: { en: 'No subscribed feeds', zh: '暂无订阅源' },
    },
  ],
  results: {
    'feeds.list': { kind: 'items', title: 'title', details: ['category', 'feedUrl'] },
    'categories.list': { kind: 'items', title: 'title', details: ['id'] },
    'entries.list': { kind: 'items', title: 'title', details: ['feed', 'author'], state: ENTRY_STATE, at: 'published', url: 'url' },
    'entries.read': { kind: 'document', title: 'title', text: 'content', format: 'markdown', url: 'url' },
  },
  drafts: {
    'feeds.create': { kind: 'entry', place: 'categoryId', title: 'feedUrl' },
  },
  scope: {
    title: { en: 'Feeds', zh: '订阅源' },
    operation: 'feeds.list',
    input: {},
    value: 'id',
    label: 'title',
    parameter: 'feedId',
  },
}

/** The Miniflux app. */
export const miniflux = defineApp({
  id: 'miniflux',
  name: 'Miniflux',
  summary: { en: 'Minimal RSS and Atom reader on your own server', zh: '自有服务器上的极简 RSS 与 Atom 阅读器' },
  family: 'feeds',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'https://feeds.example.com' },
  auth: [
    tokenAuth({
      header: 'x-auth-token',
      helpPath: 'keys',
      help: {
        en: 'In Miniflux open Settings › API Keys, create a key, and paste it here.',
        zh: '在 Miniflux 中打开「设置 › API 密钥」，创建一个密钥并粘贴到这里。',
      },
    }),
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter your Miniflux user name and password.',
        zh: '输入你的 Miniflux 用户名和密码。',
      },
    }),
  ],
  operations,
  events: minifluxEvents,
  presentation,
  examples: [
    { en: 'Show the unread articles from my Security category', zh: '显示安全分类下的未读文章' },
    { en: 'Search my Miniflux entries for Postgres release notes', zh: '在 Miniflux 文章中搜索 Postgres 发布说明' },
    { en: 'When a new entry arrives, send a short digest', zh: '收到新文章时生成简短摘要' },
  ],
  tested: 'Miniflux 2.3.7',
  async check({ http }) {
    const user = await http.json(User, { path: 'v1/me' })
    const version = await http.json(Version, { path: 'v1/version' })
    return { account: user.username, version: version.version }
  },
})
