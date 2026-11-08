/** Illustration, creative-work, and followed-bookmark readers. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { noteMagazineFeed } from './d12-note.ts'
import { malNativeFeed } from './d12-mal-native.ts'
import { deviantArtNativeFeed } from './d12-deviantart-native.ts'
import { soundCloudNativeFeed } from './d12-soundcloud-native.ts'
import { nexusNativeFeed } from './d12-nexus-native.ts'
import { spotifyNativeFeed } from './d12-spotify-native.ts'

const PIXIV = 'https://www.pixiv.net'
const HATENA = 'https://b.hatena.ne.jp'
const HATENA_BLOG = 'https://blog.hatena.ne.jp'
const BAHAMUT_API = 'https://api.gamer.com.tw'
const BAHAMUT_HOME = 'https://home.gamer.com.tw'
const BAHAMUT_ACCOUNT = /^[A-Za-z0-9]{2,20}$/
const ID = /^[1-9]\d{0,15}$/
const PIXIV_FOLLOWED_PAGES = 2

const pixivActor: FeedPageActor = {
  url: `${PIXIV}/en/`,
  async verifyActor(page) {
    const actor: unknown = await page.evaluate((origin): unknown => {
      function object(value: unknown): Record<string, unknown> {
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
      }
      if (location.origin !== origin) throw new Error('Pixiv document changed')
      const data = document.querySelector('#__NEXT_DATA__')?.textContent
      if (!data) throw new Error('Pixiv account state unavailable')
      const props = object(object(object(JSON.parse(data)).props).pageProps)
      if (props.isLoggedIn === false) return null
      if (props.isLoggedIn !== true || typeof props.serverSerializedPreloadedState !== 'string') {
        throw new Error('Pixiv account state unavailable')
      }
      return object(object(object(JSON.parse(props.serverSerializedPreloadedState)).userData).self).id
    }, PIXIV)
    if (actor === null) return null
    const id = typeof actor === 'number' && Number.isSafeInteger(actor) ? String(actor) : actor
    if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid Pixiv account identity')
    return id
  },
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

async function pixivRequest(fetcher: typeof fetch, path: string, authenticated = false): Promise<Record<string, unknown>> {
  const response = await fetcher(new URL(path, PIXIV), { headers: { accept: 'application/json' } })
  if (authenticated && response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Pixiv request failed')
  const root = record(await response.json())
  const body = record(root?.body)
  if (root?.error !== false || !body) throw new Error('Invalid Pixiv response')
  return body
}

function artwork(value: unknown) {
  const item = record(value)
  const id = item?.id
  const title = typeof item?.title === 'string' ? item.title.trim() : ''
  if (typeof id !== 'string' || !ID.test(id) || !title) throw new Error('Invalid Pixiv artwork')
  const publishedAt = typeof item?.createDate === 'string' && Number.isFinite(Date.parse(item.createDate))
    ? item.createDate : undefined
  return { id, title, url: `${PIXIV}/artworks/${id}`, ...(publishedAt && { publishedAt }) }
}

const followedIllustrations: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const artworks = new Map<string, ReturnType<typeof artwork>>()
  for (let page = 1; page <= PIXIV_FOLLOWED_PAGES; page++) {
    const body = await pixivRequest(sessionFetch, `/ajax/follow_latest/illust?mode=all&p=${page}`, true)
    const items = record(body.thumbnails)?.illust
    const lastPage = record(body.page)?.isLastPage
    if (!Array.isArray(items) || typeof lastPage !== 'boolean') throw new Error('Invalid Pixiv following feed')
    for (const item of items) {
      if (record(item)?.isAdContainer === true) continue
      const parsed = artwork(item)
      if (!artworks.has(parsed.id)) artworks.set(parsed.id, parsed)
    }
    if (lastPage) break
  }
  return [...artworks.values()]
}

const pixivLibrary: LocalFeedReader = async ({ page, sessionFetch, args }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const owner = await pixivActor.verifyActor(page)
  if (!owner) throw new FeedAuthRequiredError()
  const view = args.view ?? 'favorites'
  if (view === 'history') {
    await page.goto(`${PIXIV}/history.php`)
    const entries = await page.evaluate(async (origin) => {
      if (location.origin !== origin) throw new Error('Pixiv document changed')
      if (location.pathname !== '/history.php') return null
      const end = Date.now() + 3500
      do {
        const grid = document.querySelector('div._history-items')
        if (grid && /閲覧履歴|browsing history|viewing history/i.test(document.title)) {
          if (grid.querySelector('._history-item.trial')) throw new Error('Pixiv Premium browsing history is unavailable')
          const items = new Map<string, { id: string; title?: string; url: string }>()
          for (const link of grid.querySelectorAll('a[href]')) {
            if (link.closest('[hidden], [aria-hidden="true"], [aria-disabled="true"]')) continue
            const url = URL.parse(link.getAttribute('href') ?? '', origin)
            if (url?.origin !== origin || url.username || url.password) continue
            const id = /^\/(?:[a-z]{2}\/)?artworks\/([1-9]\d{0,15})\/?$/.exec(url.pathname)?.[1]
            const name = (link.querySelector('img[alt]')?.getAttribute('alt') || link.getAttribute('title') || link.textContent).trim()
            if (id && !items.has(id)) items.set(id, { id, ...(name && { title: name.slice(0, 512) }), url: origin + '/artworks/' + id })
            if (items.size >= 10) break
          }
          if (items.size) return [...items.values()]
          if (/閲覧履歴がありません|no browsing history|no viewing history/i.test(grid.textContent)) return []
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      } while (Date.now() < end)
      throw new Error('Pixiv did not return readable browsing history')
    }, PIXIV)
    if (entries === null) throw new FeedAuthRequiredError()
    await page.goto(pixivActor.url)
    if (await pixivActor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    const items = await Promise.all(entries.map(async (item) => {
      if (item.title) return item
      const detail = artwork(await pixivRequest(sessionFetch, `/ajax/illust/${item.id}`, true))
      if (detail.id !== item.id) throw new Error('Pixiv returned a different artwork')
      return { ...item, title: detail.title }
    }))
    if (await pixivActor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    return items
  }
  if (view !== 'favorites' && view !== 'private') throw new Error('Invalid Pixiv library view')
  const items = new Map<string, ReturnType<typeof artwork>>()
  for (const visibility of view === 'private' ? ['hide'] : ['show', 'hide']) {
    const body = await pixivRequest(sessionFetch, `/ajax/user/${owner}/illusts/bookmarks?tag=&offset=0&limit=20&rest=${visibility}`, true)
    if (await pixivActor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    if (!Array.isArray(body.works)) throw new Error('Invalid Pixiv bookmark list')
    for (const value of body.works) {
      const item = artwork(value)
      if (!items.has(item.id)) items.set(item.id, item)
    }
  }
  return [...items.values()]
}

const searchArtworks: LocalFeedReader = async ({ fetch, args }) => {
  if (typeof args.query !== 'string' || !args.query.trim()) throw new Error('Invalid Pixiv search')
  const query = encodeURIComponent(args.query.trim())
  if (query === '.' || query === '..') throw new Error('Invalid Pixiv search')
  const body = await pixivRequest(fetch, `/ajax/search/artworks/${query}?word=${query}&p=1&mode=safe`)
  const items = record(body.illustManga)?.data
  if (!Array.isArray(items)) throw new Error('Invalid Pixiv search')
  return items.filter(item => record(item)?.isAdContainer !== true).map(artwork)
}

const readArtwork: LocalFeedReader = async ({ fetch, args }) => {
  const id = args.id
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid Pixiv artwork')
  const body = await pixivRequest(fetch, `/ajax/illust/${id}`)
  const item = artwork(body)
  if (item.id !== id) throw new Error('Pixiv returned a different artwork')
  return [{ ...item, ...(typeof body.description === 'string' && { content: body.description }) }]
}

const bahamutAuthor: LocalFeedReader = async ({ fetch, args }) => {
  if (typeof args.account !== 'string' || !BAHAMUT_ACCOUNT.test(args.account)) throw new Error('Invalid Bahamut account')
  const owner = args.account.toLowerCase()
  const url = new URL('/home/v2/creation_list.php', BAHAMUT_API)
  url.search = new URLSearchParams({ owner, page: '1', row: '30' }).toString()
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error('Bahamut author feed unavailable')
  const root = record(await response.json())
  const list = record(root?.data)?.list
  if (root?.error || !Array.isArray(list)) throw new Error('Invalid Bahamut author feed')
  return list.map((entry) => {
    const row = record(entry)
    if (row?.userid !== owner || typeof row.csn !== 'string' || !ID.test(row.csn)
      || typeof row.title !== 'string' || !row.title.trim()) throw new Error('Invalid Bahamut creation')
    const publishedAt = typeof row.ctime === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.ctime)
      ? row.ctime : undefined
    return { id: row.csn, title: row.title, url: `${BAHAMUT_HOME}/artwork.php?sn=${row.csn}`, ...(publishedAt && { publishedAt }) }
  })
}

function readHatenaFeed(provider: 'bookmark' | 'blog'): LocalFeedReader {
  const bookmark = provider === 'bookmark'
  const origin = bookmark ? HATENA : HATENA_BLOG
  const mediaType = bookmark ? 'application/rss+xml' : 'application/atom+xml'
  const tokenField = bookmark ? 'key' : 'token'
  const path = bookmark ? /^\/[A-Za-z0-9_][A-Za-z0-9_-]{0,31}\/favorite\.rss$/
    : /^\/-\/antenna\/[A-Za-z0-9_][A-Za-z0-9_-]{0,31}\/feed$/
  return async ({ page, sessionFetch }) => {
    if (!page || !sessionFetch) throw new FeedAuthRequiredError()
    const resource = await page.evaluate(type => ({
      location: window.location.href,
      links: [...document.querySelectorAll<HTMLLinkElement>('head link[rel="alternate"]')]
        .filter(link => link.type === type).map(link => link.href),
    }), mediaType)
    const location = new URL(resource.location)
    if (location.origin !== origin) throw new FeedAuthRequiredError()
    const feedUrl = resource.links.map(href => new URL(href)).find(url =>
      url.origin === origin && !url.username && !url.password && !url.hash && path.test(url.pathname)
      && [...url.searchParams].length === 1 && url.searchParams.get(tokenField))
    if (!feedUrl) throw new Error('Hatena following feed unavailable')
    const response = await sessionFetch(feedUrl, { headers: { accept: mediaType } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error('Hatena following feed unavailable')
    const xml = await response.text()
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new Error('Invalid Hatena feed document')
    return page.evaluate(({ body, bookmark, origin }) => {
      if (window.location.origin !== origin) throw new Error('Hatena feed page changed')
      const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
      const rss = 'http://purl.org/rss/1.0/'
      const dc = 'http://purl.org/dc/elements/1.1/'
      const atom = 'http://www.w3.org/2005/Atom'
      const document = new DOMParser().parseFromString(body, 'text/xml')
      if (bookmark ? document.documentElement.namespaceURI !== rdf || document.documentElement.localName !== 'RDF'
        || !document.getElementsByTagNameNS(rss, 'channel').length
        : document.documentElement.namespaceURI !== atom || document.documentElement.localName !== 'feed') {
        throw new Error('Invalid Hatena feed')
      }
      const ns = bookmark ? rss : atom
      return [...document.getElementsByTagNameNS(ns, bookmark ? 'item' : 'entry')].map((item) => {
        const link = bookmark ? item.getElementsByTagNameNS(rss, 'link')[0]?.textContent
          : [...item.getElementsByTagNameNS(atom, 'link')]
            .find(link => !link.hasAttribute('rel') || link.getAttribute('rel') === 'alternate')?.getAttribute('href')
        const url = link?.trim()
        const title = item.getElementsByTagNameNS(ns, 'title')[0]?.textContent.trim()
        const creator = item.getElementsByTagNameNS(dc, 'creator')[0]?.textContent.trim()
        const publishedAt = (bookmark ? item.getElementsByTagNameNS(dc, 'date')[0]
          : item.getElementsByTagNameNS(atom, 'published')[0] ?? item.getElementsByTagNameNS(atom, 'updated')[0])?.textContent.trim()
        if (!url || !title || (bookmark && !creator) || (publishedAt && !Number.isFinite(Date.parse(publishedAt)))) {
          throw new Error('Invalid Hatena feed item')
        }
        const target = new URL(url)
        if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
          || (target.hostname === 'b.hatena.ne.jp' && target.pathname.endsWith('/favorite.rss'))
          || (target.hostname === 'blog.hatena.ne.jp' && target.pathname.startsWith('/-/antenna/'))) {
          throw new Error('Invalid Hatena feed item URL')
        }
        return { id: bookmark ? JSON.stringify([creator, url]) : url, title, url, ...(publishedAt && { publishedAt }) }
      })
    }, { body: xml, bookmark, origin })
  }
}

/** First-party creative works and account-scoped following streams. */
export const wave4D12Feeds: readonly OpenCliFeedDescriptor[] = [
  malNativeFeed,
  deviantArtNativeFeed,
  soundCloudNativeFeed,
  nexusNativeFeed,
  spotifyNativeFeed,
  noteMagazineFeed,
  defineFeedSource('Bahamut巴哈姆特', BAHAMUT_HOME, {
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: [BAHAMUT_API],
      input: { kind: 'account', argument: 'account', pattern: BAHAMUT_ACCOUNT.source },
      parameters: [{ name: 'account', required: true }],
      read: bahamutAuthor,
    },
  }),
  defineFeedSource('Hatena Bookmark', HATENA, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {},
      origin: `${HATENA}/my/favorite`, authCookies: { url: HATENA, names: ['rk'] },
      networkOrigins: [HATENA], read: readHatenaFeed('bookmark'),
    },
  }, { loginUrl: `${HATENA}/my/favorite` }),
  defineFeedSource('Hatena Blog', HATENA_BLOG, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {},
      origin: `${HATENA_BLOG}/-/antenna`, authCookies: { url: HATENA_BLOG, names: ['rk'] },
      networkOrigins: [HATENA_BLOG], read: readHatenaFeed('blog'),
    },
  }, { loginUrl: `${HATENA_BLOG}/-/antenna` }),
  defineFeedSource('Pixiv', PIXIV, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {},
      origin: pixivActor.url, authPage: pixivActor,
      networkOrigins: [PIXIV], maxRequests: PIXIV_FOLLOWED_PAGES, read: followedIllustrations,
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: pixivActor.url, authPage: pixivActor,
      networkOrigins: [PIXIV], maxRequests: 10, inputChoices: { argument: 'view', values: ['favorites', 'history'] },
      parameters: [{ name: 'view' }], read: pixivLibrary,
    },
  }, {
    loginUrl: 'https://accounts.pixiv.net/login',
    search: {
      flow: 'F5',
      command: {
        driver: 'local', browser: false, args: {}, networkOrigins: [PIXIV],
        input: { kind: 'query', argument: 'query', pattern: '[^\\x00-\\x1f\\x7f]{1,120}' },
        parameters: [{ name: 'query', required: true }], read: searchArtworks,
      },
    },
    detail: {
      input: 'id',
      command: {
        driver: 'local', browser: false, args: {}, networkOrigins: [PIXIV],
        input: { kind: 'account', argument: 'id', pattern: ID.source },
        parameters: [{ name: 'id', required: true }],
        fields: { contentFormat: 'html' }, read: readArtwork,
      },
    },
  }),
]
