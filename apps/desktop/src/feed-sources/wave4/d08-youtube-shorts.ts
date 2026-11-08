/** Native YouTube Shorts recommendations read without opening the video player. */
import { createHash } from 'node:crypto'
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'
import { list, record, text } from './d01-transport.ts'

const YOUTUBE = 'https://www.youtube.com'
const VIDEO = /^[A-Za-z0-9_-]{11}$/
const SESSION = /^[A-Za-z0-9._~-]{1,256}$/
const SID = /^[A-Za-z0-9._~+/=-]{1,512}$/
const SID_NAMES = ['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID'] as const
const LIMIT = 5

function field(value: unknown, ...path: string[]): unknown {
  for (const key of path) value = record(value)[key]
  return value
}

function pageData(body: string, prefix: string, suffix: string): Record<string, unknown> {
  const at = body.indexOf(`${prefix}{`)
  if (at < 0) return {}
  const start = at + prefix.length
  const end = body.indexOf(suffix, start)
  const close = body.indexOf('</script>', start)
  if (end < 0 || close < 0 || end > close) return {}
  return record(JSON.parse(body.slice(start, end).trim()))
}

function signedIn(data: unknown): boolean {
  return field(data, 'responseContext', 'mainAppWebResponseContext', 'loggedOut') === false
}

function endpointId(value: unknown): string | undefined {
  const command = record(value)
  const id = text(field(command, 'reelWatchEndpoint', 'videoId'))
  const target = record(field(command, 'commandMetadata', 'webCommandMetadata'))
  return VIDEO.test(id) && target.webPageType === 'WEB_PAGE_TYPE_SHORTS' && target.url === `/shorts/${id}` ? id : undefined
}

function metadata(data: Record<string, unknown>, id: string, seed: boolean) {
  if (data.status !== 'REEL_ITEM_WATCH_STATUS_SUCCEEDED' || !Array.isArray(data.engagementPanels)) return undefined
  const panels = data.engagementPanels.map(panel => record(field(panel, 'engagementPanelSectionListRenderer', 'content')))
  if (!seed && !panels.some(panel => field(panel, 'richGridRenderer', 'header', 'pageHeaderViewModel', 'title',
    'dynamicTextViewModel', 'rendererContext', 'commandContext', 'onTap', 'innertubeCommand', 'reelWatchEndpoint', 'videoId') === id)) return undefined
  const body = panels.map(panel => record(panel.structuredDescriptionContentRenderer).items).find(Array.isArray)
  if (!body) return undefined
  const title = body.map(row => text(field(row, 'videoTitleHeaderViewModel', 'videoTitle', 'content'))).find(Boolean)
  if (!title) return undefined
  const runs = body.map(row => field(row, 'expandableVideoDescriptionBodyRenderer', 'descriptionBodyText', 'runs')).find(Array.isArray)
  const description = runs?.map(run => typeof record(run).text === 'string' ? record(run).text : '').join('').trim()
  return { id, title: title.slice(0, 512), url: `${YOUTUBE}/shorts/${id}`, ...(description && { content: description }) }
}

async function html(fetcher: typeof fetch, path: string): Promise<string> {
  const response = await fetcher(`${YOUTUBE}${path}`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`YouTube Shorts returned HTTP ${response.status}`)
  return response.text()
}

function sessionHeaders(cookies: readonly { name: string; value: string }[], config: Record<string, unknown>): Headers {
  const find = (name: string) => cookies.find(cookie => cookie.name === name && SID.test(cookie.value))?.value
  const [plain, firstParty, thirdParty] = SID_NAMES.map(find)
  if (!plain && !firstParty && !thirdParty) throw new FeedAuthRequiredError()
  const [firstId, secondId] = text(config.DATASYNC_ID).split('||')
  const session = text(config.USER_SESSION_ID) || secondId || firstId
  const delegated = text(config.DELEGATED_SESSION_ID) || (secondId ? firstId : '')
  if ((session && !SESSION.test(session)) || (delegated && !SESSION.test(delegated))) throw new Error('Invalid YouTube account context')
  const timestamp = Math.floor(Date.now() / 1000)
  const pairs = [['SAPISIDHASH', plain ?? thirdParty], ['SAPISID1PHASH', firstParty], ['SAPISID3PHASH', thirdParty]] as const
  const tokens = pairs.flatMap(([scheme, sid]) => {
    if (!sid) return []
    const hash = createHash('sha1').update(`${session ? `${session} ` : ''}${timestamp} ${sid} ${YOUTUBE}`).digest('hex')
    return [`${scheme} ${timestamp}_${hash}${session ? '_u' : ''}`]
  })
  const headers = new Headers({ accept: 'application/json', 'content-type': 'application/json', authorization: tokens.join(' '),
    'x-origin': YOUTUBE, 'x-youtube-bootstrap-logged-in': 'true' })
  const sessionIndex = config.SESSION_INDEX
  const index = typeof sessionIndex === 'string' || typeof sessionIndex === 'number' ? String(sessionIndex) : ''
  if (/^\d{1,4}$/.test(index) || delegated) headers.set('x-goog-authuser', /^\d{1,4}$/.test(index) ? index : '0')
  if (delegated) headers.set('x-goog-pageid', delegated)
  return headers
}

const readRecommendations: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing YouTube session transport')
  const body = await html(sessionFetch, '/shorts/')
  const config = pageData(body, 'ytcfg.set(', '); window.ytcfg.obfuscatedData_')
  const initial = pageData(body, 'var ytInitialData = ', ';</script>')
  if (config.LOGGED_IN !== true || !signedIn(initial)) throw new FeedAuthRequiredError()
  const seed = endpointId(initial.replacementEndpoint)
  const key = text(config.INNERTUBE_API_KEY)
  const continuation = text(initial.sequenceContinuation)
  const context = record(config.INNERTUBE_CONTEXT)
  if (!seed || !/^[A-Za-z0-9_-]{20,100}$/.test(key) || !continuation || continuation.length > 4096 || field(context, 'client', 'clientName') !== 'WEB') {
    throw new Error('Invalid YouTube Shorts recommendation seed')
  }
  const endpoint = new URL('/youtubei/v1/reel/reel_watch_sequence', YOUTUBE)
  endpoint.searchParams.set('key', key)
  const headers = sessionHeaders(await page.getCookies({ url: YOUTUBE }), config)
  const response = await sessionFetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ context, continuation }) })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`YouTube Shorts recommendation sequence returned HTTP ${response.status}`)
  const sequence = record(await response.json())
  if (!signedIn(sequence)) throw new FeedAuthRequiredError()
  const ids = new Set([seed])
  for (const entry of list(sequence.entries, 'YouTube Shorts sequence')) {
    const id = endpointId(record(entry).command)
    if (id) ids.add(id)
    if (ids.size >= LIMIT) break
  }
  const output = []
  for (const id of ids) {
    const data = id === seed ? initial : pageData(await html(sessionFetch, `/shorts/${id}`), 'var ytInitialData = ', ';</script>')
    if (!signedIn(data)) throw new FeedAuthRequiredError()
    const item = metadata(data, id, id === seed)
    if (item) output.push(item)
  }
  if (!output.length) throw new Error('Missing YouTube Shorts recommendations')
  return output
}

/** Collect the native signed-in Shorts starter and the first four sequence items. */
export const youtubeShortsRecommendations: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: YOUTUBE,
  authCookies: { url: YOUTUBE, names: [SID_NAMES, 'LOGIN_INFO'] }, maxRequests: LIMIT + 1, read: readRecommendations,
}
