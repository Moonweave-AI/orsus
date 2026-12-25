/**
 * SearXNG private metasearch over `/search?format=json`, `/autocompleter`, `/config`, and `/healthz`.
 * @module
 */

import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import type { AppContext, AppHttp, CheckResult, OperationDefinition, PageStyle } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const SearchResultItem = z.object({
  url: z.string(),
  title: z.string(),
  content: z.string().nullish(),
  engine: z.string().nullish(),
  engines: z.array(z.string()).nullish(),
  category: z.string().nullish(),
  publishedDate: z.string().nullish(),
  score: z.number().nullish(),
  img_src: z.string().nullish(),
  thumbnail_src: z.string().nullish(),
  resolution: z.string().nullish(),
})

const Infobox = z.object({
  infobox: z.string(),
  content: z.string().nullish(),
  engine: z.string().nullish(),
  urls: z.array(z.object({ title: z.string().nullish(), url: z.string() })).nullish(),
})

const AnswerItem = z.union([
  z.string(),
  z.object({ answer: z.string(), url: z.string().nullish() }),
])

const SearchResponse = z.object({
  query: z.string(),
  number_of_results: z.number().nullish(),
  results: z.array(SearchResultItem),
  answers: z.array(AnswerItem).nullish(),
  infoboxes: z.array(Infobox).nullish(),
  suggestions: z.array(z.string()).nullish(),
})

const EngineConfig = z.object({
  name: z.string(),
  shortcut: z.string().nullish(),
  enabled: z.boolean().nullish(),
  categories: z.array(z.string()).nullish(),
})

const InstanceConfig = z.object({
  instance_name: z.string().nullish(),
  version: z.string().nullish(),
  categories: z.array(z.string()).default([]),
  engines: z.array(EngineConfig).default([]),
  locales: z.record(z.string(), z.string()).nullish(),
  autocomplete: z.union([z.string(), z.boolean()]).nullish(),
  safe_search: z.number().nullish(),
})

const AutocompleteResponse = z.tuple([z.string(), z.array(z.string())]).rest(z.unknown())

const timeRange = z.enum(['day', 'week', 'month', 'year']).optional().describe('Restrict results by publication age')
const safeSearch = z.union([z.literal(0), z.literal(1), z.literal(2)]).optional().describe('Safe search level: 0 none, 1 moderate, 2 strict')

function searchPaging(startPage: number): PageStyle {
  let page = startPage
  return {
    kind: 'cursor',
    parameter: 'pageno',
    read: (body) => {
      const parsed = SearchResponse.parse(body)
      if (parsed.results.length === 0) return undefined
      page += 1
      return String(page)
    },
  }
}

function formatAnswer(item: z.infer<typeof AnswerItem>): string {
  return typeof item === 'string' ? clip(item, 500) : clip(item.answer, 500)
}

function searchCategory(
  http: AppHttp,
  categories: 'news' | 'images',
  query: Readonly<Record<string, string | number | undefined>>,
  maxItems: number,
) {
  return http.list(
    body => SearchResponse.parse(body).results,
    {
      path: 'search',
      query: { ...query, format: 'json', categories, pageno: 1 },
    },
    searchPaging(1),
    maxItems,
  )
}

const operations: readonly OperationDefinition[] = [
  operation({
    id: 'web.search',
    title: { en: 'Search the web', zh: '搜索网页' },
    description: 'Run a SearXNG search across configured engines and pages with format=json. Returns ranked results, answers, infoboxes, and suggestions.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('Search query text'),
      categories: z.array(z.string().min(1)).optional().describe('Categories to search, such as general, it, or science'),
      engines: z.array(z.string().min(1)).optional().describe('Specific engines to query, such as duckduckgo or wikipedia'),
      language: z.string().min(1).optional().describe('Language code, such as en, en-US, zh, or all'),
      timeRange,
      safeSearch,
      page: z.number().int().positive().default(1).describe('Starting page number'),
    }),
    async run({ http, maxItems }, input) {
      let answers: string[] = []
      let infoboxes: { title: string; content: string; url: string }[] = []
      let suggestions: string[] = []
      let capturedMeta = false
      const { items, more } = await http.list(
        (body) => {
          const parsed = SearchResponse.parse(body)
          if (!capturedMeta) {
            capturedMeta = true
            answers = (parsed.answers ?? []).map(formatAnswer)
            infoboxes = (parsed.infoboxes ?? []).slice(0, 3).map(box => ({
              title: box.infobox,
              content: clip(box.content, 1_000),
              url: box.urls?.[0]?.url ?? '',
            }))
            suggestions = (parsed.suggestions ?? []).slice(0, 10)
          }
          return parsed.results
        },
        {
          path: 'search',
          query: {
            q: input.query,
            format: 'json',
            pageno: input.page,
            categories: input.categories === undefined || input.categories.length === 0 ? undefined : input.categories.join(','),
            engines: input.engines === undefined || input.engines.length === 0 ? undefined : input.engines.join(','),
            language: input.language,
            time_range: input.timeRange,
            safesearch: input.safeSearch,
          },
        },
        searchPaging(input.page),
        maxItems,
      )
      return {
        more,
        data: {
          query: input.query,
          answers,
          infoboxes,
          suggestions,
          results: items.map(item => ({
            title: item.title,
            url: item.url,
            content: clip(item.content, 600),
            engine: item.engine ?? '',
            engines: item.engines ?? [],
            category: item.category ?? '',
            publishedDate: item.publishedDate ?? '',
            score: item.score ?? null,
          })),
        },
      }
    },
  }),
  operation({
    id: 'news.search',
    title: { en: 'Search news', zh: '搜索新闻' },
    description: 'Search the SearXNG news category across pages. Returns article titles, addresses, snippets, dates, and source engines.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('News search query'),
      timeRange: z.enum(['day', 'week', 'month', 'year']).default('week').describe('Recency window'),
      language: z.string().min(1).optional().describe('Language code, such as en or zh'),
      safeSearch,
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await searchCategory(http, 'news', {
        q: input.query,
        time_range: input.timeRange,
        language: input.language,
        safesearch: input.safeSearch,
      }, maxItems)
      return {
        more,
        data: items.map(item => ({
          title: item.title,
          url: item.url,
          content: clip(item.content, 500),
          publishedDate: item.publishedDate ?? '',
          engine: item.engine ?? '',
          engines: item.engines ?? [],
        })),
      }
    },
  }),
  operation({
    id: 'images.search',
    title: { en: 'Search images', zh: '搜索图片' },
    description: 'Search the SearXNG images category across pages. Returns titles, page addresses, image addresses, thumbnails, and resolutions.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('Image search query'),
      language: z.string().min(1).optional().describe('Language code'),
      timeRange,
      safeSearch,
    }),
    async run({ http, maxItems }, input) {
      const { items, more } = await searchCategory(http, 'images', {
        q: input.query,
        language: input.language,
        time_range: input.timeRange,
        safesearch: input.safeSearch,
      }, maxItems)
      return {
        more,
        data: items.map(item => ({
          title: item.title,
          url: item.url,
          imageUrl: item.img_src ?? '',
          thumbnailUrl: item.thumbnail_src ?? '',
          resolution: item.resolution ?? '',
          engine: item.engine ?? '',
        })),
      }
    },
  }),
  operation({
    id: 'suggestions.list',
    title: { en: 'Get search suggestions', zh: '获取搜索建议' },
    description: 'Fetch query autocomplete suggestions from the SearXNG /autocompleter endpoint.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().min(1).describe('Partial search query to autocomplete'),
    }),
    async run({ http, maxItems }, input) {
      const [echo, suggestions] = await http.json(AutocompleteResponse, {
        path: 'autocompleter',
        query: { q: input.query },
      })
      return {
        more: suggestions.length > maxItems,
        data: { query: echo, suggestions: suggestions.slice(0, maxItems) },
      }
    },
  }),
  operation({
    id: 'instance.config',
    title: { en: 'Read instance configuration', zh: '读取实例配置' },
    description: 'Read public SearXNG capabilities from /config, including version, categories, engines, autocomplete provider, and safe search level.',
    effect: 'read',
    input: z.strictObject({
      enabledOnly: z.boolean().default(true).describe('Only list enabled search engines'),
    }),
    async run({ http, maxItems }, input) {
      const config = await http.json(InstanceConfig, { path: 'config' })
      const engines = input.enabledOnly ? config.engines.filter(engine => engine.enabled !== false) : config.engines
      return {
        more: engines.length > maxItems,
        data: {
          instanceName: config.instance_name ?? 'SearXNG',
          version: config.version ?? '',
          categories: config.categories,
          autocomplete: typeof config.autocomplete === 'string' ? config.autocomplete : '',
          safeSearch: config.safe_search ?? 0,
          engines: engines.slice(0, maxItems).map(engine => ({
            name: engine.name,
            shortcut: engine.shortcut ?? '',
            enabled: engine.enabled ?? true,
            categories: engine.categories ?? [],
          })),
        },
      }
    },
  }),
  operation({
    id: 'instance.health',
    title: { en: 'Check instance health', zh: '检查实例健康状态' },
    description: 'Check whether the SearXNG web server responds as healthy on /healthz.',
    effect: 'read',
    input: z.strictObject({}),
    async run({ http }) {
      const response = await http.send({ path: 'healthz', headers: { accept: 'text/plain' } })
      return {
        data: {
          healthy: response.status >= 200 && response.status < 300,
          status: response.status,
          message: clip(response.text().trim(), 200),
        },
      }
    },
  }),
]

async function checkSearxng({ http, connection }: AppContext): Promise<CheckResult> {
  const config = await http.json(InstanceConfig, { path: 'config' })
  const name = config.instance_name?.trim() || new URL(connection.baseUrl).host
  const version = config.version?.trim()
  const enabled = config.engines.filter(engine => engine.enabled !== false).length
  return {
    account: name,
    ...version === undefined || version === '' ? {} : { version },
    detail: { en: `${enabled} engines`, zh: `${enabled} 个搜索引擎` },
  }
}

const presentation: AppPresentation = {
  accent: '#3050ff',
  views: [
    {
      id: 'engines',
      title: { en: 'Engines', zh: '搜索引擎' },
      operation: 'instance.config',
      input: { enabledOnly: true },
      empty: { en: 'No enabled engines', zh: '没有启用的搜索引擎' },
    },
    {
      id: 'health',
      title: { en: 'Health', zh: '实例状态' },
      operation: 'instance.health',
      input: {},
      empty: { en: 'No health status', zh: '无实例状态信息' },
    },
  ],
  results: {
    'web.search': { kind: 'items', rows: 'results', title: 'title', details: ['engine', 'content'], at: 'publishedDate', url: 'url' },
    'news.search': { kind: 'items', title: 'title', details: ['engine', 'content'], at: 'publishedDate', url: 'url' },
    'images.search': { kind: 'items', title: 'title', details: ['resolution', 'engine'], url: 'url' },
    'suggestions.list': {
      kind: 'table',
      columns: [
        { field: 'query', label: { en: 'Query', zh: '查询词' } },
        { field: 'suggestions', label: { en: 'Suggestions', zh: '搜索建议' } },
      ],
    },
    'instance.config': { kind: 'items', rows: 'engines', title: 'name', details: ['shortcut'], tags: 'categories' },
    'instance.health': {
      kind: 'table',
      columns: [
        { field: 'healthy', label: { en: 'Healthy', zh: '健康' } },
        { field: 'status', label: { en: 'Status', zh: '状态码' } },
        { field: 'message', label: { en: 'Message', zh: '消息' } },
      ],
    },
  },
}

/** The SearXNG app. */
export const searxng = defineApp({
  id: 'searxng',
  name: 'SearXNG',
  summary: { en: 'Private metasearch combining web, news, and image engines on your own server', zh: '自有服务器上的隐私聚合搜索，汇总网页、新闻与图片引擎' },
  family: 'search',
  cost: 'free',
  mark: 'searxng',
  server: { kind: 'self-hosted', placeholder: 'https://search.example.com', defaultUrl: 'http://localhost:8080' },
  auth: [
    noAuth(),
    basicAuth({
      password: { key: 'password', label: { en: 'Password', zh: '密码' }, kind: 'secret' },
      help: {
        en: 'Enter the HTTP Basic user name and password when your SearXNG server sits behind a private proxy.',
        zh: '当 SearXNG 实例位于需要身份验证的代理之后时，输入 HTTP Basic 用户名和密码。',
      },
    }),
  ],
  operations,
  presentation,
  examples: [
    { en: 'Search for the latest PostgreSQL release notes', zh: '搜索最新的 PostgreSQL 发布说明' },
    { en: 'Find news from this week about WebAssembly', zh: '查找本周关于 WebAssembly 的新闻' },
    { en: 'Check which search categories and engines this instance enables', zh: '查看这个实例启用了哪些搜索分类和引擎' },
  ],
  tested: 'SearXNG 2026.12.23+83df62b08',
  check: checkSearxng,
})
