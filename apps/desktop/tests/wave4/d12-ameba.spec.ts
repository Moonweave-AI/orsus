import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const home = 'https://www.ameba.jp/home'
const checklist = 'https://www.ameba.jp/_api/home_desktop/checklist'
const entry = {
  amebaId: 'writer', entryUrl: 'https://ameblo.jp/writer/entry-12983099026.html?source=home',
  entryTitle: ' Followed article ', entryPublishedDatetime: '2026-11-03T12:00:00+09:00', entryBody: 'Private body',
}
const otherEntry = { ...entry, entryUrl: 'https://ameblo.jp/writer/entry-12983099028.html', entryTitle: 'Older article' }

function bootstrap(amebaId: string | null) {
  const body = `<script>window.__STATE__=${JSON.stringify({ loginInfo: amebaId === null
    ? { isAuthenticated: false } : { isAuthenticated: true, user: { amebaId } } })}</script>`
  return Object.defineProperty(new Response(body), 'url', { value: amebaId === null ? 'https://www.ameba.jp/?redirect_path=%252Fhome' : home })
}

function command() {
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Ameba Blog')
  const selected = source?.commands.F2
  if (!source || selected?.driver !== 'local' || !selected.authPage) throw new Error('Missing Ameba follow feed')
  return { source, selected, probe: selected.authPage }
}

function pageFixture(fetch: typeof globalThis.fetch) {
  const dom = new JSDOM('', { url: home, runScripts: 'outside-only' })
  Object.assign(dom.window, { fetch, TextDecoder, AbortController, AbortSignal })
  const page = feedPageFixture({
    goto: vi.fn(),
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  return { page, dispose: () => { dom.window.close() } }
}

it('uses the registered Ameba follow feed, keeping provider order and discarding ads and recommendations', async () => {
  const { source, selected, probe } = command()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(bootstrap('owner')).mockResolvedValueOnce(bootstrap('owner'))
    .mockResolvedValueOnce(Response.json({ data: {
      checklist: [entry, { ad: true, entryUrl: 'https://ads.example/' }], nextCursor: 'next/+?=&', recommends: [otherEntry],
    } }))
    .mockResolvedValueOnce(Response.json({ data: { checklist: [entry, otherEntry], nextCursor: 'more' } }))
    .mockResolvedValueOnce(bootstrap('owner'))
  const fixture = pageFixture(fetch)
  try {
    const key = await feedPageActorKey(source.id, probe, fixture.page)
    if (!key) throw new Error('Missing account key')
    await expect(runFeedCommand(source, selected, fixture.page, 25, 10000, undefined,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })).resolves.toEqual([
      { id: '12983099026', title: 'Followed article', url: 'https://ameblo.jp/writer/entry-12983099026.html', publishedAt: '2026-11-03T03:00:00.000Z' },
      { id: '12983099028', title: 'Older article', url: 'https://ameblo.jp/writer/entry-12983099028.html', publishedAt: '2026-11-03T03:00:00.000Z' },
    ])
    expect(fetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      home, home, checklist, `${checklist}?cursor=next%2F%2B%3F%3D%26`, home,
    ])
  } finally {
    fixture.dispose()
  }
})

it('does not return captured rows if the signed-in account changes during collection', async () => {
  const { source, selected, probe } = command()
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(bootstrap('owner'))
    .mockResolvedValueOnce(bootstrap('owner')).mockResolvedValueOnce(Response.json({ data: { checklist: [entry] } }))
    .mockResolvedValueOnce(bootstrap('different-owner'))
  const fixture = pageFixture(fetch)
  try {
    const key = await feedPageActorKey(source.id, probe, fixture.page)
    if (!key) throw new Error('Missing account key')
    await expect(runFeedCommand(source, selected, fixture.page, 25, 10000, undefined,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey: key })).rejects.toThrow('Platform sign-in required')
  } finally {
    fixture.dispose()
  }
})

it('distinguishes signed-out, genuine empty, invalid article, and a failed second page', async () => {
  const { source, selected, probe } = command()
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(bootstrap(null))
  const fixture = pageFixture(fetch)
  try {
    await expect(feedPageActorKey(source.id, probe, fixture.page)).resolves.toBeNull()
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
    const context = { args: {}, page: fixture.page, fetch, sessionFetch }
    sessionFetch.mockResolvedValueOnce(Response.json({ data: { checklist: [], nextCursor: null, recommends: [entry] } }))
    await expect(selected.read(context)).resolves.toEqual([])
    sessionFetch.mockResolvedValueOnce(Response.json({ data: { checklist: [{ ...entry, amebaId: 'different-writer' }] } }))
    await expect(selected.read(context)).rejects.toThrow('Invalid Ameba followed article identity')
    sessionFetch.mockResolvedValueOnce(Response.json({ data: { checklist: [entry], nextCursor: 'next' } }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(selected.read(context)).rejects.toThrow('Platform sign-in required')
  } finally {
    fixture.dispose()
  }
})
