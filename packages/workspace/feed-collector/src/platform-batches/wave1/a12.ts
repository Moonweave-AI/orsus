/** Public feeds for wave 1 group a12. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import { pinterestTrending } from '../../routes/pinterest-native.ts'
import type { ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT

function jsonDocument(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : undefined
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function isoMillis(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function parseCisa(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid CISA exploited vulnerabilities'))
  const vulnerabilities = payload?.vulnerabilities
  if (!Array.isArray(vulnerabilities)) throw new Error('Invalid CISA exploited vulnerabilities')
  return vulnerabilities.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = text(entry?.cveID)
    const title = text(entry?.vulnerabilityName)
    if (!id || !/^CVE-\d{4}-\d{4,}$/.test(id) || !title) return []
    const publishedAt = text(entry?.dateAdded)
    const summary = text(entry?.shortDescription)
    return [{
      id, title, url: `https://nvd.nist.gov/vuln/detail/${id}`,
      ...(publishedAt && /^\d{4}-\d{2}-\d{2}$/.test(publishedAt) && { publishedAt }),
      ...(summary && { summary }),
    }]
  })
}

function parseRedHat(body: string): readonly ParsedFeedItem[] {
  const payload = jsonDocument(body, 'Invalid Red Hat CVE feed')
  if (!Array.isArray(payload)) throw new Error('Invalid Red Hat CVE feed')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = text(entry?.CVE)
    if (!id || !/^CVE-\d{4}-\d{4,}$/.test(id)) return []
    const title = text(entry?.bugzilla_description) ?? id
    const publishedAt = text(entry?.public_date)
    return [{ id, title, url: `https://nvd.nist.gov/vuln/detail/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseSteamSellers(body: string): readonly ParsedFeedItem[] {
  const items = record(jsonDocument(body, 'Invalid Steam top sellers'))?.items
  if (!Array.isArray(items)) throw new Error('Invalid Steam top sellers')
  return items.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const title = text(entry?.name)
    const logo = text(entry?.logo)
    const id = logo ? /\/apps\/(\d{1,10})\//.exec(logo)?.[1] : undefined
    if (!title || !id) return []
    return [{ id, title, url: `https://store.steampowered.com/app/${id}` }]
  })
}

function parseOpenXLab(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid OpenXLab datasets'))
  const list = record(payload?.data)?.list
  if (payload?.code !== 0 || !Array.isArray(list)) throw new Error('Invalid OpenXLab datasets')
  return list.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const name = text(entry?.name)
    if (!name || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name)) return []
    const id = typeof entry?.id === 'number' || typeof entry?.id === 'string' ? String(entry.id) : name
    if (!id) return []
    const publishedAt = isoMillis(entry?.createdAt) ?? isoMillis(entry?.lastUpdateTime)
    return [{
      id, title: text(entry?.displayName) ?? name, url: `https://openxlab.org.cn/datasets/${name}`,
      ...(publishedAt && { publishedAt }),
    }]
  })
}

function parseMisskey(body: string): readonly ParsedFeedItem[] {
  const payload = jsonDocument(body, 'Invalid Misskey notes')
  if (!Array.isArray(payload)) throw new Error('Invalid Misskey notes')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const note = record(value)
    const id = text(note?.id)
    const title = text(note?.text) ?? text(note?.cw)
    if (!id || !/^[A-Za-z0-9]{1,32}$/.test(id) || !title) return []
    const publishedAt = text(note?.createdAt)
    return [{ id, title, url: `https://misskey.io/notes/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGitCode(body: string): readonly ParsedFeedItem[] {
  const content = record(jsonDocument(body, 'Invalid GitCode feed'))?.content
  if (!Array.isArray(content)) throw new Error('Invalid GitCode feed')
  const sample: unknown = content.find(item => item && typeof item === 'object')
  return sample && typeof sample === 'object' && 'authored_date' in sample ? parseGitCodeCommits(content) : parseGitCodeProjects(content)
}

function parseGitCodeProjects(content: readonly unknown[]): readonly ParsedFeedItem[] {
  return content.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const name = text(entry?.name) ?? text(entry?.full_name)
    const id = typeof entry?.id === 'number' || typeof entry?.id === 'string' ? String(entry.id) : undefined
    const url = httpsUrl(entry?.web_url) ?? httpsUrl(entry?.url)
    if (!name || !id || !url || !url.startsWith('https://gitcode.com/')) return []
    const publishedAt = text(entry?.updated_at)
    const summary = text(entry?.description)
    return [{ id, title: name, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function parseGitCodeCommits(content: readonly unknown[]): readonly ParsedFeedItem[] {
  return content.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = text(entry?.id)
    const title = text(entry?.title) ?? text(entry?.message)?.split('\n').find(line => line.trim())?.trim()
    if (!id || !/^[a-f0-9]{7,40}$/.test(id) || !title) return []
    const publishedAt = text(entry?.authored_date)
    return [{ id, title, ...(publishedAt && { publishedAt }) }]
  })
}

function visibleText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_match, digits: string) => {
      const code = Number(digits)
      if (code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ''
      return String.fromCodePoint(code)
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function parseTelegram(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('tgme_widget_message')) throw new Error('Invalid Telegram channel preview')
  return body.split('data-post="').slice(1).flatMap((chunk): ParsedFeedItem[] => {
    const post = /^([A-Za-z][A-Za-z0-9_]{4,31})\/(\d{1,12})"/.exec(chunk)
    const title = visibleText(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/.exec(chunk)?.[1] ?? '')
    if (!post || !title) return []
    const publishedAt = /datetime="([^"]+)"/.exec(chunk)?.[1]
    return [{
      id: `${post[1]}/${post[2]}`, title, url: `https://t.me/${post[1]}/${post[2]}`,
      ...(publishedAt && { publishedAt }),
    }]
  })
}

const openXLabList = 'https://openxlab.org.cn/datasets/api/v3/datasets/list'
const misskeyNotes = { limit: 20 }

function openXLabBody(field: string): string {
  return JSON.stringify({ pageNo: 1, pageSize: 20, sorts: [{ fixedField: field, direction: 'descend' }] })
}

function gitCodeName(input: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(input) && !input.includes('..')
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '安全通告CVE', flow: 'F4', url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json', userAgent, parse: parseCisa },
  { sourceName: '安全通告CVE', flow: 'F5', url: 'https://access.redhat.com/hydra/rest/securitydata/cve.json?per_page=20&page=1', userAgent, parse: parseRedHat },
  { sourceName: 'SteamDB', flow: 'F4', url: 'https://store.steampowered.com/search/results/?json=1&filter=topsellers&page=1&count=20&cc=US&l=english', userAgent, parse: parseSteamSellers },
  { sourceName: 'SteamDB', flow: 'F5', url: 'https://github.com/SteamTracking/SteamTracking/commits/master.atom', userAgent },
  { sourceName: 'OpenXLab', flow: 'F4', url: openXLabList, userAgent, postJson: openXLabBody('downloadCountWeek'), parse: parseOpenXLab },
  { sourceName: 'OpenXLab', flow: 'F5', url: openXLabList, userAgent, postJson: openXLabBody('createdAt'), parse: parseOpenXLab },
  { sourceName: 'GitCode', flow: 'F4', url: 'https://gitcode.com/api/v1/search/nauth/home/indexHotProject', userAgent, parse: parseGitCode },
  { sourceName: 'Misskey', flow: 'F1', url: 'https://misskey.io/api/notes/global-timeline', userAgent, postJson: JSON.stringify(misskeyNotes), parse: parseMisskey },
  { sourceName: 'Misskey', flow: 'F3', url: 'https://misskey.io/api/notes/local-timeline', userAgent, postJson: JSON.stringify(misskeyNotes), parse: parseMisskey },
  { sourceName: 'Misskey', flow: 'F4', url: 'https://misskey.io/api/notes/featured', userAgent, postJson: JSON.stringify(misskeyNotes), parse: parseMisskey },
  pinterestTrending,
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Telegram公开频道', {
    input: 'channel', flows: ['F2', 'F3', 'F4', 'F5'], format: 'xml', fixedOrigin: 'https://t.me', parse: parseTelegram,
    resolve(input, flow) {
      if (!['F2', 'F3', 'F4', 'F5'].includes(flow) || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(input)) return undefined
      return new URL(`https://t.me/s/${input}`)
    },
  }],
  ['GitCode', {
    input: 'query', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://gitcode.com', parse: parseGitCode,
    resolve(input, flow) {
      if (flow === 'F2' && gitCodeName(input)) return new URL(`https://gitcode.com/api/v1/profile/${input}/created_projects?page=1&per_page=20`)
      if (flow === 'F3' && /^[a-f0-9]{24}$/.test(input)) return new URL(`https://gitcode.com/api/v2/topics/${input}/projects?page=1&per_page=20`)
      if (flow === 'F5') {
        const parts = input.split('/')
        if (parts.length < 2 || parts.length > 4 || parts.some(part => !gitCodeName(part))) return undefined
        return new URL(`https://gitcode.com/api/v2/projects/${encodeURIComponent(input)}/repository/commits?per_page=20`)
      }
      return undefined
    },
  }],
  ['Misskey', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://misskey.io',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9_]{1,20}$/.test(input)) return undefined
      return new URL(`https://misskey.io/@${input}.rss`)
    },
  }],
  ['Pinterest', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.pinterest.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(input)) return undefined
      return new URL(`https://www.pinterest.com/${input}/feed.rss`)
    },
  }],
])
