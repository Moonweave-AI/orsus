/** Desktop session feeds for wave 1 group a01. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { socialSession } from '../global-social-session.ts'

const YOUTUBE = 'https://www.youtube.com'

const readYouTubeSubscriptions: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing YouTube account page')
  for (let attempt = 0; attempt < 20; attempt++) {
    const snapshot = await page.evaluate(({ origin }) => {
      if (location.origin === 'https://accounts.google.com') return { status: 'sign-in' }
      if (location.origin !== origin || location.pathname !== '/feed/subscriptions') return { status: 'unavailable' }
      const config: unknown = Reflect.get(globalThis, 'ytcfg')
      const signedIn: unknown = config && (typeof config === 'object' || typeof config === 'function')
        && 'get' in config && typeof config.get === 'function' ? Reflect.apply(config.get, config, ['LOGGED_IN']) : undefined
      if (signedIn === false) return { status: 'sign-in' }
      if (signedIn !== true) return { status: 'loading' }
      const feed = document.querySelector('ytd-browse[page-subtype="subscriptions"]:not([hidden])')
      if (!feed) return { status: 'loading' }
      const selectors = 'ytd-rich-grid-media a#video-title-link[href], ytd-grid-video-renderer a#video-title[href], ytd-video-renderer a#video-title[href], ytd-rich-shelf-renderer[is-shorts] a[href]'
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const link of feed.querySelectorAll<HTMLAnchorElement>(selectors)) {
        if (link.closest('[hidden], [aria-hidden="true"], ytd-ad-slot-renderer')) continue
        const target = URL.parse(link.href)
        if (!target || target.origin !== origin || target.username || target.password) continue
        const shortId = /^\/shorts\/([A-Za-z0-9_-]{11})$/.exec(target.pathname)?.[1]
        const id = shortId ?? (target.pathname === '/watch' ? target.searchParams.get('v') : null)
        const title = (link.textContent.trim() || link.title.trim() || link.getAttribute('aria-label')?.trim())?.slice(0, 512)
        if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id) || !title || items.has(id)) continue
        items.set(id, { id, title, url: origin + (shortId ? `/shorts/${id}` : `/watch?v=${id}`) })
        if (items.size === 20) break
      }
      const message = feed.querySelector('ytd-message-renderer #message')?.textContent.trim()
      if (items.size || message === 'No videos') return { status: 'ready', items: [...items.values()] }
      return { status: 'loading' }
    }, { origin: YOUTUBE })
    if (snapshot.status === 'ready') return snapshot.items
    if (snapshot.status === 'sign-in') throw new FeedAuthRequiredError()
    if (snapshot.status === 'unavailable') break
    await page.sleep(0.25)
  }
  throw new Error('YouTube subscription videos unavailable')
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('虎嗅', 'https://www.huxiu.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://api-ms-article.huxiu.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: async ({ fetch }) => {
        const response = await fetch('https://api-ms-article.huxiu.com/v1/index/hotArticleList', {
          method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'platform=www',
        })
        if (!response.ok) throw new Error('Invalid Huxiu hot articles')
        const payload = record(await response.json())
        if (!payload || payload.success !== true || !Array.isArray(payload.data)) throw new Error('Invalid Huxiu hot articles')
        return payload.data.flatMap((value) => {
          const item = record(value)
          const aid = item?.aid
          if (typeof aid !== 'number' || !Number.isInteger(aid) || aid <= 0 || typeof item?.title !== 'string' || !item.title.trim()) return []
          const url = `https://www.huxiu.com/article/${aid}.html`
          if (item.url !== url) return []
          const published = typeof item.publish_time === 'number' ? new Date(item.publish_time * 1000) : undefined
          const publishedAt = published && Number.isFinite(published.getTime()) ? published.toISOString() : undefined
          return [{ id: String(aid), title: item.title.trim(), url, ...(publishedAt && { publishedAt }) }]
        })
      },
    },
  }),
  defineFeedSource('小宇宙', 'https://www.xiaoyuzhoufm.com', {
    F5: {
      site: 'xiaoyuzhou', name: 'podcast-episodes', args: { limit: 20 },
      networkOrigins: ['https://api.xiaoyuzhoufm.com'], maxRequests: 4,
      input: { kind: 'channel', argument: 'id', pattern: '[0-9a-fA-F]{24}' },
      fields: { id: 'eid', title: 'title', publishedAt: 'date' },
    },
    F6: {
      site: 'xiaoyuzhou', name: 'history', args: { limit: 20 },
      networkOrigins: ['https://api.xiaoyuzhoufm.com'], maxRequests: 6,
      fields: { id: 'eid', title: 'title', url: 'url', publishedAt: 'playedAt' },
    },
  }),
  defineFeedSource('YouTube', YOUTUBE, {
    F1: { site: 'youtube', name: 'feed', args: {}, ...socialSession.youtube, fields: { id: 'video_id', title: 'title', url: 'url', publishedAt: 'published' } },
    F2: { driver: 'local', browser: true, ...socialSession.youtube, args: {}, origin: `${YOUTUBE}/feed/subscriptions`, read: readYouTubeSubscriptions },
    F3: {
      site: 'youtube', name: 'playlist', args: {}, ...socialSession.youtube,
      input: { kind: 'channel', argument: 'id', pattern: '(?:PL|UU|LL|FL|OL|RD)[A-Za-z0-9_-]{10,48}' },
      fields: { title: 'title', url: 'url', publishedAt: 'published' },
    },
    F6: { site: 'youtube', name: 'watch-later', args: {}, ...socialSession.youtube, fields: { title: 'title', url: 'url', publishedAt: 'published' } },
  }, { loginUrl: `${YOUTUBE}/signin?next=%2Ffeed%2Fsubscriptions` }),
]
