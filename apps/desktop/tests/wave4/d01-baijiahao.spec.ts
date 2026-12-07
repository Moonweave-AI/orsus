import type { IPage } from '@jackwener/opencli/types'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { describe, expect, it, vi } from 'vitest'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { wave4D01Feeds } from '../../src/feed-sources/wave4/d01.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(value: unknown): string {
  if (!(value instanceof URLSearchParams)) throw new Error('Expected a form request body')
  return value.toString()
}

const reader = 'https://mbd.baidu.com/webpage'
const account = `${reader}?action=icard&type=subscribe&channel=wise_home`
const drawer = `${reader}?action=personaljump&type=subscribe&jump=sub&from=pc_home_page`
const drawerHtml = '<script>window.__DATA__= {"from":"self"},window.pageSource="fanslist"</script>'
const creator = 'https://author.baidu.com/home/'
const ukPrefix = '33Dc1V69NuEu90ORFMS4Nw_'
const id = '1880806176987642443'

const source = wave4D01Feeds.find(source => source.sourceName === '百度百家号')
const command = source?.commands.F2
if (!source || command?.driver !== 'local' || !command.authPage) throw new Error('Missing Baijiahao following')

function followPage(pn: string, more: string, ids: string[], count: string, next?: string) {
  return { errno: '0', data: {
    from: 'self', limit: '20', pn, sub_num: count, has_more: more, last_query_time: '1766370963', next_page: next,
    follow_list: { modify: ids.map(id => ({ id: `media_${id}`, type: 'media', third_id: id })), delete: [] },
    recommend: { list: [{ id: 'media_77', type: 'media', third_id: '77' }] },
  } }
}

function publishedArticle(id: string, title: string, publishedAt: string) {
  return { showstatus: 'publish', itemData: {
    type: 'news', shoubai_c_articleid: id, title, url: `https://baijiahao.baidu.com/s?id=${id}`, publish_at: publishedAt,
  } }
}

function creatorHtml(id: string) {
  const state = {
    host: 'https://mbd.baidu.com', staticMap: { timestamp: 4106601163 },
    user: { bjh_id: id, uk: ukPrefix + id, tabs: [{ id: 'main' }, { id: 'article' }] },
  }
  return `<div id=app data-version="20261028145235"></div><script>window.runtime= ${JSON.stringify(state)},window.runtime.pageType="ugcbjh";</script>`
}

function session(...pages: ReturnType<typeof followPage>[]) {
  return vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = requestUrl(input)
    if (url === drawer) return new Response(drawerHtml)
    return url.startsWith(creator) ? new Response(creatorHtml(url.slice(creator.length))) : Response.json(pages.shift())
  })
}

function browser(updates: ReadonlyMap<string, unknown[]>, options: {
  finalActor?: number
  wrongCreator?: boolean
  badCallback?: boolean
  challenge?: boolean
  wireRoster?: ReturnType<typeof followPage>
} = {}) {
  let url = account
  let accountReads = 0
  let articleRequest: { href: string; callback: string } | undefined
  const evaluate = vi.fn(async (_fn: unknown,
    arg?: string | { url: string; method: string; body: number[] } | { href: string; callback: string }) => {
    if (arg && typeof arg !== 'string') {
      if ('href' in arg) {
        const request = new URL(arg.href)
        expect(request.searchParams.get('Tenger-Mhor')).toBe('4106601163')
        expect(request.searchParams.get('otherext')).toBe('h5_20261028145235')
        articleRequest = arg
        return undefined
      }
      if (arg.url === drawer) {
        expect(arg.method).toBe('GET')
        expect(url).toBe(account)
        return { status: 200, headers: [['content-type', 'text/html']], bytes: [...Buffer.from(drawerHtml)] }
      }
      if (arg.url.startsWith(creator)) {
        expect(arg.method).toBe('GET')
        expect(url).toBe(creator.slice(0, -1))
        return { status: 200, headers: [['content-type', 'text/html']], bytes: [...Buffer.from(creatorHtml(arg.url.slice(creator.length)))] }
      }
      expect(arg.url).toBe(`${reader}?type=subscribe&action=personaljumpsublist&uk=`)
      expect(arg.method).toBe('POST')
      expect(new URLSearchParams(Buffer.from(arg.body).toString()).get('data[pn]')).toBe('0')
      return { status: 200, headers: [['content-type', 'application/json']], bytes: [...Buffer.from(JSON.stringify(options.wireRoster))] }
    }
    if (arg === 'https://mbd.baidu.com' || arg === 'https://author.baidu.com') return new URL(url).origin === arg
    if (arg === account) return ++accountReads > 1 ? options.finalActor ?? 41 : 41
    throw new Error('Unexpected Baijiahao page evaluation')
  }) as IPage['evaluate']
  const page: Partial<IPage> = {
    evaluate,
    goto: vi.fn(async (href: string) => { url = href }),
    startNetworkCapture: vi.fn(async () => true),
    readNetworkCapture: async () => {
      if (!articleRequest) throw new Error('Missing Baijiahao article request')
      const { href, callback } = articleRequest
      const uk = new URL(href).searchParams.get('uk') ?? ''
      return [{
        captureComplete: true, method: 'GET', responseStatus: 200, url: href,
        responseContentType: 'application/x-javascript', responseBodyTruncated: false,
        responsePreview: `${options.badCallback ? '__jsonpWrong' : callback}(${JSON.stringify({ errno: '0', data: {
          author_uk: options.wrongCreator ? 'differentUk' : uk, list: updates.get(uk.slice(ukPrefix.length)) ?? [],
          ...(options.challenge && { foe: { is_need_foe: true } }),
        } })})`,
      }]
    },
  }
  return page as IPage
}

describe('Baijiahao followed creator articles', () => {
  it('retains same-ID articles through the registered account-scoped Desktop command', async () => {
    const page = browser(new Map([['1590914493201068', [publishedArticle(id, '公告｜个人创作者收益结算主体变更通知', '1793676553')]]]), {
      wireRoster: followPage('0', '0', ['1590914493201068'], '1'),
    })
    const accountKey = await feedPageActorKey(source.id, command.authPage!, page)
    if (!accountKey) throw new Error('Missing fixture reader identity')
    const timing = { signal: new AbortController().signal, timeoutMs: 1000, accountKey }
    const items = await runFeedCommand(source, command, page, 20, 16384, undefined, timing)
    expect(items).toMatchObject([
      { id, url: `https://baijiahao.baidu.com/s?id=${id}` },
    ])
    const collection = new FeedCollection(16384)
    collection.retain(source.id, 'F2', undefined, { status: 'ok', fetchedAt: '2026-11-06T13:00:00.000Z', items: [...items] }, accountKey)
    const visible = collection.snapshots().filter(entry => entry.accountKey === accountKey)
    const search = { mode: 'collected', source: source.id, flow: 'F2', query: '创作者' } as const
    const matches = collection.search(search, visible)
    const ref = matches.status === 'ok' && matches.items[0]?.ref
    if (!ref) throw new Error('Missing retained Baijiahao article')
    expect(collection.lookup(ref, visible)?.result.hit.item).toMatchObject({ id, url: `https://baijiahao.baidu.com/s?id=${id}` })
    expect(collection.lookup(ref, [])).toBeUndefined()
    await expect(runFeedCommand(source, command, page, 20, 16384, undefined, { ...timing, accountKey: 'f'.repeat(64) }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('uses the native continuation and visits followed creators from later pages before sorting articles', async () => {
    const page = browser(new Map([
      ['101', [publishedArticle('11', 'Older article', '1790075933')]],
      ['103', [publishedArticle(id, 'New article', '1793676553')]],
    ]))
    const sessionFetch = session(followPage('0', '1', ['101', '102'], '3', '2'), followPage('2', '0', ['103'], '3'))
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).resolves.toMatchObject([
      { id, title: 'New article', url: `https://baijiahao.baidu.com/s?id=${id}` }, { id: '11', title: 'Older article' },
    ])
    expect(sessionFetch.mock.calls[0]?.[0]).toBe(drawer)
    expect(sessionFetch.mock.calls.slice(1, 3).map(([url, init]) => [url, requestBody(init?.body)])).toEqual([
      [`${reader}?type=subscribe&action=personaljumpsublist&uk=`, 'data%5Blimit%5D=20&data%5Bpn%5D=0&data%5Blast_query_time%5D=0'],
      [`${reader}?type=subscribe&action=personaljumpsublist&uk=`, 'data%5Blimit%5D=20&data%5Bpn%5D=2&data%5Blast_query_time%5D=1766370963'],
    ])
    expect(sessionFetch.mock.calls.slice(3).map(([url]) => url)).toEqual(['101', '102', '103'].map(id => creator + id))
    expect(vi.spyOn(page, 'goto').mock.calls.map(([url]) => url)).toEqual([creator.slice(0, -1), account])
  })

  it('returns no updates when the complete roster only contains creators without published articles', async () => {
    const page = browser(new Map([['101', [{ showstatus: 'publish', itemData: { type: 'video' } }]]]))
    const sessionFetch = session(followPage('0', '0', ['101'], '1'))
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).resolves.toEqual([])
  })

  it('rejects a public roster, repeated or incomplete pagination, and a changed reader', async () => {
    const page = browser(new Map(), { finalActor: 42 })
    const publicRoster = followPage('0', '0', ['101'], '1')
    publicRoster.data.from = 'ta'
    const sessionFetch = session(publicRoster, followPage('0', '1', ['101'], '2', '0'),
      followPage('0', '0', ['101'], '2'), followPage('0', '0', ['101'], '1'))
      .mockResolvedValueOnce(new Response(drawerHtml.replace('"self"', '"ta"')))
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).rejects.toThrow('own following drawer')
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).rejects.toThrow('current reader’s follows')
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).rejects.toThrow('did not advance')
    await expect(command.read({ page, args: {}, fetch, sessionFetch })).rejects.toThrow('Incomplete Baidu following roster')
    await expect(command.read({ page: browser(new Map(), { finalActor: 42 }), args: {}, fetch, sessionFetch }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('rejects a different creator, a callback mismatch, and a provider verification challenge', async () => {
    const reads = new Map([['101', [publishedArticle(id, 'Article', '1793676553')]]])
    const single = followPage('0', '0', ['101'], '1')
    const sessionFetch = session(single, single, single)
    await expect(command.read({ page: browser(reads, { wrongCreator: true }), args: {}, fetch, sessionFetch }))
      .rejects.toThrow('different creator’s articles')
    await expect(command.read({ page: browser(reads, { badCallback: true }), args: {}, fetch, sessionFetch }))
      .rejects.toThrow('Invalid captured JSONP response')
    await expect(command.read({ page: browser(reads, { challenge: true }), args: {}, fetch, sessionFetch }))
      .rejects.toThrow('requires creator article verification')
  })
})
