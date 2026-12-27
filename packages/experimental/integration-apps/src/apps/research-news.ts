/** Public institutional announcements and conference proceedings from fixed sources. */
import { noAuth, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { collectionApp } from './collection.ts'

const view = { kind: 'items', title: 'title', url: 'url', details: ['authors', 'task', 'year'], at: 'date' } as const
const phrase = z.string().trim().min(1).max(200)
type Row = Record<string, string | number | null> & { title: string; url: string }

function malformed(cause?: unknown): never {
  throw new IntegrationError('Unexpected research index format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', cause })
}

function clean(text: string): string {
  return text.replace(/<[^>]*>/gu, ' ').replace(/&#(?:x([\da-f]+)|(\d+));/giu, (_, hex: string | undefined, dec: string) => {
    const point = hex === undefined ? Number(dec) : Number.parseInt(hex, 16)
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : ''
  }).replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').replace(/\s+/gu, ' ').trim()
}

function meta(body: string): Row[] {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/iu.test(body)) malformed()
  const parser = new XMLParser({ parseTagValue: false, isArray: name => name === 'item' })
  const item = z.object({ title: z.string().min(1), link: z.string().startsWith('https://about.fb.com/news/'), pubDate: z.string() })
  try {
    const result = z.object({ rss: z.object({ channel: z.object({ item: z.array(item) }) }) }).parse(parser.parse(body))
    return result.rss.channel.item.map(row => ({ title: clean(row.title), url: row.link, date: new Date(row.pubDate).toISOString() }))
  } catch (cause: unknown) {
    return malformed(cause)
  }
}

function newsLinks(body: string, source: string): Row[] {
  const shanghai = source === 'https://www.shlab.org.cn'
  const links = new Map<string, Row>()
  for (const anchor of body.matchAll(/<a\s[^>]*?href="(\/news\/[a-z0-9-]+)"[^>]*>(.*?)<\/a>/gsu)) {
    const [, path = '', inner = ''] = anchor
    const title = clean(shanghai ? /<h2[^>]*>(.*?)<\/h2>/su.exec(inner)?.[1] ?? '' : inner)
    if (title && title !== 'Read More') links.set(path, { title, url: source + path })
  }
  return [...links.values()]
}

function deepseek(body: string, source: string): Row[] {
  const rows: Row[] = []
  let date: string | undefined
  for (const heading of body.matchAll(/<h([23])\s[^>]*id="([\w-]+)"[^>]*>([^<]+)/gu)) {
    const [, level, slug = '', title = ''] = heading
    if (level === '2') date = /^date-(\d{4}-\d\d-\d\d)$/u.exec(slug)?.[1]
    else if (date) rows.push({ date, title: clean(title), url: source + '/updates/#' + slug })
  }
  return rows
}

function zhipu(body: string, source: string): Row[] {
  return [...body.matchAll(/^\*\*(\d{4}-\d\d-\d\d)\*\*\s+([^\r\n]+)/gmu)].map(([, date = '', title = '']) => ({
    title: clean(title.replaceAll('**', '')), date, url: source + '/cn/update/new-releases',
  }))
}

async function qwen({ http, maxItems }: AppContext): Promise<Row[]> {
  const models = await http.json(z.array(z.object({
    id: z.string().regex(/^Qwen\/[\w.-]+$/u), createdAt: z.iso.datetime(), pipeline_tag: z.string().optional(),
  })), { path: 'api/models', query: { author: 'Qwen', sort: 'createdAt', direction: -1, limit: Math.min(maxItems + 1, 1000) } })
  return models.map(model => ({
    title: model.id.slice(5), url: 'https://huggingface.co/' + model.id, date: model.createdAt, task: model.pipeline_tag ?? null,
  }))
}

function institution(
  id: string, name: string, accent: string, url: string, summary: LocalText,
  index: { path: string; parse: (body: string, source: string) => Row[] } | typeof qwen,
): AppDefinition {
  async function read(context: AppContext): Promise<Row[]> {
    const rows = typeof index === 'function'
      ? await index(context)
      : index.parse((await context.http.send({ path: index.path, headers: { accept: '*/*' } })).text(), url)
    if (rows.length === 0) malformed()
    return rows
  }
  return collectionApp({
    id, name, accent, server: { kind: 'fixed', url }, family: 'research', cost: 'free', auth: [noAuth()], summary,
    tested: typeof index === 'function' ? 'Hugging Face Models API' : url + '/' + index.path,
    example: { en: `Find recent ${name} updates mentioning AI`, zh: `查找 ${name} 近期提到 AI 的动态` },
    list: {
      id: 'news.list', title: { en: 'Official updates', zh: '官方动态' },
      description: `List titles and original links from the current ${name} publication page.`, view, read,
    },
    extra: [operation({
      id: 'news.search', title: { en: 'Find updates', zh: '筛选动态' }, effect: 'read', input: z.strictObject({ query: phrase }),
      description: 'Filter the current publication page by a case-insensitive phrase in the title.',
      async run(context, { query }) {
        const rows = (await read(context)).filter(row => row.title.toLowerCase().includes(query.toLowerCase()))
        return { data: rows.slice(0, context.maxItems), more: rows.length > context.maxItems }
      },
    })],
    results: { 'news.search': view },
  })
}

const work = z.object({
  id: z.string().startsWith('https://openalex.org/W'), title: z.string().nullable(), publication_date: z.string(),
  doi: z.string().nullable(), authorships: z.array(z.object({ author: z.object({ display_name: z.string().nullable() }) })),
  primary_location: z.object({ source: z.object({ id: z.string() }), landing_page_url: z.string().nullable() }),
})
const chapter = z.object({
  title: z.array(z.string()), 'container-title': z.array(z.string()), DOI: z.string().startsWith('10.1007/'),
  author: z.array(z.object({ given: z.string().optional(), family: z.string().optional() })).optional(),
})
type Search = { year?: number | undefined; query?: string | undefined; page?: number | undefined }

type Page = { rows: Row[]; more: boolean }

async function openAlex({ http, maxItems }: AppContext, source: string, input: Search): Promise<Page> {
  const size = Math.min(maxItems, 100)
  const page = input.page ?? 1
  const filter = 'primary_location.source.id:' + source + (input.year ? `,publication_year:${input.year}` : '')
  const { results, meta } = await http.json(z.object({ results: z.array(work), meta: z.object({ count: z.number() }) }), {
    path: 'works', query: {
      filter, search: input.query, page, sort: 'publication_date:desc', per_page: size,
      select: 'id,title,doi,authorships,publication_date,primary_location',
    },
  })
  const rows = results.map((paper) => {
    if (paper.primary_location.source.id !== 'https://openalex.org/' + source) malformed()
    const link = paper.primary_location.landing_page_url ?? paper.doi
    return {
      title: paper.title ?? paper.id, date: paper.publication_date, doi: paper.doi, record: paper.id,
      authors: paper.authorships.map(row => row.author.display_name).filter(Boolean).join(', '),
      url: link?.startsWith('https://') === true ? link : paper.id,
    }
  })
  return { rows, more: page * size < meta.count }
}

async function eccv({ http, maxItems }: AppContext, input: Search): Promise<Page> {
  const year = input.year ?? Math.floor(new Date().getUTCFullYear() / 2) * 2
  const size = Math.min(maxItems, 100)
  const { message } = await http.json(z.object({ message: z.object({ items: z.array(chapter) }) }), {
    path: 'works', query: {
      'query.container-title': `Computer Vision ECCV ${year}`, 'query.title': input.query, filter: 'prefix:10.1007,type:book-chapter',
      rows: size, offset: ((input.page ?? 1) - 1) * size, select: 'title,container-title,DOI,author',
    },
  })
  const rows = message.items.flatMap((paper) => {
    if (!paper['container-title'].some(title => title.replace(/\s*[–—-]\s*/gu, ' ') === `Computer Vision ECCV ${year}`)) return []
    return [{
      title: paper.title[0] ?? paper.DOI, year, doi: paper.DOI, url: 'https://doi.org/' + paper.DOI,
      authors: (paper.author ?? []).map(author => [author.given, author.family].filter(Boolean).join(' ')).join(', '),
    }]
  })
  return { rows, more: message.items.length === size }
}

function conference(id: string, name: string, accent: string, source?: string): AppDefinition {
  const provider = source === undefined ? 'Crossref' : 'OpenAlex'
  const read = (context: AppContext, input: Search) => source === undefined ? eccv(context, input) : openAlex(context, source, input)
  return collectionApp({
    id, name, accent, family: 'research', cost: 'free', auth: [noAuth()], tested: provider + ' Works API',
    server: { kind: 'fixed', url: source === undefined ? 'https://api.crossref.org' : 'https://api.openalex.org' },
    summary: { en: `${name} proceedings indexed by ${provider}.`, zh: `查询 ${provider} 收录的 ${name} 会议论文。` },
    example: { en: `Find ${name} papers on vision in 2024`, zh: `查找 ${name} 2024 年关于视觉的论文` },
    list: {
      id: 'papers.list', title: { en: 'Proceedings', zh: '会议论文' }, view,
      description: `Read the current indexed ${name} proceedings with authors and source links.`,
      async read(context) {
        const { rows } = await read(context, {})
        if (source !== undefined || rows.length > 0) return rows
        return (await read(context, { year: Math.floor(new Date().getUTCFullYear() / 2) * 2 - 2 })).rows
      },
    },
    extra: [operation({
      id: 'papers.search', title: { en: 'Find papers', zh: '查找论文' }, effect: 'read',
      description: `Search ${name} by topic and publication year. Pages begin at one.`,
      input: z.strictObject({
        query: phrase.optional(), year: z.number().int().min(1980).max(2100).optional(), page: z.number().int().min(1).max(100).optional(),
      }),
      async run(context, input) {
        const { rows, more } = await read(context, input)
        return { data: rows.slice(0, context.maxItems), more }
      },
    })],
    results: { 'papers.search': view },
  })
}

const crossrefOrigin = 'https://api.crossref.org'
const crossrefHeaders = { 'user-agent': 'OrsusResearch/0.2 (https://github.com/Moonweave-AI/orsus)' }
const doiPattern = /^10\.\d{4,9}\/[-._;()/:a-z\d]+$/iu
const citation = z.strictObject({
  doi: z.string().trim().max(512).transform(value => value.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/iu, ''))
    .pipe(z.string().regex(doiPattern).refine(value => !value.split('/').some(part => !part || part === '.' || part === '..'))),
  title: z.string().trim().min(1).max(2000).optional(),
  authors: z.array(z.string().trim().min(1).max(300)).min(1).max(500).optional(),
  source: z.string().trim().min(1).max(512).optional(),
})
const record = z.object({
  DOI: z.string().min(1), title: z.array(z.string()).nullish(), 'container-title': z.array(z.string()).nullish(),
  author: z.array(z.object({ name: z.string().nullish(), given: z.string().nullish(), family: z.string().nullish() })).nullish(),
})

function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
}

function compare(field: string, supplied: string | undefined, values: string[]) {
  const recorded = values.filter(value => value.trim())
  const status = !supplied || !recorded.length ? 'insufficient'
    : recorded.some(value => normalized(value) === normalized(supplied)) ? 'match' : 'conflict'
  return { field, status, supplied: supplied ?? null, recorded: recorded.join(' · ') || null }
}

async function verifyCitation({ http }: AppContext, input: z.infer<typeof citation>) {
  const { doi } = input
  const url = crossrefOrigin + '/works/' + doi
  let paper: z.infer<typeof record> | undefined
  try {
    const response = await http.json(z.object({ message: record }), { path: 'works/{+doi}', params: { doi }, headers: crossrefHeaders })
    paper = response.message
  } catch (error: unknown) {
    if (!(error instanceof IntegrationError) || error.status !== 404 || error.problem !== 'not-found') throw error
  }
  if (paper && paper.DOI.toLowerCase() !== doi.toLowerCase()) malformed()
  const authors = paper?.author ?? []
  const names = authors.map(author => author.name?.trim() || [author.given, author.family].filter(Boolean).join(' ').trim())
  const ordered = input.authors
  const complete = authors.length > 0 && authors.every(author => author.name?.trim() || author.family?.trim())
  const agrees = ordered && ordered.length === names.length && ordered.every((name, index) => {
    const author = authors[index]
    return normalized(name) === normalized(names[index] ?? '') || (author?.given && author.family
      && normalized(name) === normalized(`${author.family}, ${author.given}`))
  })
  const checks = [
    compare('title', input.title, paper?.title ?? []),
    {
      field: 'authors', status: !ordered || !complete ? 'insufficient' : agrees ? 'match' : 'conflict',
      supplied: ordered?.join('; ') ?? null, recorded: names.join('; ') || null,
    },
    compare('source', input.source, paper?.['container-title'] ?? []),
  ]
  const verdict = checks.some(check => check.status === 'conflict') ? 'conflict'
    : checks.every(check => check.status === 'match') ? 'match' : 'insufficient'
  return { data: { doi, registry: 'Crossref', found: paper !== undefined, verdict, checks, url }, url }
}

const crossref = collectionApp({
  id: 'crossref', name: 'Crossref', accent: '#00798C', family: 'research', cost: 'free',
  server: { kind: 'fixed', url: crossrefOrigin }, auth: [noAuth()], tested: 'Crossref REST API /works and /works/{doi}',
  summary: { en: 'Check a citation against Crossref DOI metadata.', zh: '按 DOI 核对 Crossref 登记的引文元数据。' },
  example: { en: 'Check this DOI against the cited title, ordered authors and journal.', zh: '根据 DOI 核对引文题名、作者顺序及期刊。' },
  list: {
    id: 'papers.recent', title: { en: 'Recent deposits', zh: '最近登记' }, view,
    description: 'List recently deposited Crossref records with DOI links.',
    async read({ http, maxItems }) {
      const result = await http.json(z.object({ message: z.object({ items: z.array(record) }) }), {
        path: 'works', headers: crossrefHeaders, query: { sort: 'deposited', order: 'desc', rows: Math.min(maxItems, 100), select: 'title,DOI' },
      })
      return result.message.items.map(item => ({
        title: item.title?.[0] || item.DOI, doi: item.DOI,
        url: 'https://doi.org/' + item.DOI.split('/').map(encodeURIComponent).join('/'),
      }))
    },
  },
  extra: [operation({
    id: 'citations.verify', title: { en: 'Verify citation', zh: '核对引文' }, effect: 'read',
    description: 'Look up one Crossref DOI. Supply title, authors (full names in order) and source (journal or book). ' +
      'Missing evidence is insufficient. A match verifies metadata only, not the cited claim.',
    input: citation, run: verifyCitation,
  })],
  results: { 'citations.verify': { kind: 'table', rows: 'checks', columns: [
    { field: 'field', label: { en: 'Field', zh: '字段' } },
    { field: 'status', label: { en: 'Comparison', zh: '核对结果' } },
    { field: 'supplied', label: { en: 'Citation', zh: '引文' } },
    { field: 'recorded', label: { en: 'Crossref record', zh: 'Crossref 登记值' } },
  ] } },
})

/** Auth-free publication readers. Each conference has its own source or proceedings membership check. */
export const researchNewsApps: readonly AppDefinition[] = [
  institution('meta-ai', 'Meta AI', '#0866FF', 'https://about.fb.com',
    { en: 'AI announcements from Meta Newsroom.', zh: 'Meta 新闻室的人工智能专题公告。' },
    { path: 'news/tag/ai/feed/', parse: meta }),
  institution('stanford-hai', 'Stanford HAI', '#8C1515', 'https://hai.stanford.edu',
    { en: 'News from the Stanford Institute for Human-Centered AI.', zh: '斯坦福以人为本人工智能研究院新闻。' },
    { path: 'news', parse: newsLinks }),
  institution('deepseek-news', 'DeepSeek', '#4D6BFE', 'https://api-docs.deepseek.com',
    { en: 'DeepSeek API change log by release date.', zh: '按日期查看 DeepSeek API 更新日志。' },
    { path: 'updates/', parse: deepseek }),
  institution('qwen-news', 'Qwen', '#615CED', 'https://huggingface.co',
    { en: 'Public models published by Qwen on Hugging Face.', zh: '通义千问团队在 Hugging Face 发布的公开模型。' }, qwen),
  institution('zhipu-news', 'Zhipu AI', '#306BFF', 'https://docs.bigmodel.cn',
    { en: 'GLM model and product release notes.', zh: '智谱 GLM 模型与产品发布记录。' },
    { path: 'cn/update/new-releases.md', parse: zhipu }),
  institution('shanghai-ai-lab', 'Shanghai AI Laboratory', '#0054B8', 'https://www.shlab.org.cn',
    { en: 'Research news from Shanghai AI Laboratory.', zh: '上海人工智能实验室官网科研动态。' },
    { path: '', parse: newsLinks }),
  crossref,
  conference('eccv', 'ECCV', '#2859A3'),
  conference('emnlp', 'EMNLP', '#5340A4', 'S4363608991'),
  conference('corl', 'CoRL', '#15717D', 'S4306506823'),
  conference('icra', 'ICRA', '#00629B', 'S4210217939'),
  conference('robotics-rss', 'Robotics: Science and Systems', '#9D342A', 'S4306420803'),
]
