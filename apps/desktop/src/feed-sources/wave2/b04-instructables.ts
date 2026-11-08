/** Published projects matching the current Instructables account's native follows. */
import { FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.instructables.com'
const HOME = ORIGIN + '/'
const PAGE_SIZE = 20

async function captureFollowing({ origin, size }: { origin: string; size?: number }) {
  if (location.origin !== origin) throw new Error('Instructables opened another site')
  const signal = AbortSignal.timeout(9_000)
  const idPattern = /^[A-Za-z0-9]{8,32}$/
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const get = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetch(path, {
      credentials: 'include', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'content-type': 'application/json' }, ...init,
    })
    if (response.status === 401) return null
    if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
      throw new Error('Instructables following is unavailable')
    }
    const body = await response.text()
    if (body.length > 512 * 1024) throw new Error('Instructables following response exceeded its limit')
    const parsed: unknown = JSON.parse(body)
    return parsed
  }
  const actor = async () => {
    const response = await get('/json-api/whoAmI')
    if (response === null) return null
    const user = record(response)
    if (typeof user?.id !== 'string' || !idPattern.test(user.id)) throw new Error('Instructables account identity is unavailable')
    return user.id
  }
  const account = await actor()
  if (!account || size === undefined) return { account, rows: [] }
  const response = await get('/json-api/whatDoIFollow')
  if (response === null) return { account: null, rows: [] }
  const follows = record(response)
  if (!Array.isArray(follows?.authors) || !Array.isArray(follows.categories)) throw new Error('Invalid Instructables follows')
  const keyPart = /^[\p{L}\p{N} ._+&'()!:-]{1,100}$/u
  const followKeys = new Set<string>()
  const add = (prefix: unknown, name: unknown) => {
    if (typeof prefix !== 'string' || !keyPart.test(prefix) || typeof name !== 'string' || !keyPart.test(name)) {
      throw new Error('Invalid Instructables follow key')
    }
    followKeys.add(`${prefix}/${name}`)
  }
  const authors: readonly unknown[] = follows.authors
  const categories: readonly unknown[] = follows.categories
  for (const author of authors) add('member', record(author)?.screenName)
  for (const value of categories) {
    const category = record(value)
    if (typeof category?.name !== 'string' || !keyPart.test(category.name)) throw new Error('Invalid Instructables followed category')
    for (const section of [category.channels, category.grades, category.subjects]) {
      if (section === undefined || section === null) continue
      if (!Array.isArray(section)) throw new Error('Invalid Instructables followed category')
      const options: readonly unknown[] = section
      for (const option of options) add(category.name, record(option)?.name)
    }
  }
  if (!followKeys.size) return { account: await actor() === account ? account : null, rows: [] }
  const script = document.querySelector('script#js-page-context[type="application/json"]')?.textContent
  const parsedConfig: unknown = script && script.length <= 2 * 1024 * 1024 ? JSON.parse(script) : null
  const config = record(parsedConfig)
  if (config?.remoteHost !== origin || config.typesenseProxy !== '/api_proxy/search'
    || typeof config.typesenseApiKey !== 'string' || !/^[A-Za-z0-9+/=_-]{20,300}$/.test(config.typesenseApiKey)) {
    throw new Error('Instructables project search is unavailable')
  }
  const filter = [...followKeys].map(key => '\x60' + key + '\x60').join(',')
  if (filter.length > 128 * 1024) throw new Error('Instructables follows exceeded the project search limit')
  const payload = await get('/api_proxy/search/multi_search/', {
    method: 'POST', credentials: 'omit',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-typesense-api-key': config.typesenseApiKey },
    body: JSON.stringify({ searches: [{
      collection: 'projects', q: '*', page: 1, per_page: size, sort_by: 'publishDate:desc',
      include_fields: 'id,title,urlString,followKeys,status,publishDate',
      filter_by: `status:=PUBLISHED && followKeys:=[${filter}] && indexTags:!=external`,
    }] }),
  })
  const results = record(payload)?.results
  const result = Array.isArray(results) ? record(results[0]) : undefined
  const hits = result?.hits
  if (!Array.isArray(results) || results.length !== 1 || result?.page !== 1 || result.search_cutoff !== false
    || typeof result.found !== 'number' || !Number.isSafeInteger(result.found) || result.found < 0 || !Array.isArray(hits)
    || hits.length < Math.min(size, result.found) || hits.length > Math.min(60, result.found)) {
    throw new Error('Invalid Instructables followed project results')
  }
  const rows: { id: string; title: string; url: string; publishedAt: string }[] = []
  const seen = new Set<string>()
  // The public proxy can return its own 60-hit page size.
  const found: readonly unknown[] = hits
  for (const hit of found.slice(0, size)) {
    const row = record(record(hit)?.document)
    const date = typeof row?.publishDate === 'number' && Number.isSafeInteger(row.publishDate) ? new Date(row.publishDate) : undefined
    if (row?.status !== 'PUBLISHED' || typeof row.id !== 'string' || !idPattern.test(row.id) || seen.has(row.id)
      || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 512
      || typeof row.urlString !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,160}$/.test(row.urlString)
      || !date || !Number.isFinite(date.getTime()) || !Array.isArray(row.followKeys)
      || !row.followKeys.some((key: unknown) => typeof key === 'string' && followKeys.has(key))) {
      throw new Error('Invalid Instructables followed project')
    }
    seen.add(row.id)
    rows.push({ id: row.id, title: row.title.trim(), url: `${origin}/${row.urlString}/`, publishedAt: date.toISOString() })
  }
  return { account: await actor() === account ? account : null, rows }
}

const actor: FeedPageActor = {
  url: HOME,
  verifyActor: async page => (await page.evaluate(captureFollowing, { origin: ORIGIN })).account,
}

const readFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const { account, rows } = await page.evaluate(captureFollowing, { origin: ORIGIN, size: PAGE_SIZE })
  if (!account) throw new FeedAuthRequiredError()
  return rows
}

/** Read the latest published projects across the signed-in account's followed authors and categories. */
export const instructablesFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: HOME, authPage: actor, args: {}, read: readFollowing,
}
