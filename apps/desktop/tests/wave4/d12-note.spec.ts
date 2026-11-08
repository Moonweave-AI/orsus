import { expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { noteMagazineFeed } from '../../src/feed-sources/wave4/d12-note.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const magazine = 'https://note.com/owner/m/m1861fae39074'
const currentUser = { data: { id: 120 } }
const articles = {
  data: {
    key: 'm1861fae39074', status: 'private', is_my_magazine: true, user: { id: 120, urlname: 'owner' },
    notes: [{
      key: 'na67d2a52f9db', name: 'Saved article', status: 'published', price: 300, body: 'Hidden body',
      publish_at: '2026-10-20T11:00:00.000+09:00', user: { urlname: 'writer' },
    }],
  },
}

function command() {
  const selected = noteMagazineFeed.commands.F6
  if (selected?.driver !== 'local' || !selected.input || !selected.authCookies?.verifyActor) throw new Error('Missing note.com reader')
  return { ...selected, input: selected.input, verify: selected.authCookies.verifyActor }
}

it('retains metadata for the selected private magazine only after verifying its owner', async () => {
  const { input, verify, read } = command()
  expect(new RegExp(`^(?:${input.pattern})$`).test(magazine)).toBe(true)
  const fetch = vi.fn<typeof globalThis.fetch>()
  const sessionFetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(currentUser))
    .mockResolvedValueOnce(Response.json(articles))
    .mockResolvedValueOnce(Response.json(currentUser))
  expect(await read({ args: { magazine }, page: null, fetch, sessionFetch })).toEqual([{
    id: 'na67d2a52f9db', title: 'Saved article', url: 'https://note.com/writer/n/na67d2a52f9db', publishedAt: '2026-10-20T11:00:00.000+09:00',
  }])
  expect(sessionFetch.mock.calls.map(([url]) => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url)).toEqual([
    'https://note.com/api/v2/current_user', 'https://note.com/api/v1/magazines/m1861fae39074/notes?page=1',
    'https://note.com/api/v2/current_user',
  ])
  expect(fetch).not.toHaveBeenCalled()
  await expect(verify(async () => Response.json(currentUser), noteMagazineFeed.origin)).resolves.toBe('120')
})

it('fails closed for sign-out, different owners, public magazines, and unrecognized URLs', async () => {
  const { read } = command()
  const fetch = vi.fn<typeof globalThis.fetch>()
  const sessionFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(null, { status: 401 }))
  const context = { args: { magazine }, page: null, fetch, sessionFetch }
  await expect(read(context)).rejects.toThrow('Platform sign-in required')
  expect(sessionFetch).toHaveBeenCalledTimes(1)
  for (const override of [{ user: { id: 121, urlname: 'owner' } }, { status: 'public' }, { is_my_magazine: false }]) {
    sessionFetch.mockResolvedValueOnce(Response.json(currentUser))
      .mockResolvedValueOnce(Response.json({ data: { ...articles.data, ...override } }))
    await expect(read(context)).rejects.toThrow('different or non-owned private magazine')
  }
  sessionFetch.mockClear()
  await expect(read({ ...context, args: { magazine: 'https://elsewhere.test/owner/m/m1861fae39074' } })).rejects.toThrow('Invalid note.com magazine URL')
  expect(sessionFetch).not.toHaveBeenCalled()
  sessionFetch.mockResolvedValueOnce(Response.json(currentUser))
    .mockResolvedValueOnce(Response.json({ data: { ...articles.data, notes: [] } }))
    .mockResolvedValueOnce(Response.json(currentUser))
  await expect(read(context)).resolves.toEqual([])
})

it('reads only the verified account’s native Recently Viewed context', async () => {
  const { input, read } = command()
  const history = 'https://note.com/notes/viewed'
  expect(new RegExp(`^(?:${input.pattern})$`).test(history)).toBe(true)
  const fetch = vi.fn<typeof globalThis.fetch>()
  const article = articles.data.notes[0]
  const sessionFetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(currentUser))
    .mockResolvedValueOnce(Response.json({ data: { sections: [{ notes: [article, article] }] } }))
    .mockResolvedValueOnce(Response.json(currentUser))
  await expect(read({ args: { magazine: history }, page: null, fetch, sessionFetch })).resolves.toEqual([{
    id: 'na67d2a52f9db', title: 'Saved article', url: 'https://note.com/writer/n/na67d2a52f9db', publishedAt: '2026-10-20T11:00:00.000+09:00',
  }])
  expect(sessionFetch.mock.calls.map(([url]) => typeof url === 'string' ? url : url instanceof URL ? url.href : url.url)).toEqual([
    'https://note.com/api/v2/current_user', 'https://note.com/api/v3/mkit_layouts/json?context=note_list_recently_viewed_note&page=1',
    'https://note.com/api/v2/current_user',
  ])
  sessionFetch.mockResolvedValueOnce(Response.json(currentUser)).mockResolvedValueOnce(Response.json({ data: { sections: [] } }))
    .mockResolvedValueOnce(Response.json(currentUser))
  await expect(read({ args: { magazine: history }, page: null, fetch, sessionFetch })).resolves.toEqual([])
  sessionFetch.mockResolvedValueOnce(Response.json(currentUser)).mockResolvedValueOnce(Response.json({ data: { articles: [] } }))
  await expect(read({ args: { magazine: history }, page: null, fetch, sessionFetch })).rejects.toThrow('Invalid note.com viewing history')
  sessionFetch.mockResolvedValueOnce(Response.json(currentUser))
    .mockResolvedValueOnce(Response.json({ data: { sections: [{ notes: [article] }] } }))
    .mockResolvedValueOnce(Response.json({ data: { id: 121 } }))
  await expect(read({ args: { magazine: history }, page: null, fetch, sessionFetch })).rejects.toThrow('Platform sign-in required')
})

it('opens the same note.com article selected by native search and respects the provider read permission', async () => {
  const search = noteMagazineFeed.search?.command
  const detail = noteMagazineFeed.detail?.command
  if (search?.driver !== 'local' || detail?.driver !== 'local') throw new Error('Missing note.com native readers')
  const saved = articles.data.notes[0]
  if (!saved) throw new Error('Missing note.com article fixture')
  const url = `https://note.com/writer/n/${saved.key}`
  const searchUrl = 'https://note.com/search?q=%E6%97%85%E8%A1%8C&context=note'
  const dom = new JSDOM(`<main id="main-content"><h1>「旅行」の検索結果</h1><div aria-label="検索結果の並び順"></div>
    <a aria-label="Saved article" title="Saved article" href="${url}"></a>
    <a aria-label="Outside" title="Outside" href="https://elsewhere.test/writer/n/${saved.key}"></a></main>`, {
    url: searchUrl, runScripts: 'outside-only',
  })
  const goto = vi.fn()
  const page = feedPageFixture({
    goto,
    evaluate: vi.fn((fn: (...args: never[]) => unknown, ...args: unknown[]) =>
      dom.window.eval(`(${fn.toString()})(...${JSON.stringify(args)})`)),
  })
  try {
    const items = await search.read({ args: { query: '旅行' }, page, fetch: vi.fn() })
    expect(goto).toHaveBeenCalledWith(searchUrl)
    expect(items).toEqual([{ id: saved.key, title: saved.name, url }])
    const row = { ...saved, is_published: true, can_read: true, body: '<p>Public body</p>', description: 'Preview' }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ data: row }))
      .mockResolvedValueOnce(Response.json({ data: { ...row, can_read: false } }))
      .mockResolvedValueOnce(Response.json({ data: { ...row, user: { urlname: 'other' } } }))
    const read = () => detail.read({ args: { url }, page: null, fetch })
    await expect(read()).resolves.toMatchObject([{ id: saved.key, url, content: { text: '<p>Public body</p>', format: 'html' } }])
    await expect(read()).resolves.toEqual([{ id: saved.key, title: saved.name, url,
      publishedAt: saved.publish_at, summary: 'Preview' }])
    await expect(read()).rejects.toThrow('different or unpublished article')
    expect(fetch.mock.calls.map(([address]) => typeof address === 'string' ? address : address instanceof URL ? address.href : address.url)).toEqual(Array(3).fill(`https://note.com/api/v3/notes/${saved.key}`))
  } finally {
    dom.window.close()
  }
})
