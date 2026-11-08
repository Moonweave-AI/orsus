import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { loadOpenCliCommand, openCliFeedDescriptors, readOpenCliFeed } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://truthsocial.com'
const OWNER = '12345678'
const AUTHOR = '87654321'
const TOKEN = 'test-truthsocial-browser-session'
const OWNER_KEY = `${ORIGIN}/@viewer`
const stamp = '2026-11-06T00:00:00Z'

function selected(flow: 'F1' | 'F2' | 'F4' | 'F5') {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === 'Truth Social')
  const command = descriptor?.commands[flow]
  if (!descriptor || command?.driver !== 'local' || !command.authPage) throw new Error('Missing Truth Social reader')
  return { descriptor, command, actor: command.authPage }
}

function browser(fetch: typeof globalThis.fetch, url = ORIGIN) {
  const dom = new JSDOM('', { url, runScripts: 'outside-only' })
  const session = (accessToken: string) => { dom.window.localStorage.setItem('truth:auth', JSON.stringify({
    me: OWNER_KEY, users: { [OWNER_KEY]: { id: OWNER, access_token: accessToken } },
  })) }
  session(TOKEN)
  Object.assign(dom.window, { fetch, TextDecoder })
  const page = feedPageFixture({
    goto: async () => {},
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { page, dom, session }
}

const post = (id: string, account = AUTHOR) => ({
  id, account: { id: account, username: 'author' }, content: '<p>Public &amp; new</p>',
  visibility: 'public', created_at: stamp,
})

it('reads the verified account’s For You descriptor and timeline without substituting the following feed', async () => {
  let feedType = 'for_you'
  let switched = false
  let switchOnRead = false
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe(ORIGIN)
    expect(init?.method ?? 'GET').toBe('GET')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    if (url.pathname === '/api/v1/accounts/verify_credentials') {
      return Response.json({ id: switched ? '54321' : OWNER, username: 'viewer', features: { for_you: true },
        settings: { home: { shows: { reply: false, reblog: true } } } })
    }
    if (url.pathname === '/api/v2/feeds') return Response.json([
      { id: 'following', feed_type: 'following' }, { id: 'for_you', feed_type: feedType },
    ])
    expect(url.pathname).toBe('/api/v1/timelines/for_you')
    expect(Object.fromEntries(url.searchParams)).toEqual({ limit: '15', exclude_replies: 'true', exclude_retruths: 'false' })
    switched = switchOnRead
    return Response.json([
      post('1002'), { ...post('1000'), reblog: post('1001') }, { ...post('1003'), visibility: 'direct' },
      { ...post('1004'), reblog: { ...post('1005'), sponsored: true } },
    ])
  })
  const { page, dom } = browser(fetch)
  const { descriptor } = selected('F1')
  const read = () => readOpenCliFeed(descriptor, 'F1', page, 15, 4096)
  try {
    await expect(read()).resolves.toMatchObject([
      { id: '1002', url: `${ORIGIN}/@author/posts/1002`, content: { format: 'html', text: '<p>Public &amp; new</p>' } },
      { id: '1001', url: `${ORIGIN}/@author/posts/1001` },
    ])
    feedType = 'custom'
    await expect(read()).rejects.toThrow('Truth Social For You feed could not be verified')
    expect(fetch.mock.calls.filter(([url]) => requestUrl(url).includes('/timelines/'))).toHaveLength(1)
    feedType = 'for_you'
    switchOnRead = true
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally {
    dom.window.close()
  }
})

it('reads Following, provider-ranked trending posts, and only the selected author in the saved session', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe(ORIGIN)
    expect(init?.credentials).toBe('same-origin')
    expect(init?.redirect).toBe('error')
    expect(init?.method ?? 'GET').toBe('GET')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    switch (url.pathname) {
      case '/api/v1/accounts/verify_credentials': return Response.json({ id: OWNER, username: 'viewer' })
      case '/api/v1/timelines/home': return Response.json([{ ...post('1000'), reblog: post('1001') }, { ...post('1002'), visibility: 'direct' }])
      case '/api/v1/truth/trending/truths': return Response.json([post('1004'), { ...post('1005'), sponsored: true }, post('1003')])
      case '/api/v1/accounts/lookup':
        expect(url.searchParams.get('acct')).toBe('Author')
        return Response.json({ id: AUTHOR, username: 'author' })
      case `/api/v1/accounts/${AUTHOR}/statuses`:
        expect(url.searchParams.get('exclude_reblogs')).toBe('true')
        return Response.json([post('1006'), post('1007', '5555'), { ...post('1008'), reblog: post('1009') }])
      default: throw new Error('Unexpected Truth Social request')
    }
  })
  const { page, dom } = browser(fetch)
  try {
    const item = (id: string) => ({ id, title: 'Public & new', url: `${ORIGIN}/@author/posts/${id}`, publishedAt: stamp,
      content: { format: 'text', text: 'Public & new' } })
    await expect(selected('F2').actor.verifyActor(page)).resolves.toBe(OWNER)
    const descriptor = selected('F2').descriptor
    for (const flow of ['F2', 'F4', 'F5'] as const) {
      await expect(loadOpenCliCommand(selected(flow).command)).resolves.toMatchObject({ browser: true, access: 'read' })
    }
    await expect(readOpenCliFeed(descriptor, 'F2', page, 15, 4096)).resolves.toEqual([item('1001')])
    await expect(readOpenCliFeed(descriptor, 'F4', page, 15, 4096)).resolves.toEqual([item('1004'), item('1003')])
    const { command } = selected('F5')
    expect(command.input?.kind).toBe('account')
    await expect(readOpenCliFeed(descriptor, 'F5', page, 15, 4096, 'https://invalid.example/@Author')).rejects.toThrow('Invalid feed resource')
    await expect(readOpenCliFeed(descriptor, 'F5', page, 15, 4096, `${ORIGIN}/@Author/`)).resolves.toEqual([item('1006')])
  } finally {
    dom.window.close()
  }
})

it('discards output from unverified, switched, denied, or foreign sessions', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const { page, dom, session } = browser(fetch)
  const foreign = browser(fetch, 'https://foreign.example/')
  const { command, actor } = selected('F2')
  const read = () => command.read({ page, args: {}, fetch: vi.fn() })
  try {
    await expect(actor.verifyActor(foreign.page)).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(Response.json({ id: '98765432', username: 'other' }))
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(Response.json({ id: OWNER, username: 'viewer' })).mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(read()).rejects.toThrow('Truth Social rejected the account read')
    fetch.mockImplementation(async (target) => {
      if (new URL(requestUrl(target)).pathname.endsWith('/home')) {
        session('other-truthsocial-browser-session')
        return Response.json([post('1001')])
      }
      return Response.json({ id: OWNER, username: 'viewer' })
    })
    await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally {
    dom.window.close()
    foreign.dom.window.close()
  }
})

it('uses native status search and keeps only public matches from the verified browser actor', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (target, init) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe(ORIGIN)
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${TOKEN}`)
    if (url.pathname === '/api/v1/accounts/verify_credentials') return Response.json({ id: OWNER, username: 'viewer' })
    expect(url.pathname).toBe('/api/v2/search')
    expect(url.searchParams.get('q')).toBe('one & two')
    expect(url.searchParams.get('type')).toBe('statuses')
    return Response.json({ statuses: [post('1001'), { ...post('1002'), visibility: 'private' }] })
  })
  const { page, dom } = browser(fetch)
  const search = selected('F2').descriptor.search?.command
  if (search?.driver !== 'local') throw new Error('Missing Truth Social native search')
  try {
    await expect(search.read({ page, args: { query: 'one & two' }, fetch })).resolves.toMatchObject([
      { id: '1001', content: { format: 'html', text: '<p>Public &amp; new</p>' } },
    ])
    expect(fetch.mock.calls.map(([target]) => new URL(requestUrl(target)).pathname)).toEqual([
      '/api/v1/accounts/verify_credentials', '/api/v2/search', '/api/v1/accounts/verify_credentials',
    ])
  } finally { dom.window.close() }
})

it('opens only the exact requested Truth under the verified account', async () => {
  let response = post('1001')
  const fetch = vi.fn<typeof globalThis.fetch>(async (target) => {
    const url = new URL(requestUrl(target))
    expect(url.origin).toBe(ORIGIN)
    if (url.pathname === '/api/v1/accounts/verify_credentials') return Response.json({ id: OWNER, username: 'viewer' })
    expect(url.pathname).toBe('/api/v1/statuses/1001')
    return Response.json(response)
  })
  const { page, dom } = browser(fetch)
  const detail = selected('F2').descriptor.detail?.command
  if (detail?.driver !== 'local') throw new Error('Missing Truth Social native detail')
  const read = () => detail.read({ page, args: { url: `${ORIGIN}/@author/posts/1001` }, fetch })
  try {
    await expect(read()).resolves.toMatchObject([{ id: '1001', content: { format: 'html', text: '<p>Public &amp; new</p>' } }])
    response = post('2001')
    await expect(read()).resolves.toEqual([])
  } finally { dom.window.close() }
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
