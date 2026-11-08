/** Planet Minecraft community threads, trending submissions, and member pages. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.planetminecraft.com'
const HOME = ORIGIN + '/'
const LOGIN = ORIGIN + '/account/sign_in/'
const NAME = /^[a-z0-9_][a-z0-9_-]{0,47}$/i
const TOPIC = /^\/forums\/[a-z0-9-]{1,80}\/[a-z0-9-]{1,80}\/[a-z0-9-]{1,200}-[1-9]\d{0,11}\/$/
const SUBMISSION = /^\/(?:project|skin|mob-skin|texture-pack|data-pack|mod|blog|server|collection|banner)\/[a-z0-9_%-]{1,200}\/$/
const ITEM_URL = `https://www\\.planetminecraft\\.com(?:${TOPIC.source.slice(1, -1)}|${SUBMISSION.source.slice(1, -1)})`
const FORUM = /^[a-z0-9-]{1,80}(?:\/[a-z0-9-]{1,80})?$/
const MAX_SUBMISSIONS = 25
const MAX_SUBMISSION_PAGES = 2

type PageKind = 'following' | 'forum' | 'trending' | 'author'

const actor: FeedPageActor = {
  url: HOME,
  verifyActor: async (page) => {
    const viewer = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      if (location.pathname === '/account/sign_in/') return null
      const header = document.querySelector('header')
      if (!header) return undefined
      const links = [...header.querySelectorAll('a[href]')]
      const ownProfile = links.find(link =>
        /^(?:my profile|view my profile)$/i.test(link.textContent.trim())
        && /^\/member\/[a-z0-9_-]+\/$/i.test(link.getAttribute('href') ?? ''))
      if (ownProfile) return ownProfile.getAttribute('href')?.split('/')[2]
      if (links.some(link => link.getAttribute('href') === '/account/sign_in/')) return null
      return undefined
    }, ORIGIN)
    if (viewer === null) return null
    if (typeof viewer !== 'string' || !NAME.test(viewer)) throw new Error('Planet Minecraft account identity unavailable')
    return viewer.toLowerCase()
  },
}

async function readPage(page: IPage, target: URL, kind: PageKind, member?: string) {
  await page.goto(target.href)
  if (kind === 'following' && await actor.verifyActor(page) !== member) throw new FeedAuthRequiredError()
  const result = await page.evaluate(({ origin, path, query, kind, member, pattern, maxItems }) => {
    if (location.origin !== origin || location.pathname.toLowerCase() !== path || location.search !== query) return null
    const heading = document.querySelector('h1')
    const label = heading?.textContent.trim() ?? ''
    const scope = heading?.closest('main, #content') ?? document.querySelector('main')
    if (!scope) return null
    if (kind === 'forum' && !/forums|threads/i.test(label)) return null
    if (kind === 'trending' && !/trending|best minecraft/i.test(label)) return null
    if (kind === 'author' && !/^content(?:\s*\|\s*page\s+\d+)?$/i.test(label)) return null
    if (kind === 'following' && !/^personalized site feed$/i.test(label)) return null
    const match = new RegExp(pattern)
    const links = Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href]')).filter((link) => {
      const url = URL.parse(link.href, origin)
      return url?.origin === origin && match.test(url.pathname) && !!link.textContent.trim() && !url.hash
    })
    const items = new Map<string, { href: string; title: string; date?: string }>()
    for (const link of links) {
      const title = link.textContent.trim()
      if (!title || /^(?:\d+|view)$/i.test(title)) continue
      const card = link.closest('article, li') ?? link.parentElement?.parentElement
      if (kind === 'author' && ![...(card?.querySelectorAll('a[href]') ?? [])].some(byline =>
        byline.getAttribute('href')?.toLowerCase() === `/member/${member}/`)) continue
      const date = card?.querySelector('time[datetime]')?.getAttribute('datetime') ?? undefined
      if (!items.has(link.pathname)) items.set(link.pathname, {
        href: origin + link.pathname, title: title.slice(0, 512), ...(date && { date }),
      })
      if (items.size === maxItems) break
    }
    if (!items.size && !/no (?:submissions|threads|results|content)|nothing to show/i.test(scope.textContent)) return null
    const nextPage = Number(new URLSearchParams(query).get('p') ?? '1') + 1
    const next = [...scope.querySelectorAll<HTMLAnchorElement>('a[href]')].find((link) => {
      const label = link.textContent.trim()
      return kind === 'following' ? /^view more$/i.test(label)
        : kind === 'author' && label === String(nextPage) && URL.parse(link.href)?.pathname.toLowerCase() === path
    })
    return { rows: [...items.values()], ...(next && { next: next.href }) }
  }, { origin: ORIGIN, path: target.pathname.toLowerCase(), query: target.search, kind, member,
    pattern: kind === 'forum' ? TOPIC.source : SUBMISSION.source, maxItems: MAX_SUBMISSIONS })
  if (!result) throw new Error(`Planet Minecraft ${kind} page unavailable`)
  const items = result.rows.map((row) => {
    const url = new URL(row.href)
    const time = row.date ? Date.parse(row.date) : NaN
    return {
      id: url.pathname, url: row.href, title: row.title,
      ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }),
    }
  })
  return { items, next: result.next }
}

async function readSubmissions(page: IPage, target: URL, kind: 'author' | 'following', member: string) {
  const items = new Map<string, Awaited<ReturnType<typeof readPage>>['items'][number]>()
  for (let index = 0; index < MAX_SUBMISSION_PAGES; index++) {
    const { items: rows, next } = await readPage(page, target, kind, member)
    const previousSize = items.size
    for (const item of rows) {
      if (!items.has(item.id)) items.set(item.id, item)
    }
    if (rows.length && items.size === previousSize) throw new Error('Planet Minecraft repeated a submission page')
    if (!next || items.size >= MAX_SUBMISSIONS) break
    if (index === MAX_SUBMISSION_PAGES - 1) throw new Error('Planet Minecraft submission pagination is incomplete')
    const url = URL.parse(next)
    if (url?.origin !== ORIGIN || url.username || url.password || url.hash || url.pathname.toLowerCase() !== target.pathname) {
      throw new Error('Invalid Planet Minecraft submission page cursor')
    }
    if (kind === 'following') {
      const cursor = url.searchParams.get('et')
      const filter = url.searchParams.get('feed_filter')
      const previous = Number(target.searchParams.get('et') ?? Infinity)
      if (!cursor || !/^[1-9]\d{0,11}$/.test(cursor) || Number(cursor) >= previous
        || (filter !== null && filter !== 'submissions') || [...url.searchParams.keys()].some(key => key !== 'et' && key !== 'feed_filter')) {
        throw new Error('Invalid Planet Minecraft following cursor')
      }
      // The provider's continuation link may rely on its saved filter preference.
      target.searchParams.set('et', cursor)
    } else {
      const nextPage = String(index + 2)
      if (url.search !== `?p=${nextPage}`) throw new Error('Invalid Planet Minecraft creator page')
      target.searchParams.set('p', nextPage)
    }
  }
  return [...items.values()].slice(0, MAX_SUBMISSIONS)
}

const accountCommand = { driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME,
  authPage: actor, networkOrigins: [ORIGIN], maxRequests: 1 } as const

const detail: FeedCommand = {
  ...accountCommand,
  input: { kind: 'url', argument: 'url', pattern: ITEM_URL }, parameters: [{ name: 'url', required: true }],
  async read({ page, args }: Parameters<LocalFeedReader>[0]) {
    const target = typeof args.url === 'string' ? URL.parse(args.url) : null
    if (!page || target?.origin !== ORIGIN || target.username || target.password || target.search || target.hash
      || !(TOPIC.test(target.pathname) || SUBMISSION.test(target.pathname))) throw new Error('Invalid Planet Minecraft item')
    await page.goto(target.href)
    const row = await page.evaluate(({ origin, path }) => {
      if (location.origin !== origin || location.pathname !== path) return null
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      const title = document.querySelector('h1')?.textContent.trim()
      if (!title || !canonical || URL.parse(canonical, origin)?.href !== origin + path) return null
      return { title: title.slice(0, 512), summary: document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.slice(0, 2000),
        content: document.querySelector('[itemprop="articleBody"]')?.textContent.trim().slice(0, 12000) }
    }, { origin: ORIGIN, path: target.pathname })
    if (!row) throw new Error('Planet Minecraft item unavailable')
    return [{ id: target.pathname, url: target.href, ...row }]
  },
}

/** Native PMC subscription submissions, forum boards, trending submissions, and creator content. */
export const planetMinecraftCultureFeed = defineFeedSource('Minecraft Planet Minecraft', ORIGIN, {
  F2: {
    ...accountCommand,
    async read({ page }: Parameters<LocalFeedReader>[0]) {
      if (!page) throw new FeedAuthRequiredError()
      const member = await actor.verifyActor(page)
      if (!member) throw new FeedAuthRequiredError()
      return readSubmissions(page, new URL(`/member/${member}/feed/?feed_filter=submissions`, ORIGIN), 'following', member)
    },
  },
  F3: {
    ...accountCommand,
    input: { kind: 'community', argument: 'board', pattern: FORUM.source }, parameters: [{ name: 'board', required: true }],
    async read({ page, args }: Parameters<LocalFeedReader>[0]) {
      if (!page || typeof args.board !== 'string' || !FORUM.test(args.board)) throw new Error('Invalid Planet Minecraft forum')
      return (await readPage(page, new URL(`/forums/${args.board}/?thread_sort=newest`, ORIGIN), 'forum')).items
    },
  },
  F4: {
    ...accountCommand,
    async read({ page }: Parameters<LocalFeedReader>[0]) {
      if (!page) throw new Error('Planet Minecraft requires a browser')
      return (await readPage(page, new URL('/resources/?order=order_hot', ORIGIN), 'trending')).items
    },
  },
  F5: {
    ...accountCommand,
    input: { kind: 'account', argument: 'member', pattern: '[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}' },
    parameters: [{ name: 'member', required: true }],
    async read({ page, args }: Parameters<LocalFeedReader>[0]) {
      if (!page || typeof args.member !== 'string' || !NAME.test(args.member)) throw new Error('Invalid Planet Minecraft member')
      const member = args.member.toLowerCase()
      return readSubmissions(page, new URL(`/member/${member}/submissions/`, ORIGIN), 'author', member)
    },
  },
}, { loginUrl: LOGIN, detail: { input: 'url', command: detail } })
