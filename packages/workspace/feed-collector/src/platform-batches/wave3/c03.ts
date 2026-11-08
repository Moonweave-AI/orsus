/** Public feeds for wave 3 group c03. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const TEACHER_ID = /^[1-9]\d{0,6}$/
const ARTICLE_ID = /^[1-9]\d{0,12}$/
const ENID = /^[A-Za-z0-9]{8,64}$/
const TEACHERS = 'https://aiquan.dedao.cn/aichannel/bauhinia/h5/class/sphere/teachers'
const ITEM_LIMIT = 30

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function digits(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 1) return undefined
    const raw = String(value)
    return pattern.test(raw) ? raw : undefined
  }
  return typeof value === 'string' && pattern.test(value) ? value : undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(message, { cause: error })
  }
}

function seconds(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000_000_000 || value > 4_000_000_000) return undefined
  return new Date(value * 1000).toISOString()
}

function sessionCookies(headers: Headers): { token: string; cookie: string } | undefined {
  const pairs: string[] = []
  let token: string | undefined
  for (const line of headers.getSetCookie()) {
    const segment = line.split(';', 1)[0]
    if (!segment) continue
    const pair = /^([A-Za-z0-9_-]+)=([A-Za-z0-9._~+-]{1,256})$/.exec(segment.trim())
    if (!pair) continue
    pairs.push(`${pair[1]}=${pair[2]}`)
    if (pair[1] === 'csrfToken') token = pair[2]
  }
  if (!token) return undefined
  return { token, cookie: pairs.join('; ') }
}

function parseDedaoTeachers(body: string, teacherId: string): readonly ParsedFeedItem[] {
  const payload = record(readJson(body, 'Invalid Dedao teachers'))
  const teachers = record(payload?.c)?.teacher_list
  if (record(payload?.h)?.c !== 0 || !Array.isArray(teachers)) throw new Error('Invalid Dedao teachers')
  const teacher = teachers.map(record).find(item => digits(item?.id, TEACHER_ID) === teacherId)
  if (!teacher) return []
  if (!Array.isArray(teacher.article_list)) throw new Error('Invalid Dedao teachers')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of teacher.article_list) {
    if (items.length >= ITEM_LIMIT) break
    const article = record(value)
    const id = digits(article?.id_str, ARTICLE_ID) ?? digits(article?.id, ARTICLE_ID)
    const title = text(article?.title)
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    const enid = text(article?.enid)
    const url = ENID.test(enid) ? `https://aiquan.dedao.cn/learn?id=${enid}` : undefined
    const publishedAt = seconds(article?.publish_time)
    const summary = text(article?.summary)
    items.push({
      id, title,
      ...(url && { url }),
      ...(publishedAt && { publishedAt }),
      ...(summary && summary !== title && { summary }),
    })
  }
  return items
}

/** Read one teacher's public articles. The page cookie is an anonymous CSRF token. */
async function readDedaoTeacher(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const teacher = url.searchParams.get('teacher') ?? ''
  if (!TEACHER_ID.test(teacher)) throw new Error('Invalid Dedao teacher')
  const home = await fetcher('https://aiquan.dedao.cn/', {
    headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT },
  })
  if (!home.ok) throw new Error(`Dedao returned HTTP ${home.status}`)
  await home.text()
  const session = sessionCookies(home.headers)
  if (!session) throw new Error('Invalid Dedao session')
  const response = await fetcher(TEACHERS, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      cookie: session.cookie,
      origin: 'https://aiquan.dedao.cn',
      referer: 'https://aiquan.dedao.cn/',
      'user-agent': DEFAULT_USER_AGENT,
      'xi-csrf-token': session.token,
      'xi-dt': 'web',
    },
    body: '{}',
  })
  if (!response.ok) throw new Error(`Dedao returned HTTP ${response.status}`)
  return parseDedaoTeachers(await response.text(), teacher)
}

/** Fixed public endpoints for this group. A single DeviantArt tag is not the topic flow. */
export const publicRoutes: readonly FeedRoute[] = []

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['得到', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://aiquan.dedao.cn', maxRequests: 2,
    resolve(input, flow) {
      if (flow !== 'F5' || !TEACHER_ID.test(input)) return undefined
      const url = new URL(TEACHERS)
      url.searchParams.set('teacher', input)
      return url
    },
    readFixed: readDedaoTeacher,
  }],
])
