/** Desktop session feeds for wave 2 group b15. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const feedFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const ZHAOPIN_COMPANY = /^CZ\d{6,18}$/
const LIEPIN_COMPANY = /^[1-9]\d{4,12}$/
const ZHIHU_WELL = /^[1-9]\d{15,20}$/
const ZHIHU = 'https://www.zhihu.com'
const ZHIHU_API = 'https://api.zhihu.com'
const ZHIHU_CATALOG_LIMIT = 20
const ZHIHU_CATALOG_PAGES = 3
const MAIL_SENDER = '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}'
const PROTON_SENDER = new RegExp(`^${MAIL_SENDER}$`)
const PROTON = 'https://mail.proton.me'

interface FeedRow {
  id: string
  title: string
  url: string
  publishedAt?: string
}

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

async function readText(fetch: typeof globalThis.fetch, url: string, message: string): Promise<string> {
  const response = await fetch(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return response.text()
}

function extractState(html: string, message: string): Record<string, unknown> {
  const marker = '__INITIAL_STATE__='
  const start = html.indexOf(marker)
  if (start < 0 || html[start + marker.length] !== '{') throw new Error(message)
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start + marker.length; index < html.length; index++) {
    const character = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') { inString = true; continue }
    if (character === '{') depth++
    else if (character === '}') {
      depth--
      if (depth === 0) return fields(readJson(html.slice(start + marker.length, index + 1), message))
    }
  }
  throw new Error(message)
}

function zhaopinJobs(html: string): FeedRow[] {
  const list = extractState(html, 'Invalid Zhaopin jobs').positionList
  if (!Array.isArray(list)) throw new Error('Invalid Zhaopin jobs')
  return list.flatMap((value): FeedRow[] => {
    const job = fields(value)
    const id = typeof job.number === 'string' && /^CC[0-9A-Z]+$/.test(job.number) ? job.number : ''
    const title = typeof job.name === 'string' ? job.name.trim() : ''
    const url = typeof job.positionURL === 'string' && job.positionURL.startsWith('https://www.zhaopin.com/jobdetail/') ? job.positionURL : ''
    if (!id || !title || !url) return []
    const publishedAt = typeof job.publishTime === 'string' && job.publishTime.trim() ? job.publishTime.trim() : undefined
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function zhaopinCompanyJobs(html: string): FeedRow[] {
  if (!html.includes('hot-job__title')) throw new Error('Invalid Zhaopin company jobs')
  return [...html.matchAll(
    /href="(https:\/\/www\.zhaopin\.com\/jobdetail\/(CC[0-9A-Z]+)\.htm)"[^>]*class="hot-job__title"[^>]*>\s*([^<]+?)\s*</g,
  )].flatMap((match): FeedRow[] => {
    const title = match[3]?.trim() ?? ''
    if (!match[1] || !match[2] || !title) return []
    return [{ id: match[2], title, url: match[1] }]
  })
}

function liepinJobs(html: string, message: string): FeedRow[] {
  if (!html.includes('https://www.liepin.com/job/')) throw new Error(message)
  return html.split('https://www.liepin.com/job/').slice(1).flatMap((part): FeedRow[] => {
    const id = /^(\d+)\.shtml/.exec(part)?.[1]
    const title = /<(?:span class='jobcard2-title[^']*'|div class="name")>\s*([^<]+?)\s*</.exec(part)?.[1]?.trim()
    if (!id || !title) return []
    return [{ id, title, url: `https://www.liepin.com/job/${id}.shtml` }]
  })
}

function gfanItems(html: string, kind: 'featured' | 'headlines' | 'channel'): FeedRow[] {
  const message = kind === 'channel' ? 'Invalid Gfan section' : 'Invalid Gfan headlines'
  const pattern = kind === 'featured'
    ? /<div class="item">\s*<a href="https:\/\/www\.gfan\.com\/info\/(\d+)\.html"[^>]*>\s*([^<]+?)\s*<\/a>/g
    : kind === 'headlines'
      ? /href="https:\/\/www\.gfan\.com\/info\/(\d+)\.html"(?:(?!info\/\d+\.html)[\s\S]){0,240}?<p class="text">\s*([^<]+?)\s*<\/p>/g
      : /href="https:\/\/www\.gfan\.com\/info\/(\d+)\.html"(?:(?!info\/\d+\.html)[\s\S]){0,700}?<div class="title">\s*([^<]+?)\s*<\/div>/g
  const marker = kind === 'featured' ? 'nav-content' : kind === 'headlines' ? 'headline-content' : 'class="title"'
  if (!html.includes(marker)) throw new Error(message)
  return [...html.matchAll(pattern)].flatMap((match): FeedRow[] => {
    const title = match[2]?.replace(/\s+/g, ' ').trim() ?? ''
    if (!match[1] || !title) return []
    return [{ id: match[1], title, url: `https://www.gfan.com/info/${match[1]}.html` }]
  })
}

function zhihuCatalogRows(data: unknown[], well: string): FeedRow[] {
  return data.flatMap((item): FeedRow[] => {
    const section = fields(item)
    const id = typeof section.id === 'string' && ZHIHU_WELL.test(section.id) ? section.id : ''
    const title = typeof section.title === 'string' ? section.title.trim() : ''
    const cell = fields(section.section_cell)
    const url = typeof cell.url === 'string' ? URL.parse(cell.url) : null
    if (!id || !title || !url || url.origin !== ZHIHU || url.username || url.password || url.hash
      || url.pathname !== '/market/manuscript' || url.searchParams.getAll('business_id').length !== 1
      || url.searchParams.get('business_id') !== well || url.searchParams.getAll('track_id').length !== 1
      || url.searchParams.get('track_id') !== id || url.searchParams.getAll('sku_type').length !== 1
      || url.searchParams.get('sku_type') !== 'paid_column') throw new Error('Invalid Zhihu salt chapter')
    const publishedAt = typeof section.published_at === 'number' && Number.isSafeInteger(section.published_at)
      && section.published_at > 0 && section.published_at <= 9_999_999_999
      ? new Date(section.published_at * 1000).toISOString() : undefined
    return [{ id, title, url: `${ZHIHU}/market/paid_column/${well}/section/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function protonItems(value: unknown, mailbox: 'inbox' | 'starred', sender?: string): Array<FeedRow & { summary?: string }> {
  const record = fields(value)
  if (record.failure === 'auth') throw new FeedAuthRequiredError()
  if (record.failure === 'http') throw new Error(`Proton Mail returned HTTP ${typeof record.status === 'number' ? record.status : 0}`)
  if (record.failure || !Array.isArray(record.messages) || typeof record.localID !== 'string' || !/^\d+$/.test(record.localID)) {
    throw new Error('Invalid Proton Mail messages')
  }
  const localID = record.localID
  return record.messages.flatMap((item): FeedRow[] => {
    const message = fields(item)
    const id = typeof message.id === 'string' && /^[A-Za-z0-9_=-]{1,512}$/.test(message.id) ? message.id : ''
    const title = typeof message.subject === 'string' ? message.subject.trim() : ''
    const address = typeof message.sender === 'string' && PROTON_SENDER.test(message.sender) ? message.sender : undefined
    if (!id || !title || (sender && address?.toLowerCase() !== sender.toLowerCase())) return []
    const publishedAt = typeof message.time === 'number' && Number.isFinite(message.time) ? new Date(message.time * 1000).toISOString() : undefined
    return [{ id, title, url: `https://mail.proton.me/u/${localID}/${mailbox}/${encodeURIComponent(id)}`,
      ...(publishedAt && { publishedAt }), ...(address && { summary: `Proton Mail · ${address}` }) }]
  })
}

function protonScript(mode: 'actor' | 'inbox' | 'starred', parameter?: { field: 'From' | 'Keyword'; value: string }): string {
  const label = mode === 'starred' ? '10' : '0'
  const filter = parameter ? `url.searchParams.set(${JSON.stringify(parameter.field)}, ${JSON.stringify(parameter.value)})` : ''
  return `(async () => {
    const origin = ${JSON.stringify(PROTON)}
    if (location.origin !== origin) return { failure: 'auth' }
    const currentSlot = () => location.pathname.match(/^\\/u\\/(\\d{1,9})(?:\\/|$)/)?.[1]
    const readyBy = Date.now() + 2500
    let localID = currentSlot()
    while (!localID && location.origin === origin && Date.now() < readyBy) {
      await new Promise(resolve => setTimeout(resolve, 100))
      localID = currentSlot()
    }
    if (!localID) return { failure: 'auth' }
    const storedSession = () => {
      try { return JSON.parse(localStorage.getItem('ps-' + localID) || 'null') }
      catch (error) { return null }
    }
    const session = storedSession()
    const validId = value => typeof value === 'string' && /^[A-Za-z0-9_=-]{1,512}$/.test(value)
    if (!validId(session?.UID) || !validId(session?.UserID)) return { failure: 'auth' }
    const sessionMatches = () => {
      const latest = storedSession()
      return location.origin === origin && currentSlot() === localID && latest?.UID === session.UID && latest?.UserID === session.UserID
    }
    const readText = async (response, limit) => {
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Proton response body')
      const decoder = new TextDecoder()
      let size = 0
      let text = ''
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) return text + decoder.decode()
          size += value.byteLength
          if (size > limit) throw new Error('Proton response exceeds limit')
          text += decoder.decode(value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
    }
    const script = Array.from(document.scripts).flatMap((element) => {
      try {
        const url = new URL(element.src, location.href)
        return url.origin === origin && /^\\/assets\\/static\\/index\\.[\\w-]+\\.js$/.test(url.pathname) ? [url.href] : []
      } catch (error) { return [] }
    })[0]
    if (!script) return { failure: 'client' }
    try {
      const request = { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(8000) }
      const source = await fetch(script, request)
      if (!source.ok) return { failure: 'http', status: source.status }
      const version = (await readText(source, 4 * 1024 * 1024)).match(/APP_NAME:\\s*["']proton-mail["'],\\s*APP_VERSION:\\s*["']([\\d.]+)["']/)
      if (!version) return { failure: 'client' }
      const apiRequest = { ...request, cache: 'no-store',
        headers: { accept: 'application/vnd.protonmail.v1+json', 'x-pm-uid': session.UID, 'x-pm-appversion': 'web-mail@' + version[1] } }
      if (!sessionMatches()) return { failure: 'auth' }
      if (${mode === 'actor'}) {
        const response = await fetch(new URL('/api/core/v4/users', origin).href, apiRequest)
        if (response.status === 401) return { failure: 'auth' }
        if (!response.ok) return { failure: 'http', status: response.status }
        const data = JSON.parse(await readText(response, 512 * 1024))
        if (data?.Code !== 1000 || !validId(data?.User?.ID)) return { failure: 'invalid' }
        if (data.User.ID !== session.UserID || !sessionMatches()) return { failure: 'auth' }
        const identity = new TextEncoder().encode(JSON.stringify([localID, data.User.ID]))
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity))
        return sessionMatches() ? { actor: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') } : { failure: 'auth' }
      }
      const url = new URL('/api/mail/v4/messages', location.origin)
      url.searchParams.set('LabelID', '${label}')
      url.searchParams.set('Sort', 'Time')
      url.searchParams.set('Desc', '1')
      url.searchParams.set('Page', '0')
      url.searchParams.set('PageSize', '20')
      ${filter}
      const response = await fetch(url.href, apiRequest)
      if (response.status === 401) return { failure: 'auth' }
      if (!response.ok) return { failure: 'http', status: response.status }
      const data = JSON.parse(await readText(response, 2 * 1024 * 1024))
      if (!sessionMatches()) return { failure: 'auth' }
      if (!data || data.Code !== 1000 || !Array.isArray(data.Messages)) return { failure: 'invalid' }
      const messages = []
      for (const item of data.Messages.slice(0, 20)) {
        if (!item || typeof item.ID !== 'string' || typeof item.Subject !== 'string') return { failure: 'invalid' }
        if ('${label}' === '10' && (!Array.isArray(item.LabelIDs) || !item.LabelIDs.includes('10'))) continue
        messages.push({ id: item.ID, subject: item.Subject, time: item.Time, sender: item.Sender?.Address })
      }
      return { localID, messages }
    } catch (error) { return { failure: 'network' } }
  })()`
}

const protonActor: FeedPageActor = {
  url: PROTON,
  async verifyActor(page) {
    const result = fields(await page.evaluate(protonScript('actor')))
    if (result.failure === 'auth') return null
    if (typeof result.actor !== 'string' || !/^[a-f0-9]{64}$/.test(result.actor)) throw new Error('Proton Mail account verification unavailable')
    return result.actor
  },
}

const protonBase = {
  driver: 'local', browser: true, authentication: 'required', origin: PROTON, authPage: protonActor,
  args: {}, networkOrigins: [PROTON], maxRequests: 2,
  fields: { ...feedFields, summary: 'summary' },
} as const

const protonSender: FeedCommand = {
  ...protonBase,
  input: { kind: 'account', argument: 'sender', pattern: MAIL_SENDER },
  parameters: [{ name: 'sender', required: true }],
  async read({ page, args }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new Error('Proton Mail requires a signed-in page')
    const sender = args.sender
    if (typeof sender !== 'string' || !PROTON_SENDER.test(sender)) throw new Error('Invalid Proton Mail sender')
    return protonItems(await page.evaluate(protonScript('inbox', { field: 'From', value: sender })), 'inbox', sender)
  },
}

async function readZhihuColumn(fetch: typeof globalThis.fetch, args: Readonly<Record<string, unknown>>): Promise<FeedRow[]> {
  const well = args.well
  if (typeof well !== 'string' || !ZHIHU_WELL.test(well)) throw new Error('Invalid Zhihu salt column')
  const path = `/remix/well/${well}/catalog`
  const rows = new Map<string, FeedRow>()
  for (let page = 0; page < ZHIHU_CATALOG_PAGES; page++) {
    const offset = page * ZHIHU_CATALOG_LIMIT
    const url = new URL(`${path}?limit=${ZHIHU_CATALOG_LIMIT}&offset=${offset}`, ZHIHU_API)
    const response = await fetch(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Zhihu salt column returned HTTP ${response.status}`)
    const result = fields(readJson(await response.text(), 'Invalid Zhihu salt column'))
    const paging = fields(result.paging)
    if (fields(result.extra).type !== 'paid_column' || !Array.isArray(result.data)
      || paging.offset !== offset || paging.limit !== ZHIHU_CATALOG_LIMIT || typeof paging.is_end !== 'boolean') {
      throw new Error('Invalid Zhihu salt column')
    }
    for (const row of zhihuCatalogRows(result.data, well)) if (!rows.has(row.id)) rows.set(row.id, row)
    if (paging.is_end || page + 1 === ZHIHU_CATALOG_PAGES) break
    const next = typeof paging.next === 'string' ? URL.parse(paging.next, url) : null
    if (result.data.length !== ZHIHU_CATALOG_LIMIT || !next || next.origin !== ZHIHU_API || next.pathname !== path
      || next.username || next.password || next.hash || next.searchParams.size !== 2
      || next.searchParams.get('limit') !== String(ZHIHU_CATALOG_LIMIT)
      || next.searchParams.get('offset') !== String(offset + ZHIHU_CATALOG_LIMIT)) throw new Error('Invalid Zhihu salt continuation')
  }
  return [...rows.values()]
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Proton Mail', PROTON, {
    F2: protonSender,
    F5: protonSender,
    F6: {
      ...protonBase,
      read: async ({ page }: Parameters<LocalFeedReader>[0]) => {
        if (!page) throw new Error('Proton Mail requires a signed-in page')
        return protonItems(await page.evaluate(protonScript('starred')), 'starred')
      },
    },
  }, {
    search: { flow: 'F2', command: {
      ...protonBase, input: { kind: 'query', argument: 'query', pattern: '[^\\x00-\\x1f\\x7f]{1,200}' },
      parameters: [{ name: 'query', required: true }],
      async read({ page, args }: Parameters<LocalFeedReader>[0]) {
        if (!page) throw new Error('Proton Mail requires a signed-in page')
        const query = args.query
        if (typeof query !== 'string' || !/^[^\x00-\x1f\x7f]{1,200}$/.test(query)) throw new Error('Invalid Proton Mail search')
        return protonItems(await page.evaluate(protonScript('inbox', { field: 'Keyword', value: query })), 'inbox')
      },
    } },
  }),
  defineFeedSource('智联招聘', 'https://www.zhaopin.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.zhaopin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => zhaopinJobs(await readText(fetch, 'https://www.zhaopin.com/jobs/?jl=530&order=11', 'Zhaopin jobs')),
    },
    F2: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.zhaopin.com'], maxRequests: 1, fields: feedFields,
      input: { kind: 'account', argument: 'company', pattern: 'CZ\\d{6,18}' },
      parameters: [{ name: 'company', required: true }],
      async read({ fetch, args }) {
        const company = args.company
        if (typeof company !== 'string' || !ZHAOPIN_COMPANY.test(company)) throw new Error('Invalid Zhaopin company')
        return zhaopinCompanyJobs(await readText(fetch, `https://www.zhaopin.com/companydetail/${company}.htm`, 'Zhaopin company jobs'))
      },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.zhaopin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => zhaopinJobs(await readText(fetch, 'https://www.zhaopin.com/jobs/?jl=530&order=2', 'Zhaopin jobs')),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.zhaopin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => zhaopinJobs(await readText(fetch, 'https://www.zhaopin.com/jobs/?jl=530&order=4', 'Zhaopin jobs')),
    },
  }),
  defineFeedSource('猎聘', 'https://www.liepin.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.liepin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => liepinJobs(await readText(fetch, 'https://www.liepin.com/', 'Liepin jobs'), 'Invalid Liepin jobs'),
    },
    F2: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.liepin.com'], maxRequests: 1, fields: feedFields,
      input: { kind: 'account', argument: 'company', pattern: '[1-9]\\d{4,12}' },
      parameters: [{ name: 'company', required: true }],
      async read({ fetch, args }) {
        const company = args.company
        if (typeof company !== 'string' || !LIEPIN_COMPANY.test(company)) throw new Error('Invalid Liepin company')
        return liepinJobs(await readText(fetch, `https://www.liepin.com/company/${company}/`, 'Liepin company jobs'), 'Invalid Liepin company jobs')
      },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.liepin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => liepinJobs(await readText(fetch, 'https://www.liepin.com/city-bj/', 'Liepin jobs'), 'Invalid Liepin jobs'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.liepin.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => liepinJobs(await readText(fetch, 'https://www.liepin.com/company/2174886/', 'Liepin company jobs'), 'Invalid Liepin company jobs'),
    },
  }),
  defineFeedSource('机锋论坛', 'https://www.gfan.com', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.gfan.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => gfanItems(await readText(fetch, 'https://www.gfan.com/phone.html', 'Gfan section'), 'channel'),
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.gfan.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => gfanItems(await readText(fetch, 'https://www.gfan.com/', 'Gfan headlines'), 'featured'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.gfan.com'], maxRequests: 1, fields: feedFields,
      read: async ({ fetch }) => gfanItems(await readText(fetch, 'https://www.gfan.com/', 'Gfan headlines'), 'headlines'),
    },
  }),
  defineFeedSource('知乎盐选', ZHIHU, {
    F2: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [ZHIHU_API],
      maxRequests: ZHIHU_CATALOG_PAGES, fields: feedFields,
      input: { kind: 'channel', argument: 'well', pattern: '[1-9]\\d{15,20}' },
      parameters: [{ name: 'well', required: true }],
      read: ({ fetch, args }) => readZhihuColumn(fetch, args),
    },
  }),
]
