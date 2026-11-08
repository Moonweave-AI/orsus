import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageActorKey } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestAddress(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const home = 'https://brunch.co.kr/feed'
const roster = 'https://api.brunch.co.kr/v2/subscription/user/@@7HEL/writers'

function descriptor() {
  const source = openCliFeedDescriptors.find(item => item.sourceName === 'Kakao Brunchstory')
  const command = source?.commands.F2
  if (!source || command?.driver !== 'local' || !command.authPage) throw new Error('Missing Brunchstory follow feed')
  return { source, command, actor: command.authPage }
}

function signedInFixture(fetch: typeof globalThis.fetch, replacement = '7HEL') {
  const dom = new JSDOM('<script id="USER_DATA" type="application/json">{"userId":"7HEL"}</script>', { url: home, runScripts: 'outside-only' })
  Object.assign(dom.window, { fetch, AbortController, AbortSignal })
  const goto = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => {
    const script = dom.window.document.getElementById('USER_DATA')
    if (!script) throw new Error('Missing Brunchstory account fixture')
    script.textContent = JSON.stringify({ userId: replacement })
  })
  const page = feedPageFixture({
    goto,
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  return { page, goto, dispose: () => { dom.window.close() } }
}

function writers(list: unknown[], moreList: boolean) {
  return Response.json({ code: 200, data: { list, moreList } })
}

function rss(owner: string, article: string, published: string, summary?: string) {
  return new Response(`<rss version="2.0"><channel><link>https://brunch.co.kr/@@${owner}</link>
    <item><title>${article}</title><link>https://brunch.co.kr/@@${owner}/${article}</link><pubDate>${published}</pubDate>
    ${summary === undefined ? '' : `<description><![CDATA[${summary}]]></description>`}</item></channel></rss>`,
  { headers: { 'content-type': 'text/xml;charset=utf-8' } })
}

it('collects newer public articles first from writers on the current account’s native paginated roster', async () => {
  const { source, command, actor } = descriptor()
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(writers([{ userId: 'chyR', author: true, myWriter: true, subscribeNo: 10845729 }], true))
    .mockResolvedValueOnce(writers([{ userId: 'bNWD', author: true, myWriter: true, subscribeNo: 10841676 }], false))
    .mockResolvedValueOnce(rss('chyR', '184', 'Thu, 05 Nov 2026 09:00:00 GMT'))
    .mockResolvedValueOnce(rss('bNWD', '84', 'Fri, 06 Nov 2026 09:00:00 GMT',
      '<p>Writer’s &ldquo;latest&rdquo; excerpt</p><script>Hidden</script><img src="https://elsewhere.example/pixel">'))
  const fixture = signedInFixture(fetch)
  try {
    const accountKey = await feedPageActorKey(source.id, actor, fixture.page)
    if (!accountKey) throw new Error('Missing Brunchstory account key')
    await expect(runFeedCommand(source, command, fixture.page, 25, 10000, undefined,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey })).resolves.toEqual([
      { id: 'bNWD/84', title: '84', url: 'https://brunch.co.kr/@@bNWD/84', publishedAt: '2026-11-06T09:00:00.000Z',
        summary: 'Writer’s “latest” excerpt' },
      { id: 'chyR/184', title: '184', url: 'https://brunch.co.kr/@@chyR/184', publishedAt: '2026-11-05T09:00:00.000Z' },
    ])
    expect(fetch.mock.calls.map(([url]) => requestAddress(url))).toEqual([
      `${roster}?listSize=30&subscribeNo=0&direction=down`, `${roster}?listSize=30&subscribeNo=10845729&direction=down`,
      'https://brunch.co.kr/rss/@@chyR', 'https://brunch.co.kr/rss/@@bNWD',
    ])
    expect(fixture.goto.mock.calls).toEqual([[home], [home]])
  } finally {
    fixture.dispose()
  }
})

it('includes public updates from followed writers beyond the fifth membership', async () => {
  const { source, command, actor } = descriptor()
  const identities = ['chyR', 'bNWD', '2hCT', '3srj', 'gt8v', 'Q8aL']
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    const url = new URL(requestAddress(input))
    if (url.origin === 'https://api.brunch.co.kr') {
      return writers(identities.map((userId, index) => ({ userId, author: true, myWriter: true, subscribeNo: 10845729 - index })), false)
    }
    const writer = url.pathname.split('@@')[1]
    if (!writer) throw new Error('Expected a Brunchstory RSS URL')
    return rss(writer, '184', 'Fri, 06 Nov 2026 09:00:00 GMT')
  })
  const fixture = signedInFixture(fetch)
  try {
    const accountKey = await feedPageActorKey(source.id, actor, fixture.page)
    if (!accountKey) throw new Error('Missing Brunchstory account key')
    const result = await runFeedCommand(source, command, fixture.page, 25, 10000, undefined,
      { signal: new AbortController().signal, timeoutMs: 5000, accountKey })
    expect(result.map(item => item.id)).toEqual(identities.map(writer => `${writer}/184`))
  } finally {
    fixture.dispose()
  }
})

it('discards the result when the account or the selected RSS writer differs', async () => {
  const { source, command, actor } = descriptor()
  const cases = [
    { replacement: 'another', writer: 'chyR', followed: true, error: 'Platform sign-in required' },
    { replacement: '7HEL', writer: 'bNWD', followed: true, error: 'Invalid Brunchstory RSS writer identity' },
    { replacement: '7HEL', writer: 'chyR', followed: false, error: 'Invalid Brunchstory followed writer' },
  ]
  for (const { replacement, writer, followed, error } of cases) {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(writers([{ userId: 'chyR', author: true, myWriter: followed, subscribeNo: 10845729 }], false))
      .mockResolvedValueOnce(rss(writer, '184', 'Thu, 05 Nov 2026 09:00:00 GMT'))
    const fixture = signedInFixture(fetch, replacement)
    try {
      const accountKey = await feedPageActorKey(source.id, actor, fixture.page)
      if (!accountKey) throw new Error('Missing Brunchstory account key')
      await expect(runFeedCommand(source, command, fixture.page, 25, 10000, undefined,
        { signal: new AbortController().signal, timeoutMs: 5000, accountKey })).rejects.toThrow(error)
      if (!followed) expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      fixture.dispose()
    }
  }
})
