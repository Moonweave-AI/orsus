/** Read-only economic observations, public filings, policy documents and global news coverage. */
import { noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, AuthMethod, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { rateLimitedRead } from './rate-limited-read.ts'
import { publicRead } from './public-read.ts'
import { collectionApp } from './collection.ts'

const query = z.string().trim().min(1).max(250)
const code = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u)
const country = z.string().regex(/^[A-Z]{3}$/u)
const table = { kind: 'table' } as const
const articleView = { kind: 'items', title: 'title', url: 'url', at: 'date' } as const
const fixed = (url: string) => ({ kind: 'fixed' as const, url })

function invalid(local: LocalText): never {
  throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
}

const bank = collectionApp({
  id: 'world-bank', name: 'World Bank', family: 'data', accent: '#0079C1', cost: 'free',
  server: fixed('https://api.worldbank.org'), auth: [noAuth()], tested: 'Indicators API v2',
  summary: { en: 'Annual development indicators by economy and year.', zh: '按经济体和年份查询发展指标。' },
  example: { en: 'Compare GDP in Japan in 2019 and 2020', zh: '比较日本 2019 年和 2020 年的 GDP' },
  list: {
    id: 'indicators.list', title: { en: 'Development indicators', zh: '发展指标' }, view: table,
    description: 'List the first page of World Bank indicator IDs, names and source datasets.',
    async read({ http, maxItems }) {
      const [, rows] = await publicRead(http, 'World Bank', z.tuple([z.object({}), z.array(z.object({
        id: z.string(), name: z.string(), source: z.object({ value: z.string() }),
      }))]), { path: 'v2/indicator', query: { format: 'json', per_page: Math.min(maxItems + 1, 100) } })
      return rows.map(row => ({ id: row.id, name: row.name, source: row.source.value }))
    },
  },
  extra: [operation({
    id: 'indicators.read', title: { en: 'Annual observations', zh: '年度数据' }, effect: 'read',
    description: 'Read annual World Bank data for an ISO3 economy such as JPN or WLD and an indicator such as NY.GDP.MKTP.CD.',
    input: z.strictObject({
      country, indicator: code, from: z.number().int().min(1000).max(9999), to: z.number().int().min(1000).max(9999),
    }),
    async run({ http, maxItems }, { from, to, ...params }) {
      if (from > to) invalid({ en: 'Enter the earlier year first.', zh: '起始年份不能晚于结束年份。' })
      const [meta, data] = await publicRead(http, 'World Bank', z.tuple([z.object({ total: z.number() }), z.array(z.object({
        indicator: z.object({ value: z.string() }), date: z.string(), value: z.number().nullable(), unit: z.string().nullish(),
      })).nullable()]), {
        path: 'v2/country/{country}/indicator/{indicator}', params,
        query: { format: 'json', per_page: Math.min(maxItems, 100), date: `${from}:${to}` },
      })
      const rows = (data ?? []).slice(0, maxItems).map(row => ({
        ...params, name: row.indicator.value, year: row.date, value: row.value, unit: row.unit ?? '',
      }))
      return { data: rows, more: meta.total > rows.length, url: 'https://data.worldbank.org/indicator/' + params.indicator }
    },
  })],
  results: { 'indicators.read': table },
})

const imf = collectionApp({
  id: 'imf', name: 'IMF DataMapper', family: 'data', accent: '#215D98', cost: 'free',
  server: fixed('https://www.imf.org/external/datamapper/api/v1'), auth: [noAuth()], tested: 'DataMapper API v1',
  summary: { en: 'Search IMF indicators and read annual series.', zh: '搜索国际货币基金组织指标并读取年度数据。' },
  example: { en: 'Read real GDP growth for the US from the IMF', zh: '读取 IMF 的美国实际 GDP 增长率' },
  list: {
    id: 'indicators.list', title: { en: 'IMF indicators', zh: 'IMF 指标' }, view: table,
    description: 'List IMF DataMapper indicators with IDs and units.',
    read: context => imfIndicators(context, ''),
  },
  extra: [
    operation({
      id: 'indicators.search', title: { en: 'Find indicators', zh: '查找指标' }, effect: 'read',
      description: 'Find IMF indicator codes by matching a phrase in their English labels or codes.', input: z.strictObject({ query }),
      async run(context, input) {
        const rows = await imfIndicators(context, input.query)
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      },
    }),
    operation({
      id: 'indicators.read', title: { en: 'Annual series', zh: '年度序列' }, effect: 'read',
      description: 'Read one IMF indicator such as NGDP_RPCH for a country code such as USA. Data can include projections.',
      input: z.strictObject({ country, indicator: code, year: z.number().int().min(1000).max(9999).optional() }),
      async run({ http, maxItems }, { year, ...params }) {
        const { values } = await publicRead(http, 'IMF DataMapper', z.object({
          values: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.number().nullable()))),
        }), { path: '{indicator}/{country}', params, query: { periods: year } })
        const rows = Object.entries(values[params.indicator]?.[params.country] ?? {})
          .filter(([key]) => year === undefined || key === String(year))
          .sort(([a], [b]) => b.localeCompare(a)).map(([period, value]) => ({ ...params, year: period, value }))
        return { data: rows.slice(0, maxItems), more: rows.length > maxItems }
      },
    }),
  ],
  results: { 'indicators.search': table, 'indicators.read': table },
})

async function imfIndicators({ http }: AppContext, text: string) {
  const { indicators } = await publicRead(http, 'IMF DataMapper', z.object({
    indicators: z.record(z.string(), z.object({ label: z.string(), unit: z.string().nullish() })),
  }), { path: 'indicators' })
  return Object.entries(indicators).filter(([id, item]) => (id + ' ' + item.label).toLowerCase().includes(text.toLowerCase()))
    .map(([id, item]) => ({ id, name: item.label, unit: item.unit ?? '' }))
}

const fredAuth: AuthMethod = {
  id: 'key', kind: 'fields', label: { en: 'API key', zh: 'API 密钥' },
  fields: [{ key: 'key', kind: 'secret', label: { en: 'FRED API key', zh: 'FRED API 密钥' } }],
  help: { en: 'Register for your own API key at fred.stlouisfed.org.', zh: '在 fred.stlouisfed.org 注册自己的 API 密钥。' },
  authorize(request, values) {
    const url = new URL(request.url)
    const key = values['key']?.trim()
    if (!key || url.origin !== 'https://api.stlouisfed.org') {
      invalid({ en: 'Use your own key with the FRED API server.', zh: '请使用自己的密钥连接 FRED API 服务器。' })
    }
    url.searchParams.set('api_key', key)
    return { ...request, url: url.href }
  },
}
async function observations({ http, maxItems }: AppContext, series: string, start?: string, end?: string) {
  const { observations: rows } = await http.json(z.object({
    observations: z.array(z.object({ date: z.string(), value: z.string() })),
  }), { path: 'fred/series/observations', query: {
    series_id: series, observation_start: start, observation_end: end,
    limit: Math.min(maxItems + 1, 100000), sort_order: 'desc', file_type: 'json',
  } })
  return rows.map(item => ({ series, date: item.date, value: item.value === '.' ? null : item.value }))
}

const fred = collectionApp({
  id: 'fred', name: 'FRED', family: 'data', accent: '#314E71', cost: 'own-account',
  server: fixed('https://api.stlouisfed.org'), auth: [fredAuth], tested: 'FRED API v1',
  summary: {
    en: 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.',
    zh: '本产品使用 FRED® API，未经圣路易斯联邦储备银行认可或认证。',
  },
  example: { en: 'Search FRED for unemployment rates', zh: '在 FRED 中搜索失业率序列' },
  list: {
    id: 'rates.latest', title: { en: 'Effective federal funds rate', zh: '联邦基金有效利率' }, view: table,
    description: 'Read recent monthly FEDFUNDS observations, in percent.', read: context => observations(context, 'FEDFUNDS'),
  },
  extra: [
    operation({
      id: 'series.search', title: { en: 'Search series', zh: '搜索序列' }, effect: 'read',
      description: 'Search FRED series by keyword and return IDs, titles, frequency and units.', input: z.strictObject({ query }),
      async run({ http, maxItems }, input) {
        const { seriess, count } = await http.json(z.object({
          count: z.number(), seriess: z.array(z.object({ id: z.string(), title: z.string(), units: z.string(), frequency: z.string() })),
        }), { path: 'fred/series/search', query: { search_text: input.query, limit: Math.min(1000, maxItems), file_type: 'json' } })
        return { data: seriess.slice(0, maxItems), more: count > Math.min(1000, maxItems) }
      },
    }),
    operation({
      id: 'series.read', title: { en: 'Read observations', zh: '读取观测值' }, effect: 'read',
      description: 'Read FRED observations newest first. Values preserve source decimals as strings. Missing values are null.',
      input: z.strictObject({ series: code, start: z.iso.date().optional(), end: z.iso.date().optional() }),
      async run(context, { series, start, end }) {
        if (start && end && start > end) invalid({ en: 'Enter the earlier date first.', zh: '起始日期不能晚于结束日期。' })
        const rows = await observations(context, series, start, end)
        return {
          data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems, url: 'https://fred.stlouisfed.org/series/' + series,
        }
      },
    }),
  ],
  results: { 'series.search': table, 'series.read': table },
})

async function documents({ http, maxItems }: AppContext, term?: string, page = 1) {
  const result = await http.json(z.object({
    results: z.array(z.object({
      document_number: z.string(), title: z.string(), type: z.string(), publication_date: z.string(), html_url: z.string(),
    })), total_pages: z.number(),
  }), { path: 'api/v1/documents.json', query: {
    'conditions[term]': term, order: 'newest', page, per_page: Math.min(maxItems, 100),
  } })
  return {
    data: result.results.slice(0, maxItems).map(row => ({
      title: row.title, number: row.document_number, date: row.publication_date, type: row.type, url: row.html_url,
    })),
    more: page < result.total_pages,
  }
}
const register = collectionApp({
  id: 'federal-register', name: 'Federal Register', family: 'data', accent: '#35516E', cost: 'free',
  server: fixed('https://www.federalregister.gov'), auth: [noAuth()], tested: 'Federal Register API v1',
  summary: { en: 'Search US agency notices, proposed rules and rules.', zh: '检索美国机构公告、拟议规则与规则。' },
  example: { en: 'Find the latest notices about climate', zh: '查找近期与气候相关的公告' },
  list: {
    id: 'documents.latest', title: { en: 'Latest documents', zh: '最新文件' }, view: articleView,
    description: 'Read the latest Federal Register documents and publication dates.',
    read: async context => (await documents(context)).data,
  },
  extra: [operation({
    id: 'documents.search', title: { en: 'Search documents', zh: '搜索文件' }, effect: 'read',
    description: 'Search Federal Register document text, newest first. Page numbering begins at 1.',
    input: z.strictObject({ query, page: z.number().int().positive().default(1) }),
    run: (context, input) => documents(context, input.query, input.page),
  })],
  results: { 'documents.search': articleView },
})

function paced(method: AuthMethod, interval: number): AuthMethod {
  let next = 0
  return {
    ...method,
    authorize(request, values) {
      const now = performance.now()
      if (now < next) throw new IntegrationError('Please wait before the next public data request.', 'INTEGRATION_FAILED', {
        problem: 'rate-limited', retryAfterMs: Math.ceil(next - now),
      })
      const signed = method.authorize(request, values)
      next = now + interval
      return signed
    },
  }
}

const cik = z.string().regex(/^(?!0+$)\d{1,10}$/u)
const secAuth = paced({
  id: 'contact', kind: 'fields', label: { en: 'EDGAR access', zh: 'EDGAR 访问' },
  fields: [
    { key: 'organization', kind: 'text', label: { en: 'Organization (ASCII)', zh: '机构名称（英文）' } },
    { key: 'email', kind: 'secret', label: { en: 'Contact email', zh: '联系邮箱' } },
    { key: 'cik', kind: 'text', label: { en: 'Default issuer CIK', zh: '默认公司 CIK' } },
  ],
  help: {
    en: 'SEC requires your real organization and contact email in the User-Agent. Enter one numeric issuer CIK for the overview.',
    zh: 'SEC 要求在 User-Agent 中提供真实机构名和联系邮箱。请输入一个数字 CIK 用于概览。',
  },
  authorize(request, values) {
    const organization = values['organization']?.trim()
    const email = values['email']?.trim()
    if (!organization || !/^[ -~]+$/u.test(organization) || !z.email().safeParse(email).success) {
      invalid({ en: 'Enter an ASCII organization name and valid email.', zh: '请输入英文机构名和有效邮箱。' })
    }
    return { ...request, headers: { ...request.headers, 'user-agent': `${organization} Orsus ${email}` } }
  },
}, 110)

async function filings(context: AppContext, issuer?: string, form?: string) {
  const id = cik.safeParse(issuer ?? context.secret('cik')?.trim())
  if (!id.success) invalid({ en: 'Enter a 1–10 digit issuer CIK.', zh: '请输入 1 至 10 位公司 CIK。' })
  const padded = id.data.padStart(10, '0')
  const { name, filings: { recent } } = await context.http.json(z.object({
    name: z.string(), filings: z.object({ recent: z.object({
      form: z.array(z.string()), accessionNumber: z.array(z.string().regex(/^\d{10}-\d{2}-\d{6}$/u)),
      filingDate: z.array(z.string()), primaryDocument: z.array(z.string()),
    }).refine(row => Object.values(row).every(field => field.length === row.form.length)) }),
  }), { path: 'submissions/CIK{cik}.json', params: { cik: padded } })
  return recent.accessionNumber.flatMap((accession, index) => {
    const type = recent.form[index]
    if (form && type !== form) return []
    const folder = `https://www.sec.gov/Archives/edgar/data/${Number(padded)}/${accession.replaceAll('-', '')}/`
    return [{
      title: `${name} · ${type}`, cik: padded, accession, date: recent.filingDate[index] ?? '',
      document: recent.primaryDocument[index] ?? '', url: folder + accession + '-index.html',
    }]
  })
}
const sec = collectionApp({
  id: 'sec-edgar', name: 'SEC EDGAR', family: 'data', accent: '#265480', cost: 'free',
  server: fixed('https://data.sec.gov'), auth: [secAuth], tested: 'EDGAR submissions JSON',
  summary: { en: 'Recent company disclosures by CIK and form.', zh: '按公司 CIK 和表格类型查询近期披露。' },
  example: { en: 'List recent 10-K filings for CIK 320193', zh: '列出 CIK 320193 的近期 10-K 报告' },
  list: {
    id: 'filings.latest', title: { en: 'Recent filings', zh: '近期披露' }, view: articleView,
    description: 'Read recent disclosures for the configured issuer.', read: context => filings(context),
  },
  extra: [operation({
    id: 'filings.search', title: { en: 'Find filings', zh: '查找披露文件' }, effect: 'read',
    description: 'Find recent filings by numeric company CIK and optional exact SEC form, e.g. 10-K. Returns filing index URLs.',
    input: z.strictObject({ cik, form: z.string().trim().min(1).optional() }),
    async run(context, input) {
      const rows = await filings(context, input.cik, input.form)
      return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
    },
  })],
  results: { 'filings.search': articleView },
})

const gdeltInput = z.strictObject({
  query, timespan: z.enum(['24h', '7d', '30d']).default('24h'),
  sourceLanguage: z.string().trim().regex(/^[A-Za-z]{3,40}$/u).optional(),
  sourceCountry: z.string().trim().regex(/^[A-Za-z]{2,60}$/u).optional(),
})
const modes = { total: 'TimelineVol', language: 'TimelineLang', country: 'TimelineSourceCountry' } as const
function newsQuery({ query, timespan, sourceLanguage, sourceCountry }: z.infer<typeof gdeltInput>) {
  const terms = [query]
  if (sourceLanguage) terms.push(`sourcelang:${sourceLanguage}`)
  if (sourceCountry) terms.push(`sourcecountry:${sourceCountry}`)
  return { query: terms.join(' '), timespan, format: 'json' }
}
const gdeltPath = 'api/v2/doc/doc'
async function news({ http, maxItems }: AppContext, input: z.infer<typeof gdeltInput>) {
  const { articles } = await publicRead(rateLimitedRead(http), 'GDELT', z.object({ articles: z.array(z.object({
    title: z.string(), url: z.httpUrl(), seendate: z.string(), language: z.string(), sourcecountry: z.string(),
  })) }), {
    path: gdeltPath, query: { ...newsQuery(input), mode: 'ArtList', sort: 'DateDesc', maxrecords: Math.min(maxItems + 1, 250) },
  })
  return articles.map(row => ({ title: row.title, url: row.url, date: row.seendate, country: row.sourcecountry, language: row.language }))
}
const gdelt = collectionApp({
  id: 'gdelt', name: 'GDELT', family: 'feeds', accent: '#176A90', cost: 'free',
  server: fixed('https://api.gdeltproject.org'), auth: [paced(noAuth(), 5000)], tested: 'GDELT DOC 2.0',
  summary: { en: 'Search global news and track coverage by language or source country.', zh: '检索全球新闻，按语种或媒体所在国跟踪报道占比。' },
  example: { en: 'Track climate coverage over the past week', zh: '跟踪过去一周的气候报道占比' },
  list: {
    id: 'articles.latest', title: { en: 'Climate news · 24 hours', zh: '近 24 小时气候新闻' }, view: articleView,
    description: 'List recent news links matching climate in the past 24 hours.',
    read: context => news(context, { query: 'climate', timespan: '24h' }),
  },
  extra: [
    operation({
      id: 'articles.search', title: { en: 'Find news', zh: '查找新闻' }, effect: 'read', input: gdeltInput,
      description: 'Find global news links by English topic. Optional sourceLanguage (Spanish) and sourceCountry (Mexico) use compact names.',
      async run(context, input) {
        const rows = await news(context, input)
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      },
    }),
    operation({
      id: 'coverage.timeline', title: { en: 'Coverage share', zh: '报道占比' }, effect: 'read',
      input: gdeltInput.extend({ groupBy: z.enum(['total', 'language', 'country']).default('total') }),
      description: 'Read coverage percentages by English topic. Group by language or publisher country. Filters use compact names, e.g. Spanish, Mexico.',
      async run({ http, maxItems }, input) {
        const { timeline } = await publicRead(rateLimitedRead(http), 'GDELT', z.object({ timeline: z.array(z.object({
          series: input.groupBy === 'total' ? z.string().optional() : z.string().trim().min(1).max(128),
          data: z.array(z.object({ date: z.string().min(1), value: z.number() })),
        })) }), { path: gdeltPath, query: { ...newsQuery(input), mode: modes[input.groupBy] } })
        const rows = timeline.flatMap(series => series.data.map(row => ({
          date: row.date, percent: row.value,
          ...input.groupBy === 'total' || series.series === undefined ? {} : { [input.groupBy]: series.series },
        }))).sort((a, b) => a.date.localeCompare(b.date))
        return { data: rows.slice(-maxItems), more: rows.length > maxItems }
      },
    }),
  ],
  results: { 'articles.search': articleView, 'coverage.timeline': table },
})

/** Fixed-origin public data readers. */
export const publicDataApps: AppDefinition[] = [bank, imf, fred, register, sec, gdelt]
