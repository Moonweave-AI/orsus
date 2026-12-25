/**
 * Metabase questions (cards), dashboards, collections, databases, and queries over the REST API (`x-api-key`).
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, CheckResult, OperationDefinition, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

const OFFSET_PAGES: PageStyle = { kind: 'offset', offset: 'offset', size: 'limit', perPage: 50 }

const CurrentUser = z.object({
  id: z.number(),
  email: z.string().nullish(),
  common_name: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
})

const SessionProperties = z.object({
  version: z.object({ tag: z.string().nullish() }).nullish(),
})

const SearchItem = z.object({
  id: z.union([z.number(), z.string()]),
  model: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  collection_id: z.union([z.number(), z.string()]).nullish(),
  archived: z.boolean().nullish(),
  updated_at: z.string().nullish(),
})

const SearchEnvelope = z.object({
  total: z.number().optional(),
  data: z.array(SearchItem),
})

const Database = z.object({
  id: z.number(),
  name: z.string(),
  engine: z.string(),
  timezone: z.string().nullish(),
  is_sample: z.boolean().nullish(),
  is_full_sync: z.boolean().nullish(),
})

const DatabaseListResponse = z.union([
  z.object({ data: z.array(Database) }),
  z.array(Database),
])

const CollectionItem = z.object({
  id: z.union([z.number(), z.string()]),
  model: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  archived: z.boolean().nullish(),
})

const CollectionItemsEnvelope = z.object({
  total: z.number().optional(),
  data: z.array(CollectionItem),
})

const CollectionCreated = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullish(),
})

const Dashcard = z.object({
  id: z.number(),
  card_id: z.number().nullish(),
  row: z.number().nullish(),
  col: z.number().nullish(),
  size_x: z.number().nullish(),
  size_y: z.number().nullish(),
  card: z.object({ id: z.number().nullish(), name: z.string().nullish() }).nullish(),
})

const Dashboard = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullish(),
  collection_id: z.number().nullish(),
  archived: z.boolean().nullish(),
  dashcards: z.array(Dashcard).nullish(),
  ordered_cards: z.array(Dashcard).nullish(),
})

const Card = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullish(),
  display: z.string().nullish(),
  type: z.string().nullish(),
  database_id: z.number().nullish(),
  collection_id: z.number().nullish(),
  archived: z.boolean().nullish(),
  updated_at: z.string().nullish(),
  dataset_query: z.object({
    type: z.string().nullish(),
    database: z.number().nullish(),
    native: z.object({ query: z.string().nullish() }).nullish(),
  }).nullish(),
})

const QueryColumn = z.object({
  name: z.string(),
  display_name: z.string().nullish(),
  base_type: z.string().nullish(),
})

const CellValue = z.union([z.string(), z.number(), z.boolean(), z.null()])

const QueryResponse = z.object({
  status: z.string(),
  row_count: z.number().nullish(),
  error: z.string().nullish(),
  data: z.object({
    cols: z.array(QueryColumn).default([]),
    rows: z.array(z.array(CellValue)).default([]),
  }).nullish(),
})

function itemUrl(baseUrl: string, model: string, id: string | number): string | undefined {
  if (model === 'card' || model === 'dataset') return `${baseUrl}/question/${id}`
  if (model === 'dashboard') return `${baseUrl}/dashboard/${id}`
  if (model === 'collection') return `${baseUrl}/collection/${id}`
  return undefined
}

function metabaseItemRow(baseUrl: string, item: z.infer<typeof CollectionItem>) {
  const url = itemUrl(baseUrl, item.model, item.id)
  return {
    id: item.id,
    model: item.model,
    name: item.name,
    description: clip(item.description, 300),
    archived: item.archived ?? false,
    ...url === undefined ? {} : { url },
  }
}

function formatQueryResult(
  result: z.infer<typeof QueryResponse>,
  maxItems: number,
  url?: string,
): { readonly more: boolean; readonly url?: string; readonly data: JsonValue } {
  if (result.status !== 'completed' || (result.error != null && result.error !== '')) {
    throw new IntegrationError('Metabase failed to run the query', 'INTEGRATION_FAILED', { problem: 'rejected' })
  }
  const cols = result.data?.cols ?? []
  const rows = result.data?.rows ?? []
  const capped = rows.slice(0, maxItems)
  return {
    ...url === undefined ? {} : { url },
    more: rows.length > maxItems,
    data: {
      status: result.status,
      rowCount: result.row_count ?? rows.length,
      columns: cols.map(col => ({
        name: col.name,
        displayName: col.display_name ?? col.name,
        type: col.base_type ?? '',
      })),
      rows: capped,
    },
  }
}

const numericId = z.number().int().positive()

const CreateCollectionInput = z.strictObject({
  name: z.string().min(1).max(200).describe('Collection name'),
  description: z.string().max(1_000).optional().describe('Optional collection description'),
  parentId: numericId.optional().describe('Parent collection ID; omit to create under the root collection'),
})

const CreateCardInput = z.strictObject({
  name: z.string().min(1).max(255).describe('Question title'),
  databaseId: numericId.describe('Target Metabase database ID'),
  sql: z.string().min(1).describe('Native SQL query text'),
  description: z.string().max(2_000).optional().describe('Optional question description'),
  display: z.enum(['table', 'scalar', 'bar', 'line', 'pie', 'area', 'row']).default('table').describe('Visualization type'),
  collectionId: numericId.optional().describe('Collection ID where the question is saved'),
})

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'items.search',
    title: { en: 'Search Metabase', zh: '搜索 Metabase' },
    description: 'Search across Metabase questions, dashboards, collections, models, and tables. Returns IDs, kinds, names, and addresses.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().optional().describe('Search text'),
      models: z.array(z.enum(['card', 'dashboard', 'collection', 'dataset', 'table', 'database'])).optional().describe('Restrict to specific item types'),
      archived: z.boolean().default(false).describe('Include archived items instead of active ones'),
    }),
    async run({ http, connection, maxItems }, input) {
      const { items, more } = await http.list(
        body => SearchEnvelope.parse(body).data,
        {
          path: 'api/search',
          query: { q: input.query, models: input.models, archived: input.archived },
        },
        OFFSET_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(item => ({
          ...metabaseItemRow(connection.baseUrl, item),
          collectionId: item.collection_id ?? null,
          updatedAt: item.updated_at ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'databases.list',
    title: { en: 'List databases', zh: '列出数据库' },
    description: 'List databases connected to Metabase with their IDs, names, engines, and time zones.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http, maxItems }) {
      const response = await http.json(DatabaseListResponse, { path: 'api/database' })
      const list = Array.isArray(response) ? response : response.data
      return {
        more: list.length > maxItems,
        data: list.slice(0, maxItems).map(db => ({
          id: db.id,
          name: db.name,
          engine: db.engine,
          timezone: db.timezone ?? '',
          isSample: db.is_sample ?? false,
          isFullSync: db.is_full_sync ?? false,
        })),
      }
    },
  }),
  operation({
    id: 'collections.items',
    title: { en: 'List collection items', zh: '列出集合内容' },
    description: 'List questions, dashboards, and sub-collections inside one Metabase collection or root.',
    effect: 'read',
    input: z.strictObject({
      collectionId: z.string().regex(/^(?:root|\d+)$/u).default('root').describe('Numeric collection ID or "root"'),
      models: z.array(z.enum(['card', 'dashboard', 'collection', 'dataset'])).optional().describe('Restrict to specific item types'),
      archived: z.boolean().default(false).describe('Show archived items'),
    }),
    async run({ http, connection, maxItems }, input) {
      const { items, more } = await http.list(
        body => CollectionItemsEnvelope.parse(body).data,
        {
          path: 'api/collection/{id}/items',
          params: { id: input.collectionId },
          query: { models: input.models, archived: input.archived },
        },
        OFFSET_PAGES,
        maxItems,
      )
      return {
        more,
        data: items.map(item => metabaseItemRow(connection.baseUrl, item)),
      }
    },
  }),
  operation({
    id: 'collections.create',
    title: { en: 'Create a collection', zh: '新建集合' },
    description: 'Create a new collection in Metabase to organize questions and dashboards.',
    effect: 'write',
    input: CreateCollectionInput,
    preview: input => [
      `Create Metabase collection "${input.name}"`,
      ...input.parentId === undefined ? ['Parent: root'] : [`Parent collection: #${input.parentId}`],
      ...input.description === undefined ? [] : ['', input.description],
    ].join('\n'),
    async run({ http, connection }, input) {
      const created = await http.json(CollectionCreated, {
        method: 'POST',
        path: 'api/collection',
        json: {
          name: input.name,
          ...input.description === undefined ? {} : { description: input.description },
          ...input.parentId === undefined ? {} : { parent_id: input.parentId },
        },
      })
      const url = `${connection.baseUrl}/collection/${created.id}`
      return { url, data: { id: created.id, name: created.name, url } }
    },
  }),
  operation({
    id: 'dashboards.read',
    title: { en: 'Read a dashboard', zh: '查看仪表盘' },
    description: 'Read one Metabase dashboard by ID with its metadata and placed cards.',
    effect: 'read',
    input: z.strictObject({ id: numericId.describe('Dashboard ID') }),
    async run({ http, connection }, input) {
      const dashboard = await http.json(Dashboard, { path: 'api/dashboard/{id}', params: { id: input.id } })
      const cards = dashboard.dashcards ?? dashboard.ordered_cards ?? []
      const url = `${connection.baseUrl}/dashboard/${dashboard.id}`
      return {
        url,
        data: {
          id: dashboard.id,
          name: dashboard.name,
          description: clip(dashboard.description, 1_000),
          collectionId: dashboard.collection_id ?? null,
          archived: dashboard.archived ?? false,
          cards: cards.map(card => ({
            id: card.id,
            cardId: card.card_id ?? card.card?.id ?? null,
            name: card.card?.name ?? '',
            row: card.row ?? 0,
            col: card.col ?? 0,
            sizeX: card.size_x ?? 0,
            sizeY: card.size_y ?? 0,
          })),
          url,
        },
      }
    },
  }),
  operation({
    id: 'cards.read',
    title: { en: 'Read a question', zh: '查看问题' },
    description: 'Read the definition of one saved Metabase question (card), including display type, database ID, and native SQL if present.',
    effect: 'read',
    input: z.strictObject({ id: numericId.describe('Question (card) ID') }),
    async run({ http, connection }, input) {
      const card = await http.json(Card, { path: 'api/card/{id}', params: { id: input.id } })
      const url = `${connection.baseUrl}/question/${card.id}`
      return {
        url,
        data: {
          id: card.id,
          name: card.name,
          description: clip(card.description, 1_000),
          display: card.display ?? '',
          type: card.type ?? 'question',
          databaseId: card.database_id ?? card.dataset_query?.database ?? null,
          collectionId: card.collection_id ?? null,
          archived: card.archived ?? false,
          updatedAt: card.updated_at ?? '',
          queryType: card.dataset_query?.type ?? '',
          sql: clip(card.dataset_query?.native?.query, 8_000),
          url,
        },
      }
    },
  }),
  operation({
    id: 'cards.query',
    title: { en: 'Run a saved question', zh: '运行已保存的问题' },
    description: 'Execute a saved Metabase question (card) by ID and return its columns and rows.',
    effect: 'read',
    input: z.strictObject({
      id: numericId.describe('Question (card) ID'),
      parameters: z.array(z.strictObject({
        type: z.string().min(1),
        target: z.array(z.union([z.string(), z.number()])),
        value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]),
      })).optional().describe('Optional Metabase filter parameter values'),
    }),
    async run({ http, connection, maxItems }, input) {
      const result = await http.json(QueryResponse, {
        method: 'POST',
        path: 'api/card/{id}/query',
        params: { id: input.id },
        json: input.parameters === undefined ? {} : { parameters: input.parameters },
      })
      return formatQueryResult(result, maxItems, `${connection.baseUrl}/question/${input.id}`)
    },
  }),
  operation({
    id: 'dataset.query',
    title: { en: 'Run a native SQL query', zh: '执行原生 SQL 查询' },
    description: 'Run an ad-hoc native SQL query against one Metabase database and return its columns and rows. Metabase runs the text as it is, so it can also change data; saved questions (cards.query) need no approval.',
    // Metabase does not limit native SQL to reading: the database account decides what a statement may change.
    effect: 'write',
    preview: input => `Run SQL in Metabase database #${input.databaseId}\n\n${input.sql}`,
    input: z.strictObject({
      databaseId: numericId.describe('Target Metabase database ID'),
      sql: z.string().min(1).describe('Native SQL query to execute'),
    }),
    async run({ http, maxItems }, input) {
      const result = await http.json(QueryResponse, {
        method: 'POST',
        path: 'api/dataset',
        json: {
          database: input.databaseId,
          type: 'native',
          native: { query: input.sql, 'template-tags': {} },
        },
      })
      return formatQueryResult(result, maxItems)
    },
  }),
  operation({
    id: 'cards.create',
    title: { en: 'Create a question', zh: '新建问题' },
    description: 'Save a new native SQL question (card) in Metabase. Returns the new question ID and address.',
    effect: 'write',
    input: CreateCardInput,
    preview: input => [
      `Create Metabase question "${input.name}"`,
      `Database: #${input.databaseId}`,
      `Display: ${input.display}`,
      ...input.collectionId === undefined ? [] : [`Collection: #${input.collectionId}`],
      ...input.description === undefined ? [] : [`Description: ${input.description}`],
      '',
      input.sql,
    ].join('\n'),
    async run({ http, connection }, input) {
      const created = await http.json(Card, {
        method: 'POST',
        path: 'api/card',
        json: {
          name: input.name,
          type: 'question',
          display: input.display,
          dataset_query: {
            database: input.databaseId,
            type: 'native',
            native: { query: input.sql, 'template-tags': {} },
          },
          visualization_settings: {},
          ...input.description === undefined ? {} : { description: input.description },
          ...input.collectionId === undefined ? {} : { collection_id: input.collectionId },
        },
      })
      const url = `${connection.baseUrl}/question/${created.id}`
      return { url, data: { id: created.id, name: created.name, url } }
    },
  }),
  operation({
    id: 'cards.delete',
    title: { en: 'Delete a question', zh: '删除问题' },
    description: 'Permanently delete a saved Metabase question (card) by ID.',
    effect: 'delete',
    input: z.strictObject({ id: numericId.describe('Question (card) ID') }),
    preview: input => `Delete Metabase question #${input.id}`,
    async run({ http }, input) {
      await http.send({ method: 'DELETE', path: 'api/card/{id}', params: { id: input.id } })
      return { data: { id: input.id, deleted: true } }
    },
  }),
]

async function checkMetabase({ http }: AppContext): Promise<CheckResult> {
  const user = await http.json(CurrentUser, { path: 'api/user/current' })
  const account = user.email?.trim()
    || user.common_name?.trim()
    || [user.first_name, user.last_name].filter(Boolean).join(' ').trim()
    || `user-${user.id}`
  const propsResponse = await http.send({ path: 'api/session/properties', accept: [403, 404] })
  let version: string | undefined
  if (propsResponse.status >= 200 && propsResponse.status < 300) {
    try {
      const parsed = SessionProperties.safeParse(JSON.parse(propsResponse.text()))
      const tag = parsed.success ? parsed.data.version?.tag?.trim() : undefined
      if (tag !== undefined && tag !== '') version = tag
    } catch (error: unknown) {
      // Current user already confirmed sign-in; ignore non-JSON optional version properties.
      void error
    }
  }
  return {
    account,
    ...version === undefined ? {} : { version },
  }
}

const presentation: AppPresentation = {
  accent: '#509ee3',
  views: [
    {
      id: 'dashboards',
      title: { en: 'Dashboards', zh: '仪表盘' },
      operation: 'items.search',
      input: { models: ['dashboard'] },
      empty: { en: 'No dashboards', zh: '暂无仪表盘' },
    },
    {
      id: 'questions',
      title: { en: 'Questions', zh: '问题' },
      operation: 'items.search',
      input: { models: ['card'] },
      empty: { en: 'No saved questions', zh: '暂无已保存问题' },
    },
    {
      id: 'databases',
      title: { en: 'Databases', zh: '数据库' },
      operation: 'databases.list',
      input: {},
      empty: { en: 'No connected databases', zh: '暂无已连接数据库' },
    },
  ],
  results: {
    'items.search': { kind: 'items', title: 'name', details: ['model', 'description'], at: 'updatedAt' },
    'databases.list': { kind: 'items', title: 'name', details: ['engine', 'timezone'] },
    'collections.items': { kind: 'items', title: 'name', details: ['model', 'description'] },
    'dashboards.read': { kind: 'items', rows: 'cards', title: 'name', details: ['cardId'] },
    'cards.read': { kind: 'document', title: 'name', text: 'sql', format: 'code', url: 'url' },
    'cards.query': { kind: 'table', rows: 'rows' },
    'dataset.query': { kind: 'table', rows: 'rows' },
  },
  drafts: {
    'collections.create': { kind: 'entry', place: 'parentId', title: 'name', text: 'description' },
    'cards.create': { kind: 'entry', place: 'databaseId', title: 'name', text: 'sql', details: ['display', 'collectionId'] },
  },
}

/** The Metabase app. */
export const metabase = defineApp({
  id: 'metabase',
  name: 'Metabase',
  summary: { en: 'Questions, dashboards, collections, and SQL queries on your Metabase server', zh: '自有 Metabase 服务器上的问题、仪表盘、集合与 SQL 查询' },
  family: 'data',
  cost: 'free',
  mark: 'metabase',
  server: { kind: 'self-hosted', placeholder: 'https://metabase.example.com', defaultUrl: 'http://localhost:3000' },
  auth: [tokenAuth({
    header: 'x-api-key',
    prefix: '',
    helpPath: 'admin/settings/authentication/api-keys',
    help: {
      en: 'Open Admin settings › Authentication › API Keys in Metabase, create a key, and paste it here.',
      zh: '在 Metabase 中打开「管理设置 › 身份验证 › API 密钥」，创建密钥并粘贴到这里。',
    },
  })],
  operations,
  presentation,
  examples: [
    { en: 'Search for revenue dashboards and read the main one', zh: '搜索营收相关仪表盘并查看主仪表盘' },
    { en: 'Run saved question 42 and summarize the top rows', zh: '运行编号 42 的已保存问题并总结前几行结果' },
    { en: 'List all connected databases and save a weekly signup query', zh: '列出所有已连接数据库并保存每周注册量查询' },
  ],
  tested: 'REST API (documentation of December 2026)',
  check: checkMetabase,
})
