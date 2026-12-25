/**
 * Zotero local API app definition (read-only): items, child notes/attachments, collections, tags, saved searches, and polling.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppEvent, EventSource, LocalText, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const API_HEADERS: Readonly<Record<string, string>> = { 'zotero-api-version': '3' }
const ZOTERO_PAGES: PageStyle = { kind: 'offset', offset: 'start', size: 'limit', perPage: 50 }

const Creator = z.object({
  creatorType: z.string().nullish(),
  firstName: z.string().nullish(),
  lastName: z.string().nullish(),
  name: z.string().nullish(),
})

const TagEntry = z.object({
  tag: z.string(),
})

const ItemData = z.object({
  key: z.string().optional(),
  itemType: z.string(),
  title: z.string().nullish(),
  creators: z.array(Creator).nullish(),
  date: z.string().nullish(),
  publicationTitle: z.string().nullish(),
  DOI: z.string().nullish(),
  url: z.string().nullish(),
  abstractNote: z.string().nullish(),
  note: z.string().nullish(),
  filename: z.string().nullish(),
  contentType: z.string().nullish(),
  parentItem: z.string().nullish(),
  tags: z.array(TagEntry).nullish(),
  collections: z.array(z.string()).nullish(),
  dateAdded: z.string().nullish(),
  dateModified: z.string().nullish(),
})

const ZoteroItem = z.object({
  key: z.string(),
  version: z.number().int(),
  library: z.object({ name: z.string().nullish() }).nullish(),
  links: z.object({ alternate: z.object({ href: z.string() }).nullish() }).nullish(),
  meta: z.object({
    creatorSummary: z.string().nullish(),
    parsedDate: z.string().nullish(),
    numChildren: z.number().int().nullish(),
  }).nullish(),
  data: ItemData,
})

const ZoteroCollection = z.object({
  key: z.string(),
  version: z.number().int(),
  meta: z.object({
    numItems: z.number().int().nullish(),
    numCollections: z.number().int().nullish(),
  }).nullish(),
  data: z.object({
    name: z.string(),
    parentCollection: z.union([z.string(), z.boolean()]).nullish(),
  }),
})

const ZoteroTag = z.object({
  tag: z.string(),
  meta: z.object({
    numItems: z.number().int().nullish(),
  }).nullish(),
})

const ZoteroSearch = z.object({
  key: z.string(),
  version: z.number().int(),
  data: z.object({
    name: z.string(),
    conditions: z.array(z.object({
      condition: z.string(),
      operator: z.string(),
      value: z.string(),
    })).nullish(),
  }),
})

const keySchema = z.string().regex(/^[A-Za-z0-9]{4,32}$/u)

function formatCreator(creator: z.infer<typeof Creator>): string {
  if (creator.name != null && creator.name.trim() !== '') return creator.name.trim()
  return [creator.firstName ?? '', creator.lastName ?? ''].map(part => part.trim()).filter(Boolean).join(' ')
}

function formatItem(item: z.infer<typeof ZoteroItem>, detailed = false, listedIn?: string) {
  const { data } = item
  const creators = (data.creators ?? []).map(formatCreator).filter(Boolean)
  const tags = (data.tags ?? []).map(entry => entry.tag)
  const body = data.note ?? data.abstractNote
  const collections = data.collections ?? []
  return {
    key: item.key,
    version: item.version,
    itemType: data.itemType,
    title: data.title ?? '',
    creators,
    date: data.date ?? '',
    publication: data.publicationTitle ?? '',
    collection: listedIn ?? collections[0] ?? '',
    ...data.DOI == null || data.DOI === '' ? {} : { doi: data.DOI },
    ...data.url == null || data.url === '' ? {} : { url: data.url },
    ...data.parentItem == null || data.parentItem === '' ? {} : { parentItem: data.parentItem },
    ...data.filename == null || data.filename === '' ? {} : { filename: data.filename },
    ...data.contentType == null || data.contentType === '' ? {} : { contentType: data.contentType },
    tags,
    ...collections.length === 0 ? {} : { collections },
    ...item.meta?.numChildren == null ? {} : { children: item.meta.numChildren },
    ...data.dateModified == null ? {} : { modified: data.dateModified },
    ...detailed ? { text: clip(body, 20_000) } : {},
  }
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'items.list',
    title: { en: 'Search and list items', zh: '搜索并列出文献' },
    description: 'List or search items in the local Zotero library by text, item type, or tag. Returns keys, types, titles, creators, dates, DOIs, and tags.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).optional().describe('Quick-search text matching title, creator, year, or full text'),
      queryMode: z.enum(['titleCreatorYear', 'everything']).default('titleCreatorYear')
        .describe('Search title, creator, and year, or everything including full text'),
      itemType: z.string().min(1).optional().describe('Zotero item type filter such as journalArticle, book, or -attachment'),
      tag: z.string().min(1).optional().describe('Only items carrying this tag'),
      topOnly: z.boolean().default(true).describe('Only top-level library items when true, excluding child notes and attachments'),
      sort: z.enum(['dateModified', 'dateAdded', 'title', 'creator', 'date']).default('dateModified').describe('Sort field'),
      direction: z.enum(['desc', 'asc']).default('desc').describe('Sort order'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => z.array(ZoteroItem).parse(body),
        {
          path: input.topOnly ? 'users/0/items/top' : 'users/0/items',
          headers: API_HEADERS,
          query: {
            format: 'json',
            q: input.query,
            qmode: input.query === undefined ? undefined : input.queryMode,
            itemType: input.itemType,
            tag: input.tag,
            sort: input.sort,
            direction: input.direction,
          },
        },
        ZOTERO_PAGES,
        maxItems,
      )
      return { more, data: items.map(item => formatItem(item, false)) }
    },
  }),
  operation({
    id: 'items.read',
    title: { en: 'Read an item', zh: '阅读文献详情' },
    description: 'Read one Zotero item by its key, returning full bibliographic metadata and clipped abstract or note text.',
    effect: 'read',
    input: z.strictObject({
      key: keySchema.describe('Zotero item key'),
    }),
    async run({ http }, { key }) {
      const item = await http.json(ZoteroItem, {
        path: 'users/0/items/{key}',
        params: { key },
        query: { format: 'json' },
        headers: API_HEADERS,
      })
      const url = item.data.url ?? item.links?.alternate?.href
      return {
        ...url == null || url === '' ? {} : { url },
        data: formatItem(item, true),
      }
    },
  }),
  operation({
    id: 'items.children',
    title: { en: 'List item notes and attachments', zh: '列出文献笔记与附件' },
    description: 'Read child notes and attachment metadata attached to a Zotero item.',
    effect: 'read',
    input: z.strictObject({
      key: keySchema.describe('Parent Zotero item key'),
    }),
    async run({ http, maxItems }, { key }) {
      const { items, more } = await http.list(
        body => z.array(ZoteroItem).parse(body),
        {
          path: 'users/0/items/{key}/children',
          params: { key },
          query: { format: 'json' },
          headers: API_HEADERS,
        },
        ZOTERO_PAGES,
        maxItems,
      )
      return { more, data: items.map(item => formatItem(item, true)) }
    },
  }),
  operation({
    id: 'collections.list',
    title: { en: 'List collections', zh: '列出分类文件夹' },
    description: 'List collections in the local Zotero library with their keys, names, parent keys, and item counts.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const { items, more } = await http.list(
        body => z.array(ZoteroCollection).parse(body),
        { path: 'users/0/collections', query: { format: 'json' }, headers: API_HEADERS },
        ZOTERO_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(collection => ({
          key: collection.key,
          name: collection.data.name,
          ...typeof collection.data.parentCollection === 'string' && collection.data.parentCollection !== ''
            ? { parentCollection: collection.data.parentCollection }
            : {},
          ...collection.meta?.numItems == null ? {} : { items: collection.meta.numItems },
          ...collection.meta?.numCollections == null ? {} : { subcollections: collection.meta.numCollections },
        })),
      }
    },
  }),
  operation({
    id: 'collections.items',
    title: { en: 'List collection items', zh: '列出分类下文献' },
    description: 'List items inside one Zotero collection, optionally filtered by quick-search text or tag.',
    effect: 'read',
    input: z.strictObject({
      collection: keySchema.describe('Zotero collection key'),
      query: z.string().min(1).optional().describe('Quick-search text inside this collection'),
      tag: z.string().min(1).optional().describe('Only items carrying this tag'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => z.array(ZoteroItem).parse(body),
        {
          path: 'users/0/collections/{key}/items',
          params: { key: input.collection },
          query: { format: 'json', q: input.query, tag: input.tag },
          headers: API_HEADERS,
        },
        ZOTERO_PAGES,
        maxItems,
      )
      return { more, data: items.map(item => formatItem(item, false, input.collection)) }
    },
  }),
  operation({
    id: 'tags.list',
    title: { en: 'List tags', zh: '列出标签' },
    description: 'List tags used in the local Zotero library with their item counts.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).optional().describe('Filter tags containing this text'),
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => z.array(ZoteroTag).parse(body),
        { path: 'users/0/tags', query: { format: 'json', q: input.query }, headers: API_HEADERS },
        ZOTERO_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(entry => ({
          tag: entry.tag,
          ...entry.meta?.numItems == null ? {} : { items: entry.meta.numItems },
        })),
      }
    },
  }),
  operation({
    id: 'searches.list',
    title: { en: 'List saved searches', zh: '列出已保存搜索' },
    description: 'List saved searches in the local Zotero library with their keys, names, and filter conditions.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const searches = await http.json(z.array(ZoteroSearch), {
        path: 'users/0/searches',
        query: { format: 'json' },
        headers: API_HEADERS,
      })
      return {
        more: searches.length > maxItems,
        data: searches.slice(0, maxItems).map(search => ({
          key: search.key,
          name: search.data.name,
          conditions: search.data.conditions ?? [],
        })),
      }
    },
  }),
  operation({
    id: 'searches.items',
    title: { en: 'Run a saved search', zh: '执行已保存搜索' },
    description: 'List library items matching a Zotero saved search by its key.',
    effect: 'read',
    input: z.strictObject({
      key: keySchema.describe('Saved search key from searches.list'),
    }),
    async run({ http, maxItems }, { key }) {
      const { items, more } = await http.list(
        body => z.array(ZoteroItem).parse(body),
        { path: 'users/0/searches/{key}/items', params: { key }, query: { format: 'json' }, headers: API_HEADERS },
        ZOTERO_PAGES,
        maxItems,
      )
      return { more, data: items.map(item => formatItem(item, false)) }
    },
  }),
]

const EVENT_FIELDS = {
  key: { en: 'Item key', zh: '条目标识' },
  version: { en: 'Version', zh: '版本' },
  itemType: { en: 'Item type', zh: '条目类型' },
  title: { en: 'Title', zh: '标题' },
  date: { en: 'Date', zh: '日期' },
} as const satisfies Record<string, LocalText>

const zoteroEvents: EventSource = {
  triggers: [
    { id: 'item.changed', title: { en: 'A library item is added or updated', zh: '文献条目有新增或更新' }, fields: EVENT_FIELDS },
  ],
  async poll({ http }, cursor) {
    if (cursor === undefined) {
      const response = await http.send({ path: 'users/0/items', query: { format: 'json', limit: 1 }, headers: API_HEADERS })
      let parsed: readonly z.infer<typeof ZoteroItem>[]
      try {
        parsed = z.array(ZoteroItem).parse(JSON.parse(response.text()))
      } catch (error: unknown) {
        throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
          cause: error, problem: 'bad-answer', status: response.status,
        })
      }
      const headerVersion = response.headers['last-modified-version']
      const version = headerVersion !== undefined && /^\d+$/u.test(headerVersion)
        ? headerVersion
        : String(parsed[0]?.version ?? 0)
      return { events: [], cursor: version }
    }
    const sinceVersion = Number(cursor)
    const { items } = await http.list(
      body => z.array(ZoteroItem).parse(body),
      {
        path: 'users/0/items',
        query: { format: 'json', since: sinceVersion, sort: 'dateModified', direction: 'asc' },
        headers: API_HEADERS,
      },
      ZOTERO_PAGES,
      200,
    )
    const fresh = items.filter(item => item.version > sinceVersion).sort((left, right) => left.version - right.version)
    const maxVersion = fresh.reduce((highest, item) => Math.max(highest, item.version), sinceVersion)
    const events: AppEvent[] = fresh.map((item) => {
      const title = item.data.title ?? item.key
      const modified = item.data.dateModified == null ? Number.NaN : Date.parse(item.data.dateModified)
      const url = item.data.url ?? item.links?.alternate?.href
      return {
        id: `item.changed/${item.key}@${item.version}`,
        trigger: 'item.changed',
        title,
        subject: item.key,
        ...url == null || url === '' ? {} : { url },
        at: Number.isNaN(modified) ? Date.now() : modified,
        data: {
          key: item.key,
          version: item.version,
          itemType: item.data.itemType,
          title,
          date: item.data.date ?? '',
        },
      }
    })
    return { events, cursor: String(maxVersion) }
  },
}

const presentation: AppPresentation = {
  accent: '#cc2936',
  views: [
    {
      id: 'new-papers',
      title: { en: 'New papers', zh: '最新文献' },
      operation: 'items.list',
      input: { sort: 'dateAdded', direction: 'desc', topOnly: true },
      empty: { en: 'No papers in library', zh: '文献库中暂无文献' },
    },
    {
      id: 'collections',
      title: { en: 'Collections', zh: '分类' },
      operation: 'collections.list',
      input: {},
      empty: { en: 'No collections', zh: '暂无分类' },
    },
    {
      id: 'notes',
      title: { en: 'Notes', zh: '笔记' },
      operation: 'items.list',
      input: { itemType: 'note', topOnly: false, sort: 'dateModified', direction: 'desc' },
      empty: { en: 'No notes', zh: '暂无笔记' },
    },
  ],
  results: {
    'items.list': { kind: 'items', title: 'title', details: ['creators', 'publication'], at: 'date', tags: 'tags' },
    'items.read': { kind: 'document', title: 'title', text: 'text', format: 'plain' },
    'items.children': { kind: 'items', title: 'title', details: ['itemType', 'text'] },
    'collections.list': { kind: 'items', title: 'name', details: ['key'] },
    'collections.items': { kind: 'items', title: 'title', details: ['creators', 'publication'], at: 'date', tags: 'tags' },
    'tags.list': { kind: 'items', title: 'tag' },
    'searches.list': { kind: 'items', title: 'name', details: ['key'] },
    'searches.items': { kind: 'items', title: 'title', details: ['creators', 'publication'], at: 'date', tags: 'tags' },
  },
  scope: {
    title: { en: 'Collections', zh: '分类' },
    operation: 'collections.list',
    input: {},
    value: 'key',
    label: 'name',
    parameter: 'collection',
  },
}

/** The Zotero local API app. */
export const zotero = defineApp({
  id: 'zotero',
  name: 'Zotero',
  summary: { en: 'Read references, collections, notes, and tags from your local Zotero library', zh: '读取本地 Zotero 文献库中的条目、分类、笔记与标签' },
  family: 'research',
  cost: 'free',
  mark: 'zotero',
  server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:23119/api', defaultUrl: 'http://127.0.0.1:23119/api' },
  auth: [noAuth()],
  operations,
  events: zoteroEvents,
  presentation,
  examples: [
    { en: 'Compare the methods of the three newest papers in my library', zh: '对比我文献库中最新三篇论文的研究方法' },
    { en: 'Write a related work section with citations from Reading List', zh: '用阅读清单分类中的文献撰写带引用的相关工作章节' },
    { en: 'List collections and recent reading notes in Zotero', zh: '列出 Zotero 中的分类文件夹与最近阅读笔记' },
  ],
  tested: 'Local API v3 (documentation of December 2026)',
  async check({ http }) {
    const response = await http.send({ path: 'users/0/items', query: { format: 'json', limit: 1 }, headers: API_HEADERS })
    let items: readonly z.infer<typeof ZoteroItem>[]
    try {
      items = z.array(ZoteroItem).parse(JSON.parse(response.text()))
    } catch (error: unknown) {
      throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', {
        cause: error, problem: 'bad-answer', status: response.status,
      })
    }
    const libraryName = items[0]?.library?.name?.trim() ?? ''
    const apiVersion = response.headers['zotero-api-version']?.trim()
    const total = response.headers['total-results']?.trim()
    return {
      account: libraryName === '' ? 'Zotero Local' : libraryName,
      ...apiVersion === undefined || apiVersion === '' ? {} : { version: `API v${apiVersion}` },
      ...total === undefined || !/^\d+$/u.test(total) ? {} : { detail: { en: `${total} items`, zh: `${total} 条文献` } },
    }
  },
})
