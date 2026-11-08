/** Upwork’s native job feeds with a verified account fence. */
import { AuthRequiredError, EmptyResultError } from '@jackwener/opencli/errors'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.upwork.com'
const BEST_MATCHES = `${ORIGIN}/nx/find-work/best-matches`
const MY_FEED = `${ORIGIN}/nx/find-work/my-feed`
const SAVED_JOBS = `${ORIGIN}/nx/find-work/saved-jobs`
const JOB_ID = '~(?:01[a-fA-F0-9]{15,21}|02[0-9]{15,21})'
const JOB_SELECTION = `(?:https://www\\.upwork\\.com/(?:jobs/|freelance-jobs/apply/[A-Za-z0-9_-]{1,200}_))?(${JOB_ID})/?`
type UpworkWindow = Window & {
  __NUXT__?: { state?: unknown; data?: unknown[] }
  $nuxt?: { $store?: { state?: Record<string, unknown> } }
}

const actor: FeedPageActor = {
  url: BEST_MATCHES,
  async verifyActor(page) {
    const result = await page.evaluate((origin) => {
      if (location.origin !== origin) return { status: 'unavailable' }
      if (/^\/(?:ab\/account-security\/login|nx\/login|signup)(?:\/|$)/.test(location.pathname)) return { status: 'signed-out' }
      if (!/^\/(?:nx\/(?:find-work|search\/jobs)(?:\/|$)|jobs\/~[a-f\d]{17,23}\/?$)/i.test(location.pathname)) return { status: 'unavailable' }
      const scope = window as UpworkWindow
      const read = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined
      const userIn = (state: unknown) => read(state, 'user') ?? read(read(state, 'auth'), 'user')
      const user = userIn(scope.__NUXT__?.state ?? scope.__NUXT__?.data?.[0]) ?? userIn(scope.$nuxt?.$store?.state)
      const profile = read(user, 'profile') ?? user
      const id = read(profile, 'id')
      if ((typeof id === 'string' && /^[A-Za-z0-9_~-]{1,128}$/.test(id)) || (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
        return { status: 'actor', id: String(id) }
      }
      return { status: 'unavailable' }
    }, ORIGIN)
    if (result.status === 'signed-out') return null
    if (result.status !== 'actor' || typeof result.id !== 'string') throw new Error('Upwork account unavailable')
    return result.id
  },
}

/** Upwork’s authenticated, personalized Best Matches flow. */
export const upworkBestMatches: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: BEST_MATCHES, authPage: actor,
  args: { limit: 20 }, parameters: [{ name: 'limit' }], fields: { publishedAt: 'publishedOn' },
  async read({ page, args }) {
    if (!page) throw new Error('Upwork requires a connected browser')
    const registry = await import('@jackwener/opencli/registry')
    const registryUrl = import.meta.resolve('@jackwener/opencli/registry')
    await import(new URL('../../clis/upwork/feed.js', registryUrl).href)
    const command = registry.getRegistry().get('upwork/feed')
    if (command?.site !== 'upwork' || command.name !== 'feed' || command.access !== 'read' || !command.browser || !command.func) {
      throw new Error('Upwork Best Matches reader unavailable')
    }
    try {
      return await command.func(page, { ...args, tab: 'best-matches' })
    } catch (error) {
      if (error instanceof EmptyResultError) return []
      throw error
    }
  },
}

/** Upwork’s native My Feed, populated by the connected account’s saved searches. */
export const upworkSavedSearchUpdates: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: MY_FEED, authPage: actor,
  args: { limit: 20 }, parameters: [{ name: 'limit' }],
  async read({ page, args }) {
    if (!page) throw new Error('Upwork requires a connected browser')
    await page.goto(MY_FEED)
    const limit = typeof args.limit === 'number' ? args.limit : 20
    const rows = await page.evaluate(async (expected, maximum) => {
      const deadline = Date.now() + 4_000
      const scope = window as Window & { __NUXT__?: { state?: { myFeed?: { jobs?: unknown } } } }
      const isFeed = () => location.origin + location.pathname.replace(/\/$/, '') === expected
      if (!isFeed()) return null
      while (isFeed() && !Array.isArray(scope.__NUXT__?.state?.myFeed?.jobs) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      const jobs = scope.__NUXT__?.state?.myFeed?.jobs
      if (!isFeed() || !Array.isArray(jobs)) return null
      const items = new Map<string, UpworkRow & { publishedAt?: string }>()
      const values: unknown[] = jobs
      for (const value of values.slice(0, 50)) {
        const job = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
        if (!job) continue
        const id = job.ciphertext
        const title = typeof job.title === 'string' ? job.title.trim().slice(0, 512) : ''
        if (typeof id !== 'string' || !/^~(?:01[a-f\d]{15,21}|02\d{15,21})$/i.test(id) || !title || items.has(id)) continue
        const date = job.publishedOn || job.createdOn
        const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
        const text = typeof job.description === 'string' ? job.description.trim() : ''
        const content = text && { text: text.slice(0, 8192), format: 'text' as const, ...(text.length > 8192 && { truncated: true as const }) }
        items.set(id, { id, title, url: `${location.origin}/jobs/${id}`, ...(publishedAt && { publishedAt }), ...(content && { content }) })
        if (items.size >= maximum) break
      }
      return jobs.length && !items.size ? null : [...items.values()]
    }, MY_FEED, limit)
    if (!rows) throw new Error('Upwork saved-search results unavailable')
    return rows
  },
}

/** Jobs bookmarked in the connected Upwork account’s Saved Jobs view. */
export const upworkSavedJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: SAVED_JOBS, authPage: actor,
  args: { limit: 20 }, parameters: [{ name: 'limit' }],
  async read({ page, args }) {
    if (!page) throw new Error('Upwork requires a connected browser')
    await page.goto(SAVED_JOBS)
    const limit = typeof args.limit === 'number' ? args.limit : 20
    const rows = await page.evaluate(async (expected, maximum) => {
      const isSaved = () => location.origin + location.pathname.replace(/\/$/, '') === expected
      if (!isSaved()) return null
      const selector = 'a[href*="/saved-jobs/details/"]'
      const isEmpty = () => /\b(?:no saved jobs|you haven.t saved any jobs)\b/i.test(document.querySelector('main')?.textContent ?? '')
      const deadline = Date.now() + 4_000
      while (isSaved() && !document.querySelector(selector) && !isEmpty() && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      if (!isSaved()) return null
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const anchor of [...document.querySelectorAll<HTMLAnchorElement>(selector)].slice(0, 100)) {
        const link = URL.parse(anchor.href)
        const id = link?.origin === location.origin && !link.username && !link.password
          ? /^\/nx\/find-work\/saved-jobs\/details\/(~(?:01[a-f\d]{15,21}|02\d{15,21}))\/?$/i.exec(link.pathname)?.[1] : undefined
        const title = anchor.textContent.trim().replace(/\s+/g, ' ').slice(0, 512)
        if (!id || !title || items.has(id)) continue
        items.set(id, { id, title, url: `${location.origin}/jobs/${id}` })
        if (items.size >= maximum) break
      }
      if (items.size) return [...items.values()]
      return isEmpty() ? [] : null
    }, SAVED_JOBS, limit)
    if (!rows) throw new Error('Upwork Saved Jobs unavailable')
    return rows
  },
}

const upworkSearch: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: BEST_MATCHES, authPage: actor,
  input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,160}' },
  args: { limit: 10 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  fields: { publishedAt: 'publishedOn' },
  async read({ page, args }) {
    if (!page || typeof args.query !== 'string' || !args.query.trim()) throw new Error('Missing Upwork job search')
    const registry = await import('@jackwener/opencli/registry')
    const registryUrl = import.meta.resolve('@jackwener/opencli/registry')
    await import(new URL('../../clis/upwork/search.js', registryUrl).href)
    const command = registry.getRegistry().get('upwork/search')
    if (command?.site !== 'upwork' || command.name !== 'search' || command.access !== 'read' || !command.browser || !command.func) {
      throw new Error('Upwork native search unavailable')
    }
    try {
      return await command.func(page, { query: args.query, sort: 'recency', per_page: 10 })
    } catch (error) {
      if (error instanceof AuthRequiredError) throw new FeedAuthRequiredError()
      if (error instanceof EmptyResultError) return []
      throw error
    }
  },
}

type UpworkRow = { id: string; title: string; url: string; content?: { text: string; format: 'text'; truncated?: true } }

async function readUpworkJobPage(expected: string, referenceId: string, mode: 'client' | 'detail', maximum: number): Promise<UpworkRow[] | 'auth' | null> {
  const target = new URL(expected)
  const onJob = () => location.origin === target.origin && location.pathname.replace(/\/$/, '') === target.pathname
  if (location.origin === target.origin && /^\/(?:ab\/account-security\/login|nx\/login)(?:\/|$)/.test(location.pathname)) return 'auth'
  if (!onJob()) return null
  const scope = window as UpworkWindow
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const job = () => object(object(scope.$nuxt?.$store?.state?.jobDetails)?.job)
  const section = () => {
    const main = document.querySelector('main')
    const headings = [...(main?.querySelectorAll<HTMLElement>('h2,h3,h4,h5,h6') ?? [])]
    const heading = headings.find(element => /^Other open jobs(?: by this client)?(?: \(\d+\))?$/i.test(element.textContent.trim()))
    if (!main || !heading) return undefined
    const end = headings.find(element => element.tagName <= heading.tagName
      && Boolean(heading.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING))
    return { main, heading, end }
  }
  const deadline = Date.now() + 4_000
  while (onJob() && (!job() || mode === 'client' && !section()) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const posting = job()
  if (!onJob() || posting?.ciphertext !== referenceId) return null
  if (mode === 'detail') {
    const title = typeof posting.title === 'string' ? posting.title.trim().slice(0, 512) : ''
    const body = typeof posting.description === 'string' ? posting.description.trim() : ''
    if (!title || !body) return null
    const limit = 24_000
    return [{ id: referenceId, title, url: expected, content: { text: body.slice(0, limit), format: 'text', ...(body.length > limit && { truncated: true as const }) } }]
  }

  const range = section()
  if (!range) return null
  const { main, heading, end } = range
  const rows = new Map<string, UpworkRow>()
  for (const anchor of [...main.querySelectorAll<HTMLAnchorElement>('a[href*="/jobs/"],a[href*="/freelance-jobs/apply/"]')].slice(0, 200)) {
    if (!(heading.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
      || end && !(anchor.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    const url = URL.parse(anchor.href)
    const id = url?.origin === target.origin && !url.username && !url.password
      ? /^\/(?:jobs\/|freelance-jobs\/apply\/[^/]+_)(~(?:01[a-f\d]{15,21}|02\d{15,21}))\/?$/i.exec(url.pathname)?.[1] : undefined
    const title = anchor.textContent.trim().replace(/\s+/g, ' ').slice(0, 512)
    if (!id || id === referenceId || !title || rows.has(id)) continue
    rows.set(id, { id, title, url: `${target.origin}/jobs/${id}` })
    if (rows.size >= maximum) break
  }
  return rows.size || /\(0\)\s*$/.test(heading.textContent) ? [...rows.values()] : null
}

function upworkJobPage(mode: 'client' | 'detail'): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: BEST_MATCHES, authPage: actor,
    input: { kind: 'query', argument: 'job', pattern: JOB_SELECTION },
    args: { limit: 20 }, parameters: [{ name: 'job', required: true }, { name: 'limit' }],
    async read({ page, args }) {
      const id = typeof args.job === 'string' ? new RegExp(`^${JOB_SELECTION}$`).exec(args.job)?.[1] : undefined
      if (!page || !id) throw new Error('Invalid Upwork job reference')
      const url = `${ORIGIN}/jobs/${id}`
      await page.goto(url)
      const result = await page.evaluate(readUpworkJobPage, url, id, mode, typeof args.limit === 'number' ? args.limit : 20)
      if (result === 'auth') throw new FeedAuthRequiredError()
      if (!result) throw new Error(mode === 'client' ? 'Upwork client open jobs unavailable' : 'Upwork job detail unavailable')
      return result
    },
  }
}

/** Selected clients’ other visible postings, native keyword search, and full posting detail. */
export const upworkJobPageFeeds: OpenCliFeedDescriptor = defineFeedSource('Upwork', ORIGIN, { F5: upworkJobPage('client') }, {
  search: { flow: 'F1', command: upworkSearch },
  detail: { input: 'id', command: upworkJobPage('detail') },
})
