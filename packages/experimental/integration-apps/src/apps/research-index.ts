/** Read-only public article revisions, publication indexes and bibliographic records. */
import { noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { collectionApp } from './collection.ts'
import { watchSyndication } from './syndication.ts'

const phrase = z.string().trim().min(1).max(128)
const cursor = z.string().min(1).max(2048)
const id = z.number().int().positive()
const article = { kind: 'items', title: 'title', url: 'url', at: 'published', details: ['revision', 'pageId'] } as const
const paper = { kind: 'items', title: 'title', url: 'url', details: ['authors', 'venue', 'year'] } as const

function invalid(): never {
  throw new IntegrationError('Unexpected publication index response', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
}

const wiki = 'https://en.wikipedia.org'
const headers = { 'user-agent': 'OrsusResearchIndex/0.2 (https://github.com/Moonweave-AI/orsus)' }
const baseQuery = { action: 'query', format: 'json', formatversion: 2 }
const edit = z.object({ revid: id, timestamp: z.iso.datetime() })

async function recent({ http, maxItems }: AppContext) {
  const result = await http.json(z.object({ query: z.object({
    recentchanges: z.array(edit.extend({ title: z.string(), pageid: id, old_revid: id, oldlen: z.number(), newlen: z.number() })),
  }) }), {
    path: 'w/api.php', headers, query: {
      ...baseQuery, list: 'recentchanges', rcnamespace: 0, rctype: 'edit', rcprop: 'title|ids|timestamp|sizes',
      rclimit: Math.min(maxItems + 1, 500),
    },
  })
  return result.query.recentchanges.map(row => ({
    id: String(row.revid), title: row.title, pageId: row.pageid, revision: row.revid, published: row.timestamp,
    byteChange: row.newlen - row.oldlen, url: wiki + '/wiki/Special:Diff/' + String(row.revid),
  }))
}

const wikipedia = collectionApp({
  id: 'wikipedia', name: 'Wikipedia', accent: '#536278', family: 'research', cost: 'free',
  server: { kind: 'fixed', url: wiki }, auth: [noAuth()], tested: 'MediaWiki Action API v2 JSON',
  summary: { en: 'Find English Wikipedia articles and inspect revision history.', zh: '搜索英文维基百科词条并查看修订历史。' },
  example: { en: 'Find the Computer vision article and list its latest edits', zh: '搜索 Computer vision 词条并列出近期修改' },
  list: {
    id: 'changes.recent', title: { en: 'Recent article edits', zh: '最近编辑的词条' }, view: article,
    description: 'Read a sample of recent English Wikipedia article edits, including revision IDs and links to differences.', read: recent,
  },
  events: watchSyndication(recent),
  extra: [
    operation({
      id: 'pages.search', title: { en: 'Find articles', zh: '查找词条' }, effect: 'read',
      description: 'Search English Wikipedia articles. Use pageId for revision history and nextOffset for more matches.',
      input: z.strictObject({ query: phrase, offset: z.number().int().min(0).optional() }),
      async run({ http, maxItems }, input) {
        const result = await http.json(z.object({
          continue: z.object({ sroffset: z.number() }).optional(),
          query: z.object({ search: z.array(z.object({ title: z.string(), pageid: id, timestamp: z.string(), wordcount: z.number() })) }),
        }), {
          path: 'w/api.php', headers, query: {
            ...baseQuery, list: 'search', srnamespace: 0, srsearch: input.query, sroffset: input.offset,
            srprop: 'timestamp|wordcount', srlimit: Math.min(maxItems, 500),
          },
        })
        const data = result.query.search.slice(0, maxItems).map(row => ({
          title: row.title, pageId: row.pageid, published: row.timestamp, words: row.wordcount,
          url: wiki + '/w/index.php?curid=' + String(row.pageid), nextOffset: result.continue?.sroffset ?? null,
        }))
        return { data, more: result.continue !== undefined }
      },
    }),
    operation({
      id: 'pages.history', title: { en: 'Article revisions', zh: '词条修订历史' }, effect: 'read',
      description: 'List revision IDs, timestamps, byte sizes and diff links for an article pageId. Pass nextCursor as cursor.',
      input: z.strictObject({ pageId: id, cursor: cursor.optional() }),
      async run({ http, maxItems }, input) {
        const result = await http.json(z.object({
          continue: z.object({ rvcontinue: cursor }).optional(),
          query: z.object({ pages: z.array(z.object({
            title: z.string().optional(), ns: z.number().optional(), pageid: z.number().optional(), missing: z.boolean().optional(),
            revisions: z.array(edit.extend({ parentid: z.number(), size: z.number().optional() })).optional(),
          })) }),
        }), {
          path: 'w/api.php', headers, query: {
            ...baseQuery, prop: 'revisions', pageids: input.pageId, rvprop: 'ids|timestamp|size',
            rvlimit: Math.min(maxItems, 500), rvcontinue: input.cursor,
          },
        })
        const page = result.query.pages[0]
        if (page?.missing || page?.ns !== 0) return { data: [] }
        if (page.pageid !== input.pageId || !page.title || !page.revisions) invalid()
        const title = page.title
        const data = page.revisions.slice(0, maxItems).map(row => ({
          title, pageId: input.pageId, revision: row.revid, parent: row.parentid, published: row.timestamp,
          bytes: row.size ?? null, nextCursor: result.continue?.rvcontinue ?? null,
          url: wiki + (row.parentid ? '/wiki/Special:Diff/' : '/wiki/Special:PermanentLink/') + String(row.revid),
        }))
        return { data, more: result.continue !== undefined }
      },
    }),
  ],
  results: { 'pages.search': article, 'pages.history': article },
})

function plain(value: string): string {
  return value.replace(/<[^>]+>/gu, ' ').replaceAll('&amp;', '&').replaceAll('&#039;', "'").replaceAll('&quot;', '"')
    .replace(/\s+,/gu, ',').replace(/\s+/gu, ' ').trim()
}

const nv = 'https://research.nvidia.com'
async function publications({ http }: AppContext, search?: string, page = 1) {
  const body = (await http.send({ path: 'publications', headers: { accept: 'text/html' }, query: { search, page: page - 1 } })).text()
  const rows = body.split('<div class="views-row">').slice(1).flatMap((entry) => {
    const link = /href="(\/publication\/[a-z0-9_-]+)"[^>]*>(.*?)<\/a>/isu.exec(entry)
    if (!link?.[1] || !link[2]) return []
    const authors = /views-field-field-authors"[^>]*>(.*?)<\/div>/su.exec(entry)?.[1] ?? ''
    const venue = /views-field-field-published-in"[^>]*>(.*?)<\/div>/su.exec(entry)?.[1] ?? ''
    return [{
      id: link[1], url: nv + link[1], title: plain(link[2]), authors: plain(authors), venue: plain(venue),
      year: /^\/publication\/(\d{4})-/u.exec(link[1])?.[1] ?? null, published: null,
    }]
  })
  if (!rows.length && !(search && body.includes('No results found.'))) invalid()
  return { rows, more: body.includes('pager__item--next') }
}

const nvidia = collectionApp({
  id: 'nvidia-research', name: 'NVIDIA Research', family: 'research', accent: '#527800', cost: 'free',
  server: { kind: 'fixed', url: nv }, auth: [noAuth()], tested: 'NVIDIA Research publications index',
  summary: { en: 'Follow NVIDIA Research publications or search by topic.', zh: '跟踪 NVIDIA Research 新论文或按主题查询。' },
  example: { en: 'Search NVIDIA Research for OptiX publications', zh: '查询 NVIDIA Research 关于 OptiX 的论文' },
  list: {
    id: 'papers.list', title: { en: 'Publication feed', zh: '论文动态' }, view: paper,
    description: 'List the first page of NVIDIA Research publications in official index order.',
    read: async context => (await publications(context)).rows,
  },
  events: watchSyndication(async context => (await publications(context)).rows),
  extra: [operation({
    id: 'papers.search', title: { en: 'Search publications', zh: '搜索论文' }, effect: 'read',
    description: 'Search the NVIDIA Research publication index. Pages begin at one. Use offset for a truncated page.',
    input: z.strictObject({ query: phrase, page: id.optional(), offset: z.number().int().min(0).optional() }),
    async run(context, input) {
      const { rows, more } = await publications(context, input.query, input.page)
      const offset = input.offset ?? 0
      const end = offset + context.maxItems
      const data = rows.slice(offset, end).map(row => ({ ...row, nextOffset: end < rows.length ? end : null }))
      return { data, more: more || end < rows.length }
    },
  })],
  results: { 'papers.search': paper },
})

const source = z.string().regex(/^[A-Z]{2,10}$/u)
const externalId = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/u)
const citation = z.object({
  source, id: externalId, title: z.string().optional(), authorString: z.string().optional(), journalTitle: z.string().optional(),
  pubYear: z.string().optional(), doi: z.string().optional(), pmid: z.string().optional(), pmcid: z.string().optional(),
})

async function citations({ http, maxItems }: AppContext, query: string, cursorMark?: string) {
  const page = await http.json(z.object({
    resultList: z.object({ result: z.array(citation) }), nextCursorMark: cursor.optional(),
  }), {
    path: 'europepmc/webservices/rest/search', query: { query, cursorMark, format: 'json', resultType: 'lite', pageSize: maxItems },
  })
  const data = page.resultList.result.slice(0, maxItems).map(row => ({
    source: row.source, id: row.id, title: row.title ?? row.id, authors: row.authorString ?? '', venue: row.journalTitle ?? '',
    year: row.pubYear ?? null, doi: row.doi ?? null, pmid: row.pmid ?? null, pmcid: row.pmcid ?? null,
    url: `https://europepmc.org/article/${row.source}/${row.id}`, nextCursor: page.nextCursorMark ?? null,
  }))
  return { data, more: Boolean(page.nextCursorMark && page.nextCursorMark !== cursorMark) }
}

const europe = collectionApp({
  id: 'europe-pmc', name: 'Europe PMC', accent: '#206C82', family: 'research', cost: 'free',
  server: { kind: 'fixed', url: 'https://www.ebi.ac.uk' }, auth: [noAuth()], tested: 'Europe PMC REST search, lite metadata',
  summary: { en: 'Search the Europe PMC bibliography and look up citations.', zh: '搜索 Europe PMC 文献索引并查询引文信息。' },
  example: { en: 'Find citations on scientific publishing', zh: '查找有关学术出版的引文信息' },
  list: {
    id: 'papers.list', title: { en: 'Scientific publishing', zh: '学术出版' }, view: paper,
    description: 'Recent bibliography entries with scientific publishing in their titles.',
    read: async context => (await citations(context, 'TITLE:"scientific publishing" sort_date:y')).data,
  },
  extra: [
    operation({
      id: 'papers.search', title: { en: 'Find citations', zh: '搜索引文' }, effect: 'read',
      description: 'Search bibliographic metadata using Europe PMC syntax. Pass nextCursor as cursor for another page.',
      input: z.strictObject({ query: phrase, cursor: cursor.optional() }),
      run: (context, input) => citations(context, input.query, input.cursor),
    }),
    operation({
      id: 'papers.read', title: { en: 'Citation metadata', zh: '引文元数据' }, effect: 'read',
      description: 'Read one bibliographic record by the source and id returned by papers.search.',
      input: z.strictObject({ source, id: externalId }),
      async run(context, input) {
        const result = await citations(context, `EXT_ID:${input.id} AND SRC:${input.source}`)
        return { data: result.data.filter(row => row.source === input.source && row.id === input.id) }
      },
    }),
  ],
  results: { 'papers.search': paper, 'papers.read': paper },
})

/** Three independent, account-free readers with fixed public origins. */
export const researchIndexApps: readonly AppDefinition[] = [wikipedia, nvidia, europe]
