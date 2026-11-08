import { expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: Parameters<typeof globalThis.fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a recorded request URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function command(flow: 'F3' | 'F4' | 'F5') {
  const selected = openCliFeedDescriptors.find(item => item.sourceName === 'Dcard')?.commands[flow]
  if (selected?.driver !== 'local' || selected.authentication !== 'anonymous') throw new Error('Missing Dcard public reader')
  return selected
}

const item = { id: 261901500, forumAlias: 'pet', title: ' One post ', createdAt: '2026-11-06T11:35:00.000Z', excerpt: ' A public excerpt ' }

it('collects the connected member’s native Following pages and rejects a switched account', async () => {
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Dcard')
  const flow = source?.commands.F2
  if (!source || flow?.driver !== 'local' || !flow.authPage) throw new Error('Missing Dcard Following reader')
  const origin = 'https://www.dcard.tw'
  const api = `${origin}/service/api/v2`
  const account = `${origin}/my/following`
  const dom = new JSDOM('', { url: account, runScripts: 'outside-only' })
  let owner = 73
  let switchOnPage = false
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe(origin)
    if (url.href === `${api}/me`) {
      expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error' })
      return Response.json({ id: owner })
    }
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error' })
    if (url.href === `${api}/subscribeFeeding/head`) return Response.json({ head: 'head/+1' })
    expect(url.pathname).toBe('/service/api/v2/subscribeFeeding/page')
    if (url.searchParams.get('pageKey') === 'head/+1') {
      return Response.json({ widgets: [{ post: item }, { dad: { post: { ...item, id: 2 } } }], nextKey: 'second?x=1' })
    }
    expect(url.searchParams.get('pageKey')).toBe('second?x=1')
    if (switchOnPage) owner = 74
    return Response.json({ widgets: [
      { post: item }, { post: { deleted: true } },
      { mercury: { post: { ...item, id: 261901507, forumAlias: null, personaUid: 'pudon' } } },
    ] })
  })
  Object.assign(dom.window, { fetch, AbortSignal, AbortController })
  const goto = vi.fn()
  const page = feedPageFixture({
    goto,
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    const accountKey = await feedPageActorKey(source.id, flow.authPage, page)
    if (!accountKey) throw new Error('Missing fixture account key')
    const timing = { signal: new AbortController().signal, timeoutMs: 5000, accountKey }
    await expect(runFeedCommand(source, flow, page, 30, 12000, undefined, timing)).resolves.toMatchObject([
      { id: '261901500', url: `${origin}/f/pet/p/261901500`, summary: 'A public excerpt' },
      { id: '261901507', url: `${origin}/@pudon/post/261901507` },
    ])
    expect(goto).toHaveBeenCalledWith(account)
    switchOnPage = true
    await expect(runFeedCommand(source, flow, page, 30, 12000, undefined, timing)).rejects.toThrow('Platform sign-in required')
  } finally {
    dom.window.close()
  }
})

it('reads the exact selected Dcard board in native order with canonical post identities', async () => {
  const read = command('F3').read
  const fetch = vi.fn<typeof globalThis.fetch>()
  const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([item, { ...item, title: 'Duplicate' }]))
  const context = { page: null, args: { board: 'pet' }, fetch, sessionFetch }
  await expect(read(context)).resolves.toEqual([{
    id: '261901500', title: 'One post', url: 'https://www.dcard.tw/f/pet/p/261901500', publishedAt: item.createdAt, summary: 'A public excerpt',
  }])
  expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://www.dcard.tw/service/api/v2/forums/pet/posts?popular=false&limit=30')
  expect(fetch).not.toHaveBeenCalled()
  sessionFetch.mockResolvedValueOnce(Response.json([{ ...item, forumAlias: 'another-board' }]))
  await expect(read(context)).rejects.toThrow('Invalid Dcard post identity')
  await expect(read({ ...context, args: { board: '../pet' } })).rejects.toThrow('Invalid Dcard board')
})

it('uses the site-wide popular endpoint and surfaces a provider denial', async () => {
  const read = command('F4').read
  const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json([item, { ...item, id: 261901507, forumAlias: 'funny' }]))
  const context = { page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>(), sessionFetch }
  await expect(read(context)).resolves.toMatchObject([{ id: '261901500' }, { id: '261901507' }])
  expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://www.dcard.tw/service/api/v2/posts?popular=true&limit=30')
  sessionFetch.mockResolvedValueOnce(new Response('Sorry, you have been blocked', { status: 403 }))
  await expect(read(context)).rejects.toThrow('HTTP 403')
})

it('reads only titles linked to the selected public Dcard creator wall', async () => {
  const dom = new JSDOM(`<title>科普神通 (@pudon) | Dcard</title><h2>@pudon</h2>
    <a href="/%40pudon/post/258400544"><h2>小學同學</h2></a>
    <a href="/@another/post/258400545"><h2>Different creator</h2></a>
    <h2><a href="/@pudon/post/258400546">Another post</a></h2>
    <a href="/f/pet/p/258400547"><h2>Board post</h2></a>`, {
    url: 'https://www.dcard.tw/@pudon', runScripts: 'outside-only',
  })
  const goto = vi.fn()
  const page = feedPageFixture({
    goto,
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    const read = command('F5').read
    const context = { page, args: { account: 'https://www.dcard.tw/%40pudon/' }, fetch: vi.fn<typeof globalThis.fetch>() }
    await expect(read(context)).resolves.toEqual([
      { id: '258400544', title: '小學同學', url: 'https://www.dcard.tw/@pudon/post/258400544' },
      { id: '258400546', title: 'Another post', url: 'https://www.dcard.tw/@pudon/post/258400546' },
    ])
    expect(goto).toHaveBeenCalledWith('https://www.dcard.tw/@pudon')
    await expect(read({ ...context, args: { account: 'https://www.dcard.tw.example/@pudon' } }))
      .rejects.toThrow('Dcard requires a public creator handle or profile URL')
    dom.window.document.querySelectorAll('a').forEach((link) => { link.remove() })
    await expect(read(context)).rejects.toThrow('Dcard creator wall posts unavailable')
    await expect(read({ ...context, args: { account: '@another' } })).rejects.toThrow('Dcard returned a different creator profile')
  } finally {
    dom.window.close()
  }
})
