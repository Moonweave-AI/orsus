/** Signed-in Plurk collection through the Desktop browser command. */
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const home = 'https://www.plurk.com/m/'
const date = '2026-11-06T09:00:00.000Z'

function fixture(fetch: typeof globalThis.fetch) {
  const dom = new JSDOM('', { url: home, runScripts: 'outside-only' })
  Object.assign(dom.window, { fetch, AbortController, AbortSignal })
  const page = feedPageFixture({
    goto: vi.fn(),
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  return { page, dispose: () => { dom.window.close() } }
}

function descriptor() {
  const source = openCliFeedDescriptors.find(row => row.sourceName === 'Plurk')
  const command = source?.commands.F2
  if (!source || command?.driver !== 'local' || !command.authPage) throw new Error('Missing Plurk follow reader')
  return { source, command, actor: command.authPage }
}

function api(switchAccount: boolean) {
  let checks = 0
  const post = { owner_id: 7, user_id: 7, plurk_id: 10, content_raw: 'Followed post\nText', posted: date }
  return vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(init?.method).toBe('POST')
    if (url.pathname === '/api/sessions/user/get') {
      checks++
      return Response.json({ success: true, result: { id: switchAccount && checks >= 4 ? 9 : 8, token: 'fixture-form-token' } })
    }
    if (url.pathname === '/api/follows/get') {
      expect(await new Response(init?.body).json()).toEqual({ offset: 0, limit: 40 })
      return Response.json({ success: true, result: [{ id: 7 }] })
    }
    expect(url.pathname).toBe('/api/timeline/get')
    expect(await new Response(init?.body).json()).toEqual({ filter: 'all', limit: 20, form_token: 'fixture-form-token' })
    return Response.json({ success: true, result: { plurks: [post,
      { ...post, owner_id: 8, user_id: 8, plurk_id: 11, content_raw: 'Own post' },
      { ...post, owner_id: 9, user_id: 9, plurk_id: 12, content_raw: 'Unfollowed post' },
      { ...post, replurker_id: 7, plurk_id: 13, content_raw: 'Repost' },
    ] } })
  })
}

it('returns original posts by followed accounts and drops output after an account switch', async () => {
  const { source, command, actor } = descriptor()
  for (const switchAccount of [false, true]) {
    const { page, dispose } = fixture(api(switchAccount))
    try {
      const accountKey = await feedPageActorKey(source.id, actor, page)
      if (!accountKey) throw new Error('Missing Plurk account key')
      const result = runFeedCommand(source, command, page, 20, 10000, undefined,
        { signal: new AbortController().signal, timeoutMs: 5000, accountKey })
      if (switchAccount) await expect(result).rejects.toThrow('Platform sign-in required')
      else await expect(result).resolves.toEqual([{ id: '10', url: 'https://www.plurk.com/p/a',
        title: 'Followed post', publishedAt: date, content: { text: 'Followed post\nText', format: 'text' } }])
    } finally { dispose() }
  }
})

it('does not assign an actor to the native signed-out response', async () => {
  const { source, actor } = descriptor()
  const { page, dispose } = fixture(async () => Response.json({
    success: false, reason: 'logged-in-required', description: 'This endpoint required authentication.',
  }))
  try { await expect(feedPageActorKey(source.id, actor, page)).resolves.toBeNull() } finally { dispose() }
})

it('checks followees and posts on later native pages before returning the snapshot', async () => {
  const { command } = descriptor()
  const ok = (result: unknown) => Response.json({ success: true, result })
  const filler = Array.from({ length: 20 }, (_, i) => ({
    owner_id: 9, user_id: 9, plurk_id: 100 + i, content_raw: 'Unfollowed post',
    posted: new Date(Date.parse(date) + (20 - i) * 1000).toISOString(),
  }))
  const followees = Array.from({ length: 80 }, (_, i) => ({ id: 100 + i }))
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname
    if (path === '/api/sessions/user/get') return ok({ id: 8, token: 'fixture-form-token' })
    if (typeof init?.body !== 'string') throw new Error('Expected a Plurk JSON request body')
    const args: unknown = JSON.parse(init.body)
    if (!args || typeof args !== 'object') throw new Error('Expected Plurk request fields')
    const offset = 'offset' in args ? args.offset : undefined
    if (path === '/api/follows/get') {
      if (typeof offset !== 'number') throw new Error('Expected a numeric Plurk following offset')
      return ok(offset === 80 ? [{ id: 7 }] : followees.slice(offset, offset + 40))
    }
    expect(path).toBe('/api/timeline/get')
    if (offset === undefined) return ok({ plurks: filler })
    expect(offset).toBe(filler.at(-1)?.posted)
    return ok({ plurks: [{ owner_id: 7, user_id: 7, plurk_id: 10, content_raw: 'From page two', posted: date }] })
  })
  const { page, dispose } = fixture(fetcher)
  try {
    await expect(command.read({ page, sessionFetch: fetcher, fetch: fetcher, args: {} })).resolves.toMatchObject([
      { id: '10', url: 'https://www.plurk.com/p/a', content: 'From page two' },
    ])
    expect(fetcher).toHaveBeenCalledTimes(7)
  } finally { dispose() }
})
