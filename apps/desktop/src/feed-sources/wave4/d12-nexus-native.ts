/** Read Nexus Mods tracking, public mod metadata, and public collection discussions. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.nexusmods.com'
const HOME = ORIGIN + '/'
const TRACKED = ORIGIN + '/mods/trackingcentre'
const LOGIN = 'https://users.nexusmods.com/auth/sign_in?redirect_url=' + encodeURIComponent(HOME)
const ACTOR_API = 'https://api-router.nexusmods.com/graphql'
const SEARCH_API = 'https://api.nexusmods.com/v2/graphql'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const MOD_URL = 'https://www\\.nexusmods\\.com/[a-z0-9]{1,80}/mods/[1-9][0-9]{0,11}/?'
const MOD_PATH = /^\/([a-z0-9]{1,80})\/mods\/([1-9][0-9]{0,11})\/?$/
const COLLECTION_PATH = '/games/([a-z0-9]{1,80})/collections/([a-z0-9]{6})(?:/revisions/[1-9][0-9]{0,8}(?:/comments)?)?/?'
const COLLECTION_URL = 'https://www\\.nexusmods\\.com' + COLLECTION_PATH

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate(async (origin, endpoint) => {
      if (location.origin !== origin) throw new Error('Unexpected Nexus Mods document')
      const operationName = 'CantiNexusActor'
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json', 'X-GraphQL-OperationName': operationName },
        body: JSON.stringify({ operationName, query: 'query CantiNexusActor { preferences { id } }' }),
      })
      if (response.status === 401) return null
      if (!response.ok) throw new Error('Nexus Mods account check is unavailable')
      const field = (value: unknown, key: string): unknown =>
        value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
      const payload: unknown = await response.json()
      const errors = field(payload, 'errors')
      if (Array.isArray(errors)) {
        const entries: readonly unknown[] = errors
        if (entries.some(error => field(field(error, 'extensions'), 'code') === 'UNAUTHORIZED')) return null
      }
      const id = field(field(field(payload, 'data'), 'preferences'), 'id')
      if (errors !== undefined || typeof id !== 'string' || !/^[A-Za-z0-9+/=]{1,100}$/.test(id)) {
        throw new Error('Invalid Nexus Mods account identity')
      }
      const match = /^gid:\/\/api\/MembersPreference\/([1-9]\d{0,15})$/.exec(atob(id))
      if (!match?.[1]) throw new Error('Invalid Nexus Mods account ID')
      return match[1]
    }, ORIGIN, ACTOR_API)
  },
}

const tracked: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  await page.goto(TRACKED)
  const result = await page.evaluate((origin, target) => {
    if (location.origin !== origin || location.href !== target) throw new Error('Nexus Mods did not return the Tracking Centre')
    const heading = [...document.querySelectorAll('h1,h2,h3,h4,caption,[role="heading"]')].find(node =>
      /^Mods you['’]re tracking$/i.test(node.textContent.trim()))
    if (!heading) throw new Error('Nexus Mods tracked mods are unavailable')
    const region = heading.closest('section,article,table,[role="tabpanel"]')
      ?? heading.parentElement?.parentElement
    if (!region) throw new Error('Missing Nexus Mods tracked-mod table')
    const items = new Map<string, { id: string; title: string; url: string }>()
    for (const anchor of region.querySelectorAll('a[href*="/mods/"]')) {
      const address = URL.parse(anchor.getAttribute('href') ?? '', origin)
      if (!address || address.origin !== origin || address.username || address.password) continue
      const mod = /^\/([a-z0-9]{1,80})\/mods\/([1-9][0-9]{0,11})\/?$/.exec(address.pathname)
      const title = anchor.textContent.trim()
      const [, game, modId] = mod ?? []
      if (!game || !modId || !title) continue
      const id = game + ':' + modId
      if (!items.has(id)) items.set(id, { id, title: title.slice(0, 512), url: origin + address.pathname.replace(/\/$/, '') })
      if (items.size >= 24) break
    }
    if (!items.size
      && !/\b(?:no mods tracked|no tracked mods|not tracking any mods|aren['’]t tracking any mods)\b/i.test(region.textContent)) {
      throw new Error('Unrecognized Nexus Mods tracked-mod list')
    }
    return [...items.values()]
  }, ORIGIN, TRACKED)
  return result
}

const QUERY_DOC = `query CantiNexusSearch($term: String!) {
  mods(count: 20, filter: {
    name: [{ op: WILDCARD, value: $term }],
    status: [{ op: EQUALS, value: "published" }],
    adultContent: [{ op: EQUALS, value: false }]
  }) { nodes { modId name summary updatedAt game { domainName } } }
}`
const DETAIL_DOC = `query CantiNexusDetail($ids: [CompositeDomainWithIdInput!]!) {
  legacyModsByDomain(ids: $ids, count: 1) { nodes { modId name summary description updatedAt status adultContent game { domainName } } }
}`
const DISCUSSION_DOC = `query CantiNexusCollectionDiscussion($domain: String!, $slug: String!) {
  collection(domainName: $domain, slug: $slug, viewAdultContent: false) {
    slug name adultContent collectionStatus game { domainName } currentRevision { revisionNumber }
    commentThread { id comments(last: 20) { nodes { id body createdAt creator { name } isDiscarded hiddenAt } } }
  }
}`

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function publicData(fetch: typeof globalThis.fetch, query: string, variables: object) {
  const response = await fetch(SEARCH_API, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ query, variables }), redirect: 'error', signal: AbortSignal.timeout(8000),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('Nexus Mods public API is unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let body = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 2 * 1024 * 1024) throw new Error('Nexus Mods response is too large')
      body += decoder.decode(part.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch((error: unknown) => { void error /* Keep the original read outcome. */ })
    reader.releaseLock()
  }
  const payload = object(JSON.parse(body + decoder.decode()))
  const data = object(payload?.data)
  if (payload?.errors !== undefined || !data) throw new Error('Invalid Nexus Mods results')
  return data
}

async function publicQuery(fetch: typeof globalThis.fetch, query: string, variables: object, field: string) {
  const nodes = object((await publicData(fetch, query, variables))[field])?.nodes
  if (!Array.isArray(nodes)) throw new Error('Invalid Nexus Mods results')
  const entries: readonly unknown[] = nodes
  return entries
}

const search: LocalFeedReader = async ({ fetch, args }) => {
  if (typeof args.input !== 'string' || !args.input.trim()) throw new Error('Invalid Nexus Mods search')
  const nodes = await publicQuery(fetch, QUERY_DOC, { term: args.input.trim() }, 'mods')
  return nodes.slice(0, 20).map((raw) => {
    const row = object(raw)
    const game = object(row?.game)?.domainName
    const id = row?.modId
    const title = row?.name
    if (typeof game !== 'string' || !/^[a-z0-9]{1,80}$/.test(game) || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0
      || typeof title !== 'string' || !title.trim()) throw new Error('Invalid Nexus Mods result')
    return {
      id: `${game}:${id}`, title, url: `${ORIGIN}/${game}/mods/${id}`,
      ...(typeof row?.summary === 'string' && { summary: row.summary }),
      ...(typeof row?.updatedAt === 'string' && { publishedAt: row.updatedAt }),
    }
  })
}

const detail: LocalFeedReader = async ({ fetch, args }) => {
  if (typeof args.input !== 'string' || !new RegExp('^' + MOD_URL + '$').test(args.input)) throw new Error('Invalid Nexus Mods item')
  const url = new URL(args.input)
  const [pathname, game, id] = MOD_PATH.exec(url.pathname) ?? []
  if (!pathname || !game || !id || Number(id) > 2_147_483_647) throw new Error('Invalid Nexus Mods item')
  const nodes = await publicQuery(fetch, DETAIL_DOC, { ids: [{ gameDomain: game, modId: Number(id) }] }, 'legacyModsByDomain')
  const row = object(nodes[0])
  if (nodes.length !== 1 || row?.modId !== Number(id) || object(row.game)?.domainName !== game
    || row.status !== 'published' || row.adultContent !== false || typeof row.name !== 'string' || !row.name.trim()) {
    throw new Error('Nexus Mods mod metadata is unavailable')
  }
  return [{
    id: game + ':' + id, title: row.name, url: ORIGIN + '/' + game + '/mods/' + id,
    ...(typeof row.summary === 'string' && { summary: row.summary }),
    ...(typeof row.description === 'string' && row.description.trim() && { content: row.description }),
    ...(typeof row.updatedAt === 'string' && { publishedAt: row.updatedAt }),
  }]
}

const collectionDiscussion: LocalFeedReader = async ({ fetch, args }) => {
  const match = typeof args.input === 'string' ? new RegExp('^' + COLLECTION_URL + '$').exec(args.input) : null
  const [, domain, slug] = match ?? []
  if (!domain || !slug) throw new Error('Invalid Nexus Mods collection URL')
  const data = await publicData(fetch, DISCUSSION_DOC, { domain, slug })
  const collection = object(data.collection)
  const revision = object(collection?.currentRevision)?.revisionNumber
  const name = collection?.name
  if (collection?.slug !== slug || object(collection.game)?.domainName !== domain
    || collection.adultContent !== false || collection.collectionStatus !== 'listed'
    || typeof name !== 'string' || !name.trim()
    || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('Nexus Mods public collection is unavailable')
  }
  const thread = object(collection.commentThread)
  const rows = object(thread?.comments)?.nodes
  const threadId = thread?.id
  if (typeof threadId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(threadId) || !Array.isArray(rows) || rows.length > 20) {
    throw new Error('Invalid Nexus Mods collection discussion')
  }
  const url = `${ORIGIN}/games/${domain}/collections/${slug}/revisions/${revision}/comments`
  const entries: readonly unknown[] = rows
  return entries.flatMap((value) => {
    const row = object(value)
    if (row?.isDiscarded === true || typeof row?.hiddenAt === 'string') return []
    const { id, body, createdAt } = row ?? {}
    const author = object(row?.creator)?.name
    if (row?.isDiscarded !== false || row.hiddenAt !== null || typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id)
      || typeof body !== 'string' || !body.trim() || typeof author !== 'string' || !author.trim()
      || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
      throw new Error('Invalid Nexus Mods collection comment')
    }
    return [{
      id: `collection-comment:${threadId}:${id}`,
      title: `${name} · ${author}`.slice(0, 512),
      url,
      summary: body.trim().slice(0, 512),
      content: body.trim(),
      publishedAt: new Date(createdAt).toISOString(),
    }]
  }).sort((first, second) => second.publishedAt.localeCompare(first.publishedAt))
}

const fields = { summary: 'summary', publishedAt: 'publishedAt' } as const

/** Nexus Mods tracked mods, public mod search and detail, and selected collection comments. */
export const nexusNativeFeed = defineFeedSource('Nexus Mods', ORIGIN, {
  F2: { driver: 'local', browser: true, authentication: 'required', authPage: actor, origin: HOME, args: {}, read: tracked },
  F3: {
    driver: 'local', browser: false, authentication: 'anonymous', args: {},
    fields: { ...fields, content: 'content', contentFormat: 'text' },
    networkOrigins: ['https://api.nexusmods.com'], parameters: [{ name: 'input', required: true }],
    input: { kind: 'community', argument: 'input', pattern: COLLECTION_URL }, read: collectionDiscussion,
  },
}, {
  loginUrl: LOGIN,
  search: {
    flow: 'F2',
    command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {}, fields,
      networkOrigins: ['https://api.nexusmods.com'], parameters: [{ name: 'input', required: true }],
      input: { kind: 'query', argument: 'input', pattern: QUERY }, read: search,
    },
  },
  detail: {
    input: 'url',
    command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {},
      fields: { ...fields, content: 'content', contentFormat: 'text' }, networkOrigins: ['https://api.nexusmods.com'],
      parameters: [{ name: 'input', required: true }],
      input: { kind: 'url', argument: 'input', pattern: MOD_URL }, read: detail,
    },
  },
})
