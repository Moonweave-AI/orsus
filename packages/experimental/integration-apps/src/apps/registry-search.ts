/** Public index searches and private watch summaries. The client never follows URLs from provider responses. */
import { clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppDefinition, AppHttp, LocalText, OperationDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { rateLimitedRead } from './rate-limited-read.ts'

const query = z.string().trim().min(1).max(200)
const cursor = z.string().min(1).max(1024).optional()
const offset = z.number().int().min(0).max(10_000).optional()
const name = z.string().min(1).max(512)
const short = (value: string | null | undefined): string => clip(value, 320)

function directory(spec: Pick<AppDefinition, 'name' | 'family' | 'summary' | 'server' | 'mark'> & {
  id: string
  accent: string
  sample?: string
  example: LocalText
  keyHelp?: LocalText
  read: OperationDefinition
}): AppDefinition {
  const { accent, read, sample, example, keyHelp, ...app } = spec
  const input: Record<string, string> = sample === undefined ? {} : { query: sample }
  return defineApp({
    ...app, cost: keyHelp && app.server.kind === 'fixed' ? 'own-account' : 'free',
    auth: [keyHelp ? tokenAuth({ header: 'x-api-key', help: keyHelp }) : noAuth()],
    operations: [read],
    examples: [
      sample === undefined ? read.title : { en: `Search ${app.name} for ${sample}`, zh: `在 ${app.name} 搜索 ${sample}` },
      example,
    ],
    presentation: {
      accent,
      views: [{
        id: 'overview', operation: read.id, input,
        title: sample === undefined ? read.title : { en: `${read.title.en} · ${sample}`, zh: `${read.title.zh} · ${sample}` },
        empty: { en: 'No matches', zh: '没有匹配项' },
      }],
      results: {
        [read.id]: sample === undefined
          ? { kind: 'items', title: 'title', details: ['id', 'state', 'from', 'to', 'difference'], at: 'lastChanged', state: {
            field: 'paused', values: {
              true: { label: { en: 'Paused', zh: '已暂停' }, tone: 'neutral' },
              false: { label: { en: 'Watching', zh: '监控中' }, tone: 'active' },
            },
          } }
          : { kind: 'items', title: 'title', details: ['id', 'version', 'detail'], url: 'url' },
      },
    },
    tested: 'Local HTTP fixtures',
    async check(context) {
      await read.run({ ...context, maxItems: 1 }, read.input.parse(input))
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const mcp = directory({
  id: 'mcp-registry', name: 'MCP Registry', family: 'automation', mark: 'modelcontextprotocol', accent: '#586377',
  server: { kind: 'fixed', url: 'https://registry.modelcontextprotocol.io' },
  summary: { en: 'Find published MCP servers and versions.', zh: '搜索已发布的 MCP 服务器及其版本。' },
  sample: 'github', example: { en: 'Find MCP servers for calendars', zh: '查找支持日历的 MCP 服务器' },
  read: operation({
    id: 'servers.search', effect: 'read', title: { en: 'Search servers', zh: '搜索服务器' },
    description: 'Search latest published MCP server metadata by name. Continue with nextCursor. Does not install or contact servers.',
    input: z.strictObject({ query, cursor }),
    async run({ http, maxItems }, input) {
      const limit = Math.min(maxItems, 10)
      const result = await http.json(z.object({
        metadata: z.object({ nextCursor: name.nullish() }),
        servers: z.array(z.object({ server: z.object({ name, version: name, description: z.string().nullish() }) })),
      }), { path: 'v0.1/servers', query: { search: input.query, cursor: input.cursor, version: 'latest', limit } })
      return {
        data: result.servers.slice(0, limit).map(({ server }) => ({
          id: server.name, title: server.name, version: server.version, detail: short(server.description),
          nextCursor: result.metadata.nextCursor ?? null,
        })),
        more: Boolean(result.metadata.nextCursor) || result.servers.length > limit,
      }
    },
  }),
})

const vsx = directory({
  id: 'open-vsx', name: 'Open VSX', family: 'code', accent: '#8d4cac',
  server: { kind: 'fixed', url: 'https://open-vsx.org' },
  summary: { en: 'Search editor extensions by name or topic.', zh: '按名称或主题查找编辑器扩展。' },
  sample: 'python', example: { en: 'List the names and versions of Rust extensions', zh: '列出 Rust 扩展的名称和版本' },
  read: operation({
    id: 'extensions.search', effect: 'read', title: { en: 'Search extensions', zh: '搜索扩展' },
    description: 'Search Open VSX metadata. Increase offset by the returned row count to continue. No packages are downloaded.',
    input: z.strictObject({ query, offset }),
    async run({ http, maxItems }, input) {
      const size = Math.min(maxItems, 10)
      const start = input.offset ?? 0
      const result = await http.json(z.object({
        totalSize: z.number().int().nonnegative(),
        extensions: z.array(z.object({
          namespace: name, name, version: name, displayName: z.string().nullish(), description: z.string().nullish(),
        })),
      }), { path: 'api/-/search', query: { query: input.query, size, offset: start } })
      const data = result.extensions.slice(0, size).map(item => ({
        id: `${item.namespace}.${item.name}`, title: short(item.displayName || item.name),
        version: item.version, detail: short(item.description),
        url: `https://open-vsx.org/extension/${encodeURIComponent(item.namespace)}/${encodeURIComponent(item.name)}`,
      }))
      return { data, more: result.extensions.length > size || result.totalSize > start + data.length }
    },
  }),
})

const wikidata = directory({
  id: 'wikidata', name: 'Wikidata', family: 'research', accent: '#397e52',
  server: { kind: 'fixed', url: 'https://www.wikidata.org' },
  summary: { en: 'Find item identifiers, labels and descriptions.', zh: '查找条目标识符、标签和描述。' },
  sample: 'water', example: { en: 'Look up Tokyo in Japanese on Wikidata', zh: '用日语查找维基数据中的东京条目' },
  read: operation({
    id: 'entities.search', effect: 'read', title: { en: 'Search items', zh: '搜索条目' },
    description: 'Find Wikidata items by label. Language defaults to en. Pass nextOffset as offset to continue.',
    input: z.strictObject({ query, offset, language: z.string().regex(/^[a-z]{2,3}(?:-[a-z0-9]{1,8}){0,2}$/u).optional() }),
    async run({ http, maxItems }, input) {
      const limit = Math.min(maxItems, 10)
      const language = input.language ?? 'en'
      const result = await http.json(z.object({
        success: z.literal(1), 'search-continue': z.number().int().nonnegative().optional(),
        search: z.array(z.object({ id: z.string().regex(/^Q[1-9]\d*$/u), label: z.string().nullish(), description: z.string().nullish() })),
      }), {
        path: 'w/api.php', headers: { 'user-agent': 'OrsusIntegration/1.0 (https://github.com/Moonweave-AI/orsus)' },
        query: {
          action: 'wbsearchentities', format: 'json', search: input.query, language, uselang: language, continue: input.offset, limit,
        },
      })
      return {
        data: result.search.slice(0, limit).map(item => ({
          id: item.id, title: short(item.label || item.id), detail: short(item.description),
          url: `https://www.wikidata.org/wiki/${item.id}`, nextOffset: result['search-continue'] ?? null,
        })),
        more: result['search-continue'] !== undefined || result.search.length > limit,
      }
    },
  }),
})

const archive = directory({
  id: 'internet-archive', name: 'Internet Archive', family: 'research', accent: '#534940',
  server: { kind: 'fixed', url: 'https://archive.org' },
  summary: { en: 'Search archived item titles and media types.', zh: '查找存档条目的标题和媒体类型。' },
  sample: 'water', example: { en: 'Find archived astronomy books', zh: '查找已存档的天文学书籍' },
  read: operation({
    id: 'items.search', effect: 'read', title: { en: 'Search catalog', zh: '搜索目录' },
    description: 'Search Internet Archive item metadata with advanced search syntax. Page numbers start at 1. No files are retrieved.',
    input: z.strictObject({ query, page: z.number().int().min(1).max(1000).optional() }),
    async run({ http, maxItems }, input) {
      const rows = Math.min(maxItems, 10)
      const { response } = await http.json(z.object({ response: z.object({
        numFound: z.number().int().nonnegative(), start: z.number().int().nonnegative(),
        docs: z.array(z.object({
          identifier: name, title: z.union([z.string(), z.array(z.string())]).nullish(), mediatype: name.nullish(),
        })),
      }) }), {
        path: 'advancedsearch.php',
        query: { q: input.query, 'fl[]': 'identifier,title,mediatype', rows, page: input.page ?? 1, output: 'json' },
      })
      const data = response.docs.slice(0, rows).map(item => ({
        id: item.identifier, title: short((Array.isArray(item.title) ? item.title[0] : item.title) || item.identifier),
        detail: item.mediatype ?? '', url: `https://archive.org/details/${encodeURIComponent(item.identifier)}`,
      }))
      return { data, more: response.docs.length > rows || response.start + data.length < response.numFound }
    },
  }),
})

const dataGov = directory({
  id: 'data-gov', name: 'Data.gov', family: 'data', accent: '#185584',
  server: { kind: 'fixed', url: 'https://api.gsa.gov' },
  summary: { en: 'Search the US public dataset catalog.', zh: '搜索美国公共数据集目录。' },
  keyHelp: { en: 'Paste an api.data.gov key for the Catalog API.', zh: '粘贴用于目录 API 的 api.data.gov 密钥。' },
  sample: 'water', example: { en: 'Find public air quality datasets', zh: '查找公开的空气质量数据集' },
  read: operation({
    id: 'datasets.search', effect: 'read', title: { en: 'Search datasets', zh: '搜索数据集' },
    description: 'Look up Data.gov catalog metadata. Continue with nextCursor. Does not open distributions.',
    input: z.strictObject({ query, cursor }),
    async run({ http, maxItems }, input) {
      const limit = Math.min(maxItems, 3)
      const result = await http.json(z.object({
        after: z.string().max(1024).nullish(),
        results: z.array(z.object({ slug: name, title: name, description: z.string().nullish() })),
      }), { path: 'technology/datagov/v4/search', query: { q: input.query, per_page: limit, after: input.cursor } })
      return {
        data: result.results.slice(0, limit).map(item => ({
          id: item.slug, title: item.title, detail: short(item.description), nextCursor: result.after || null,
          url: `https://catalog.data.gov/dataset/${encodeURIComponent(item.slug)}`,
        })),
        more: Boolean(result.after) || result.results.length > limit,
      }
    },
  }),
})

async function watchChanges(http: AppHttp, id: string) {
  const history = await http.json(z.record(z.string().regex(/^[1-9]\d{0,11}$/u), z.string().min(1)), {
    path: 'api/v1/watch/{id}/history', params: { id },
  })
  const times = Object.keys(history).map(Number).sort((a, b) => a - b)
  const from = times.at(-2) ?? null
  const to = times.at(-1) ?? null
  const row = { id, title: id, from, to }
  if (from === null || to === null) {
    return { data: [{ ...row, state: to === null ? 'empty' : 'baseline' }], more: false }
  }
  const response = await http.send({
    path: 'api/v1/watch/{id}/difference/{from}/{to}', params: { id, from, to },
    headers: { accept: 'text/plain' }, query: { format: 'text', changesOnly: true },
  })
  if (response.status !== 200 || response.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'text/plain') {
    throw new IntegrationError('Expected a text difference.', 'INTEGRATION_BAD_ANSWER', {
      problem: 'bad-answer', status: response.status,
    })
  }
  const text = response.text().trim()
  const difference = short(text)
  return { data: [{ ...row, state: text ? 'changed' : 'unchanged', difference }], more: difference !== text }
}

const changes = directory({
  id: 'changedetection', name: 'changedetection.io', family: 'monitoring', accent: '#197d7a',
  server: { kind: 'self-hosted', placeholder: 'https://changes.example.com' },
  summary: { en: 'List watches or compare the latest two snapshots of one watch.', zh: '列出已有监控或比较指定监控最近两次快照。' },
  keyHelp: { en: 'Use the API key in your changedetection.io settings.', zh: '粘贴 changedetection.io 设置中的 API 密钥。' },
  example: { en: 'Which watches changed most recently?', zh: '哪些监控项目最近发生了变化？' },
  read: operation({
    id: 'watches.list', effect: 'read', title: { en: 'List watches', zh: '列出监控项目' },
    description: 'List watches by latest change, optionally filtering titles by query. Or pass only watchId to read empty, baseline or latest text changes. Times are Unix seconds. No rechecks.',
    input: z.strictObject({ query: query.optional(), watchId: z.uuid().optional() })
      .refine(input => input.query === undefined || input.watchId === undefined),
    async run({ http: client, maxItems }, input) {
      const http = rateLimitedRead(client)
      if (input.watchId) return watchChanges(http, input.watchId)
      const time = z.number().nonnegative().nullish()
      const watches = await http.json(z.record(z.uuid(), z.object({
        title: z.string().nullish(), page_title: z.string().nullish(), paused: z.boolean(), last_checked: time, last_changed: time,
      })), { path: 'api/v1/watch' })
      const term = input.query?.toLowerCase()
      const matches = Object.entries(watches).map(([id, watch]) => ({
        id, title: short(watch.title || watch.page_title || id), paused: watch.paused,
        lastChecked: watch.last_checked ?? null, lastChanged: watch.last_changed ?? null,
      })).filter(row => !term || row.title.toLowerCase().includes(term))
        .sort((a, b) => (b.lastChanged ?? 0) - (a.lastChanged ?? 0))
      return { data: matches.slice(0, maxItems), more: matches.length > maxItems }
    },
  }),
})

/** Read-only catalog operations and watch metadata. */
export const registrySearchApps: AppDefinition[] = [mcp, vsx, wikidata, archive, dataGov, changes]
