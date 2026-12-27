/** Official notice indexes and separately attributed public internship discovery. */
import { clip, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppDefinition, EventSource, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import { collectionApp } from './collection.ts'

type Notice = { id: string; title: string; url: string; published: string; issuer: string }
type Source = {
  id: string
  name: string
  family: 'data' | 'feeds'
  accent: string
  origin: string
  tested: string
  summary: LocalText
  example: LocalText
  read: (context: AppContext) => Promise<Notice[]>
}

const view = { kind: 'items', title: 'title', url: 'url', at: 'published', details: ['issuer'] } as const
const keyword = z.string().trim().min(1).max(100)
const search = z.strictObject({ keyword })

function notices(source: Source): AppDefinition {
  const { origin, read, ...app } = source
  const events: EventSource = {
    triggers: [{
      id: 'notice.published', title: { en: 'New notice', zh: '新增公告' },
      fields: {
        title: { en: 'Title', zh: '标题' }, url: { en: 'Original notice', zh: '原文' },
        issuer: { en: 'Source or security', zh: '来源或证券' }, published: { en: 'Publication date', zh: '发布日期' },
      },
    }],
    async poll(context, cursor) {
      const rows = await read(context)
      const seen = new Set(cursor === undefined ? [] : z.array(z.string()).parse(JSON.parse(cursor)))
      const fresh = cursor === undefined ? [] : rows.filter(row => !seen.has(row.id)).reverse().slice(0, context.maxItems)
      const now = Date.now()
      const updates = fresh.map(({ id, ...data }) => {
        seen.add(id)
        return { id, trigger: 'notice.published', title: data.title, subject: data.issuer, url: data.url, at: now, data }
      })
      const next = rows.filter(row => cursor === undefined || seen.has(row.id)).map(row => row.id)
      return { events: updates, cursor: JSON.stringify(next) }
    },
  }
  return collectionApp({
    ...app, cost: 'free', server: { kind: 'fixed', url: origin }, auth: [noAuth()], events,
    list: {
      id: 'notices.list', title: { en: 'Recent notices', zh: '近期公告' }, view, read,
      description: 'Read the current official index page with publication dates and links to original notices.',
    },
    extra: [operation({
      id: 'notices.search', title: { en: 'Filter this index page', zh: '筛选本页公告' }, effect: 'read', input: search,
      description: 'Find a title, issuer or security code on the current index page. Historical filings are outside this search.',
      async run(context, input) {
        const query = input.keyword.toLowerCase()
        const found = (await read(context)).filter(row => (row.issuer + ' ' + row.title).toLowerCase().includes(query))
        return { data: found.slice(0, context.maxItems), more: found.length > context.maxItems }
      },
    })],
    results: { 'notices.search': view },
  })
}

const hkex = notices({
  id: 'hkexnews', name: 'HKEXnews · 披露易', family: 'data', accent: '#124f80', origin: 'https://www.hkexnews.hk',
  tested: 'HKEXnews SEHK latest listed company information, Chinese seven-day index page 1',
  summary: {
    en: 'Main Board issuer filings on the first page of the seven-day index, with Hong Kong release times.',
    zh: '查看港股主板上市公司近七日披露首页，按香港时间标示发布时间。',
  },
  example: { en: 'Find a stock code in recent Main Board filings', zh: '按证券代码筛选近期主板披露' },
  async read({ http }) {
    const data = await http.json(z.object({
      newsInfoLst: z.array(z.object({
        newsId: z.number().int(), title: z.string().trim().min(1),
        webPath: z.string().regex(/^\/listedco\/listconews\/sehk\/\d{4}\/\d{4}\/[\w-]+\.\w+$/u),
        stock: z.array(z.object({ sc: z.string(), sn: z.string() })),
        relTime: z.string().regex(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/u),
      })),
    }), { path: 'ncms/json/eds/lcisehk7relsdc_1.json' })
    return data.newsInfoLst.map(row => ({
      id: String(row.newsId), title: clip(row.title, 500),
      url: 'https://www1.hkexnews.hk' + row.webPath,
      issuer: row.stock.map(stock => stock.sc + ' ' + stock.sn).join(', '),
      published: row.relTime.replace(/^(\d{2})\/(\d{2})\/(\d{4}) (.*)$/u, '$3-$2-$1T$4:00+08:00'),
    }))
  },
})

function headline(value: string): string {
  return clip(value.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ').replace(/\s+/gu, ' ').trim(), 500)
}

/** Public HTML pages have no empty-page marker. A missing notice pattern cannot establish an empty list. */
async function page(context: AppContext, path: string, pattern: RegExp, project: (match: RegExpExecArray) => Notice | undefined) {
  const body = (await context.http.send({ path })).text()
  const rows = new Map<string, Notice>()
  for (const match of body.matchAll(pattern)) {
    const row = project(match)
    if (row?.title) rows.set(row.id, row)
  }
  if (!rows.size) {
    throw new IntegrationError('The publisher returned no recognizable notice links.', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer' })
  }
  return [...rows.values()]
}

const cninfoLink = /href="\/new\/disclosure\/detail\?([^"]+)"[^>]*>([^<]+)<\/a>/giu
const disclosureQuery = z.object({
  stockCode: z.string().regex(/^\d{6}$/u), orgId: z.string().regex(/^[\w-]+$/u),
  announcementId: z.string().regex(/^\d+$/u), announcementTime: z.iso.date(),
})
const cninfo = notices({
  id: 'cninfo', name: 'CNINFO · 巨潮资讯', family: 'data', accent: '#024994', origin: 'https://www.cninfo.com.cn',
  tested: 'CNINFO homepage latest announcement links',
  summary: { en: 'Recent disclosures featured on CNINFO’s homepage, with security codes.', zh: '查看巨潮资讯首页最新披露、证券代码与公告原文链接。' },
  example: { en: 'Which filings on the front page mention a shareholder meeting?', zh: '首页哪些公告提到了股东会？' },
  read: context => page(context, 'new/index', cninfoLink, (match) => {
    const [, raw = '', title = ''] = match
    const parsed = disclosureQuery.safeParse(Object.fromEntries(new URLSearchParams(raw.replaceAll('&amp;', '&'))))
    if (!parsed.success) return undefined
    const { stockCode, announcementId, announcementTime } = parsed.data
    const query = new URLSearchParams(parsed.data)
    return {
      id: announcementId, issuer: stockCode, title: headline(title), published: announcementTime,
      url: 'https://www.cninfo.com.cn/new/disclosure/detail?' + query.toString(),
    }
  }),
})

const associationLink = /href="(\/trends\/info_89_(\d+)\.html)"[^>]*>([^<]+)<\/a>\s*<div class="shijian">\s*(\d{4}-\d{2}-\d{2})/giu
const cada = notices({
  id: 'cada', name: '中国汽车流通协会', family: 'feeds', accent: '#336796', origin: 'https://www.cada.cn',
  tested: 'CADA association announcements, section 89',
  summary: { en: 'Public notices from the China Automobile Dealers Association.', zh: '查看中国汽车流通协会公告、行业自律与会员通知。' },
  example: { en: 'Find recent CADA notices for members', zh: '筛选近期协会会员通知' },
  read: context => page(context, 'Trends/list_89_1.html', associationLink, (match) => {
    const [, href = '', id = '', title = '', published = ''] = match
    return { id, issuer: '中国汽车流通协会', title: headline(title), published, url: 'https://www.cada.cn' + href }
  }),
})

const railLink = /href="\.\.\/zxdt_news\/(\d{6})\/t(\d{4})(\d{2})(\d{2})_(\d+)\.html"[^>]*>([^<]+)<\/a>/giu
const rail = notices({
  id: 'rail-12306', name: '铁路 12306', family: 'feeds', accent: '#006caf', origin: 'https://www.12306.cn',
  tested: 'China Railway 12306 public notices',
  summary: { en: 'Public train and ticketing notices. No live seat inventory or booking.', zh: '读取铁路运行和售票公告，不查询实时余票或办理购票。' },
  example: { en: 'Find additional train service notices for Shanghai', zh: '查看上海增开列车公告' },
  read: context => page(context, 'mormhweb/zxdt/index_zxdt.html', railLink, (match) => {
    const [, folder, year, month, day, id = '', title = ''] = match
    return {
      id, issuer: '中国铁路 12306', title: headline(title), published: `${year}-${month}-${day}`,
      url: `https://www.12306.cn/mormhweb/zxdt_news/${folder}/t${year}${month}${day}_${id}.html`,
    }
  }),
})

async function listings({ http }: AppContext, term: string) {
  const body = await http.json(z.object({
    type: z.literal('search'), web: z.object({ results: z.array(z.object({ title: z.string(), url: z.string() })) }).optional(),
  }), {
    path: 'res/v1/web/search',
    query: { q: 'site:www.shixiseng.com/intern/ ' + term, count: 20, text_decorations: false },
  })
  const results = new Map<string, { title: string; url: string; evidence: string }>()
  for (const row of body.web?.results ?? []) {
    const link = /^https:\/\/www\.shixiseng\.com\/intern\/(inn_[a-z0-9]+)(?:[?#].*)?$/iu.exec(row.url)
    const id = link?.[1]
    if (id && row.title.trim()) results.set(id, {
      title: headline(row.title), url: 'https://www.shixiseng.com/intern/' + id, evidence: 'Brave Search',
    })
  }
  return [...results.values()]
}

const jobView = { kind: 'items', title: 'title', url: 'url', details: ['evidence'] } as const
const internships = collectionApp({
  id: 'shixiseng', name: '实习僧 · Brave Search', family: 'search', accent: '#00a3be', cost: 'metered',
  server: { kind: 'fixed', url: 'https://api.search.brave.com' },
  auth: [tokenAuth({ header: 'x-subscription-token', help: {
    en: 'Use a Brave Search API key. Checks and queries consume your plan. Never enter a job-site password.',
    zh: '使用 Brave Search API 密钥。连接检查和查询均消耗套餐额度。请勿填写招聘网站密码。',
  } })],
  tested: 'Brave Web Search API v1, public Shixiseng job links only',
  summary: {
    en: 'Discover public Shixiseng listings in Brave’s index. Confirm availability on the original page.',
    zh: '通过 Brave 公开索引发现实习僧职位。是否仍在招聘请以职位原页为准。',
  },
  example: { en: 'Look for indexed data internships in Shanghai', zh: '搜索上海数据实习职位的公开链接' },
  list: {
    id: 'jobs.list', title: { en: 'Indexed job links', zh: '已收录职位链接' }, view: jobView,
    description: 'Read public Shixiseng job links indexed by Brave. Results may include closed positions.',
    read: context => listings(context, '实习'),
  },
  extra: [operation({
    id: 'jobs.search', title: { en: 'Find indexed internships', zh: '搜索已收录实习职位' }, effect: 'read', input: search,
    description: 'Send job keywords to Brave Search and return only indexed Shixiseng internship links. This consumes search quota.',
    async run(context, input) {
      const found = await listings(context, input.keyword)
      return { data: found.slice(0, context.maxItems), more: found.length > context.maxItems }
    },
  })],
  results: { 'jobs.search': jobView },
})

/** Public notices support opt-in watches. Paid search only runs on an explicit read or check. */
export const disclosureApps: readonly AppDefinition[] = [hkex, cninfo, cada, rail, internships]
