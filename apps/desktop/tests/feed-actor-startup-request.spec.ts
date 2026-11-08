/** Startup request refinement accepts only complete first-party JSON evidence behind the fixed actor route. */
import { expect, it, vi } from 'vitest'
import { prepareFeedActorStartup } from '../src/feed-actor-startup.ts'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const endpoint = 'https://app.dewu.com/api/v1/h5/index/fire/user-info'
const signed = endpoint + '?sign=' + 'a'.repeat(32)
type Matcher = NonNullable<NonNullable<FeedPageActor['startup']>['matchesRequest']>

const matches: Matcher = (url, body) => url.searchParams.size === 1
  && /^[0-9a-f]{32}$/iu.test(url.searchParams.get('sign') ?? '')
  && body !== null && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0

function capture(actor = 'owner-a', fields: Readonly<Record<string, unknown>> = {}) {
  return { url: signed, method: 'POST', captureComplete: true, requestBodyTruncated: false, requestBodyPreview: '{}',
    responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
    responsePreview: JSON.stringify({ userId: actor }), ...fields }
}

async function fixture(batches: readonly unknown[][], options: { match?: Matcher; signal?: AbortSignal } = { match: matches }) {
  const pending = [...batches]
  const read = vi.fn(async () => pending.shift() ?? [])
  const start = vi.fn(async () => true)
  const actor = vi.fn((body: unknown) => body !== null && typeof body === 'object' && 'userId' in body
    && typeof body.userId === 'string' ? body.userId : null)
  const probe: FeedPageActor = { url: 'https://fast.dewu.com/page/productDetail?callLogin=1', verifyActor: async () => null,
    startup: { url: endpoint, method: 'POST', verificationRequests: 2, actor,
      ...(options.match ? { matchesRequest: options.match } : {}) } }
  const page = feedPageFixture({ startNetworkCapture: start, readNetworkCapture: read, sleep: async () => {} })
  const account = await prepareFeedActorStartup(page, probe, options.signal ?? new AbortController().signal)
  if (!account) throw new Error('Missing declared startup reader')
  return { account, read, start, actor }
}

it('accepts the platform-appended signature only after parsing the complete empty JSON request', async () => {
  const match = vi.fn(matches)
  const f = await fixture([[capture()]], { match })
  expect(await f.account()).toBe('owner-a')
  expect(f.start).toHaveBeenCalledExactlyOnceWith(endpoint)
  expect(match).toHaveBeenCalledExactlyOnceWith(new URL(signed), {})
  expect(f.actor).toHaveBeenCalledExactlyOnceWith({ userId: 'owner-a' })
})

it('never lets a permissive callback admit another origin, path, credential URL, fragment or method', async () => {
  const match = vi.fn<Matcher>(() => true)
  const foreign = [signed.replace('app.dewu.com', 'other.example'), signed.replace('/user-info', '/another'),
    signed.replace('app.dewu.com', 'app.dewu.com:444'), signed.replace('app.dewu.com', 'owner:secret@app.dewu.com'), signed + '#x']
  const f = await fixture([[...foreign.map(url => capture('other-owner', { url })),
    capture('other-owner', { method: 'GET' }), capture()]], { match })
  expect(await f.account()).toBe('owner-a')
  expect(match).toHaveBeenCalledTimes(1)
  expect(f.actor).toHaveBeenCalledExactlyOnceWith({ userId: 'owner-a' })
})

it('ignores valid JSON with the wrong query or body before reading even an unauthorized response', async () => {
  const rejected = [capture('other', { url: endpoint }), capture('other', { url: signed + '&extra=x' }),
    capture('other', { url: signed + '&sign=' + 'b'.repeat(32) }), capture('other', { url: endpoint + '?sign=bad' }),
    capture('other', { requestBodyPreview: '{"extra":1}', responseStatus: 401 }),
    capture('other', { requestBodyPreview: '[]' }), capture('other', { requestBodyPreview: 'null' })]
  const f = await fixture([[...rejected, capture()]])
  expect(await f.account()).toBe('owner-a')
  expect(f.actor).toHaveBeenCalledExactlyOnceWith({ userId: 'owner-a' })
})

it('reports complete captures with truncated, absent or malformed request JSON as unavailable without matching them', async () => {
  for (const fields of [{ requestBodyTruncated: true }, { requestBodyTruncated: undefined },
    { requestBodyPreview: undefined }, { requestBodyPreview: '{' }]) {
    const match = vi.fn(matches)
    const f = await fixture([[capture('other', fields)]], { match })
    await expect(f.account()).rejects.toBeInstanceOf(FeedUnavailableError)
    expect(match).not.toHaveBeenCalled()
    expect(f.actor).not.toHaveBeenCalled()
  }
})

it('waits for a pending legitimate request before accepting a single actor', async () => {
  const match = vi.fn(matches)
  const pending = capture('owner-b', { captureComplete: false, requestBodyTruncated: true, requestBodyPreview: '{' })
  const f = await fixture([[capture(), pending], [capture('owner-b')]], { match })
  await expect(f.account()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(f.read).toHaveBeenCalledTimes(2)
  expect(match).toHaveBeenCalledTimes(2)
})

it('drains a completed nonmatching request that was pending beside an accepted actor', async () => {
  const rejected = capture('other', { url: endpoint + '?sign=bad' })
  const f = await fixture([[capture(), { ...rejected, captureComplete: false }], [rejected]])
  expect(await f.account()).toBe('owner-a')
  expect(f.read).toHaveBeenCalledTimes(2)
  expect(f.actor).toHaveBeenCalledExactlyOnceWith({ userId: 'owner-a' })
})

it('preserves literal URL matching and bodyless capture support when no callback is declared', async () => {
  const f = await fixture([[capture('other'), capture('owner-a', { url: endpoint,
    requestBodyPreview: undefined, requestBodyTruncated: undefined })]], {})
  expect(await f.account()).toBe('owner-a')
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(f.actor).toHaveBeenCalledExactlyOnceWith({ userId: 'owner-a' })
})

it('stops an awaited capture read before invoking the matcher when cancellation arrives', async () => {
  const gate = Promise.withResolvers<unknown[]>()
  const entered = Promise.withResolvers<undefined>()
  const abort = new AbortController()
  const match = vi.fn(matches)
  const page = feedPageFixture({ startNetworkCapture: async () => true,
    readNetworkCapture: async () => { entered.resolve(undefined); return gate.promise }, sleep: async () => {} })
  const probe: FeedPageActor = { url: 'https://fast.dewu.com/page/productDetail?callLogin=1', verifyActor: async () => null,
    startup: { url: endpoint, method: 'POST', verificationRequests: 2, matchesRequest: match, actor: () => 'owner-a' } }
  const account = await prepareFeedActorStartup(page, probe, abort.signal)
  if (!account) throw new Error('Missing declared startup reader')
  const result = account()
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
  await entered.promise
  abort.abort()
  gate.resolve([capture()])
  await rejected
  expect(match).not.toHaveBeenCalled()
})
