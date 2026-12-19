/** Desktop session feeds for wave 2 group b19. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture } from '../wave4/d01-transport.ts'

interface FeedRow {
  id: string
  title: string
  url?: string
  publishedAt?: string
}

const rowFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const feedUserAgent = 'Orsus/1.0 (+https://orsus.app)'
const lihkgOrigin = 'https://lihkg.com'
const maimaiIndex = 'https://maimai.cn/seo/index/sitemap.xml'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function decodeXml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function lihkgRows(value: unknown, message: string): FeedRow[] {
  const payload = record(value)
  if (payload?.success !== 1) throw new Error(message)
  const items = record(payload.response)?.items
  if (!Array.isArray(items)) throw new Error(message)
  return items.flatMap((entry): FeedRow[] => {
    const thread = record(entry)
    const title = text(thread?.title)
    const id = typeof thread?.thread_id === 'number' && Number.isSafeInteger(thread.thread_id) ? String(thread.thread_id) : ''
    if (!id || !title) return []
    const publishedAt = typeof thread?.create_time === 'number' && Number.isFinite(thread.create_time)
      ? new Date(thread.create_time * 1000).toISOString()
      : undefined
    return [{ id, title, url: `${lihkgOrigin}/thread/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

async function lihkgDocument(fetch: typeof globalThis.fetch, url: string, message: string): Promise<FeedRow[]> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', Referer: `${lihkgOrigin}/`, 'User-Agent': feedUserAgent },
  })
  if (!response.ok) throw new Error(`LIHKG returned HTTP ${response.status}`)
  return lihkgRows(readJson(await response.text(), message), message)
}

function lihkgCategory(category: unknown): string {
  if (typeof category !== 'string' || !/^(?:[1-9]|[1-3][0-9]|4[01])$/.test(category)) throw new Error('Invalid LIHKG category')
  return category
}

function lihkgUser(user: unknown): string {
  if (typeof user !== 'string' || !/^[1-9][0-9]{0,9}$/.test(user)) throw new Error('Invalid LIHKG user')
  return user
}

async function lihkgFollowing(page: IPage | null): Promise<FeedRow[]> {
  const signedOut = async (active: IPage) => active.evaluate(origin =>
    location.origin === origin && !localStorage.getItem('user'), lihkgOrigin)
  const payload = await capture(page, {
    origin: lihkgOrigin, path: '/api_v2/thread/following', method: 'GET',
    matches: url => url.searchParams.get('page') === '1',
  }, async (active) => {
    await active.goto(`${lihkgOrigin}/following`)
    if (await signedOut(active)) throw new FeedAuthRequiredError()
  }, signedOut)
  if (payload.error_code === 4) throw new FeedAuthRequiredError()
  const items = lihkgRows(payload, 'Invalid LIHKG following')
  const entries = record(payload.response)?.items
  if (!items.length && Array.isArray(entries) && entries.length) throw new Error('Invalid LIHKG following entries')
  return items
}

function lagouScript(): string {
  return `(() => {
    const html = document.documentElement ? document.documentElement.innerHTML : ''
    if (html.includes('aliyun_waf_aa')) return { error: 'waf' }
    const rows = []
    for (const anchor of document.querySelectorAll('a[href*="/wn/jobs/"]')) {
      const href = typeof anchor.href === 'string' ? anchor.href : ''
      const matched = href.match(/\\/wn\\/jobs\\/(\\d+)\\.html/)
      const title = (anchor.textContent || '').replace(/\\s+/g, ' ').trim()
      if (!matched || !title) continue
      rows.push({ id: matched[1], title, url: href.split('?')[0] })
    }
    return { rows }
  })()`
}

async function lagouJobs(page: IPage | null, url: string): Promise<FeedRow[]> {
  if (!page) throw new Error('Lagou jobs require the site window')
  await page.goto(url, { waitUntil: 'load' })
  const value: unknown = await page.evaluate(lagouScript())
  const payload = record(value)
  if (payload?.error === 'waf') throw new Error('Lagou returned a browser verification page')
  const rows = payload?.rows
  if (!Array.isArray(rows)) throw new Error('Invalid Lagou jobs')
  const items = rows.flatMap((entry): FeedRow[] => {
    const job = record(entry)
    const id = text(job?.id)
    const title = text(job?.title)
    const jobUrl = text(job?.url)
    if (!id || !/^[0-9]{1,16}$/.test(id) || !title || !jobUrl || !jobUrl.startsWith('https://www.lagou.com/wn/jobs/')) return []
    return [{ id, title, url: jobUrl }]
  })
  if (items.length === 0) throw new Error('Invalid Lagou jobs')
  return items
}

function jobPosting(html: string): FeedRow | undefined {
  const matched = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)
  if (!matched?.[1]) return undefined
  const posting = record(readJson(matched[1], 'Invalid Maimai job'))
  const title = text(posting?.title)
  const url = text(posting?.url)
  const id = url?.startsWith('https://maimai.cn/n/job/geo/') ? url.slice('https://maimai.cn/n/job/geo/'.length) : ''
  if (posting?.['@type'] !== 'JobPosting' || !title || !url || !id || !/^[A-Za-z0-9_-]{8,128}$/.test(id)) return undefined
  const publishedAt = text(posting.datePosted)
  return { id, title, url, ...(publishedAt && { publishedAt }) }
}

const maimaiHeaders = {
  Accept: 'text/html, application/xml',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
}

async function maimaiJobs(fetch: typeof globalThis.fetch): Promise<FeedRow[]> {
  const indexResponse = await fetch(maimaiIndex, { headers: maimaiHeaders })
  if (!indexResponse.ok) throw new Error(`Maimai jobs index returned HTTP ${indexResponse.status}`)
  const sitemap = /<loc>(https:\/\/maimai\.cn\/seo\/jobs\/[a-f0-9]{32}\/1\/sitemap\.xml)<\/loc>/.exec(await indexResponse.text())?.[1]
  if (!sitemap) throw new Error('Invalid Maimai jobs index')
  const listResponse = await fetch(sitemap, { headers: maimaiHeaders })
  if (!listResponse.ok) throw new Error(`Maimai jobs sitemap returned HTTP ${listResponse.status}`)
  const list = await listResponse.text()
  if (!list.includes('<urlset')) throw new Error('Invalid Maimai jobs sitemap')
  const locs = [...list.matchAll(/<loc>(https:\/\/maimai\.cn\/n\/job\/geo\/[A-Za-z0-9_-]{8,128})<\/loc>/g)]
    .flatMap(match => match[1] ? [match[1]] : []).slice(0, 10)
  if (locs.length === 0) throw new Error('Invalid Maimai jobs sitemap')
  const items: FeedRow[] = []
  for (const url of locs) {
    const page = await fetch(url, { headers: maimaiHeaders })
    if (!page.ok) continue
    const posted = jobPosting(await page.text())
    if (!posted) continue
    items.push(posted)
    if (items.length === 5) break
  }
  if (items.length === 0) throw new Error('Invalid Maimai jobs')
  return items
}

function neteaseScript(): string {
  return `(async () => {
    const sid = (location.href.match(/[?&]sid=([^&#]+)/) || [])[1] || ''
    if (!sid) return { error: 'missing sid' }
    const body = 'var=' + encodeURIComponent('<object><int name="fid">1</int><string name="order">date</string><boolean name="desc">true</boolean><int name="limit">20</int><int name="start">0</int></object>')
    const response = await fetch('/js6/s?sid=' + encodeURIComponent(sid) + '&func=mbox:listMessages', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body,
    })
    const text = await response.text()
    if (!response.ok) return { error: 'http', status: response.status }
    return { text }
  })()`
}

function neteaseRows(xml: string, host: string, mode: 'inbox' | 'unread' | 'starred'): FeedRow[] {
  if (!xml.includes('<string name="id">')) throw new Error('Invalid NetEase messages')
  return xml.split(/<object>\s*<string name="id">/).slice(1).flatMap((chunk): FeedRow[] => {
    const id = text(chunk.slice(0, chunk.indexOf('<')))
    const subject = /<string name="subject">([^<]*)<\/string>/.exec(chunk)?.[1]
    const title = subject === undefined ? undefined : decodeXml(subject)
    if (!id || !title) return []
    const read = /<boolean name="(?:read|seen)">([^<]+)<\/boolean>/.exec(chunk)?.[1]
    const star = /<boolean name="(?:star|flagged)">([^<]+)<\/boolean>/.exec(chunk)?.[1]
    if (mode === 'unread' && read !== 'false') return []
    if (mode === 'starred' && star !== 'true') return []
    const publishedAt = text(/<(?:string|date) name="receivedDate">([^<]+)<\/(?:string|date)>/.exec(chunk)?.[1])
    return [{ id, title, url: `https://${host}/js6/main.jsp?mid=${encodeURIComponent(id)}`, ...(publishedAt && { publishedAt }) }]
  })
}

async function neteaseMail(page: IPage | null, host: string, mode: 'inbox' | 'unread' | 'starred'): Promise<FeedRow[]> {
  if (!page) throw new Error('NetEase mail requires a signed-in page')
  await page.goto(`https://${host}/`, { waitUntil: 'load' })
  const value: unknown = await page.evaluate(neteaseScript())
  const payload = record(value)
  if (payload?.error === 'missing sid') throw new Error('NetEase mail session is missing')
  if (payload?.error === 'http') throw new Error(`NetEase mail returned HTTP ${typeof payload.status === 'number' ? payload.status : 0}`)
  if (typeof payload?.text !== 'string') throw new Error('Invalid NetEase messages')
  return neteaseRows(payload.text, host, mode)
}

function fastmailScript(mode: 'inbox' | 'unread' | 'starred'): string {
  const filter = mode === 'unread'
    ? '{ operator: \'AND\', conditions: [{ inMailbox: inboxId }, { notKeyword: \'$seen\' }] }'
    : mode === 'starred'
      ? '{ operator: \'AND\', conditions: [{ inMailbox: inboxId }, { hasKeyword: \'$flagged\' }] }'
      : '{ inMailbox: inboxId }'
  return `(async () => {
    if (location.origin !== 'https://app.fastmail.com') return { error: 'session' }
    let token = ''
    try {
      const stored = JSON.parse(localStorage.getItem('sessions') || 'null')
      const values = stored && typeof stored === 'object' ? Object.values(stored) : []
      for (const value of values) {
        if (value && typeof value === 'object' && typeof value.accessToken === 'string') token = value.accessToken
      }
    } catch (_storageError) { token = '' }
    const headers = { Accept: 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }
    const sessionResponse = await fetch('https://api.fastmail.com/jmap/session', { credentials: 'include', redirect: 'error', headers })
    if (!sessionResponse.ok) return { error: 'http', status: sessionResponse.status }
    const session = await sessionResponse.json()
    const accountId = session && session.primaryAccounts && session.primaryAccounts['urn:ietf:params:jmap:mail']
    const apiUrl = session && typeof session.apiUrl === 'string' ? session.apiUrl : ''
    let parsedApi
    try { parsedApi = new URL(apiUrl) } catch (_urlError) { return { error: 'session' } }
    if (typeof accountId !== 'string' || parsedApi.origin !== 'https://api.fastmail.com' || parsedApi.username !== '' || parsedApi.password !== '') {
      return { error: 'session' }
    }
    const boxes = await fetch(parsedApi.href, {
      method: 'POST', credentials: 'include', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'], methodCalls: [['Mailbox/query', { accountId, filter: { role: 'inbox' } }, 'b']] }),
    })
    if (!boxes.ok) return { error: 'http', status: boxes.status }
    const listed = await boxes.json()
    const inboxId = listed && listed.methodResponses && listed.methodResponses[0] && listed.methodResponses[0][1] && listed.methodResponses[0][1].ids && listed.methodResponses[0][1].ids[0]
    if (typeof inboxId !== 'string') return { error: 'session' }
    const filter = ${filter}
    const messages = await fetch(parsedApi.href, {
      method: 'POST', credentials: 'include', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'], methodCalls: [
        ['Email/query', { accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }], limit: 20 }, 'q'],
        ['Email/get', { accountId, '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' }, properties: ['id', 'subject', 'receivedAt'] }, 'g'],
      ] }),
    })
    if (!messages.ok) return { error: 'http', status: messages.status }
    const payload = await messages.json()
    const got = payload && payload.methodResponses && payload.methodResponses[1] && payload.methodResponses[1][1]
    const emails = got && got.list
    if (!Array.isArray(emails)) return { error: 'malformed' }
    return { emails }
  })()`
}

function fastmailRows(value: unknown): FeedRow[] {
  const emails = record(value)?.emails
  if (!Array.isArray(emails)) throw new Error('Invalid Fastmail messages')
  return emails.flatMap((entry): FeedRow[] => {
    const message = record(entry)
    const id = text(message?.id)
    const title = text(message?.subject)
    if (!id || !title) return []
    const publishedAt = text(message?.receivedAt)
    const url = /^[A-Za-z0-9_-]{1,128}$/.test(id) ? `https://app.fastmail.com/mail/Inbox/${id}` : undefined
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

async function fastmail(page: IPage | null, mode: 'inbox' | 'unread' | 'starred'): Promise<FeedRow[]> {
  if (!page) throw new Error('Fastmail requires a signed-in page')
  await page.goto('https://app.fastmail.com/', { waitUntil: 'load' })
  const value: unknown = await page.evaluate(fastmailScript(mode))
  const payload = record(value)
  if (payload?.error === 'http') throw new Error(`Fastmail returned HTTP ${typeof payload.status === 'number' ? payload.status : 0}`)
  if (payload?.error === 'session') throw new Error('Fastmail session is missing')
  if (payload?.error === 'malformed') throw new Error('Invalid Fastmail messages')
  return fastmailRows(value)
}

function qqScript(query: string): string {
  return `(async () => {
    const sid = (location.href.match(/[?&]sid=([^&#]+)/) || [])[1] || ''
    if (!sid) return { error: 'missing sid' }
    const response = await fetch('/cgi-bin/mail_list?sid=' + encodeURIComponent(sid) + '&${query}&page=0&ef=js&t=mail_list', { credentials: 'include' })
    const text = await response.text()
    if (!response.ok) return { error: 'http', status: response.status }
    return { text }
  })()`
}

function qqRows(body: string): FeedRow[] {
  const start = body.indexOf('{')
  if (start < 0) throw new Error('Invalid QQ Mail messages')
  const payload = record(readJson(body.slice(start), 'Invalid QQ Mail messages'))
  const list = Array.isArray(payload?.ml) ? payload.ml : payload?.list
  if (!Array.isArray(list)) throw new Error('Invalid QQ Mail messages')
  return list.flatMap((entry): FeedRow[] => {
    const message = record(entry)
    const id = text(message?.id)
    const title = text(message?.subj) || text(message?.subject)
    if (!id || !title) return []
    const publishedAt = text(message?.date)
    return [{ id, title, ...(publishedAt && { publishedAt }) }]
  })
}

async function qqMail(page: IPage | null, query: string): Promise<FeedRow[]> {
  if (!page) throw new Error('QQ Mail requires a signed-in page')
  await page.goto('https://wx.mail.qq.com/home/index', { waitUntil: 'load' })
  const value: unknown = await page.evaluate(qqScript(query))
  const payload = record(value)
  if (payload?.error === 'missing sid') throw new Error('QQ Mail session is missing')
  if (payload?.error === 'http') throw new Error(`QQ Mail returned HTTP ${typeof payload.status === 'number' ? payload.status : 0}`)
  if (typeof payload?.text !== 'string') throw new Error('Invalid QQ Mail messages')
  return qqRows(payload.text)
}

function yahooScript(filter: string): string {
  return `(async () => {
    const html = document.documentElement ? document.documentElement.innerHTML : ''
    const wssid = (html.match(/"mailWssid":"([^"]+)"/) || [])[1] || ''
    const mailbox = (html.match(/"mailboxId":"([^"]+)"/) || [])[1] || ''
    if (!wssid || !mailbox) return { error: 'missing session' }
    const response = await fetch('/ws/v3/mailboxes/' + encodeURIComponent(mailbox) + '/messages?offset=0&count=20&wssid=' + encodeURIComponent(wssid) + '${filter}', {
      credentials: 'include', headers: { Accept: 'application/json' },
    })
    const text = await response.text()
    if (!response.ok) return { error: 'http', status: response.status }
    try { return JSON.parse(text) } catch (error) { return { error: 'malformed' } }
  })()`
}

function yahooMessages(value: unknown): unknown[] | undefined {
  const root = record(value)
  if (!root) return undefined
  if (Array.isArray(root.messages)) {
    const messages: unknown[] = root.messages
    return messages
  }
  if (!Array.isArray(root.messageGroups)) return undefined
  const groups: readonly unknown[] = root.messageGroups
  return groups.flatMap((group) => {
    const messages = record(group)?.messages
    const values: readonly unknown[] = Array.isArray(messages) ? messages : []
    return values
  })
}

function yahooRows(value: unknown): FeedRow[] {
  const messages = yahooMessages(value)
  if (!messages) throw new Error('Invalid Yahoo Mail messages')
  return messages.flatMap((entry): FeedRow[] => {
    const message = record(entry)
    const nested = record(message?.message) ?? message
    const id = text(nested?.id)
    const title = text(nested?.subject)
    if (!id || !title) return []
    const publishedAt = text(nested?.receivedDate) || text(nested?.date)
    return [{ id, title, ...(publishedAt && { publishedAt }) }]
  })
}

async function yahooMail(page: IPage | null, filter: string): Promise<FeedRow[]> {
  if (!page) throw new Error('Yahoo Mail requires a signed-in page')
  await page.goto('https://mail.yahoo.com/', { waitUntil: 'load' })
  const value: unknown = await page.evaluate(yahooScript(filter))
  const payload = record(value)
  if (payload?.error === 'missing session') throw new Error('Yahoo Mail session is missing')
  if (payload?.error === 'http') throw new Error(`Yahoo Mail returned HTTP ${typeof payload.status === 'number' ? payload.status : 0}`)
  if (payload?.error === 'malformed') throw new Error('Invalid Yahoo Mail messages')
  return yahooRows(value)
}

function icloudScript(guid: string): string {
  return `(async () => {
    const build = document.documentElement.getAttribute('data-cw-private-build-number') || ''
    const master = document.documentElement.getAttribute('data-cw-private-mastering-number') || build
    const setup = await fetch('https://setup.icloud.com/setup/ws/1/validate', { credentials: 'include', redirect: 'error' })
    if (!setup.ok) return { error: 'http', status: setup.status }
    const account = await setup.json()
    const dsInfo = account && account.dsInfo
    const mail = account && account.webservices && account.webservices.mail
    const dsid = dsInfo && (typeof dsInfo.dsid === 'string' || typeof dsInfo.dsid === 'number') ? String(dsInfo.dsid) : ''
    const mailUrl = mail && typeof mail.url === 'string' ? mail.url : ''
    let parsedMail
    try { parsedMail = new URL(mailUrl) } catch (_urlError) { return { error: 'session' } }
    if (!dsid || parsedMail.protocol !== 'https:' || !parsedMail.hostname.endsWith('.icloud.com') || parsedMail.hostname.length <= '.icloud.com'.length || parsedMail.username !== '' || parsedMail.password !== '') {
      return { error: 'session' }
    }
    const mailBase = parsedMail.origin + parsedMail.pathname.replace(/\\/$/, '')
    const response = await fetch(mailBase + '/wm/message?clientBuildNumber=' + encodeURIComponent(build) + '&clientMasteringNumber=' + encodeURIComponent(master) + '&dsid=' + encodeURIComponent(dsid), {
      method: 'POST', credentials: 'include', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'list', params: { guid: '${guid}', sorttype: '1', sortorder: '1', requesttype: 'folder', count: 20, truncate: true } }),
    })
    const text = await response.text()
    if (!response.ok) return { error: 'http', status: response.status }
    try { return JSON.parse(text) } catch (error) { return { error: 'malformed' } }
  })()`
}

function icloudRows(value: unknown): FeedRow[] {
  const result = record(value)?.result
  if (!Array.isArray(result)) throw new Error('Invalid iCloud Mail messages')
  return result.flatMap((entry): FeedRow[] => {
    const message = record(entry)
    const id = text(message?.guid) || text(message?.uid)
    const title = text(message?.subject)
    if (!id || !title) return []
    const publishedAt = text(message?.date)
    return [{ id, title, ...(publishedAt && { publishedAt }) }]
  })
}

async function icloudMail(page: IPage | null, guid: string): Promise<FeedRow[]> {
  if (!page) throw new Error('iCloud Mail requires a signed-in page')
  await page.goto('https://www.icloud.com/mail', { waitUntil: 'load' })
  const value: unknown = await page.evaluate(icloudScript(guid))
  const payload = record(value)
  if (payload?.error === 'http') throw new Error(`iCloud Mail returned HTTP ${typeof payload.status === 'number' ? payload.status : 0}`)
  if (payload?.error === 'session') throw new Error('iCloud Mail session is missing')
  if (payload?.error === 'malformed') throw new Error('Invalid iCloud Mail messages')
  return icloudRows(value)
}

function localFetch(read: (fetch: typeof globalThis.fetch) => Promise<FeedRow[]>) {
  return {
    driver: 'local' as const, browser: false as const, args: {}, networkOrigins: [lihkgOrigin], maxRequests: 1, fields: rowFields,
    read: ({ fetch }: { fetch: typeof globalThis.fetch }) => read(fetch),
  }
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('LIHKG连登', lihkgOrigin, {
    F1: localFetch(fetch => lihkgDocument(fetch, `${lihkgOrigin}/api_v2/thread/latest?cat_id=1&page=1&count=30&type=now`, 'Invalid LIHKG latest threads')),
    F2: {
      driver: 'local', browser: true, authentication: 'required', authStorage: { origin: lihkgOrigin, names: ['user'] },
      args: {}, networkOrigins: [lihkgOrigin], maxRequests: 1, fields: rowFields,
      read: ({ page }) => lihkgFollowing(page),
    },
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: [lihkgOrigin], maxRequests: 1, fields: rowFields,
      input: { kind: 'community', argument: 'category', pattern: '[1-9]|[1-3][0-9]|4[01]' },
      parameters: [{ name: 'category', required: true }],
      read: async ({ fetch, args }) => lihkgDocument(fetch, `${lihkgOrigin}/api_v2/thread/category?cat_id=${lihkgCategory(args.category)}&page=1&count=30&type=now`, 'Invalid LIHKG category'),
    },
    F4: localFetch(fetch => lihkgDocument(fetch, `${lihkgOrigin}/api_v2/thread/hot?cat_id=2&page=1&count=30&type=now`, 'Invalid LIHKG hot threads')),
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: [lihkgOrigin], maxRequests: 1, fields: rowFields,
      input: { kind: 'account', argument: 'user', pattern: '[1-9][0-9]{0,9}' },
      parameters: [{ name: 'user', required: true }],
      read: async ({ fetch, args }) => lihkgDocument(fetch, `${lihkgOrigin}/api_v2/user/${lihkgUser(args.user)}/thread?page=1&count=30`, 'Invalid LIHKG user threads'),
    },
  }),
  defineFeedSource('拉勾招聘', 'https://www.lagou.com', {
    F1: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.lagou.com'], maxRequests: 1, fields: rowFields,
      read: ({ page }) => lagouJobs(page, 'https://www.lagou.com/wn/jobs'),
    },
    F4: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.lagou.com'], maxRequests: 1, fields: rowFields,
      read: ({ page }) => lagouJobs(page, 'https://www.lagou.com/wn/jobs?px=default'),
    },
    F5: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.lagou.com'], maxRequests: 1, fields: rowFields,
      read: ({ page }) => lagouJobs(page, 'https://www.lagou.com/wn/jobs?px=new'),
    },
  }),
  defineFeedSource('脉脉招聘', 'https://maimai.cn', {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://maimai.cn'], maxRequests: 12, fields: rowFields,
      read: ({ fetch }) => maimaiJobs(fetch),
    },
  }),
  defineFeedSource('163邮箱', 'https://mail.163.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.163.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.163.com', 'inbox') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.163.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.163.com', 'unread') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.163.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.163.com', 'starred') },
  }),
  defineFeedSource('Fastmail', 'https://app.fastmail.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://app.fastmail.com', 'https://api.fastmail.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => fastmail(page, 'inbox') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://app.fastmail.com', 'https://api.fastmail.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => fastmail(page, 'unread') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://app.fastmail.com', 'https://api.fastmail.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => fastmail(page, 'starred') },
  }),
  defineFeedSource('QQ邮箱', 'https://wx.mail.qq.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://wx.mail.qq.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => qqMail(page, 'folderid=1') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://wx.mail.qq.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => qqMail(page, 'folderid=1&flag=new') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://wx.mail.qq.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => qqMail(page, 'folderid=1&flag=star') },
  }),
  defineFeedSource('Yahoo Mail', 'https://mail.yahoo.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.yahoo.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => yahooMail(page, '') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.yahoo.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => yahooMail(page, '&filter=unread') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.yahoo.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => yahooMail(page, '&filter=starred') },
  }),
  defineFeedSource('iCloud Mail', 'https://www.icloud.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.icloud.com', 'https://setup.icloud.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => icloudMail(page, 'inbox') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.icloud.com', 'https://setup.icloud.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => icloudMail(page, 'unread') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.icloud.com', 'https://setup.icloud.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => icloudMail(page, 'flagged') },
  }),
  defineFeedSource('126邮箱', 'https://mail.126.com', {
    F2: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.126.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.126.com', 'inbox') },
    F5: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.126.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.126.com', 'unread') },
    F6: { driver: 'local', browser: true, args: {}, networkOrigins: ['https://mail.126.com'], maxRequests: 1, fields: rowFields, read: ({ page }) => neteaseMail(page, 'mail.126.com', 'starred') },
  }),
]
