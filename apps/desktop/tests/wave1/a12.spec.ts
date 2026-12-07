import { describe, expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { JSDOM } from 'jsdom'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feeds } from '../../src/feed-sources/wave1/a12.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function local(sourceName: string, flow: FeedFlow) {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing local reader ${sourceName}/${flow}`)
  return command
}

function page(methods: Parameters<typeof feedPageFixture>[0]): IPage {
  return feedPageFixture({ goto: async () => {}, evaluate: async () => '', fetchJson: async () => ({}), ...methods })
}

const tumblrPost = {
  meta: { status: 200 },
  response: { timeline: { elements: [
    { object_type: 'post', id_string: '832326540765396992', summary: 'Hello', post_url: 'https://example.tumblr.com/post/832326540765396992', date: '2026-11-04 05:00:44 GMT' },
    { object_type: 'carousel', id_string: '1' },
    { object_type: 'post', id_string: 'bad', summary: 'Skip' },
  ] } },
}

function githubPage() {
  const inbox = 'https://github.com/notifications'
  const dom = new JSDOM('', { url: inbox, runScripts: 'outside-only' })
  let actor = '1234'
  const row = (reason: string, number: number, saved = false, url = `/org/repo/issues/${number}?notification_referrer_id=fixture`) => `
    <li class="notifications-list-item ${saved ? 'notification-starred' : ''}">
      <a class="notification-list-item-link" href="${url}"><span class="markdown-title">Alert ${number}</span></a>
      <div class="AvatarStack"></div><span>${reason}</span>
      <relative-time datetime="2026-11-05T00:00:00Z"></relative-time>
    </li>`
  const results = new Map([
    ['', row('subscribed', 1) + row('mention', 99) + row('subscribed', 98, false, 'https://evil.example/issue')],
    ['reason:manual', row('manual', 2) + row('subscribed', 1)],
    ['reason:mention', row('mention', 3)],
    ['reason:review-requested', row('review requested', 4)],
    ['is:saved', row('mention', 5, true) + row('mention', 97)],
  ])
  function show(url: string, id: string, rows: string) {
    dom.reconfigure({ url })
    dom.window.document.head.innerHTML = id ? `<meta name="user-login" content="fixture"><meta name="octolytics-actor-id" content="${id}">` : ''
    dom.window.document.body.innerHTML = rows
  }
  show(inbox, actor, '')
  const goto = vi.fn(async (url: string) => {
    const query = new URL(url).searchParams.get('query') ?? ''
    show(url, actor, results.get(query) ?? '')
  })
  const browser = page({ goto, evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)) })
  return { browser, goto, dom, show, setActor: (id: string) => { actor = id } }
}

describe('wave 1 a12 desktop feeds', () => {
  it('reads Tumblr public timelines with the page token and drops non-posts', async () => {
    const recommended = local('Tumblr', 'F1')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<html>"API_TOKEN":"aIcXSOoTtqrzR8L8YEIOmBeW94c3FmbSNSWAUbxsny9KKx5VFh"</html>'))
      .mockResolvedValueOnce(Response.json(tumblrPost))
    expect(await recommended.read({ page: null, args: {}, fetch })).toEqual([{
      id: '832326540765396992', title: 'Hello', url: 'https://example.tumblr.com/post/832326540765396992', publishedAt: '2026-11-04 05:00:44 GMT',
    }])
    const missingToken = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<html></html>'))
    await expect(recommended.read({ page: null, args: {}, fetch: missingToken })).rejects.toThrow('Invalid Tumblr page token')
    const unavailable = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 }))
    await expect(local('Tumblr', 'F4').read({ page: null, args: {}, fetch: unavailable })).rejects.toThrow('Tumblr returned HTTP 503')
    await expect(recommended.read({
      page: null, args: {},
      fetch: vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response('"API_TOKEN":"aIcXSOoTtqrzR8L8YEIOmBeW94c3FmbSNSWAUbxsny9KKx5VFh"'))
        .mockResolvedValueOnce(Response.json({ meta: { status: 200 }, response: {} })),
    })).rejects.toThrow('Invalid Tumblr posts')
  })

  it('reads a signed-in Tumblr dashboard', async () => {
    const dashboard = local('Tumblr', 'F2')
    await expect(dashboard.read({ page: null, args: {}, fetch })).rejects.toThrow('Tumblr account feed requires a signed-in page')
    const fetchJson = vi.fn(async (..._args: Parameters<IPage['fetchJson']>) => ({ meta: { status: 200 }, response: { posts: [{ object_type: 'post', id_string: '10', blog_name: 'staff', post_url: 'https://staff.tumblr.com/post/10' }] } }))
    const signedIn = page({ evaluate: vi.fn(async () => 'a'.repeat(24)), fetchJson })
    expect(await dashboard.read({ page: signedIn, args: {}, fetch })).toEqual([{ id: '10', title: 'staff', url: 'https://staff.tumblr.com/post/10' }])
    await expect(dashboard.read({ page: page({ evaluate: vi.fn(async () => 'short') }), args: {}, fetch })).rejects.toThrow('Invalid Tumblr page token')
  })

  it('reads GitHub subscription, mention and review, and saved notifications from the verified inbox', async () => {
    const { browser, goto, dom } = githubPage()
    const fetch = vi.fn<typeof globalThis.fetch>()
    try {
      for (const [flow, numbers] of [['F2', [1, 2]], ['F5', [3, 4]], ['F6', [5]]] as const) {
        const command = local('GitHub通知流', flow)
        expect(command.authentication).toBe('required')
        await expect(command.authPage?.verifyActor(browser)).resolves.toBe('1234')
        const entries = await command.read({ page: browser, args: {}, fetch })
        expect(entries).toEqual(numbers.map(number => ({
          id: `https://github.com/org/repo/issues/${number}`, title: `Alert ${number}`,
          url: `https://github.com/org/repo/issues/${number}`, publishedAt: '2026-11-05T00:00:00Z',
        })))
      }
      expect(goto.mock.calls.map(([url]) => url)).toEqual([
        'https://github.com/notifications', 'https://github.com/notifications?query=reason%3Amanual',
        'https://github.com/notifications?query=reason%3Amention', 'https://github.com/notifications?query=reason%3Areview-requested',
        'https://github.com/notifications?query=is%3Asaved',
      ])
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      dom.window.close()
    }
  })

  it('rejects switched GitHub accounts and pages without a verified inbox', async () => {
    const { browser, dom, goto, setActor, show } = githubPage()
    const command = local('GitHub通知流', 'F5')
    const read = () => command.read({ page: browser, args: {}, fetch: vi.fn() })
    try {
      setActor('5678')
      await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      goto.mockImplementationOnce(async (url) => { show(url, '5678', 'unexpected markup') })
      await expect(read()).rejects.toThrow('Invalid GitHub inbox')
      show('https://github.com/login', '', '')
      await expect(command.authPage?.verifyActor(browser)).resolves.toBeNull()
      await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('reads Outlook mailbox queries from the signed-in page', async () => {
    const inbox = local('Outlook.com', 'F2')
    await expect(inbox.read({ page: null, args: {}, fetch })).rejects.toThrow('Outlook mail requires a signed-in page')
    const fetchJson = vi.fn(async (..._args: Parameters<IPage['fetchJson']>) => ({ value: [
      { Id: 'm1', Subject: 'Newsletter', ReceivedDateTime: '2026-11-05T00:00:00Z', WebLink: 'https://outlook.live.com/mail/m1' },
      { Id: 'm2' },
    ] }))
    expect(await inbox.read({ page: page({ fetchJson }), args: {}, fetch })).toEqual([{
      id: 'm1', title: 'Newsletter', url: 'https://outlook.live.com/mail/m1', publishedAt: '2026-11-05T00:00:00Z',
    }])
    await expect(inbox.read({ page: page({ fetchJson: vi.fn(async () => ({})) }), args: {}, fetch })).rejects.toThrow('Invalid Outlook messages')
  })

  it('reads the Misskey home timeline with the page session token', async () => {
    const following = local('Misskey', 'F2')
    await expect(following.read({ page: null, args: {}, fetch })).rejects.toThrow('Misskey following timeline requires a signed-in page')
    const dom = new JSDOM('', { url: 'https://misskey.io/', runScripts: 'outside-only' })
    const browser = feedPageFixture({
      evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    })
    const provider = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ id: 'owner123' }))
      .mockResolvedValueOnce(Response.json([{ id: 'abc123', text: 'home', createdAt: '2026-11-05T00:00:00.000Z' }, { id: 'nope' }]))
      .mockResolvedValueOnce(Response.json({ id: 'another123' }))
    Reflect.set(dom.window, 'fetch', provider)
    const read = () => following.read({ page: browser, args: {}, fetch })
    try {
      await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      dom.window.localStorage.setItem('account', JSON.stringify({ id: 'owner123', token: 'fixturetoken' }))
      await expect(following.authPage?.verifyActor(browser)).resolves.toBe('owner123')
      await expect(read()).resolves.toEqual([{
        id: 'abc123', title: 'home', url: 'https://misskey.io/notes/abc123', publishedAt: '2026-11-05T00:00:00.000Z',
      }])
      expect(provider.mock.calls.map(([url]) => url)).toEqual(['/api/i', '/api/notes/timeline'])
      await expect(following.authPage?.verifyActor(browser)).rejects.toThrow('Misskey current account does not match')
    } finally {
      dom.window.close()
    }
  })

  it('reads archived revisions from every page of the connected account’s dataset favorites', async () => {
    const favorites = local('OpenXLab', 'F2')
    const verifier = favorites.authPage
    if (!verifier) throw new Error('Missing OpenXLab actor')
    const actorPage = (data: object) => page({ evaluate: vi.fn()
      .mockResolvedValueOnce('fixture-token')
      .mockResolvedValueOnce({ status: 200, headers: [], bytes: [...Buffer.from(JSON.stringify(data))] }),
    })
    await expect(verifier.verifyActor(actorPage({ success: true, data: null }))).resolves.toBeNull()
    await expect(verifier.verifyActor(actorPage({ success: true, data: { ssoUid: 'actor1' } }))).resolves.toBe('actor1')
    await expect(verifier.verifyActor(actorPage({ success: true, data: {} }))).rejects.toThrow('Invalid OpenXLab account identity')
    await expect(favorites.read({ page: null, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const browser = page({ evaluate: vi.fn(async () => 'fixture-token') })
    const firstPage = Array.from({ length: 10 }, (_, id) => ({ id, name: `OpenDataLab/Sample${id}` }))
    const later = { id: 11, name: 'OpenDataLab/Example', displayName: 'Example' }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { list: firstPage } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { list: [later, { id: 12, name: '../..' }] } }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    const revision = 'a'.repeat(64)
    const publicFetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (url) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      const slug = target.split(',').at(-1)
      return slug === 'Example'
        ? Response.json({ code: 0, data: { name: later.name, state: 'public', updatedAt: 1700000000000, publicCommit: revision } })
        : Response.json({ code: -20003, msg: { en: 'The requested dataset does not exist.' } })
    })
    expect(await favorites.read({ page: browser, args: {}, fetch: publicFetch, sessionFetch })).toEqual([
      { id: '11', title: 'Example', url: 'https://openxlab.org.cn/datasets/OpenDataLab/Example', revision, publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(publicFetch).toHaveBeenCalledTimes(11)
    expect(publicFetch).toHaveBeenLastCalledWith('https://openxlab.org.cn/datasets/api/v3/datasets/OpenDataLab,Example',
      { credentials: 'omit', headers: { accept: 'application/json' } })
    const favoriteHeaders: unknown = expect.objectContaining({ authorization: 'Bearer fixture-token' })
    for (const pageNo of [1, 2]) {
      expect(sessionFetch).toHaveBeenNthCalledWith(pageNo, 'https://openxlab.org.cn/gw/openxlab-user/user/favor', expect.objectContaining({
        method: 'POST', headers: favoriteHeaders,
        body: JSON.stringify({ dataType: 3, pageNo, pageSize: 10 }),
      }))
    }
    await expect(favorites.read({ page: browser, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockImplementation(async () => Response.json({ code: 0, data: { list: firstPage } }))
    await expect(favorites.read({ page: browser, args: {}, fetch: publicFetch, sessionFetch }))
      .rejects.toThrow('favorite pagination did not advance')
    sessionFetch.mockImplementation(async () => Response.json({ code: 0, data: { list: [later] } }))
    publicFetch.mockImplementation(async () => Response.json({ code: 0, data: { name: 'OpenDataLab/Different' } }))
    await expect(favorites.read({ page: browser, args: {}, fetch: publicFetch, sessionFetch }))
      .rejects.toThrow('returned a different dataset')
  })

  it('reads Pinterest home pins and rejects malformed responses', async () => {
    const home = local('Pinterest', 'F2')
    await expect(home.read({ page: null, args: {}, fetch })).rejects.toThrow('Pinterest feed requires a signed-in page')
    const pins = { resource_response: { data: { results: [{ id: '12', title: 'Pin' }, { id: '13' }] } } }
    const evaluate = vi.fn(async (_script: string) => pins)
    expect(await home.read({ page: page({ evaluate }), args: {}, fetch })).toEqual([{ id: '12', title: 'Pin', url: 'https://www.pinterest.com/pin/12/' }])
    expect(String(evaluate.mock.calls[0]?.[0])).toContain('UserHomefeedResource')
    await expect(home.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'missing csrf' })) }), args: {}, fetch })).rejects.toThrow('Pinterest session cookie is missing')
    await expect(home.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 401 })) }), args: {}, fetch })).rejects.toThrow('Pinterest returned HTTP 401')
    await expect(home.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'malformed' })) }), args: {}, fetch })).rejects.toThrow('Invalid Pinterest pins')
    await expect(home.read({ page: page({ evaluate: vi.fn(async () => ({ resource_response: {} })) }), args: {}, fetch })).rejects.toThrow('Invalid Pinterest pins')
  })
})
