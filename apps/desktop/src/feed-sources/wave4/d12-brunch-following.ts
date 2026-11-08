/** Public updates from writers on the signed-in Brunchstory account’s following list. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, record } from './d01-transport.ts'

const BRUNCH = 'https://brunch.co.kr'
const API = 'https://api.brunch.co.kr'
const USER_ID = /^[a-z0-9]{2,16}$/i
const WRITERS = 30
const ROSTER_PAGES = 2
const CONCURRENT_WRITER_READS = 4

const actor: FeedPageActor = {
  url: `${BRUNCH}/feed`,
  async verifyActor(page) {
    const value = await page.evaluate((home) => {
      if (location.origin !== new URL(home).origin) throw new Error('Unexpected Brunchstory document')
      const state = document.querySelector('script#USER_DATA[type="application/json"]')?.textContent
      if (!state && location.pathname === '/' && new URLSearchParams(location.search).has('signin')) return null
      if (!state || location.pathname !== '/feed') throw new Error('Brunchstory account state unavailable')
      const user: unknown = JSON.parse(state)
      return user && typeof user === 'object' && 'userId' in user ? user.userId : undefined
    }, actor.url)
    if (value === null) return null
    if (typeof value !== 'string' || !USER_ID.test(value)) throw new Error('Invalid Brunchstory account identity')
    return value
  },
}

async function followedWriters(sessionFetch: typeof fetch, owner: string): Promise<readonly string[]> {
  const writers = new Set<string>()
  let cursor = '0'
  for (let page = 0; page < ROSTER_PAGES; page++) {
    const url = new URL(`/v2/subscription/user/@@${owner}/writers`, API)
    url.search = new URLSearchParams({ listSize: String(WRITERS), subscribeNo: cursor, direction: 'down' }).toString()
    const response = await json(sessionFetch, url, 'Brunchstory followed writers', { headers: { accept: 'application/json' } })
    const data = record(response.data)
    if (response.code !== 200 || !Array.isArray(data.list) || data.list.length > WRITERS || typeof data.moreList !== 'boolean') {
      throw new Error('Invalid Brunchstory followed writers')
    }
    let last: string | undefined
    for (const value of data.list) {
      const row = record(value)
      const id = row.userId
      last = decimal(row.subscribeNo)
      if (typeof id !== 'string' || !USER_ID.test(id) || id === owner || row.myWriter !== true
        || typeof row.author !== 'boolean' || !last) throw new Error('Invalid Brunchstory followed writer')
      if (row.author) writers.add(id)
    }
    if (!data.moreList || writers.size >= WRITERS) break
    if (!last || cursor !== '0' && BigInt(last) >= BigInt(cursor)) throw new Error('Invalid Brunchstory following cursor')
    cursor = last
  }
  return [...writers].slice(0, WRITERS)
}

type ReadContext = Parameters<LocalFeedReader>[0]

async function writerArticles(page: NonNullable<ReadContext['page']>, sessionFetch: typeof fetch, writer: string) {
  const response = await sessionFetch(`${BRUNCH}/rss/@@${writer}`, {
    headers: { accept: 'application/rss+xml, application/xml, text/xml' },
  })
  if (!response.ok) throw new Error('Brunchstory writer RSS unavailable')
  const body = await response.text()
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) throw new Error('Invalid Brunchstory RSS document')
  return page.evaluate(({ body, origin, writer }) => {
    const xml = new DOMParser().parseFromString(body, 'text/xml')
    const field = (element: Element, name: string) => [...element.children].find(node => node.tagName === name)?.textContent.trim()
    const channel = xml.documentElement.tagName === 'rss' && xml.documentElement.querySelector('channel')
    const authorUrl = `${origin}/@@${writer}`
    if (!channel || field(channel, 'link') !== authorUrl) throw new Error('Invalid Brunchstory RSS writer identity')
    const articlePath = new RegExp(`^/@@${writer}/([1-9]\\d{0,12})$`)
    const plainText = (value: string | undefined) => {
      if (!value) return undefined
      const template = document.createElement('template')
      template.innerHTML = value
      template.content.querySelectorAll('script, style').forEach((node) => { node.remove() })
      return template.content.textContent.replace(/\s+/gu, ' ').trim() || undefined
    }
    return [...channel.children].filter(node => node.tagName === 'item').map((entry) => {
      const url = field(entry, 'link')
      const target = url && URL.canParse(url) ? new URL(url) : undefined
      const post = target && articlePath.exec(target.pathname)?.[1]
      const title = plainText(field(entry, 'title'))
      const summary = plainText(field(entry, 'description'))
      const time = field(entry, 'pubDate')
      const timestamp = time ? Date.parse(time) : NaN
      if (!target || target.origin !== origin || target.username || target.password || target.search || target.hash
        || !post || !title || !Number.isFinite(timestamp)) throw new Error('Invalid Brunchstory followed article')
      return { id: `${writer}/${post}`, title, url: target.href, publishedAt: new Date(timestamp).toISOString(),
        ...(summary && { summary }) }
    })
  }, { body, origin: BRUNCH, writer })
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const owner = await actor.verifyActor(page)
  if (!owner) throw new FeedAuthRequiredError()
  const writers = await followedWriters(sessionFetch, owner)
  const items = []
  for (let start = 0; start < writers.length; start += CONCURRENT_WRITER_READS) {
    const batch = writers.slice(start, start + CONCURRENT_WRITER_READS)
    items.push(...(await Promise.all(batch.map(writer => writerArticles(page, sessionFetch, writer)))).flat())
  }
  // Refresh the server account state before the shared post-read identity check.
  await page.goto(actor.url)
  if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
  const unique = new Map(items.map(item => [item.id, item]))
  return [...unique.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
}

/** Reads public titles and available RSS excerpts from the verified owner’s native followed-writer list. */
export const brunchFollowingFeed = defineFeedSource('Kakao Brunchstory', BRUNCH, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: actor.url, authPage: actor,
    networkOrigins: [BRUNCH, API], maxRequests: ROSTER_PAGES + WRITERS, read: readFollowing,
  },
}, { loginUrl: `${BRUNCH}/?signin&redirectUrl=%2Ffeed` })
