/** Read the signed-in Ximalaya website's favorites and listening history. */
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { ximalayaColumnFeed } from './d03.ts'

const ORIGIN = 'https://www.ximalaya.com'
const COOKIE = '1&_token'
const likes = ximalayaColumnFeed.commands.F6
if (!likes || likes.driver !== 'local') throw new Error('Missing Ximalaya favorites reader')

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function session(cookies: readonly { name: string; value: string }[]): string {
  const tokens = cookies.filter(cookie => cookie.name === COOKIE)
  if (tokens.length !== 1 || !tokens[0]?.value) throw new FeedAuthRequiredError()
  return tokens[0].value
}

const read: LocalFeedReader = async (context) => {
  const { page, sessionFetch } = context
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const initialSession = session(await page.getCookies({ url: ORIGIN }))
  const view = context.args.view ?? 'favorites'
  if (view !== 'favorites' && view !== 'history') throw new Error('Invalid Ximalaya library view')
  if (view === 'favorites') {
    const favorites = await likes.read(context)
    if (session(await page.getCookies({ url: ORIGIN })) !== initialSession) throw new FeedAuthRequiredError()
    return favorites
  }
  // The publisher's MyListened page uses the sound-only history request.
  const url = new URL('/revision/track/history/listen', ORIGIN)
  url.search = new URLSearchParams({ includeChannel: 'false', includeRadio: 'false' }).toString()
  const response = await sessionFetch(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Ximalaya history returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (payload?.ret === 401 || payload?.isNeedLogin === true) throw new FeedAuthRequiredError()
  const data = record(payload?.data)
  if (payload?.ret !== 200 || !data) throw new Error('Invalid Ximalaya history response')
  const history = new Map<string, { id: string; title: string; url: string; summary: string; publishedAt?: string }>()
  for (const group of ['today', 'yesterday', 'earlier'] as const) {
    const entries = data[group]
    if (entries === undefined) continue
    if (!Array.isArray(entries) || entries.length > 4096) throw new Error('Invalid Ximalaya history group')
    for (const raw of entries) {
      const entry = record(raw)
      const trackId = typeof entry?.childId === 'number' || typeof entry?.childId === 'string' ? String(entry.childId) : ''
      const title = typeof entry?.childTitle === 'string' ? entry.childTitle.trim() : ''
      if (!/^[1-9]\d{0,14}$/.test(trackId) || !title || title.length > 4096) throw new Error('Invalid Ximalaya history entry')
      const time = entry?.startedAt
      const publishedAt = typeof time === 'number' && Number.isSafeInteger(time) && time >= 1e12 && time < 1e13
        ? new Date(time).toISOString() : undefined
      const id = trackId
      if (!history.has(id)) history.set(id, { id, title, url: `${ORIGIN}/sound/${trackId}`, summary: '收听历史', ...(publishedAt && { publishedAt }) })
    }
  }
  if (session(await page.getCookies({ url: ORIGIN })) !== initialSession) throw new FeedAuthRequiredError()
  return [...history.values()]
}

/** Include the web account's liked sounds and its visible grouped listening history. */
export const ximalayaHistoryCommand = {
  ...likes, maxRequests: 4, inputChoices: { argument: 'view', values: ['favorites', 'history'] },
  parameters: [{ name: 'view' }], fields: { summary: 'summary' }, read,
} as const satisfies FeedCommand
