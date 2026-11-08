/** Read-only OKX Orbit account tabs and public topics and creator pages. */
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const OKX = 'https://www.okx.com'
const ACCOUNT_ORBIT = `${OKX}/en-us/orbit`
const PUBLIC_TOPICS = `${OKX}/orbit/topics`
const CREATOR_INPUT = 'https://www\\.okx\\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?orbit/user/[1-9][0-9]{0,19}/?'
const MAX_ITEMS = 20
const CARD = 'div.okui-a11y-card[id^="feed-card-"]'
const TOPIC = 'a[href*="/orbit/topic/"]'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

const verifyActor: FeedActorVerifier = async (fetcher) => {
  const target = `${ACCOUNT_ORBIT}/user/me`
  const response = await fetcher(target, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`OKX Orbit profile returned HTTP ${response.status}`)
  const html = await response.text()
  const canonical = /<meta\b[^>]*\bproperty="og:url"[^>]*\bcontent="([^"]+)"/.exec(html)?.[1]
  const script = /<script\b[^>]*\bid="appState"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!script || canonical !== target) throw new Error('Invalid OKX Orbit account page')
  const ctx = record(record(JSON.parse(script))?.appContext)
  const orbit = record(record(ctx?.initialProps)?.orbit)
  if (ctx?.isSSRSuccess !== true || orbit?.route !== 'profile') throw new Error('Invalid OKX Orbit account data')
  if (orbit.profileUserInfo === null) throw new FeedAuthRequiredError()
  const actor = record(orbit.profileUserInfo)?.authorId
  if (typeof actor !== 'string' || !/^[1-9]\d{0,19}$/.test(actor)) throw new Error('OKX Orbit account identity unavailable')
  return actor
}

function readPosts(mode: 'feed' | 'following' | 'creator'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('OKX Orbit posts require a browser')
    const creator = typeof args.creator === 'string' ? URL.parse(args.creator) : null
    if (mode === 'creator') {
      if (!creator || creator.origin !== OKX || creator.username || creator.password || creator.search || creator.hash
        || !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?orbit\/user\/[1-9]\d{0,19}\/?$/.test(creator.pathname)) {
        throw new Error('Invalid OKX Orbit creator URL')
      }
      await page.goto(creator.href)
    } else {
      const signedIn = await page.evaluate(() => {
        const profile = document.querySelector('a[href$="/orbit/user/me"][class^="navItem-"]')
        return location.origin === 'https://www.okx.com' && profile !== null
          && ![...profile.classList].some(name => name.startsWith('navItemDisabled-'))
      })
      if (!signedIn) throw new FeedAuthRequiredError()
    }
    await page.wait({ selector: CARD })
    return page.evaluate(({ mode, origin, selected, selector, max }) => {
      const current = new URL(location.href)
      const path = current.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/orbit(?:\/|$))/, '').replace(/\/$/, '')
      const creatorId = selected?.replace(/\/$/, '').split('/').at(-1)
      const expected = mode === 'creator' ? `/orbit/user/${creatorId}` : mode === 'following' ? '/orbit/following' : '/orbit'
      if (current.origin !== origin || path !== expected) throw new Error('OKX Orbit opened a different page')
      const raw = document.querySelector('script#appState[type="application/json"]')?.textContent
      const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined
      const parsed: unknown = raw ? JSON.parse(raw) : undefined
      const state = record(record(parsed)?.appContext)
      const orbit = record(record(state?.initialProps)?.orbit)
      if (mode === 'creator') {
        const canonical = document.querySelector('meta[property="og:url"]')?.getAttribute('content')
        if (canonical !== `${origin}${current.pathname.replace(/\/$/, '')}` || state?.isSSRSuccess !== true
          || orbit?.route !== 'profile' || record(orbit.profileUserInfo)?.authorId !== creatorId) {
          throw new Error('OKX Orbit opened a different creator')
        }
      } else {
        const active = document.querySelector<HTMLAnchorElement>('a[class*="navItemActive-"][href*="/orbit"]')
        const profile = document.querySelector('a[href$="/orbit/user/me"][class^="navItem-"]')
        if (active?.pathname.replace(/\/$/, '') !== current.pathname.replace(/\/$/, '') || !profile
          || [...profile.classList].some(name => name.startsWith('navItemDisabled-'))) {
          throw new Error('OKX Orbit did not render the authorized tab')
        }
      }
      const metadata: unknown = mode === 'creator' ? record(orbit?.profileTimeline)?.contentDataList : record(orbit?.feedData)?.dataList
      const times = new Map<string, string>()
      if (Array.isArray(metadata)) {
        const entries: readonly unknown[] = metadata
        for (const value of entries.slice(0, max)) {
          const entry = record(value)
          const item = mode === 'creator' ? entry : record(entry?.contentData)
          if (typeof item?.contentId === 'string' && typeof item.publishTime === 'string' && /^\d{13}$/.test(item.publishTime)) {
            times.set(item.contentId, new Date(Number(item.publishTime)).toISOString())
          }
        }
      }
      const result = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
      const cards = document.querySelectorAll(mode === 'creator'
        ? `[class^="feedSection-"] [data-orbit-anchor-id] ${selector}` : `main ${selector}`)
      for (const card of cards) {
        if (result.size >= max) break
        const anchor = card.querySelector<HTMLAnchorElement>(':scope > a.okui-a11y-card-main-action[href]')
        if (!anchor || anchor.getAttribute('aria-labelledby') !== card.id) continue
        const url = URL.parse(anchor.href)
        const match = url && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?orbit\/(?:post|article|insight)\/([1-9]\d{0,19})\/?$/.exec(url.pathname)
        if (!url || url.origin !== origin || url.username || url.password || !match?.[1]) continue
        const id = match[1]
        if (mode === 'creator' && card.closest('[data-orbit-anchor-id]')?.getAttribute('data-orbit-anchor-id') !== id) {
          throw new Error('OKX Orbit creator post identity mismatch')
        }
        const text = card.querySelector('[class^="itemContent-"] [class^="textContainer-"]')?.textContent.trim()
          || card.querySelector('[class^="itemContent-"]')?.textContent.trim()
        if (!text || result.has(id)) continue
        const compact = text.replace(/\s+/g, ' ')
        const title = Array.from(compact).slice(0, 120).join('')
        const summary = compact.length > title.length ? Array.from(compact).slice(0, 480).join('') : undefined
        const publishedAt = times.get(id)
        result.set(id, { id, title, url: `${origin}${url.pathname}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
      }
      if (!result.size) throw new Error('OKX Orbit did not expose readable posts in this feed')
      return [...result.values()]
    }, { mode, origin: OKX, selected: creator?.pathname, selector: CARD, max: MAX_ITEMS })
  }
}

const readTopics: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('OKX Orbit topics require a browser')
  await page.wait({ selector: TOPIC })
  return page.evaluate(({ origin, selector, max }) => {
    const current = new URL(location.href)
    if (current.origin !== origin || !/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?orbit\/topics\/?$/.test(current.pathname)) {
      throw new Error('OKX Orbit opened a different topic list')
    }
    const raw = document.querySelector('script#appState[type="application/json"]')?.textContent
    const record = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : undefined
    const parsed: unknown = raw ? JSON.parse(raw) : undefined
    const context = record(record(parsed)?.appContext)
    const orbit = record(record(context?.initialProps)?.orbit)
    const topics: unknown = record(orbit?.topicsData)?.contentTopicList
    if (context?.isSSRSuccess !== true || !Array.isArray(topics) || topics.length === 0 || topics.length > max) {
      throw new Error('OKX Orbit trending topics are unavailable')
    }
    const links = new Map<string, { title: string; url: string }>()
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>(selector)) {
      const href = URL.parse(anchor.href)
      const id = href && /\/orbit\/topic\/[a-z0-9-]+-([1-9]\d{0,19})\/?$/.exec(href.pathname)?.[1]
      const title = anchor.querySelector('h2')?.textContent.trim()
      if (href?.origin === origin && !href.username && !href.password && id && title && !links.has(id)) {
        links.set(id, { title, url: `${origin}${href.pathname}` })
      }
    }
    const seen = new Set<string>()
    return topics.map((value: unknown, index) => {
      const topic = record(value)
      if (!topic) throw new Error('Invalid OKX Orbit trending topic identity or rank')
      const rank = index + 1
      const id = typeof topic.id === 'number' && Number.isSafeInteger(topic.id) || typeof topic.id === 'string' ? String(topic.id) : ''
      const link = links.get(id)
      if (!/^[1-9]\d{0,19}$/.test(id) || !link || topic.rank !== rank || seen.has(id)) {
        throw new Error('Invalid OKX Orbit trending topic identity or rank')
      }
      seen.add(id)
      const metric = typeof topic.subText === 'string' ? topic.subText.trim().slice(0, 160) : ''
      return { id, ...link, summary: metric ? `#${rank} · ${metric}` : `#${rank}` }
    })
  }, { origin: OKX, selector: TOPIC, max: MAX_ITEMS })
}

const privateCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {},
  authCookies: { url: OKX, names: ['devId'], verifyActor },
} as const satisfies Partial<FeedCommand>
const publicCommand = { driver: 'local', browser: true, authentication: 'anonymous', args: {} } as const

/** OKX Orbit's current account feeds, ranked topics, and selected creator posts. */
export const d11OkxFeed = defineFeedSource('OKX Feed', OKX, {
  F1: { ...privateCommand, origin: ACCOUNT_ORBIT, read: readPosts('feed') },
  F2: { ...privateCommand, origin: `${ACCOUNT_ORBIT}/following`, read: readPosts('following') },
  F4: { ...publicCommand, origin: PUBLIC_TOPICS, read: readTopics },
  F5: {
    ...publicCommand,
    input: { kind: 'url', argument: 'creator', pattern: CREATOR_INPUT },
    parameters: [{ name: 'creator', required: true }],
    read: readPosts('creator'),
  },
}, { loginUrl: `${OKX}/account/login` })
