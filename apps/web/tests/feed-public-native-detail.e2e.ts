/** Replay public feed searches and an approved private following read through owner Web conversations. */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { credentialKey, credentialRef } from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-user-approval'
import { SessionId } from '@moonweaveai/orsus-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fixtureUserPrompts, launchWebScaffold, webSnapshotMode, type WebScaffold } from './scaffold.ts'

const searchUrl = 'https://hn.algolia.com/api/v1/search?query=fixture+observatory&tags=story&hitsPerPage=30'
const detailUrl = 'https://hacker-news.firebaseio.com/v0/item/42133701.json'
const ssrnUrl = 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=42133701'
const deposit = { DOI: '10.2139/ssrn.42133701', type: 'posted-content', title: ['Fixture observatory'], resource: { primary: { URL: ssrnUrl } } }
const crossrefSearch = 'https://api.crossref.org/prefixes/10.2139/works?query.bibliographic=fixture+observatory&filter=type%3Aposted-content&rows=20&select=DOI%2Ctitle%2Cresource%2Ctype'
const crossrefDetail = 'https://api.crossref.org/works/10.2139%2Fssrn.42133701'
const cases = [{
  scenario: 'feed-public-native-detail',
  search: [searchUrl, { hits: [{ objectID: '42133701', title: 'Fixture observatory', created_at: '2024-11-13T13:00:00Z' }] }],
  detail: [detailUrl, { id: 42133701, text: '<p>The observatory opens on Saturday.</p>' }],
  mode: 'native',
  hit: { flow: 'F4' },
  content: { kind: 'full', origin: 'native', format: 'html', text: '<p>The observatory opens on Saturday.</p>' },
}, {
  scenario: 'feed-public-crossref-detail',
  search: [crossrefSearch, { message: { items: [deposit] } }],
  detail: [crossrefDetail, { message: { ...deposit, abstract: '<jats:p>The observatory opens on Saturday.</jats:p>' } }],
  mode: 'index',
  hit: { origin: 'crossref' },
  content: { kind: 'summary', origin: 'crossref', format: 'text', text: 'The observatory opens on Saturday.' },
}] as const

async function ownerRequest(scaffold: WebScaffold, method: string, args: Record<string, unknown>): Promise<unknown> {
  const response = await scaffold.hostFetch(`/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'client-request', rpcId: randomUUID(), method, payload: { args },
    }),
  })
  expect(response.status).toBe(200)
  const body: unknown = await response.json()
  if (!body || typeof body !== 'object' || !('result' in body)
    || !body.result || typeof body.result !== 'object' || !('ok' in body.result)
    || body.result.ok !== true || !('value' in body.result)) throw new Error(`Owner RPC rejected ${method}`)
  return body.result.value
}

async function createOwnerSession(scaffold: WebScaffold): Promise<SessionId> {
  const created = await ownerRequest(scaffold, 'session/create', { request: { cwd: scaffold.workspaceCwd } })
  if (!created || typeof created !== 'object' || !('sessionId' in created) || typeof created.sessionId !== 'string') {
    throw new Error('The owner could not create a Session')
  }
  return SessionId(created.sessionId)
}

async function replayOwnerPrompt(scaffold: WebScaffold, sessionId: SessionId, fixturePath: string) {
  const [prompt] = fixtureUserPrompts(await readFile(fixturePath, 'utf8'))
  if (prompt === undefined) throw new Error('The recorded search prompt is missing')
  const settled = scaffold.whenTurnSettled()
  await ownerRequest(scaffold, 'session/prompt', {
    request: { sessionId, mode: 'queue', requestId: randomUUID(), content: [{ type: 'text', text: prompt }] },
  })
  expect(await settled).toBe(sessionId)
  const agent = scaffold.ctx.agents.get(sessionId)
  if (!agent) throw new Error('The replay Session was not published')
  return agent.session.snapshotEvents()
}

function parseJson(text: string): unknown { return JSON.parse(text) }

function requestText(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a textual broker request body')
  return body
}

function toolResults(events: Awaited<ReturnType<typeof replayOwnerPrompt>>): unknown[] {
  return events.flatMap(event => event.type === 'tool/result'
    ? event.data.message.content.flatMap(block => block.type === 'text' ? [parseJson(block.text)] : []) : [])
}

it.skipIf(webSnapshotMode() === 'record').each(cases)('replays the exact retained search and detail in $scenario', async (example) => {
  const fixturePath = fileURLToPath(new URL(`../../../snapshots/web/${example.scenario}/session.v4.jsonl`, import.meta.url))
  // Keep the tool's fetchedAt fields deterministic without replacing timers used by the Host.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  onTestFinished(() => { vi.useRealTimers() })
  const scaffold = await launchWebScaffold({ replayFixture: fixturePath, compareReplaySession: true })
  onTestFinished(() => scaffold.close())
  const requests: string[] = []
  const responses = new Map<string, unknown>([example.search, example.detail])
  const hosts = new Set([...responses.keys()].map(url => new URL(url).hostname))
  const originalFetch = globalThis.fetch
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!hosts.has(url.hostname)) return originalFetch(input, init)
    requests.push(url.href)
    expect(init?.method).toBe('GET')
    expect(new Headers(init?.headers).has('authorization')).toBe(false)
    const response = responses.get(url.href)
    if (response === undefined) throw new Error(`Unexpected fixture URL: ${url.href}`)
    return Response.json(response)
  })
  try {
    const events = await replayOwnerPrompt(scaffold, await createOwnerSession(scaffold), fixturePath)
    expect(requests).toEqual([...responses.keys()])
    const read = events.find(event => event.type === 'tool/call' && event.data.name === 'canti_feed_read')
    if (read?.type !== 'tool/call') throw new Error('The recorded model did not request the retained hit')
    const args: unknown = JSON.parse(read.data.arguments)
    if (!args || typeof args !== 'object' || !('ref' in args) || typeof args.ref !== 'string') {
      throw new Error('The recorded detail call did not use a retained reference')
    }
    const { ref } = args
    expect(ref).toMatch(/^[a-f0-9]{64}$/)
    expect(toolResults(events)).toMatchObject([
      { status: 'ok', mode: example.mode, items: [{ ref, ...example.hit, item: { id: '42133701', title: 'Fixture observatory' } }] },
      { status: 'ok', hit: { ref, ...example.hit }, content: example.content },
    ])
  } finally {
    fetch.mockRestore()
  }
})

it.skipIf(webSnapshotMode() === 'record')('replays a collected CoinGecko daily price and its exact retained observation', async () => {
  const fixturePath = fileURLToPath(new URL('../../../snapshots/web/feed-public-coingecko-price/session.v4.jsonl', import.meta.url))
  const chart = 'https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=14&interval=daily'
  const prices = [[Date.UTC(2025, 10, 4), 100], [Date.UTC(2025, 10, 5), 103.25], [Date.UTC(2025, 10, 5, 12), 104]]
  const summary = 'Price 103.25 USD · market cap 1020 USD · 24h volume 25 USD'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  onTestFinished(() => { vi.useRealTimers() })
  const scaffold = await launchWebScaffold({ replayFixture: fixturePath, compareReplaySession: true })
  onTestFinished(() => scaffold.close())
  const upstream = globalThis.fetch
  const requests: string[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    if (new URL(request.url).hostname !== 'api.coingecko.com') return upstream(input, init)
    requests.push(request.url)
    expect(request.url).toBe(chart)
    expect(request.method).toBe('GET')
    expect(request.redirect).toBe('error')
    expect(request.headers.has('x-cg-demo-api-key')).toBe(false)
    return Response.json({ prices, market_caps: prices.map(([time]) => [time, 1020]), total_volumes: prices.map(([time]) => [time, 25]) })
  })
  try {
    const catalog = await ownerRequest(scaffold, 'feeds/catalog', {})
    if (!Array.isArray(catalog)) throw new Error('The feed catalog is missing')
    const source: unknown = catalog.find((entry: unknown) => entry !== null && typeof entry === 'object' && 'name' in entry && entry.name === 'CoinGecko')
    if (!source || typeof source !== 'object' || !('id' in source) || typeof source.id !== 'string') {
      throw new Error('CoinGecko is missing from the feed catalog')
    }
    const read = await ownerRequest(scaffold, 'feeds/readInput', { source: source.id, flow: 'F5', input: 'bitcoin' })
    expect(read).toMatchObject({ status: 'ok', items: [{ id: 'bitcoin:2025-11-05', summary }, { id: 'bitcoin:2025-11-04' }] })
    const sessionId = await createOwnerSession(scaffold)
    const stopApproval = scaffold.ctx.on('approval/request', async (request, next) => {
      return request.agent.session.id === sessionId && ['canti_feed_search', 'canti_feed_read'].includes(request.toolName)
        ? 'allowed-once' : next()
    }, { prepend: true })
    onTestFinished(() => { stopApproval() })
    const events = await replayOwnerPrompt(scaffold, sessionId, fixturePath)
    expect(events.flatMap(event => event.type === 'approval/decided' ? [event.data.outcome] : []))
      .toEqual(['allowed-once', 'allowed-once'])
    expect(toolResults(events)).toMatchObject([
      { status: 'ok', mode: 'collected', items: [{ flow: 'F5', item: { id: 'bitcoin:2025-11-05' } }] },
      { status: 'ok', hit: { item: { id: 'bitcoin:2025-11-05' } },
        content: { kind: 'full', format: 'text', text: 'CoinGecko · bitcoin · 2025-11-05 00:00 UTC\n' + summary } },
    ])
    expect(requests).toEqual([chart])
  } finally {
    transport.mockRestore()
  }
})

it.skipIf(webSnapshotMode() === 'record')('retains the public Expedia release when a licensed newsroom seat is available', async () => {
  const fixturePath = fileURLToPath(new URL('../../../snapshots/web/feed-public-expedia-release/session.v4.jsonl', import.meta.url))
  const site = 'https://www.prnewswire.com'
  const channel = site + '/news/expedia-group/'
  const path = '/news-releases/fixture-travel-trends-302907800.html'
  const article = site + path
  const text = '<p>Expedia Group published these travel findings.</p>'
  const endpoint = 'https://auth.moonweaveai.org/oauth/feeds/publisher'
  const proof = 'E'.repeat(43)
  const responses = new Map([
    [channel, `<link rel="canonical" href="${channel}">
      <main class="headline-listing"><h1>News from Expedia Group</h1>
        <div class="card-list"><div class="newsCards"><a class="newsreleaseconsolidatelink" href="${path}">
          <h3><small>Oct 06, 2025, 08:59 ET</small>Fixture travel trends</h3>
          <p class="remove-outline">Public release teaser</p>
        </a></div></div>
      </main>`],
    [article, `<link rel="canonical" href="${article}">
      <div><h2 class="meta">News provided by</h2><a href="/news/expedia-group/">Expedia Group</a></div>
      <section class="release-body"><div class="release-content">${text}</div></section>`],
  ])
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  onTestFinished(() => { vi.useRealTimers() })
  const upstream = globalThis.fetch
  const requests: string[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    if (request.url === endpoint) {
      requests.push(request.url)
      expect(request.method).toBe('POST')
      expect(request.headers.get('authorization')).toBe(`Bearer ${proof}`)
      expect(await request.json()).toEqual({ source: 'expedia', flow: 'F5', resource: 'newsroom' })
      return Response.json({ items: [{ id: 'licensed-release', title: 'Licensed travel bulletin',
        content: { format: 'text', text: 'Licensed text must stay outside the collection.' } }] })
    }
    if (new URL(request.url).origin !== site) return upstream(input, init)
    requests.push(request.url)
    expect(request.method).toBe('GET')
    expect(request.headers.has('authorization')).toBe(false)
    const html = responses.get(request.url)
    if (html === undefined) throw new Error(`Unexpected Expedia fixture URL: ${request.url}`)
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
  })
  onTestFinished(() => { transport.mockRestore() })
  const scaffold = await launchWebScaffold({ replayFixture: fixturePath, compareReplaySession: true })
  onTestFinished(() => scaffold.close())
  await scaffold.ctx.credentials.set(credentialRef('ORSUS_FEED_EXPEDIA_SEAT'), proof)
  const source = await vi.waitFor(async () => {
    const catalog = await ownerRequest(scaffold, 'feeds/catalog', {})
    if (!Array.isArray(catalog)) throw new Error('The feed catalog is missing')
    const entry: unknown = catalog.find((value: unknown) => value !== null && typeof value === 'object' && 'name' in value && value.name === 'Expedia')
    if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string') {
      throw new Error('Expedia is missing from the feed catalog')
    }
    const fixedFlows: unknown = expect.arrayContaining(['F5'])
    expect(entry).toMatchObject({ fixedFlows, ephemeralFlows: ['F5'] })
    return entry.id
  })
  // Each waitFor poll advances the fake clock; the recorded fetch time must not depend on the number of polls.
  vi.setSystemTime(new Date('2026-01-01T00:00:00.050Z'))
  expect(await ownerRequest(scaffold, 'feeds/readInput', { source, flow: 'F5', input: 'newsroom' })).toEqual(
    expect.objectContaining({ status: 'ok', items: [{ id: 'licensed-release', title: 'Licensed travel bulletin' }] }),
  )
  expect(await ownerRequest(scaffold, 'feeds/read', { source, flow: 'F5' })).toMatchObject({
    status: 'ok', items: [{ id: '302907800', url: article }],
  })
  const events = await replayOwnerPrompt(scaffold, await createOwnerSession(scaffold), fixturePath)
  expect(events.some(event => event.type === 'approval/asked')).toBe(false)
  expect(toolResults(events)).toMatchObject([
    { status: 'ok', mode: 'collected', items: [{ flow: 'F5', item: { id: '302907800' } }] },
    { status: 'ok', hit: { item: { id: '302907800' } }, content: { kind: 'full', origin: 'native', format: 'html', text } },
  ])
  expect(requests).toEqual([endpoint, channel, article])
})

it.skipIf(webSnapshotMode() === 'record')('replays an approved Product Hunt launch from following without exposing roster entries', async () => {
  const fixturePath = fileURLToPath(new URL('../../../snapshots/web/feed-private-following/session.v4.jsonl', import.meta.url))
  const broker = 'https://auth.moonweaveai.org'
  const state = `producthunt.${'S'.repeat(43)}`
  const proof = 'P'.repeat(43)
  const token = 'fixture-product-hunt-token'
  const viewer = { id: 'viewer-21', isViewer: true, username: 'fixture-owner' }
  const creator = { id: 'creator-34', username: 'fixture-maker', name: 'Fixture Maker', isFollowing: true,
    url: 'https://www.producthunt.com/@fixture-maker' }
  const topic = { id: 'topic-55', slug: 'observatories', name: 'Observatories', isFollowing: true,
    url: 'https://www.producthunt.com/topics/observatories' }
  const launch = { id: 'post-89', name: 'Fixture Observatory', description: 'The dome opens for public tours on Saturday.',
    createdAt: '2025-12-30T12:00:00Z', url: 'https://www.producthunt.com/posts/fixture-observatory' }
  // Load the Worker's JavaScript reader without mounting a fake Worker or starting a second Host.
  const reader: unknown = createRequire(import.meta.url)('../../../services/feed-auth/src/product-hunt-feeds.mjs')
  if (!reader || typeof reader !== 'object' || !('readProductHuntFeed' in reader) || typeof reader.readProductHuntFeed !== 'function') {
    throw new Error('The Product Hunt broker reader is missing')
  }
  function isFeedReader(value: unknown): value is (token: string, fetcher: typeof fetch) => Promise<unknown> {
    return typeof value === 'function'
  }
  if (!isFeedReader(reader.readProductHuntFeed)) throw new Error('Invalid Product Hunt feed reader')
  const { readProductHuntFeed } = reader
  const providerQueries: string[] = []
  const firstParty: typeof fetch = async (input, init) => {
    expect(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).toBe('https://api.producthunt.com/v2/api/graphql')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
    const request: unknown = JSON.parse(requestText(init?.body))
    if (!request || typeof request !== 'object' || !('query' in request) || typeof request.query !== 'string') {
      throw new Error('Invalid Product Hunt GraphQL request')
    }
    const operation = /^query (\w+)/.exec(request.query)?.[1]
    if (!operation) throw new Error('Missing Product Hunt operation')
    providerQueries.push(operation)
    switch (operation) {
      case 'FeedCreators': {
        const secondPage = 'variables' in request && request.variables !== null && typeof request.variables === 'object'
          && 'after' in request.variables && request.variables.after === 'next-maker-page'
        const firstPageMaker = { ...creator, id: 'creator-12', username: 'another-maker', url: 'https://www.producthunt.com/@another-maker' }
        return Response.json({ data: { viewer: { user: { ...viewer, following: {
          pageInfo: { hasNextPage: !secondPage, endCursor: secondPage ? null : 'next-maker-page' },
          nodes: secondPage
            ? [{ ...creator, madePosts: { nodes: [{ ...launch, makers: [{ id: creator.id }] }] } }]
            : [{ ...firstPageMaker, madePosts: { nodes: [] } }],
        } } } } })
      }
      case 'FeedTopics':
        expect(request).toMatchObject({ variables: { owner: viewer.id, after: null } })
        return Response.json({ data: { viewer: { user: viewer }, topics: {
          pageInfo: { hasNextPage: false, endCursor: null }, nodes: [topic],
        } } })
      case 'FollowedTopicLaunches':
        expect(request).toMatchObject({ variables: { t0: topic.slug } })
        return Response.json({ data: { t0: { nodes: [{ ...launch, topics: { nodes: [{ id: topic.id }] } }] } } })
      default:
        throw new Error(`Unexpected Product Hunt operation ${operation}`)
    }
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  onTestFinished(() => { vi.useRealTimers() })
  const originalFetch = globalThis.fetch
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== broker) return originalFetch(input, init)
    expect(url.href).toBe(`${broker}/oauth/feeds/read`)
    expect(init?.method).toBe('POST')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${proof}`)
    expect(JSON.parse(requestText(init?.body))).toEqual({ state, flow: 'F2' })
    const items: unknown = await readProductHuntFeed(token, firstParty)
    return Response.json({ items })
  })
  onTestFinished(() => { transport.mockRestore() })
  const scaffold = await launchWebScaffold({ replayFixture: fixturePath, compareReplaySession: true })
  onTestFinished(() => scaffold.close())
  // The scaffold isolates the file-backed credential store in its temporary harness home.
  await scaffold.ctx.credentials.modifyRecord(credentialKey('feed-collector', 'issuer'), async () => ({
    kind: 'grant', payload: { version: 1, grants: { producthunt: { state, proof, account: '@fixture-owner', broker } } },
  }))
  const catalog = await ownerRequest(scaffold, 'feeds/catalog', {})
  if (!Array.isArray(catalog)) throw new Error('The feed catalog is missing')
  const entry: unknown = catalog.find((value: unknown) => value !== null && typeof value === 'object' && 'name' in value && value.name === 'Product Hunt')
  if (!entry || typeof entry !== 'object' || !('id' in entry) || typeof entry.id !== 'string') {
    throw new Error('Product Hunt is missing from the feed catalog')
  }
  const source = entry.id
  const collected = await ownerRequest(scaffold, 'feeds/read', { source, flow: 'F2' })
  expect(collected).toMatchObject({ status: 'ok' })
  const item = { id: 'launch:post-89', title: launch.name, url: launch.url, publishedAt: launch.createdAt }
  expect(providerQueries).toEqual(['FeedCreators', 'FeedCreators', 'FeedTopics', 'FollowedTopicLaunches'])
  const sessionId = await createOwnerSession(scaffold)
  const stopApproval = scaffold.ctx.on('approval/request', async (request, next) => {
    return request.agent.session.id === sessionId && ['canti_feed_search', 'canti_feed_read'].includes(request.toolName)
      ? 'allowed-once' : next()
  }, { prepend: true })
  try {
    const events = await replayOwnerPrompt(scaffold, sessionId, fixturePath)
    expect(events.flatMap(event => event.type === 'approval/decided' ? [event.data.outcome] : []))
      .toEqual(['allowed-once', 'allowed-once'])
    expect(toolResults(events)).toMatchObject([
      { status: 'ok', mode: 'collected', items: [{ flow: 'F2', item }] },
      { status: 'ok', hit: { flow: 'F2', item }, content: { kind: 'full', format: 'text', text: launch.description } },
    ])
  } finally {
    stopApproval()
  }
})
