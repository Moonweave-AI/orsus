/** Desktop session feeds for wave 2 group b03. */
import { createHash } from 'node:crypto'
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const CTO_TOPIC = /^[a-z]{2,32}$/
const CTO_ARTICLE = /^https:\/\/www\.51cto\.com\/article\/(\d+)\.html$/
const GUBA_CODE = /^[A-Za-z0-9]{2,12}$/
const GUBA_UID = /^[0-9]{13,20}$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown, min: number, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  if (!raw || raw.length < min || raw.length > max || !/^\d+$/.test(raw)) return undefined
  return raw
}

function stamp(value: unknown): string | undefined {
  const time = text(value)
  return time && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time) ? time : undefined
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function ctoSign(path: string, payload: Readonly<Record<string, string | number>>, timestamp: number, token: string): string {
  const keys = [...Object.keys(payload), 'timestamp', 'token'].sort().join(',')
  return md5(md5(path) + md5(keys + md5(token) + String(timestamp)))
}

async function readJson(response: Response, message: string): Promise<Record<string, unknown>> {
  if (!response.ok) throw new Error(message)
  const payload = record(JSON.parse(await response.text()))
  if (!payload) throw new Error(message)
  return payload
}

/** Read a signed 51CTO topic list. `args.topic` is `news` or a selected topic slug. */
async function readCto({ args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch }): Promise<unknown> {
  const topic = args.topic
  if (typeof topic !== 'string' || !CTO_TOPIC.test(topic)) throw new Error('Invalid 51CTO articles')
  const tokenBody = await readJson(await fetch('https://api-media.51cto.com/api/token-get'), 'Invalid 51CTO articles')
  const token = text(record(record(tokenBody.data)?.data)?.token)
  if (tokenBody.code !== 200 || !token || !/^[A-Za-z0-9+/=_-]{8,200}$/.test(token)) throw new Error('Invalid 51CTO articles')
  const timestamp = Date.now()
  const payload = { page: 1, page_size: 20, limit_time: 0, name_en: topic }
  const url = new URL('https://api-media.51cto.com/index/index/recommend')
  url.searchParams.set('page', '1')
  url.searchParams.set('page_size', '20')
  url.searchParams.set('limit_time', '0')
  url.searchParams.set('name_en', topic)
  url.searchParams.set('timestamp', String(timestamp))
  url.searchParams.set('token', token)
  url.searchParams.set('sign', ctoSign('index/index/recommend', payload, timestamp, token))
  const body = await readJson(await fetch(url), 'Invalid 51CTO articles')
  const data = record(body.data)
  const list = record(data?.data)?.list
  if (body.code !== 200 || data?.status !== 'success' || !Array.isArray(list)) throw new Error('Invalid 51CTO articles')
  return list.flatMap((value) => {
    const item = record(value)
    const id = digits(item?.article_id, 1, 12)
    const title = text(item?.title)
    const link = text(item?.url)
    if (!id || !title || link !== `https://www.51cto.com/article/${id}.html` || !CTO_ARTICLE.test(link)) return []
    const publishedAt = stamp(item?.pubdate)
    return [{ id, title, url: link, ...(publishedAt && { publishedAt }) }]
  })
}

/** Read one Eastmoney guba user's public posts. */
async function readGubaUser(
  { args, fetch }: { args: Readonly<Record<string, unknown>>; fetch: typeof globalThis.fetch },
): Promise<unknown> {
  const uid = args.uid
  if (typeof uid !== 'string' || !GUBA_UID.test(uid)) throw new Error('Invalid Eastmoney guba user')
  const url = new URL('https://i.eastmoney.com/api/guba/postCenterList')
  url.searchParams.set('uid', uid)
  url.searchParams.set('pagenum', '1')
  url.searchParams.set('pagesize', '20')
  url.searchParams.set('type', '1')
  url.searchParams.set('filterType', '2')
  url.searchParams.set('onlyYt', '0')
  const body = await readJson(await fetch(url), 'Invalid Eastmoney guba user')
  if (body.re !== true || !Array.isArray(body.result)) throw new Error('Invalid Eastmoney guba user')
  return body.result.flatMap((value) => {
    const item = record(value)
    const id = digits(item?.post_id, 6, 12)
    const code = text(record(item?.post_guba)?.stockbar_code)
    const title = text(item?.post_title)
    if (!id || !code || !GUBA_CODE.test(code) || !title) return []
    const publishedAt = stamp(item?.post_publish_time)
    return [{ id, title, url: `https://guba.eastmoney.com/news,${code},${id}.html`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('51CTO', 'https://www.51cto.com', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://api-media.51cto.com'], maxRequests: 2,
      parameters: [{ name: 'topic', required: true }],
      input: { kind: 'community', argument: 'topic', pattern: '[a-z]{2,32}' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: readCto,
    },
    F5: {
      driver: 'local', browser: false, args: { topic: 'news' }, networkOrigins: ['https://api-media.51cto.com'], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: readCto,
    },
  }),
  defineFeedSource('东方财富股吧', 'https://guba.eastmoney.com', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://i.eastmoney.com'], maxRequests: 1,
      parameters: [{ name: 'uid', required: true }],
      input: { kind: 'account', argument: 'uid', pattern: '[0-9]{13,20}' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: readGubaUser,
    },
  }),
]
