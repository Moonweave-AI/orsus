/** Dashboards and queries for selected or followed Dune creators. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://dune.com'
const discoverPath = '/discover/content/relevant'
const discoverHome = `${origin}/discover`
const authorPattern = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
const authorMatcher = new RegExp(`^${authorPattern}$`)
const limit = 20
const perContentType = 10

interface FavoriteCreator {
  readonly kind: 'User' | 'Team'
  readonly handle: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function creatorRows(scripts: readonly string[], author: string, mode: 'queries' | 'dashboards') {
  const catalog = scripts.map(script => record(JSON.parse(script))).find(value => value?.['@type'] === 'DataCatalog'
    && value.name === 'Most Relevant Dune Analytics Content' && value.url === `${origin}/discover`)
  if (!Array.isArray(catalog?.dataset)) throw new Error('Dune creator dataset unavailable')
  const rows: readonly unknown[] = catalog.dataset
  const items = rows.slice(0, limit).flatMap((value) => {
    const row = record(value)
    const creator = record(row?.creator)
    const title = typeof row?.name === 'string' ? row.name.trim().slice(0, 512) : ''
    const path = typeof row?.url === 'string' && row.url.startsWith(origin + '/') ? row.url.slice(origin.length) : ''
    const queryId = /^\/queries\/([1-9]\d{0,19})$/.exec(path)?.[1]
    const dashboardPath = /^\/([A-Za-z0-9_-]{1,64})\/([A-Za-z0-9_-]{1,160})$/.exec(path)
    const id = mode === 'queries' ? queryId
      : dashboardPath?.[1]?.toLowerCase() === author ? `dashboard:${path.toLowerCase()}` : undefined
    const stamp = typeof row?.dateModified === 'string' ? Date.parse(row.dateModified) : NaN
    if (row?.['@type'] !== 'Dataset' || row.isAccessibleForFree !== true || !id || !title || !Number.isFinite(stamp)
      || typeof creator?.name !== 'string' || creator.name.toLowerCase() !== author
      || typeof creator.url !== 'string' || creator.url.toLowerCase() !== `${origin}/${author}`) return []
    return [{ id, title, url: origin + path, publishedAt: new Date(stamp).toISOString() }]
  })
  if (rows.length > 0 && items.length === 0) throw new Error('No verified results for the selected Dune creator')
  return items
}

async function creatorUpdates(page: IPage, author: string) {
  const items = new Map<string, ReturnType<typeof creatorRows>[number]>()
  for (const mode of ['queries', 'dashboards'] as const) {
    const url = new URL(discoverPath, origin)
    url.search = new URLSearchParams({ q: `author:${author}`, 'resource-type': mode, 'sort-by': 'updated-at' }).toString()
    await page.goto(url.href)
    const result = await page.evaluate((expected) => {
      if (location.href !== expected) throw new Error('Unexpected Dune creator page')
      const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]')]
        .map(script => script.textContent).filter(script => script.includes('"DataCatalog"'))
      if (scripts.length > 2 || scripts.some(script => script.length > 512 * 1024)) throw new Error('Invalid Dune creator metadata')
      const empty = scripts.length === 0 && [...document.querySelectorAll('main h2')].some(heading =>
        heading.textContent.trim() === 'Nothing to see here' && heading.nextElementSibling?.textContent.trim() === 'Try another selection.')
      return { scripts, empty }
    }, url.href)
    if (!result.empty) {
      const distinct = new Map(creatorRows(result.scripts, author, mode).map(row => [row.id, row]))
      for (const row of [...distinct.values()].slice(0, perContentType)) items.set(row.id, row)
    }
  }
  return [...items.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, limit)
}

const readCreator: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Dune creator updates require a browser')
  const author = typeof args.author === 'string' ? args.author.toLowerCase() : ''
  if (!authorMatcher.test(author)) throw new Error('Invalid Dune creator')
  return creatorUpdates(page, author)
}

async function sessionQuery(withCreators: boolean) {
  function object(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  if (location.origin !== 'https://dune.com') throw new Error('Unexpected Dune account page')
  const signal = AbortSignal.timeout(7_000)
  const options = { method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal } as const
  const session = await fetch('/api/auth/session?t=' + String(Date.now()), options)
  if (session.status === 401) return null
  if (!session.ok || !session.headers.get('content-type')?.includes('application/json')) throw new Error('Dune account session unavailable')
  const sessionValue: unknown = await session.json()
  const credentials = object(sessionValue)
  const accessToken = credentials?.accessToken
  if (!credentials || typeof credentials.token !== 'string' || !credentials.token || credentials.token.length > 16_384
    || accessToken != null && (typeof accessToken !== 'string' || accessToken.length > 16_384)) {
    throw new Error('Invalid Dune account session')
  }
  const operationName = withCreators ? 'SearchFavoriteCreators' : 'SessionUser'
  const query = withCreators ? `query SearchFavoriteCreators($pagination: PaginationInput!) {
    sessionUser { id }
    searchFavoriteCreators(filters: {}, pagination: $pagination) {
      edges { node { __typename ... on User { handle } ... on Team { handle } } }
      pageInfo { hasNextPage endCursor }
    }
  }` : 'query SessionUser { sessionUser { id } }'
  const creators = new Map<string, FavoriteCreator>()
  const cursors = new Set<string>()
  const first = 20
  let after: string | undefined
  let actor: number | undefined
  do {
    const response = await fetch('/public/graphql?operationName=' + operationName, {
      ...options,
      headers: {
        accept: 'application/graphql-response+json,application/json;q=0.9', 'content-type': 'application/json',
        authorization: 'Bearer ' + credentials.token,
        ...(accessToken && { 'x-dune-access-token': accessToken }),
      },
      body: JSON.stringify({ operationName, query, ...(withCreators && { variables: { pagination: { first, after } } }) }),
    })
    if (response.status === 401) return null
    if (!response.ok || !/application\/(?:graphql-response\+)?json/.test(response.headers.get('content-type') ?? '')) {
      throw new Error('Dune account query unavailable')
    }
    const text = await response.text()
    if (text.length > 256 * 1024) throw new Error('Dune account query exceeded its limit')
    const value: unknown = JSON.parse(text)
    const body = object(value)
    const errors = body?.errors
    if (Array.isArray(errors) && errors.length) {
      const entries: readonly unknown[] = errors
      if (entries.every(entry => object(object(entry)?.extensions)?.code === 'unauthenticated')) return null
      throw new Error('Dune account query rejected')
    }
    const data = object(body?.data)
    if (data?.sessionUser === null) return null
    const id = object(data?.sessionUser)?.id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('Invalid Dune account identity')
    if (actor !== undefined && id !== actor) return null
    actor = id
    if (!withCreators) break
    const favorites = object(data?.searchFavoriteCreators)
    const edgeValues = favorites?.edges
    const pageInfo = object(favorites?.pageInfo)
    if (!Array.isArray(edgeValues) || edgeValues.length > first || !pageInfo || typeof pageInfo.hasNextPage !== 'boolean') {
      throw new Error('Invalid Dune favorite creators')
    }
    const edges: readonly unknown[] = edgeValues
    for (const edge of edges) {
      const creator = object(object(edge)?.node)
      if (!creator || (creator.__typename !== 'Team' && creator.__typename !== 'User') || typeof creator.handle !== 'string'
        || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(creator.handle)) throw new Error('Invalid Dune favorite creator')
      const handle = creator.handle.toLowerCase()
      creators.set(`${creator.__typename}:${handle}`, { kind: creator.__typename, handle })
    }
    if (!pageInfo.hasNextPage) break
    const cursor = pageInfo.endCursor
    if (!edges.length || typeof cursor !== 'string' || !cursor || cursor.length > 4096 || cursors.has(cursor)) {
      throw new Error('Invalid Dune favorite creator cursor')
    }
    cursors.add(cursor)
    after = cursor
  } while (true)
  return { actor: String(actor), creators: [...creators.values()] }
}

async function followedUpdates({ creators, limit }: { creators: readonly FavoriteCreator[]; limit: number }) {
  function object(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  }
  if (location.origin !== 'https://dune.com') throw new Error('Unexpected Dune account page')
  const operationName = 'DiscoverContentRelevant'
  const query = `query DiscoverContentRelevant($queries: SearchRelevantContentFiltersInput!, $dashboards: SearchRelevantContentFiltersInput!, $first: Int!) {
    queries: searchRelevantContent(filters: $queries, orderBy: [{key: "updatedAt", direction: DESC}], pagination: {first: $first}) { ...CreatorRows }
    dashboards: searchRelevantContent(filters: $dashboards, orderBy: [{key: "updatedAt", direction: DESC}], pagination: {first: $first}) { ...CreatorRows }
  }
  fragment CreatorRows on SearchContentConnection {
    edges {
      node {
        __typename
        ... on QueryModel { id name isPrivate isArchived updatedAt user { handle } team { handle } }
        ... on Dashboard { id name slug isPrivate isArchived updatedAt user { handle } team { handle } }
      }
    }
  }`
  const signal = AbortSignal.timeout(10_000)
  const concurrency = 4
  let latest: { id: string; title: string; url: string; publishedAt: string }[] = []
  for (let offset = 0; offset < creators.length; offset += concurrency) {
    const chunk = creators.slice(offset, offset + concurrency)
    const groups = await Promise.all(chunk.map(async ({ kind, handle }) => {
      const filter = { searchQuery: { query: 'author:' + handle }, privacy: ['PUBLIC'] }
      const response = await fetch('/public/graphql?operationName=DiscoverContentRelevant', {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal,
        headers: { accept: 'application/graphql-response+json,application/json;q=0.9', 'content-type': 'application/json' },
        body: JSON.stringify({ operationName, query, variables: {
          queries: { ...filter, content: ['QUERY'] }, dashboards: { ...filter, content: ['DASHBOARD'] }, first: limit,
        } }),
      })
      if (!response.ok || !/application\/(?:graphql-response\+)?json/.test(response.headers.get('content-type') ?? '')) {
        throw new Error('Dune creator updates unavailable')
      }
      const text = await response.text()
      if (text.length > 512 * 1024) throw new Error('Dune creator updates exceeded their limit')
      const value: unknown = JSON.parse(text)
      const body = object(value)
      const data = object(body?.data)
      const queryValues = object(data?.queries)?.edges
      const dashboardValues = object(data?.dashboards)?.edges
      const errors = body?.errors
      const errorLength = typeof errors === 'string' || Array.isArray(errors) ? errors.length : object(errors)?.length
      if (errorLength || !Array.isArray(queryValues) || queryValues.length > limit
        || !Array.isArray(dashboardValues) || dashboardValues.length > limit) throw new Error('Invalid Dune creator updates')
      const queries: readonly unknown[] = queryValues
      const dashboards: readonly unknown[] = dashboardValues
      return [...queries, ...dashboards].flatMap((edge) => {
        const row = object(object(edge)?.node)
        const owner = object(kind === 'Team' ? row?.team : row?.user)
        const title = typeof row?.name === 'string' ? row.name.trim().slice(0, 512) : ''
        const stamp = typeof row?.updatedAt === 'string' ? Date.parse(row.updatedAt) : NaN
        if (!row || typeof row.id !== 'number' || !Number.isSafeInteger(row.id) || row.id < 1 || row.isPrivate !== false || row.isArchived !== false
          || typeof owner?.handle !== 'string' || owner.handle.toLowerCase() !== handle || !title || !Number.isFinite(stamp)) return []
        const publishedAt = new Date(stamp).toISOString()
        if (row.__typename === 'QueryModel') return [{ id: String(row.id), title, url: `https://dune.com/queries/${row.id}`, publishedAt }]
        if (row.__typename !== 'Dashboard' || typeof row.slug !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(row.slug)) return []
        const path = `/${handle}/${row.slug}`
        return [{ id: `dashboard:${path.toLowerCase()}`, title, url: 'https://dune.com' + path, publishedAt }]
      })
    }))
    const items = new Map([...latest, ...groups.flat()].map(row => [row.id, row]))
    latest = [...items.values()]
      .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt) || left.id.localeCompare(right.id)).slice(0, limit)
  }
  return latest
}

const actor: FeedPageActor = {
  url: discoverHome,
  verifyActor: async page => (await page.evaluate(sessionQuery, false))?.actor ?? null,
}

const readFollowedCreators: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Dune creator follows require a browser')
  const following = await page.evaluate(sessionQuery, true)
  if (!following) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(followedUpdates, { creators: following.creators, limit })
  if (await actor.verifyActor(page) !== following.actor) throw new FeedAuthRequiredError()
  return rows
}

/** A selected creator's public updates and recent public updates across all of the owner's favorite creators. */
export const duneCreatorFeeds = defineFeedSource('Dune', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: discoverHome, authPage: actor, args: {}, read: readFollowedCreators,
  },
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readCreator,
    input: { kind: 'account', argument: 'author', pattern: authorPattern },
    parameters: [{ name: 'author', required: true }],
  },
}, { loginUrl: `${origin}/auth/login` })
