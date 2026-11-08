/** Public feeds for wave 1 group a17. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const CALENDAR_ID = /^[a-z0-9][a-z0-9._+-]{0,64}(?:#[a-z0-9][a-z0-9._+-]{0,48})?@[a-z0-9][a-z0-9.-]{1,80}$/i
const BOARD_ID = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const PLEROMA_ID = /^[A-Za-z0-9]{4,32}$/
const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'

function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function plainText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const stripped = value.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return stripped || undefined
}

function httpsUrl(value: unknown, hostname?: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return undefined
  if (hostname && url.hostname !== hostname) return undefined
  return url.href
}

function base36(id: number): string {
  let remainder = id
  let encoded = ''
  while (remainder > 0) {
    encoded = BASE36.charAt(remainder % 36) + encoded
    remainder = Math.floor(remainder / 36)
  }
  return encoded
}

function plurkItem(value: unknown): ParsedFeedItem[] {
  const plurk = fields(value)
  if (!plurk || typeof plurk.plurk_id !== 'number' || !Number.isSafeInteger(plurk.plurk_id) || plurk.plurk_id <= 0) return []
  if (plurk.limited_to !== undefined && plurk.limited_to !== null) return []
  const title = plainText(plurk.content_raw) ?? plainText(plurk.content)
  if (!title) return []
  const publishedAt = typeof plurk.posted === 'string' ? plurk.posted : undefined
  return [{ id: String(plurk.plurk_id), title, url: `https://www.plurk.com/p/${base36(plurk.plurk_id)}`, ...(publishedAt && { publishedAt }) }]
}

function parsePlurkTop(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (!payload || !Array.isArray(payload.stats)) throw new Error('Invalid Plurk top replurks')
  return payload.stats.flatMap((value: unknown): ParsedFeedItem[] => {
    if (!Array.isArray(value) || value.length < 2) return []
    return plurkItem(value[1])
  })
}

function parsePlurkAnonymous(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (!payload) throw new Error('Invalid Plurk anonymous feed')
  return Object.entries(payload).flatMap(([key, value]) => key === 'pids' || key === 'count' ? [] : plurkItem(value))
}

function parsePlurkOfficial(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Plurk official feed')
  return payload.flatMap(plurkItem)
}

function parseRemotive(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (!payload || !Array.isArray(payload.jobs)) throw new Error('Invalid Remotive jobs')
  return payload.jobs.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = fields(value)
    const title = job ? plainText(job.title) : undefined
    const url = job ? httpsUrl(job.url, 'remotive.com') : undefined
    if (!job || typeof job.id !== 'number' || !Number.isSafeInteger(job.id) || job.id <= 0 || !title || !url) return []
    const publishedAt = typeof job.publication_date === 'string' ? job.publication_date : undefined
    return [{ id: String(job.id), title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGreenhouse(body: string): readonly ParsedFeedItem[] {
  const payload = fields(JSON.parse(body))
  if (!payload || !Array.isArray(payload.jobs)) throw new Error('Invalid Greenhouse jobs')
  return payload.jobs.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = fields(value)
    const title = job ? plainText(job.title) : undefined
    const url = job ? httpsUrl(job.absolute_url) : undefined
    if (!job || typeof job.id !== 'number' || !Number.isSafeInteger(job.id) || job.id <= 0 || !title || !url) return []
    const publishedAt = typeof job.updated_at === 'string' ? job.updated_at : undefined
    return [{ id: String(job.id), title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parsePleromaLocal(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Pleroma local timeline')
  return payload.flatMap((value: unknown): ParsedFeedItem[] => {
    const status = fields(value)
    if (!status || typeof status.id !== 'string' || !PLEROMA_ID.test(status.id) || status.visibility !== 'public') return []
    const account = fields(status.account)
    const content = status.sensitive === true ? plainText(status.spoiler_text) : plainText(status.content)
    const title = content && content !== '.' ? content : account && (plainText(account.display_name) ?? plainText(account.username))
    if (!title) return []
    const publishedAt = typeof status.created_at === 'string' ? status.created_at : undefined
    return [{ id: status.id, title, url: `https://pleroma.soykaf.com/notice/${status.id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function icsValue(event: string, name: string): string | undefined {
  for (const line of event.split(/\r?\n/)) {
    if (!line.startsWith(`${name}:`) && !line.startsWith(`${name};`)) continue
    const raw = line.slice(line.indexOf(':') + 1).trim()
    const value = raw.replace(/\\n/g, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim()
    return value || undefined
  }
  return undefined
}

function parseGoogleCalendar(body: string): readonly ParsedFeedItem[] {
  const document = body.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').trim()
  if (!document.startsWith('BEGIN:VCALENDAR')) throw new Error('Invalid Google Calendar feed')
  return document.split('BEGIN:VEVENT').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('END:VEVENT')
    if (end < 0) return []
    const event = block.slice(0, end)
    const id = icsValue(event, 'UID')
    const title = icsValue(event, 'SUMMARY')
    if (!id || !title) return []
    const publishedAt = icsValue(event, 'DTSTART')
    const link = icsValue(event, 'URL')
    const url = link && /^https:\/\//.test(link) ? link : undefined
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '招聘职位变动', flow: 'F1', url: 'https://remotive.com/api/remote-jobs?limit=20', parse: parseRemotive },
  { sourceName: 'Plurk', flow: 'F1', url: 'https://www.plurk.com/Stats/topReplurks?period=day&lang=zh&limit=20', parse: parsePlurkTop },
  { sourceName: 'Plurk', flow: 'F3', url: 'https://www.plurk.com/Stats/getAnonymousPlurks?offset=0&limit=20', parse: parsePlurkAnonymous },
  { sourceName: 'Plurk', flow: 'F5', url: 'https://www.plurk.com/PlurkTop/fetchOfficialPlurks?lang=zh', parse: parsePlurkOfficial },
  { sourceName: 'Pleroma Akkoma', flow: 'F3', url: 'https://pleroma.soykaf.com/api/v1/timelines/public?local=true&limit=20', parse: parsePleromaLocal },
  { sourceName: 'Odnoklassniki', flow: 'F1', url: 'https://ok.ru/atom-feed/collection' },
  { sourceName: 'Odnoklassniki', flow: 'F3', url: 'https://ok.ru/atom-feed/hobby' },
  { sourceName: 'Google Calendar更新', flow: 'F5', url: 'https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics', parse: parseGoogleCalendar },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['招聘职位变动', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://boards-api.greenhouse.io',
    resolve(input, flow) {
      if (flow !== 'F5' || !BOARD_ID.test(input)) return undefined
      return new URL(`https://boards-api.greenhouse.io/v1/boards/${input}/jobs`)
    },
    parse: parseGreenhouse,
  }],
  ['Google Calendar更新', {
    input: 'channel', flows: ['F5'], format: 'xml', fixedOrigin: 'https://calendar.google.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !CALENDAR_ID.test(input)) return undefined
      return new URL(`https://calendar.google.com/calendar/ical/${encodeURIComponent(input)}/public/basic.ics`)
    },
    parse: parseGoogleCalendar,
  }],
])
