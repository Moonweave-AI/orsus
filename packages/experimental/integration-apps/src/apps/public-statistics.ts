/** Public macroeconomic observations, government publications and legal documents from fixed official endpoints. */
import { noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { collectionApp } from './collection.ts'

const text = z.string().trim().min(1).max(200)
const year = z.number().int().min(1000).max(9999)
const page = z.number().int().positive().default(1)
// The SDMX and SPARQL endpoints negotiate their own media types. The format parameter selects JSON.
const negotiate = { accept: '*/*' }
const table = { kind: 'table' } as const
const publication = { kind: 'items', title: 'title', url: 'url', at: 'date' } as const
const fixed = (url: string) => ({ kind: 'fixed' as const, url })
const open = { family: 'data', cost: 'free', auth: [noAuth()] } as const

function unexpected(): never {
  throw new IntegrationError('The public data response is incomplete or has changed.', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
}

function limited<T>(rows: T[], limit: number) {
  return { data: rows.slice(0, limit), more: rows.length > limit }
}

const dimension = z.object({ id: z.string(), values: z.array(z.object({ id: z.string() })) })
const gdpData = z.object({ data: z.object({
  structure: z.object({
    dimensions: z.object({ observation: z.array(dimension) }),
    attributes: z.object({ observation: z.array(dimension) }),
  }),
  dataSets: z.array(z.object({ observations: z.record(z.string(), z.array(z.number().nullable())) })),
}) })

async function economies({ http }: AppContext, filter: string) {
  const { data } = await http.json(z.object({ data: z.object({ dataflows: z.array(z.object({
    id: z.string(), version: z.string(), name: z.string(), agencyID: z.string(),
  })) }) }), { path: 'dataflow/OECD.SDD.NAD', headers: negotiate, query: { format: 'json-structure-2.0.0' } })
  return data.dataflows.filter(row => (row.id + ' ' + row.name).toLowerCase().includes(filter.toLowerCase()))
}

const oecd = collectionApp({
  ...open, id: 'oecd', name: 'OECD', server: fixed('https://sdmx.oecd.org/public/rest'), accent: '#166BA4',
  summary: {
    en: 'OECD national accounts and annual GDP by economy.',
    zh: '查询经合组织国民账户与各经济体年度 GDP。',
  },
  example: { en: 'Read annual GDP for the United States in 2023', zh: '读取 2023 年美国年度 GDP' },
  tested: 'OECD SDMX national accounts, DF_TABLE1 2.0',
  list: {
    id: 'datasets.list', title: { en: 'National accounts', zh: '国民账户' }, view: table,
    description: 'List OECD national accounts dataflows, English names and versions.', read: context => economies(context, ''),
  },
  extra: [
    operation({
      id: 'datasets.search', title: { en: 'Find datasets', zh: '查找数据集' }, effect: 'read',
      description: 'Filter the OECD national accounts catalogue by English name or dataset identifier.',
      input: z.strictObject({ query: text }),
      async run(context, input) { return limited(await economies(context, input.query), context.maxItems) },
    }),
    operation({
      id: 'gdp.read', title: { en: 'Annual GDP', zh: '年度 GDP' }, effect: 'read',
      description: 'Read OECD GDP for one three-letter economy and year. Each value has a unit and power-of-ten multiplier.',
      input: z.strictObject({ economy: z.string().regex(/^[A-Z]{3}$/u), year }),
      async run({ http, maxItems }, input) {
        const { data } = await http.json(gdpData, {
          path: 'data/OECD.SDD.NAD,DSD_NAMAIN10@DF_TABLE1,2.0/A.{economy}...B1GQ.......',
          params: { economy: input.economy }, headers: negotiate,
          query: { startPeriod: input.year, endPeriod: input.year, format: 'jsondata', dimensionAtObservation: 'AllDimensions' },
        })
        const dims = data.structure.dimensions.observation
        const attrs = data.structure.attributes.observation
        const rows = data.dataSets.flatMap(set => Object.entries(set.observations).map(([key, tuple]) => {
          const indexes = key.split(':')
          if (indexes.length !== dims.length || tuple.length === 0) unexpected()
          const codes: Record<string, string | number | null> = { value: tuple[0] ?? null }
          for (const [i, dim] of dims.entries()) {
            const index = indexes[i]
            if (!index || !/^\d+$/u.test(index)) unexpected()
            codes[dim.id] = dim.values[Number(index)]?.id ?? unexpected()
          }
          for (const [i, attr] of attrs.entries()) {
            const index = tuple[i + 1]
            codes[attr.id] = index == null ? null : attr.values[index]?.id ?? unexpected()
          }
          if (codes['REF_AREA'] !== input.economy || codes['TIME_PERIOD'] !== String(input.year) || codes['TRANSACTION'] !== 'B1GQ') {
            unexpected()
          }
          return codes
        }))
        return limited(rows, maxItems)
      },
    }),
  ],
  results: { 'datasets.search': table, 'gdp.read': table },
})

const un = collectionApp({
  ...open, id: 'un-sdg', name: 'UN SDG Data', server: fixed('https://unstats.un.org/SDGAPI/v1/sdg'), accent: '#009EDB',
  summary: {
    en: 'UN Sustainable Development Goals, indicators and measurements.',
    zh: '联合国可持续发展目标、指标与观测数据。',
  },
  tested: 'UNSD SDG API v1', example: { en: 'Look up global poverty indicator 1.1.1', zh: '查询全球贫困指标 1.1.1' },
  list: {
    id: 'goals.list', title: { en: 'Sustainable Development Goals', zh: '可持续发展目标' }, view: table,
    description: 'List the UN Sustainable Development Goals.',
    read: ({ http }) => http.json(z.array(z.object({ code: z.string(), title: z.string() })), { path: 'Goal/List' }),
  },
  extra: [
    operation({
      id: 'indicators.search', title: { en: 'Find indicators', zh: '查找指标' }, effect: 'read',
      description: 'Search UN SDG indicator codes and English descriptions.', input: z.strictObject({ query: text }),
      async run({ http, maxItems }, input) {
        const rows = await http.json(z.array(z.object({ code: z.string(), description: z.string() })), { path: 'Indicator/List' })
        return limited(rows.filter(row => (row.code + ' ' + row.description).toLowerCase().includes(input.query.toLowerCase())), maxItems)
      },
    }),
    operation({
      id: 'indicators.read', title: { en: 'Indicator observations', zh: '指标观测值' }, effect: 'read',
      description: 'Read one UN SDG indicator by code and numeric M49 area (1 for world), optionally for a year.',
      input: z.strictObject({
        indicator: z.string().regex(/^\d{1,2}\.[a-z\d]+\.\d+$/iu), areaCode: z.number().int().positive(), year: year.optional(), page,
      }),
      async run({ http, maxItems }, { indicator, areaCode, year: timePeriod, page: position }) {
        const result = await http.json(z.object({
          totalPages: z.number(), pageNumber: z.number(),
          data: z.array(z.object({
            series: z.string(), seriesDescription: z.string(), geoAreaName: z.string(), geoAreaCode: z.string(),
            timePeriodStart: z.number(), value: z.string().nullable(), source: z.string().nullable(),
            attributes: z.record(z.string(), z.string()), dimensions: z.record(z.string(), z.string()),
          })),
        }), { path: 'Indicator/Data', query: { indicator, areaCode, timePeriod, page: position, pageSize: Math.min(maxItems, 100) } })
        return {
          data: result.data.slice(0, maxItems).map(row => ({
            indicator, ...row, dimensions: JSON.stringify(row.dimensions), attributes: JSON.stringify(row.attributes),
          })),
          more: result.pageNumber < result.totalPages || result.data.length > maxItems,
        }
      },
    }),
  ],
  results: { 'indicators.search': table, 'indicators.read': table },
})

const celex = z.string().regex(/^[0-9A-Z][0-9A-Z()._-]{3,40}$/u)
async function law({ http }: AppContext, identifier: string) {
  const value = z.object({ value: z.string() })
  const { results } = await http.json(z.object({
    results: z.object({ bindings: z.array(z.object({ celex: value, date: value, title: value, work: value })) }),
  }), {
    path: 'webapi/rdf/sparql', headers: negotiate,
    query: {
      format: 'application/sparql-results+json',
      query: `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT ?work ?celex ?date ?title WHERE {
  ?work cdm:resource_legal_id_celex ?celex ; cdm:work_date_document ?date .
  FILTER(str(?celex)="${celex.parse(identifier)}")
  ?expression cdm:expression_belongs_to_work ?work ;
    cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title .
} LIMIT 1`,
    },
  })
  return results.bindings.map((row) => {
    if (row.celex.value !== identifier) unexpected()
    return {
      title: row.title.value, date: row.date.value, celex: identifier, work: row.work.value,
      url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:' + identifier,
    }
  })
}

const eurLex = collectionApp({
  ...open, id: 'eur-lex', name: 'EUR-Lex', server: fixed('https://publications.europa.eu'), accent: '#003399',
  summary: {
    en: 'Find EU legislation by CELEX number in the Publications Office catalogue.',
    zh: '按 CELEX 编号查询欧盟法律文件。',
  },
  example: { en: 'Find the EU AI Act with CELEX 32024R1689', zh: '用 CELEX 32024R1689 查找欧盟人工智能法案' },
  tested: 'CELLAR CDM SPARQL',
  list: {
    id: 'documents.example', title: { en: 'Example · GDPR', zh: '示例 · 通用数据保护条例' }, view: publication,
    description: 'Read the GDPR catalogue record from the EU Publications Office.', read: context => law(context, '32016R0679'),
  },
  extra: [operation({
    id: 'documents.read', title: { en: 'Find by CELEX', zh: '按 CELEX 查询' }, effect: 'read',
    description: 'Look up an English document title, document date and EUR-Lex link by exact uppercase CELEX number.',
    input: z.strictObject({ celex }),
    async run(context, input) { return { data: await law(context, input.celex) } },
  })],
  results: { 'documents.read': publication },
})

function plain(title: string) {
  return title.replace(/<[^>]*>/gu, '').replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').replace(/\s+/gu, ' ').trim()
}

const statsOrigin = 'https://www.stats.gov.cn'
async function releases({ http }: AppContext, term: string) {
  const path = 'sj/zxfb/'
  const response = await http.send({ path, headers: { accept: 'text/html' } })
  const rows = new Map<string, { title: string; url: string; date: string }>()
  // The mobile and desktop lists link the same release with different title lengths.
  const anchors = /<a\b[^>]*?\shref\s*=\s*["']([^"'<>]+)["'][^>]*>([\s\S]*?)<\/a\s*>/giu
  for (const [, address, label] of response.text().matchAll(anchors)) {
    if (!address || !label) continue
    const url = URL.parse(address, statsOrigin + '/' + path)
    if (!url || url.origin !== statsOrigin || url.username || url.password) continue
    const match = /^\/sj\/zxfb\/\d{6}\/t(\d{4})(\d{2})(\d{2})_\d+\.html$/u.exec(url.pathname)
    if (!match) continue
    const title = plain(label)
    if (title.length <= (rows.get(url.pathname)?.title.length ?? 0)) continue
    rows.set(url.pathname, { title, url: statsOrigin + url.pathname, date: `${match[1]}-${match[2]}-${match[3]}` })
  }
  if (!rows.size) unexpected()
  return [...rows.values()].filter(row => row.title.includes(term))
}

const nbs = collectionApp({
  ...open, id: 'china-nbs', name: '国家统计局', server: fixed(statsOrigin), accent: '#006EAB',
  summary: {
    en: 'Search the latest Chinese statistical release titles.',
    zh: '查询国家统计局最新发布的统计公告标题和原文链接。',
  },
  tested: '国家统计局数据发布 HTML',
  example: { en: 'Look for consumer prices using 居民消费价格', zh: '查找近期居民消费价格数据发布' },
  list: {
    id: 'releases.latest', title: { en: 'Statistical releases', zh: '数据发布' }, view: publication,
    description: 'Read the latest statistical release titles and original links.', read: context => releases(context, ''),
  },
  extra: [operation({
    id: 'releases.search', title: { en: 'Search releases', zh: '查找公告' }, effect: 'read',
    description: 'Filter Chinese statistical release titles on the current first page by a Chinese phrase, e.g. 工业增加值.',
    input: z.strictObject({ query: text }),
    async run(context, input) { return limited(await releases(context, input.query), context.maxItems) },
  })],
  results: { 'releases.search': publication },
})

async function policies({ http, maxItems }: AppContext, term: string, position: number) {
  const { searchVO } = await http.json(z.object({
    searchVO: z.object({ catMap: z.record(z.string(), z.object({
      listVO: z.array(z.object({ title: z.string(), url: z.string() })),
    })) }),
  }), { path: 'search-gov/data', query: { t: 'zhengcelibrary', q: term, p: position, n: Math.min(maxItems, 20), inpro: '' } })
  const rows = new Map<string, { title: string; url: string }>()
  for (const record of Object.values(searchVO.catMap).flatMap(category => category.listVO)) {
    const link = URL.parse(record.url, 'https://www.gov.cn/')
    if (!link || !link.hostname.endsWith('.gov.cn') || link.username || link.password || !['http:', 'https:'].includes(link.protocol)) {
      unexpected()
    }
    rows.set(link.href, { title: plain(record.title), url: link.href })
  }
  return [...rows.values()]
}

const government = collectionApp({
  ...open, id: 'china-gov', name: '中国政府网', server: fixed('https://sousuo.www.gov.cn'), accent: '#A62826',
  summary: {
    en: 'Find policy documents in the State Council policy library.',
    zh: '检索国务院政策文件库，获取政策标题与原文链接。',
  },
  tested: '国务院政策文件库 search-gov',
  example: { en: 'Search the policy library for 养老服务', zh: '查询关于养老服务的政策文件' },
  list: {
    id: 'policies.list', title: { en: 'State Council policies', zh: '国务院政策文件' },
    view: { kind: 'items', title: 'title', url: 'url' },
    description: 'Read the first page of the State Council policy document library.', read: context => policies(context, '', 1),
  },
  extra: [operation({
    id: 'policies.search', title: { en: 'Find policies', zh: '查找政策' }, effect: 'read',
    description: 'Search Chinese policy documents with Chinese keywords and an optional page number starting at 1.',
    input: z.strictObject({ query: text, page }),
    async run(context, input) {
      const rows = await policies(context, input.query, input.page)
      return { data: rows.slice(0, context.maxItems), more: rows.length >= Math.min(context.maxItems, 20) }
    },
  })],
  results: { 'policies.search': { kind: 'items', title: 'title', url: 'url' } },
})

const dcid = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./:-]{0,249}$/u)
const selection = z.strictObject({
  entity: dcid, variable: dcid, date: z.union([z.literal('LATEST'), z.string().regex(/^\d{4}$/u), z.iso.date()]).default('LATEST'),
})
const observation = z.object({ date: z.string(), value: z.number() })
const facets = z.object({ orderedFacets: z.array(z.object({ facetId: z.string(), observations: z.array(observation) })) })
async function measurements({ http }: AppContext, { entity, variable, date }: z.infer<typeof selection>) {
  const result = await http.json(z.object({
    byVariable: z.record(z.string(), z.object({ byEntity: z.record(z.string(), facets) })),
    facets: z.record(z.string(), z.object({ importName: z.string().optional(), unit: z.string().optional() })).optional(),
  }), {
    method: 'POST', path: 'v2/observation',
    json: { date, variable: { dcids: [variable] }, entity: { dcids: [entity] }, select: ['value', 'date'] },
  })
  return (result.byVariable[variable]?.byEntity[entity]?.orderedFacets ?? []).flatMap(({ facetId, observations }) =>
    observations.map(row => ({
      entity, variable, ...row, facetId,
      dataset: result.facets?.[facetId]?.importName ?? '', unit: result.facets?.[facetId]?.unit ?? '',
    })))
}

const commons = collectionApp({
  id: 'data-commons', name: 'Data Commons', server: fixed('https://api.datacommons.org'), accent: '#3A6AB0',
  family: 'data', cost: 'own-account', auth: [tokenAuth({
    header: 'x-api-key', help: { en: 'Enter your Data Commons API key.', zh: '输入自己的 Data Commons API 密钥。' },
  })],
  summary: {
    en: 'Read dated observations with separate results for each dataset.',
    zh: '按实体、变量和日期查询各数据集的观测值。',
  },
  tested: 'Data Commons REST v2', example: { en: 'Look up Canada’s population in 2020', zh: '查询加拿大 2020 年人口' },
  list: {
    id: 'population.latest', title: { en: 'World population', zh: '世界人口' }, view: table,
    description: 'Read the latest global population estimates from Data Commons.',
    read: context => measurements(context, { entity: 'Earth', variable: 'Count_Person', date: 'LATEST' }),
  },
  extra: [operation({
    id: 'observations.read', title: { en: 'Read observations', zh: '查询观测值' }, effect: 'read', input: selection,
    description: 'Read a Data Commons entity and variable by DCID, e.g. country/CAN and Count_Person. Supply a year, ISO date or LATEST.',
    async run(context, input) { return limited(await measurements(context, input), context.maxItems) },
  })],
  results: { 'observations.read': table },
})

/** Fixed-origin government and statistical data sources. */
export const publicStatisticsApps: AppDefinition[] = [oecd, nbs, government, eurLex, un, commons]
