/** Deployed native Apollo documents supply received posts; only current approved members can retain their bodies. */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { wave7AngelListFeeds } from '../../src/feed-sources/wave7/angellist.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const descriptor = wave7AngelListFeeds[0]
const command = descriptor?.commands.F2
if (!command || command.driver !== 'local' || !command.authPage) throw new Error('Missing native AngelList post reader')
const read = command.read
const probe = command.authPage
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const viewerDocument = fixture('angellist-viewer.json')
const postDocument = fixture('angellist-invest-posts.json')

function browser() {
  const viewer = {
    currentUser: { id: '42', isBannedFromVenture: false, isAdminImpersonating: false },
    viewedUser: { id: '42', angelProfileState: 'approved', isBannedFromVenture: false,
      investAccountMemberships: [{ id: '7', investAccountId: '9' }] },
  }
  let current: unknown = viewer
  let posts: unknown = { edges: [{ cursor: 'first', node: { id: '89544', title: 'Monthly fund update',
    fromName: 'Fund manager', body: '<p>Current received update.</p>', publishAt: '2026-11-07T12:00:00Z' } }],
  pageInfo: { hasNextPage: false, endCursor: 'first' } }
  let afterPosts: (() => void) | undefined
  const queries = new Map([
    ['viewer', { options: { query: viewerDocument, variables: { includeInvest: true, includeLead: false,
      includeFund: false, includeInvestAccount: false } } }],
    ['posts', { options: { query: postDocument, variables: { searchQuery: '', limit: 20 } } }],
  ])
  const invoke = vi.fn(async (options: {
    query: { definitions: { kind: string; name?: { value: string }; operation?: string }[] }
    variables: object
    fetchPolicy: string
  }): Promise<unknown> => {
    expect(options.fetchPolicy).toBe('no-cache')
    const operation = options.query.definitions.find(value => value.kind === 'OperationDefinition')
    expect(operation?.operation).toBe('query')
    if (operation?.name?.value === 'Viewer') return { data: current }
    expect(operation?.name?.value).toBe('InvestPosts')
    expect(options.variables).toEqual({ searchQuery: '', limit: 20, cursor: null })
    expect(JSON.stringify(options.query)).toContain('"value":"body"')
    afterPosts?.()
    return { data: { invest: { posts } } }
  })
  class NativeApollo {
    getObservableQueries() { return queries }
    query(options: Parameters<typeof invoke>[0]) { return invoke(options) }
    mutate() { throw new Error('A received-post reader must not mutate') }
  }
  const client = new NativeApollo()
  const mutate = vi.spyOn(client, 'mutate')
  vi.stubGlobal('__APOLLO_CLIENT__', client)
  vi.stubGlobal('location', new URL('https://venture.angellist.com/v/posts'))
  const page = feedPageFixture({
    goto: async (url: string) => { vi.stubGlobal('location', new URL(url)) },
    evaluate: async (fn: Parameters<typeof buildEvaluateExpression>[0], ...args: unknown[]) => {
      const result: unknown = runInNewContext(buildEvaluateExpression(fn, args), {
        location: globalThis.location, __APOLLO_CLIENT__: client, Map,
      })
      return result
    },
  })
  return { viewer, page, invoke, queries, mutate, setViewer: (value: unknown) => { current = value },
    setPosts: (value: unknown) => { posts = value }, afterPosts: (operation: () => void) => { afterPosts = operation } }
}
afterEach(() => vi.unstubAllGlobals())

it('reads the native first page and retains exact post identities and complete bodies without changing notification state', async () => {
  const f = browser()
  const actor = await probe.verifyActor(f.page)
  expect(actor).toMatch(/^[a-f0-9]{64}$/)
  if (!actor) throw new Error('Missing native actor')
  expect(await read({ page: f.page, actor, args: { limit: 20 }, fetch })).toEqual([{ id: '89544',
    title: 'Monthly fund update', summary: 'Fund manager', url: 'https://venture.angellist.com/v/posts/89544',
    publishedAt: '2026-11-07T12:00:00.000Z', content: { text: '<p>Current received update.</p>', format: 'html' } }])
  expect(f.invoke).toHaveBeenCalledTimes(3)
  expect(f.mutate).not.toHaveBeenCalled()
  expect(JSON.stringify(postDocument)).not.toContain('"value":"body"')
  expect(command?.origin).toBe('https://venture.angellist.com/v/posts')
  expect(descriptor?.loginUrl).toBe('https://venture.angellist.com/v/m/login')
})

it('requires a native approved self-view and account membership, and preserves explicit provider sign-out', async () => {
  const f = browser()
  for (const value of [
    { ...f.viewer, viewedUser: { ...f.viewer.viewedUser, angelProfileState: 'pending_review' } },
    { ...f.viewer, viewedUser: { ...f.viewer.viewedUser, investAccountMemberships: [] } },
    { ...f.viewer, currentUser: { ...f.viewer.currentUser, isBannedFromVenture: true } },
    { ...f.viewer, currentUser: { ...f.viewer.currentUser, isAdminImpersonating: true } },
    { ...f.viewer, viewedUser: { ...f.viewer.viewedUser, id: 'another-investor' } },
  ]) {
    f.setViewer(value)
    await expect(probe.verifyActor(f.page)).rejects.toThrow()
  }
  f.setViewer({ currentUser: null, viewedUser: null })
  await expect(probe.verifyActor(f.page)).resolves.toBeNull()
})

it('discards a native response when the investor or its membership changes during the read', async () => {
  const f = browser()
  const actor = await probe.verifyActor(f.page)
  if (!actor) throw new Error('Missing native actor')
  f.afterPosts(() => { f.setViewer({ ...f.viewer, viewedUser: { ...f.viewer.viewedUser,
    investAccountMemberships: [{ id: '8', investAccountId: '10' }] } }) })
  await expect(read({ page: f.page, actor, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('rejects missing native query documents and partial or duplicate post pages instead of publishing metadata from another view', async () => {
  const f = browser()
  const actor = await probe.verifyActor(f.page)
  if (!actor) throw new Error('Missing native actor')
  for (const value of [{}, { edges: [], pageInfo: { hasNextPage: true, endCursor: null } },
    { edges: [{ node: { id: '1' } }], pageInfo: { hasNextPage: false, endCursor: null } }]) {
    f.setPosts(value)
    await expect(read({ page: f.page, actor, args: {}, fetch })).rejects.toThrow()
  }
  f.queries.clear()
  await expect(probe.verifyActor(f.page)).rejects.toThrow('unavailable')
  vi.stubGlobal('location', new URL('https://venture.angellist.com.evil.example/v/posts'))
  await expect(probe.verifyActor(f.page)).rejects.toThrow('unavailable')
})

it('runs the merged native reader through Host retention, same-reference search and full body read with account fencing', async () => {
  const f = browser()
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'AngelList Venture')
  const selected = source?.commands.F2
  if (!source || !selected?.authPage) throw new Error('Missing registered AngelList received-post reader')
  const auth = selected.authPage
  const provider: DesktopFeedProvider = {
    catalog: () => [{ id: source.id, flows: ['F2'], loginFlows: ['F2'], canConnect: true }],
    accountKey: async () => feedPageActorKey(source.id, auth, f.page),
    read: async (id, flow, input, signal, expectedAccountKey) => {
      expect([id, flow, input]).toEqual([source.id, 'F2', undefined])
      if (!expectedAccountKey) return { status: 'auth-required' }
      const items = await runFeedCommand(source, selected, f.page, 20, 1048576, undefined,
        { signal: signal ?? new AbortController().signal, timeoutMs: 1000, accountKey: expectedAccountKey })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T12:00:00Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  }
  const ctx = new Context()
  ctx.provide('desktopFeedProvider', provider)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await feeds.read(source.id, 'F2')
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Missing retained native AngelList post')
    const item = result.items[0]
    const ref = item.ref
    if (!ref) throw new Error('Missing native post reference')
    const found = await feeds.search({ source: source.id, flow: 'F2', mode: 'collected', query: item.title })
    expect(found).toMatchObject({ status: 'ok', items: [{ ref, item: { id: item.id } }] })
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok', hit: { ref, item: { id: '89544' } },
      content: { kind: 'full', text: '<p>Current received update.</p>', format: 'html' } })
    f.setViewer({ currentUser: null, viewedUser: null })
    expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(f.mutate).not.toHaveBeenCalled()
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})
