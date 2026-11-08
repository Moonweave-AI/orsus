/** Current investors' received syndicate and fund-manager posts through the deployed AngelList Apollo client. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { z } from 'zod'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor,
  type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://venture.angellist.com'
const POSTS = `${ORIGIN}/v/posts`
const id = z.union([z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), z.number().int().positive().transform(String)])
const viewer = z.object({
  currentUser: z.object({ id, isBannedFromVenture: z.boolean(), isAdminImpersonating: z.boolean() }).nullable(),
  viewedUser: z.object({ id, angelProfileState: z.string(), isBannedFromVenture: z.boolean(),
    investAccountMemberships: z.array(z.object({ id, investAccountId: id })) }).nullable(),
})
const post = z.object({ id, title: z.string().trim().min(1), fromName: z.string(), body: z.string().nullable(),
  publishAt: z.string().refine(value => Number.isFinite(Date.parse(value))) })
const posts = z.object({ edges: z.array(z.object({ node: post })),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }) })

/** This function executes in the provider document; it uses only the app's existing read-only query documents. */
async function nativeQuery(operation: 'Viewer' | 'InvestPosts'): Promise<unknown> {
  function object(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
  }
  function array(value: unknown): readonly unknown[] { return Array.isArray(value) ? value : [] }
  function named(value: unknown): unknown { return object(object(value).name).value }
  function selections(value: unknown): readonly unknown[] { return array(object(object(value).selectionSet).selections) }
  function includeBody(value: unknown, path: readonly string[]): Record<string, unknown> {
    const current = object(value)
    const fields = selections(current)
    const [name, ...rest] = path
    if (name === undefined) return { ...current, selectionSet: { ...object(current.selectionSet),
      selections: fields.some(value => named(value) === 'body') ? fields
        : [...fields, { kind: 'Field', name: { kind: 'Name', value: 'body' } }] } }
    const matches = fields.filter(value => object(value).kind === 'Field' && named(value) === name)
    if (matches.length !== 1) throw new Error('AngelList native post query is unavailable')
    return { ...current, selectionSet: { ...object(current.selectionSet),
      selections: fields.map(value => value === matches[0] ? includeBody(value, rest) : value) } }
  }
  if (location.origin !== 'https://venture.angellist.com'
    || !/^\/v\/(?:posts|[A-Za-z0-9_-]+\/i\/[A-Za-z0-9_-]+\/posts)\/?$/.test(location.pathname)) {
    throw new Error('AngelList opened a different investor view')
  }
  const client: unknown = Reflect.get(globalThis, '__APOLLO_CLIENT__')
  if (!client || typeof client !== 'object') throw new Error('AngelList native investor client is unavailable')
  const getQueries: unknown = Reflect.get(client, 'getObservableQueries')
  const query: unknown = Reflect.get(client, 'query')
  if (typeof getQueries !== 'function' || typeof query !== 'function') {
    throw new Error('AngelList native investor client is unavailable')
  }
  const active: unknown = Reflect.apply(getQueries, client, [])
  if (!(active instanceof Map)) throw new Error('AngelList native investor queries are unavailable')
  const candidates: unknown[] = [...active.values()]
  const matching = candidates.filter(value => array(object(object(object(value).options).query).definitions)
    .some(definition => object(definition).kind === 'OperationDefinition' && object(definition).operation === 'query'
      && named(definition) === operation))
  if (matching.length !== 1) throw new Error('AngelList native investor query is unavailable')
  const selected = object(matching[0])
  const original = object(object(selected.options).query)
  const cloned: unknown = JSON.parse(JSON.stringify(original))
  const document = object(cloned)
  const definitions = array(document.definitions)
  const operations = definitions.filter(value => object(value).kind === 'OperationDefinition')
  if (operations.length !== 1 || object(operations[0]).operation !== 'query' || named(operations[0]) !== operation) {
    throw new Error('AngelList native operation is not a read-only query')
  }
  const variables = operation === 'Viewer' ? object(object(selected.options).variables) : { searchQuery: '', limit: 20, cursor: null }
  if (operation === 'InvestPosts') {
    // Read the deployed InvestPost.body field on received nodes without invoking the separate post getter or read-mark mutations.
    document.definitions = definitions.map(value => value === operations[0]
      ? includeBody(value, ['invest', 'posts', 'edges', 'node']) : value)
  }
  const raw: unknown = await Reflect.apply(query, client, [{ query: document, variables, fetchPolicy: 'no-cache' }])
  const response = object(raw)
  if (response.error || array(response.errors).length || response.partial === true) throw new Error('AngelList native query did not complete')
  const data = object(response.data)
  if (operation === 'InvestPosts') return object(data.invest).posts
  const current = data.currentUser === null ? null : object(data.currentUser)
  const viewed = data.viewedUser === null ? null : object(data.viewedUser)
  return {
    currentUser: current && { id: current.id, isBannedFromVenture: current.isBannedFromVenture,
      isAdminImpersonating: current.isAdminImpersonating },
    viewedUser: viewed && { id: viewed.id, angelProfileState: viewed.angelProfileState,
      isBannedFromVenture: viewed.isBannedFromVenture, investAccountMemberships: array(viewed.investAccountMemberships)
        .map(value => ({ id: object(value).id, investAccountId: object(value).investAccountId })) },
  }
}

async function evaluateQuery(page: Pick<IPage, 'evaluate'>, operation: 'Viewer' | 'InvestPosts'): Promise<unknown> {
  try { return await page.evaluate(nativeQuery, operation) }
  catch (error) {
    // Native Apollo errors can include private response data.
    void error
    throw new FeedUnavailableError('AngelList native investor query is unavailable')
  }
}

async function actor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
  const parsed = viewer.safeParse(await evaluateQuery(page, 'Viewer'))
  if (!parsed.success) throw new FeedUnavailableError('AngelList native investor identity is unavailable')
  const { currentUser, viewedUser } = parsed.data
  if (currentUser === null) return null
  if (!viewedUser || currentUser.id !== viewedUser.id || currentUser.isAdminImpersonating) throw new FeedAuthRequiredError()
  if (currentUser.isBannedFromVenture || viewedUser.isBannedFromVenture || viewedUser.angelProfileState !== 'approved'
    || !viewedUser.investAccountMemberships.length) {
    throw new FeedUnavailableError('AngelList posts require an approved investor with native investment-account membership')
  }
  const memberships = viewedUser.investAccountMemberships.map(value => `${value.id}:${value.investAccountId}`).sort()
  if (new Set(memberships).size !== memberships.length) throw new FeedUnavailableError('AngelList investor membership is incomplete')
  return createHash('sha256').update(JSON.stringify([currentUser.id, memberships])).digest('hex')
}

const authPage: FeedPageActor = { url: POSTS, verifyActor: actor }

/** Normal first-party login and the current native page of received syndicate/fund-manager updates. */
export const wave7AngelListFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('AngelList Venture', ORIGIN, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: POSTS, authPage,
      args: { limit: 20 }, parameters: [{ name: 'limit' }], networkOrigins: [ORIGIN],
      async read({ page, actor: expected, args }) {
        if (!page || !expected) throw new FeedAuthRequiredError()
        const parsed = posts.safeParse(await evaluateQuery(page, 'InvestPosts'))
        if (!parsed.success) throw new FeedUnavailableError('AngelList did not return the complete native received-post page')
        if (await actor(page) !== expected) throw new FeedAuthRequiredError()
        const { edges, pageInfo } = parsed.data
        if (pageInfo.hasNextPage && !pageInfo.endCursor || new Set(edges.map(value => value.node.id)).size !== edges.length) {
          throw new FeedUnavailableError('AngelList native received-post identities are incomplete')
        }
        const limit = typeof args.limit === 'number' && Number.isSafeInteger(args.limit) && args.limit > 0
          ? Math.min(args.limit, 20) : 20
        return edges.slice(0, limit).map(({ node }) => ({ id: node.id, title: node.title,
          url: `${ORIGIN}/v/posts/${encodeURIComponent(node.id)}`, publishedAt: new Date(node.publishAt).toISOString(),
          ...(node.fromName.trim() && { summary: node.fromName.trim() }),
          ...(node.body?.trim() && { content: { text: node.body, format: 'html' as const } }),
        }))
      },
    },
  }, { loginUrl: `${ORIGIN}/v/m/login` }),
]
