/** Glassdoor Recruiter’s current account probe and ordered job-match reads. */
import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://www.glassdoor.com'
const url = `${origin}/recruiter/matches`
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const source = openCliFeedDescriptors.find(item => item.sourceName === 'Glassdoor')
const command = source?.commands.F1
const detail = source?.detail?.command
if (!source || command?.driver !== 'local' || !command.authPage || detail?.driver !== 'local') throw new Error('Missing Glassdoor Recruiter reader')
const actor = command.authPage

function recruiter(options: {
  empty?: boolean
  wrongMatch?: boolean
  wrongDetail?: boolean
  changedOwner?: boolean
  signedOut?: boolean
} = {}) {
  let location = new URL(url)
  let probes = 0
  const fetch = vi.fn((value: string, init: RequestInit) => {
    const target = new URL(value)
    expect(target.origin).toBe(origin)
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error', cache: 'no-store' })
    if (target.pathname === '/bff/recruiter/profile-by-user') {
      expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      if (options.signedOut) return new Response(null, { status: 401 })
      const emailAddress = ++probes > 2 && options.changedOwner ? 'other@example.com' : 'owner@example.com'
      return Response.json({ data: { profileByUser: { emailAddress } } })
    }
    if (target.pathname === '/graph') {
      expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json', 'gd-csrf-token': '1',
        'apollographql-client-name': 'job-search-next', 'apollographql-client-version': '1.0' } })
      if (typeof init.body !== 'string') throw new Error('Expected the GraphQL JSON request body')
      const query: unknown = expect.stringContaining('JobDetailQuery')
      expect(JSON.parse(init.body)).toMatchObject([{
        variables: { jl: 202, queryString: '', pageTypeEnum: 'SERP' }, query,
      }])
      return Response.json([{ data: { jobview: { job: { listingId: options.wrongDetail ? 101 : 202,
        jobTitleText: 'Designer', description: '<p>Exact job description.</p>' } } } }])
    }
    expect(init).toMatchObject({ method: 'GET', headers: { Accept: 'application/json', 'x-indeed-ctk': 'test-ctk' } })
    expect(init.body).toBeUndefined()
    if (target.pathname === '/bff/recruiter/supermatch/super-matches') {
      expect(target.search).toBe('?page=1&size=50')
      const ids = options.empty ? [] : [second, first]
      return Response.json({ matches: ids.map(superMatchId => ({ superMatchId })),
        pagination: { page: 1, size: 50, total: ids.length, hasMore: false } })
    }
    const id = target.pathname.split('/').at(-1)
    expect(target.pathname).toBe(`/recruiter/api/bff/super-match/${id}`)
    expect([first, second]).toContain(id)
    return Response.json({
      superMatchId: options.wrongMatch ? 'unrelated' : id,
      jobListingId: id === first ? 101 : 202,
      job: { title: id === first ? 'Researcher' : 'Designer', location: 'Remote' },
      employer: { name: 'Native employer' },
    })
  })
  const page = feedPageFixture({
    goto: (target: string) => { location = new URL(target) },
    evaluate: (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
      args, location, document: { cookie: 'indeedCtk=test-ctk' }, fetch, URL, AbortSignal, TextDecoder, TextEncoder,
      crypto: webcrypto, __name: (value: unknown) => value,
    }),
  })
  return { page, fetch }
}

it.each([false, true])('returns only native matches and keeps the personalized order (empty=%s)', async (empty) => {
  const { page, fetch } = recruiter({ empty })
  const accountKey = await feedPageActorKey(source.id, actor, page)
  if (!accountKey) throw new Error('Missing signed-in Glassdoor account')
  await expect(runFeedCommand(source, command, page, 20, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })).resolves.toEqual(empty ? [] : [
    { id: '202', title: 'Designer', url: `${url}?matchId=${second}`, summary: 'Native employer · Remote' },
    { id: '101', title: 'Researcher', url: `${url}?matchId=${first}`, summary: 'Native employer · Remote' },
  ])
  expect(fetch.mock.calls.filter(([target]) => target.includes('/recruiter/api/bff/super-match/'))).toHaveLength(empty ? 0 : 2)
})

it('requires a current actor and rejects a different match or account', async () => {
  const signedOut = recruiter({ signedOut: true })
  await expect(feedPageActorKey(source.id, actor, signedOut.page)).resolves.toBeNull()
  const { page } = recruiter({ changedOwner: true })
  const accountKey = await feedPageActorKey(source.id, actor, page)
  if (!accountKey) throw new Error('Missing signed-in Glassdoor account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, command, page, 20, 10_000, undefined, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(runFeedCommand(source, command, recruiter({ wrongMatch: true }).page, 20, 10_000, undefined, timing))
    .rejects.toThrow('Glassdoor Recruiter job identity did not match')
  await expect(runFeedCommand(source, detail, recruiter({ wrongDetail: true }).page, 20, 10_000, '202', timing))
    .rejects.toThrow('Glassdoor job detail identity did not match')
})

it('opens the same retained job’s full description for the connected account only', async () => {
  const { page } = recruiter()
  const accountKey = await feedPageActorKey(source.id, actor, page)
  if (!accountKey) throw new Error('Missing signed-in Glassdoor account')
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  let currentAccount = accountKey
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F1'], loginFlows: ['F1'], nativeDetail: true, nativeDetailPublic: false }],
    accountKey: async () => currentAccount,
    async read(_source, _flow, input, signal, key) {
      if (!signal || key !== accountKey) throw new Error('Unexpected Glassdoor account')
      const items = await runFeedCommand(source, command, page, 20, 10_000, input, { accountKey: key, signal, timeoutMs: 5000 })
      return { status: 'ok', fetchedAt: '2026-11-06T12:00:00.000Z', items: [...items] }
    },
    search: async () => ({ status: 'unavailable' }),
    async readItem(_source, _flow, item, signal, key) {
      if (!signal || key !== accountKey) throw new Error('Unexpected Glassdoor account')
      const items = await runFeedCommand(source, detail, page, 20, 10_000, item.id, { accountKey: key, signal, timeoutMs: 5000 })
      return { status: 'ok', fetchedAt: '2026-11-06T12:00:00.000Z', items: [...items] }
    },
  } satisfies DesktopFeedProvider)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const collection = await feeds.read(source.id, 'F1')
    expect(collection).toMatchObject({ status: 'ok', items: [{ id: '202' }, { id: '101' }] })
    const request = { mode: 'collected', source: source.id, flow: 'F1', query: 'Designer' } as const
    const found = await feeds.search(request)
    if (collection.status !== 'ok' || found.status !== 'ok' || !found.items[0]) throw new Error('Missing retained Glassdoor match')
    const { ref } = found.items[0]
    expect(ref).toBe(collection.items[0]?.ref)
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', hit: { ref, item: { id: '202' } },
      content: { kind: 'full', origin: 'native', format: 'html', text: '<p>Exact job description.</p>' } })
    currentAccount = 'different-account'
    await expect(feeds.search(request)).resolves.toMatchObject({ status: 'ok', items: [] })
    await expect(feeds.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
