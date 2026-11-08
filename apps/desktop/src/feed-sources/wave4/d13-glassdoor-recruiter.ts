/** Glassdoor Recruiter’s private Your Job Matches collection. */
import { FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type FeedSourceOptions } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.glassdoor.com'
const MATCHES = `${ORIGIN}/recruiter/matches`
const LIMIT = 12

type Match = { id: string; title: string; url: string; summary?: string }
type ReadResult = { status: 'actor'; id: string } | { status: 'matches'; items: Match[] } | { status: 'auth' }
  | { status: 'detail'; id: string; title: string; text: string }

function isReadResult(value: unknown): value is ReadResult {
  if (!value || typeof value !== 'object' || !('status' in value)) return false
  if (value.status === 'auth') return true
  if (value.status === 'actor') return 'id' in value && typeof value.id === 'string'
  if (value.status === 'detail') return 'id' in value && typeof value.id === 'string'
    && 'title' in value && typeof value.title === 'string' && 'text' in value && typeof value.text === 'string'
  return value.status === 'matches' && 'items' in value && Array.isArray(value.items) && value.items.every((item: unknown) =>
    item !== null && typeof item === 'object' && 'id' in item && typeof item.id === 'string'
    && 'title' in item && typeof item.title === 'string' && 'url' in item && typeof item.url === 'string'
    && (!('summary' in item) || item.summary === undefined || typeof item.summary === 'string'))
}

async function readRecruiter(origin: string, mode: 'actor' | 'matches' | 'detail', limit: number, listing?: string): Promise<ReadResult> {
  if (location.origin !== origin || !['/recruiter/matches', '/recruiter/matches/list'].includes(location.pathname.replace(/\/$/, ''))) {
    return { status: 'auth' }
  }
  const ctk = document.cookie.match(/(?:^|;\s*)indeedCtk=([^;]+)/)?.[1]
  async function request(path: string, method: 'GET' | 'POST', byteLimit: number, body = '{}'): Promise<unknown> {
    const response = await fetch(new URL(path, origin).href, {
      credentials: 'include', redirect: 'error', cache: 'no-store', method,
      headers: method === 'POST' ? { 'Content-Type': 'application/json', ...(path === '/graph' && {
        'gd-csrf-token': '1', 'apollographql-client-name': 'job-search-next', 'apollographql-client-version': '1.0',
      }) }
        : { Accept: 'application/json', ...(ctk && /^[A-Za-z0-9._-]{1,256}$/.test(ctk) && { 'x-indeed-ctk': ctk }) },
      ...(method === 'POST' && { body }), signal: AbortSignal.timeout(5_000),
    })
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('Glassdoor Recruiter read failed')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let text = ''
    let size = 0
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > byteLimit) throw new Error('Glassdoor Recruiter response too large')
        text += decoder.decode(value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    if (location.origin !== origin) throw new Error('Glassdoor Recruiter changed origin')
    return JSON.parse(text + decoder.decode())
  }
  const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  if (mode === 'actor') {
    const result = await request('/bff/recruiter/profile-by-user', 'POST', 512 * 1024)
    if (result === null) return { status: 'auth' }
    const root = object(result)
    const profile = object(object(root?.data)?.profileByUser)
    if (root?.errors || !profile) return { status: 'auth' }
    const email = profile.emailAddress
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+$/.test(email) || email.length > 254) {
      throw new Error('Glassdoor Recruiter account unavailable')
    }
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.toLowerCase()))
    if (location.origin !== origin) throw new Error('Glassdoor Recruiter changed origin')
    return { status: 'actor', id: Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('') }
  }

  if (mode === 'detail') {
    if (!listing || !/^[1-9][0-9]{0,15}$/.test(listing) || !Number.isSafeInteger(Number(listing))) {
      throw new Error('Invalid Glassdoor listing selection')
    }
    const result = await request('/graph', 'POST', 384 * 1024, JSON.stringify([{
      operationName: null, variables: { jl: Number(listing), queryString: '', pageTypeEnum: 'SERP' },
      query: 'query JobDetailQuery($jl: Long!, $queryString: String, $pageTypeEnum: PageTypeEnum) {'
        + ' jobview: jobView(listingId: $jl, contextHolder: {queryString: $queryString, pageTypeEnum: $pageTypeEnum})'
        + ' { job { listingId jobTitleText description } } }',
    }]))
    if (result === null) return { status: 'auth' }
    const payload = object(Array.isArray(result) && result.length === 1 ? result[0] : result)
    const job = object(object(object(payload?.data)?.jobview)?.job)
    if (payload?.errors || String(job?.listingId) !== listing || typeof job?.jobTitleText !== 'string'
      || !job.jobTitleText.trim() || typeof job.description !== 'string' || !job.description.trim()) {
      throw new Error('Glassdoor job detail identity did not match')
    }
    return { status: 'detail', id: listing, title: job.jobTitleText.trim().slice(0, 512), text: job.description.trim() }
  }

  const result = await request('/bff/recruiter/supermatch/super-matches?page=1&size=50', 'GET', 1024 * 1024)
  if (result === null) return { status: 'auth' }
  const root = object(result)
  const paging = object(root?.pagination)
  if (!Array.isArray(root?.matches) || root.matches.length > 50 || paging?.page !== 1 || paging.size !== 50
    || typeof paging.hasMore !== 'boolean' || typeof paging.total !== 'number' || !Number.isSafeInteger(paging.total)
    || paging.total < root.matches.length || (!root.matches.length && (paging.hasMore || paging.total !== 0))) {
    throw new Error('Glassdoor Recruiter matches unavailable')
  }
  const ids = new Set<string>()
  const matchIds = root.matches.slice(0, limit).map((value) => {
    const match = object(value)
    const id = match?.superMatchId
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) || ids.has(id)) {
      throw new Error('Invalid Glassdoor Recruiter match')
    }
    ids.add(id)
    return id
  })
  const text = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 512) : ''
  const items = new Map<string, Match>()
  for (let offset = 0; offset < matchIds.length; offset += 4) {
    const details = await Promise.all(matchIds.slice(offset, offset + 4).map(async (matchId) => {
      const result = await request(`/recruiter/api/bff/super-match/${matchId}`, 'GET', 256 * 1024)
      if (result === null) return null
      const match = object(result)
      const job = object(match?.job)
      const listingId = match?.jobListingId
      const id = typeof listingId === 'number' && Number.isSafeInteger(listingId) ? String(listingId) : listingId
      const title = text(job?.title)
      if (match?.superMatchId !== matchId || typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id) || !title) {
        throw new Error('Glassdoor Recruiter job identity did not match')
      }
      const summary = [text(object(match.employer)?.name), text(job?.location)].filter(Boolean).join(' · ')
      return { id, title, url: `${origin}/recruiter/matches?matchId=${matchId}`, ...(summary && { summary }) }
    }))
    for (const item of details) {
      if (!item) return { status: 'auth' }
      if (!items.has(item.id)) items.set(item.id, item)
    }
  }
  return { status: 'matches', items: [...items.values()] }
}

const actor: FeedPageActor = {
  url: MATCHES,
  async verifyActor(page) {
    const result: unknown = await page.evaluate(readRecruiter, ORIGIN, 'actor', 0)
    if (isReadResult(result) && result.status === 'auth') return null
    if (!isReadResult(result) || result.status !== 'actor' || !/^[a-f0-9]{64}$/.test(result.id)) throw new Error('Glassdoor Recruiter account unavailable')
    return result.id
  },
}

/** The first jobs in Glassdoor Recruiter’s native recommendation order. */
export const glassdoorRecommendedJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: MATCHES, authPage: actor,
  args: { limit: LIMIT }, parameters: [{ name: 'limit' }],
  async read({ page, args }) {
    if (!page) throw new Error('Glassdoor requires a connected browser')
    const limit = typeof args.limit === 'number' ? Math.min(LIMIT, args.limit) : LIMIT
    const result: unknown = await page.evaluate(readRecruiter, ORIGIN, 'matches', limit)
    if (isReadResult(result) && result.status === 'auth') throw new FeedAuthRequiredError()
    if (!isReadResult(result) || result.status !== 'matches') throw new Error('Glassdoor Recruiter matches unavailable')
    return result.items
  },
}

/** Read the full description for an exact retained Glassdoor listing in the connected browser. */
export const glassdoorJobDetail: NonNullable<FeedSourceOptions['detail']> = {
  input: 'id',
  command: {
    driver: 'local', browser: true, authentication: 'required', origin: MATCHES, authPage: actor, args: {},
    parameters: [{ name: 'listing', required: true }], input: { kind: 'account', argument: 'listing', pattern: '[1-9][0-9]{0,15}' },
    async read({ page, args }) {
      if (!page || typeof args.listing !== 'string') throw new Error('Missing Glassdoor job selection')
      const result: unknown = await page.evaluate(readRecruiter, ORIGIN, 'detail', 0, args.listing)
      if (isReadResult(result) && result.status === 'auth') throw new FeedAuthRequiredError()
      if (!isReadResult(result) || result.status !== 'detail' || result.id !== args.listing) throw new Error('Glassdoor job detail identity did not match')
      const limit = 24_000
      return [{ id: result.id, title: result.title, content: {
        text: result.text.slice(0, limit), format: 'html', ...(result.text.length > limit && { truncated: true }),
      } }]
    },
  },
}
