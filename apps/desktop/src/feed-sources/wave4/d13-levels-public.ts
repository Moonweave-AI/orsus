/** Levels.fyi’s public discussion channels and unfiltered company job boards. */
import { setTimeout as delay } from 'node:timers/promises'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.levels.fyi'
const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*'
const TOPIC = '[A-Za-z0-9]{6,32}/[a-z0-9][a-z0-9-]{0,199}'
const THREAD = `https://www\\.levels\\.fyi/community/thread/${TOPIC}`
const browser = { driver: 'local', browser: true, authentication: 'anonymous' } as const

type ReadContext = Parameters<LocalFeedReader>[0]

type PublicRow = {
  id: string
  title: string
  url: string
  summary?: string
  publishedAt?: string
  content?: { text: string; format: 'html'; truncated?: true }
}

// Next renders these public datasets in the page. Return only validated feed fields over IPC.
function levelsPublicPage(expected: string, mode: 'topic' | 'thread' | 'jobs', limit: number): PublicRow[] | 'loading' | null {
  if (location.href !== expected) return null
  const state = document.getElementById('__NEXT_DATA__')?.textContent
  if (!state) return 'loading'
  if (state.length > 1_500_000) return null
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const root = object(JSON.parse(state))
  const query = object(root?.query)
  const props = object(object(root?.props)?.pageProps)
  const origin = location.origin
  const valueText = (value: unknown, maximum: number) => typeof value === 'string' ? value.trim().slice(0, maximum) : ''
  const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : undefined

  if (mode === 'jobs') {
    const company = location.pathname.split('/').at(-1)
    const page = new URL(location.href).searchParams.get('page')
    const board = object(props?.initialJobsData)
    const filters = object(props?.initialFilters)
    if (root?.page !== '/jobs/[...path]' || !Array.isArray(query?.path) || query.path.join('/') !== `company/${company}`
      || (query.page ?? null) !== page || filters?.offset !== (page === '2' ? 15 : 0) || filters.limitPerCompany !== 15
      || !Array.isArray(filters.companySlugs) || filters.companySlugs.length !== 1 || filters.companySlugs[0] !== company
      || !Array.isArray(board?.results) || board.results.length > 1) return null
    if (board.results.length === 0) return board.totalMatchingJobs === 0 ? [] : null
    const result = object(board.results[0])
    const employer = valueText(result?.companyName, 200)
    if (!result || !employer || result.companySlug !== company || !Array.isArray(result.jobs) || result.jobs.length > 15) return null
    const rows: PublicRow[] = []
    const ids = new Set<string>()
    for (const entry of result.jobs) {
      const job = object(entry)
      const id = valueText(job?.id, 32)
      const title = valueText(job?.title, 512)
      const publishedAt = date(job?.postingDate)
      if (!/^[a-z0-9]{8,32}$/.test(id) || !title || !publishedAt || ids.has(id)) return null
      ids.add(id)
      rows.push({ id, title, url: `${origin}/jobs?jobId=${id}`, summary: employer, publishedAt })
    }
    return rows.slice(0, limit)
  }

  const [, , , hash, alias] = location.pathname.split('/')
  if (query?.hash !== hash || query?.alias !== alias) return null
  const readThread = (entry: unknown): PublicRow | undefined => {
    const row = object(entry)
    const community = object(row?.community)
    const id = valueText(row?.hash, 32)
    const slug = valueText(row?.alias, 200)
    const title = valueText(row?.title, 512)
    if (row?.status !== 'published' || row.hidden !== false || community?.isPrivate !== false
      || !/^[A-Za-z0-9]{6,32}$/.test(id) || !/^[a-z0-9][a-z0-9-]{0,199}$/.test(slug) || !title) return undefined
    const summary = valueText(community.name, 200)
    const publishedAt = date(row.publishAt) ?? date(row.createdAt)
    const body = typeof row.body === 'string' ? row.body.trim() : ''
    const maxBody = 24_000
    const content = body ? { text: body.slice(0, maxBody), format: 'html' as const, ...(body.length > maxBody && { truncated: true as const }) } : undefined
    return { id, title, url: `${origin}/community/thread/${id}/${slug}`, ...(summary && { summary }),
      ...(publishedAt && { publishedAt }), ...(content && { content }) }
  }
  if (mode === 'thread') {
    if (root?.page !== '/community/thread/[hash]/[alias]') return null
    const row = readThread(props?.initialThread)
    return row?.url === expected && row.content ? [row] : null
  }
  const selected = object(props?.initialCommunity)
  const data = object(props?.initialData)
  if (root?.page !== '/community/c/[hash]/[alias]' || selected?.isPrivate !== false || typeof selected.id !== 'number'
    || data?.page !== 0 && data?.page !== 1 || !Array.isArray(data.data) || data.data.length > 20) return null
  const items = new Map<string, PublicRow>()
  for (const entry of data.data) {
    const community = object(object(entry)?.community)
    if (community?.id !== selected.id || community.hash !== hash || community.alias !== alias) continue
    const row = readThread(entry)
    if (row && !items.has(row.id)) items.set(row.id, row)
  }
  return items.size ? [...items.values()].slice(0, limit) : data.data.length === 0 && data.total === 0 ? [] : null
}

async function readLevelsPage(page: IPage, url: string, mode: 'topic' | 'thread' | 'jobs', limit: number) {
  await page.goto(url)
  const deadline = Date.now() + 3_000
  do {
    const rows = await page.evaluate(levelsPublicPage, url, mode, limit)
    if (rows !== 'loading') return rows
    await delay(150)
  } while (Date.now() < deadline)
  return null
}

const discussions: FeedCommand = {
  ...browser, args: { limit: 10 }, parameters: [{ name: 'topic', required: true }, { name: 'limit' }],
  input: { kind: 'community', argument: 'topic', pattern: `(?:https://www\\.levels\\.fyi/community/c/)?${TOPIC}` },
  async read({ page, args }: ReadContext) {
    const topic = typeof args.topic === 'string' ? args.topic.replace(`${ORIGIN}/community/c/`, '') : ''
    if (!page || !new RegExp(`^${TOPIC}$`).test(topic)) throw new Error('Invalid Levels.fyi public discussion channel')
    const target = `${ORIGIN}/community/c/${topic}`
    const rows = await readLevelsPage(page, target, 'topic', typeof args.limit === 'number' ? args.limit : 10)
    if (!rows) throw new Error('Levels.fyi did not return the selected public discussion channel')
    return rows
  },
}

const companyJobs: FeedCommand = {
  ...browser, args: { limit: 30 }, parameters: [{ name: 'company', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'company', pattern: SLUG },
  async read({ page, args }: ReadContext) {
    if (!page || typeof args.company !== 'string' || args.company.length > 100 || !new RegExp(`^${SLUG}$`).test(args.company)) {
      throw new Error('Invalid Levels.fyi company selector')
    }
    const target = `${ORIGIN}/jobs/company/${args.company}`
    const limit = typeof args.limit === 'number' ? args.limit : 30
    const jobs = new Map<string, PublicRow>()
    for (const address of [target, `${target}?page=2`]) {
      const rows = await readLevelsPage(page, address, 'jobs', 15)
      if (!rows) throw new Error('Levels.fyi did not return the selected company jobs')
      for (const row of rows) if (!jobs.has(row.id)) jobs.set(row.id, row)
      if (rows.length < 15 || jobs.size >= limit) break
    }
    return [...jobs.values()].slice(0, limit)
  },
}

const detail: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'url', argument: 'url', pattern: THREAD },
  async read({ page, args }: ReadContext) {
    if (!page || typeof args.url !== 'string' || !new RegExp(`^${THREAD}$`).test(args.url)) {
      throw new Error('Invalid Levels.fyi public discussion URL')
    }
    const rows = await readLevelsPage(page, args.url, 'thread', 1)
    if (!rows?.length) throw new Error('Levels.fyi did not return the requested public discussion')
    return rows
  },
}

/** Native public topic, employer board, and discussion detail readers. */
export const levelsPublicFeeds: OpenCliFeedDescriptor = defineFeedSource('Levels.fyi', ORIGIN, { F3: discussions, F5: companyJobs }, {
  detail: { input: 'url', command: detail },
})
