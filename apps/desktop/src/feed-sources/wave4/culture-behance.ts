/** Behance Following, creative-field galleries, and native project ranking. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.behance.net'
const SEARCH = ORIGIN + '/search/projects'
const PROJECT = /^\/gallery\/([1-9]\d{0,14})\/[A-Za-z0-9_%-]{1,200}\/?$/
const CREATIVE_FIELD = /^[a-zA-Z][a-zA-Z0-9-]{0,50}(?:\/[a-zA-Z][a-zA-Z0-9-]{0,50})?$/
const QUERY = /^[^\u0000-\u001f]{1,120}$/
const RANK = /^(Most (?:Appreciated|Viewed|Discussed))(?:\|([^|\u0000-\u001f]{0,120})(?:\|(today|week|month|all))?)?$/
const FOLLOWING = ORIGIN + '/for_you/following'
const sorts = {
  'Most Appreciated': 'appreciations',
  'Most Viewed': 'views',
  'Most Discussed': 'comments',
} as const

type Sort = keyof typeof sorts

const actor: FeedPageActor = {
  url: SEARCH,
  verifyActor: async (page) => {
    const id = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      const raw = document.getElementById('beconfig-store_state')?.textContent
      if (!raw) return undefined
      const object = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const state = object(JSON.parse(raw))
      const user = object(state?.user)
      if (user?.loggedInUser === null || user?.isPartialUser || user?.isImpersonated) return null
      return object(user?.loggedInUser)?.id
    }, ORIGIN)
    if (id === null) return null
    if ((typeof id !== 'string' && typeof id !== 'number') || !/^[1-9]\d{0,14}$/.test(String(id))) {
      throw new Error('Behance account identity unavailable')
    }
    return String(id)
  },
}

const publicCommand = { driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [ORIGIN], maxRequests: 1 } as const

async function cards(page: IPage, view: 'field' | 'search' | 'following', path: string, selectedSort?: Sort) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await page.evaluate(({ origin, view, path, selectedSort, project }) => {
      if (location.origin !== origin || decodeURIComponent(location.pathname).toLowerCase() !== path.toLowerCase()) return null
      const main = document.querySelector('main')
      if (!main) return null
      if (selectedSort && ![...main.querySelectorAll('button[aria-label]')].some(button =>
        button.getAttribute('aria-label') === `Sort - ${selectedSort}`)) return null
      if (view === 'following' && !document.title.startsWith('Following ::')) return null
      const pattern = new RegExp(project)
      const rows = Array.from(main.querySelectorAll<HTMLAnchorElement>('a[aria-label^="Link to project"][href*="/gallery/"]'))
        .filter(link => pattern.test(link.pathname) && !!link.textContent.trim()).slice(0, 100)
      if (!rows.length && !/no (?:projects|results)|nothing to show|you (?:aren.t|are not) following/i.test(main.textContent)) return null
      return rows.map(link => ({
        href: link.href,
        title: link.getAttribute('aria-label')?.replace(/^Link to project\s*[-–—]\s*/, '').trim() || link.textContent.trim(),
      }))
    }, { origin: ORIGIN, view, path, selectedSort, project: PROJECT.source })
    if (result) {
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const row of result) {
        const url = URL.parse(row.href)
        const id = url && PROJECT.exec(url.pathname)?.[1]
        if (!id || url.origin !== ORIGIN || url.username || url.password || !row.title) continue
        if (!items.has(id)) items.set(id, { id, title: row.title.slice(0, 512), url: ORIGIN + url.pathname })
        if (items.size === 25) break
      }
      if (result.length && !items.size) throw new Error('Invalid Behance project records')
      return [...items.values()]
    }
    await page.sleep(0.25)
  }
  throw new Error('Behance did not render the requested project view')
}

const detail: FeedCommand = {
  ...publicCommand,
  input: { kind: 'url', argument: 'url', pattern: 'https://www\\.behance\\.net' + PROJECT.source.slice(1, -1) },
  parameters: [{ name: 'url', required: true }],
  async read({ page, args }: Parameters<LocalFeedReader>[0]) {
    const url = typeof args.url === 'string' ? URL.parse(args.url) : null
    const id = url && PROJECT.exec(url.pathname)?.[1]
    if (!page || !url || !id || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) throw new Error('Invalid Behance project')
    await page.goto(url.href)
    const item = await page.evaluate(({ origin, id }) => {
      if (location.origin !== origin || !location.pathname.startsWith(`/gallery/${id}/`)) return null
      const raw = document.getElementById('beconfig-store_state')?.textContent
      if (!raw) return null
      const object = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const state = object(JSON.parse(raw))
      const item = object(object(state?.project)?.project)
      const identity = item?.id
      return (typeof identity === 'number' || typeof identity === 'string') && String(identity) === id
        && typeof item?.name === 'string' && item.name ? {
          title: item.name.slice(0, 512), content: typeof item.description === 'string' ? item.description.trim().slice(0, 12000) : undefined,
        } : null
    }, { origin: ORIGIN, id })
    if (!item) throw new Error('Behance project unavailable')
    return [{ id, url: url.href, ...item }]
  },
}

const search: FeedCommand = {
  ...publicCommand,
  input: { kind: 'query', argument: 'query', pattern: QUERY.source }, parameters: [{ name: 'query', required: true }],
  async read({ page, args }: Parameters<LocalFeedReader>[0]) {
    if (!page || typeof args.query !== 'string' || !args.query.trim() || !QUERY.test(args.query)) throw new Error('Invalid Behance search')
    const query = args.query.trim()
    if (query === '.' || query === '..') throw new Error('Invalid Behance search')
    await page.goto(SEARCH + '/' + encodeURIComponent(query))
    return cards(page, 'search', `/search/projects/${query}`)
  },
}

/** Behance's dedicated Following view, field galleries, and native sorting. */
export const behanceCultureFeed = defineFeedSource('Behance', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: SEARCH,
    authPage: actor, networkOrigins: [ORIGIN], maxRequests: 1,
    async read({ page }: Parameters<LocalFeedReader>[0]) {
      if (!page) throw new FeedAuthRequiredError()
      const owner = await actor.verifyActor(page)
      if (!owner) throw new FeedAuthRequiredError()
      await page.goto(FOLLOWING)
      if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
      const items = await cards(page, 'following', '/for_you/following')
      if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
      return items
    },
  },
  F3: {
    ...publicCommand,
    input: { kind: 'community', argument: 'field', pattern: CREATIVE_FIELD.source }, parameters: [{ name: 'field', required: true }],
    async read({ page, args }: Parameters<LocalFeedReader>[0]) {
      if (!page || typeof args.field !== 'string' || !CREATIVE_FIELD.test(args.field)) throw new Error('Invalid Behance creative field')
      const path = `/galleries/${args.field}`
      await page.goto(ORIGIN + path)
      return cards(page, 'field', path)
    },
  },
  F4: {
    ...publicCommand,
    input: { kind: 'channel', argument: 'sort', pattern: RANK.source },
    parameters: [{ name: 'sort', required: true }],
    async read({ page, args }: Parameters<LocalFeedReader>[0]) {
      const selection = typeof args.sort === 'string' ? RANK.exec(args.sort) : null
      const sort = selection?.[1]
      const keyword = selection?.[2]?.trim() ?? ''
      const time = selection?.[3]
      if (!page || (sort !== 'Most Appreciated' && sort !== 'Most Viewed' && sort !== 'Most Discussed')
        || keyword === '.' || keyword === '..' || time && sort !== 'Most Appreciated') {
        throw new Error('Invalid Behance project sort')
      }
      const path = keyword ? `/search/projects/${encodeURIComponent(keyword)}` : '/search/projects'
      const target = new URL(path, ORIGIN)
      target.searchParams.set('sort', sorts[sort])
      if (time) target.searchParams.set('time', time)
      await page.goto(target.href)
      const selected = await page.evaluate(({ origin, sort, time }) => location.origin === origin
        && new URLSearchParams(location.search).get('sort') === sort
        && new URLSearchParams(location.search).get('time') === (time ?? null), { origin: ORIGIN, sort: sorts[sort], time })
      if (!selected) throw new Error('Behance did not render the requested project view')
      return cards(page, 'search', decodeURIComponent(path), sort)
    },
  },
}, { loginUrl: SEARCH, search: { flow: 'F3', command: search }, detail: { input: 'url', command: detail } })
