import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from './feed-page-fixture.ts'
import { FeedAuthRequiredError, type LocalFeedReader } from '../src/feed-descriptor.ts'
import { wave4D14Feeds } from '../src/feed-sources/wave4/d14.ts'

function reader(name: string, flow: 'F1' | 'F2' | 'F3' | 'F5' | 'F6'): LocalFeedReader {
  const command = wave4D14Feeds.find(source => source.sourceName === name)?.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing native feed reader')
  return command.read
}

function readContext(page: IPage | null, sessionFetch?: typeof fetch) {
  return { page, sessionFetch: sessionFetch ?? null, args: {}, fetch: vi.fn() }
}

function listing(rows: readonly unknown[], after: string | null = null): Response {
  return Response.json({ kind: 'Listing', data: { children: rows, after } })
}

function pageIn(document: JSDOM, navigation?: Pick<IPage, 'goto'>): IPage {
  const evaluate = vi.fn((fn: (data: never) => unknown, data: unknown) => document.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`))
  return feedPageFixture({ ...navigation, evaluate })
}

describe('Reddit subscription posts', () => {
  const read = reader('Reddit', 'F2')
  const community = (name: string) => ({ kind: 't5', data: { display_name: name } })
  const post = (subreddit: string, id: string, created: number) => ({
    kind: 't3', data: { subreddit, id, title: 'Post ' + id, permalink: `/r/${subreddit}/comments/${id}/example/`, created_utc: created },
  })

  it('reads verified subscription pages, then only posts from those communities', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { name: 'owner' } }))
      .mockResolvedValueOnce(listing([community('One')], 't5_12'))
      .mockResolvedValueOnce(listing([community('Two')]))
      .mockResolvedValueOnce(listing([post('one', 'alpha', 1_700_000_000), post('two', 'beta', 1_750_000_000), post('other', 'ignored', 1_760_000_000)]))
    const result = await read(readContext(null, fetcher))
    expect(result).toEqual([
      expect.objectContaining({ id: 'beta', url: 'https://www.reddit.com/r/two/comments/beta/' }),
      expect.objectContaining({ id: 'alpha', url: 'https://www.reddit.com/r/one/comments/alpha/' }),
    ])
    expect(fetcher.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://www.reddit.com/api/me.json?raw_json=1',
      'https://www.reddit.com/subreddits/mine/subscriptions.json?limit=100&raw_json=1',
      'https://www.reddit.com/subreddits/mine/subscriptions.json?limit=100&raw_json=1&after=t5_12',
      'https://www.reddit.com/r/one+two/new.json?limit=20&raw_json=1',
    ])
  })

  it('stops on anonymous identity, repeated cursors, and incomplete subscription discovery', async () => {
    const anonymous = vi.fn(async () => Response.json({}))
    await expect(read(readContext(null, anonymous))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(anonymous).toHaveBeenCalledTimes(1)
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: { name: 'owner' } }))
      .mockResolvedValueOnce(listing([community('One')], 't5_12'))
      .mockResolvedValueOnce(listing([community('Two')], 't5_12'))
    await expect(read(readContext(null, fetcher))).rejects.toThrow('Invalid Reddit subscription cursor')
    expect(fetcher).toHaveBeenCalledTimes(3)
    fetcher.mockReset()
      .mockResolvedValueOnce(Response.json({ data: { name: 'owner' } }))
      .mockResolvedValueOnce(listing([community('One')], 't5_12'))
      .mockResolvedValueOnce(listing([community('Two')], 't5_13'))
    await expect(read(readContext(null, fetcher))).rejects.toThrow('exceed the supported snapshot')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})

describe('Facebook home', () => {
  it('keeps stable article permalinks and message content inside the home landmark', async () => {
    const dom = new JSDOM(`
      <aside><article><a href="/wrong/posts/991">Sidebar</a></article></aside>
      <main role="main"><div role="feed">
        <article>
          <a href="/publisher/posts/12345?ref=tracking">Permalink</a>
          <div data-ad-comet-preview="message">Visible message</div>
        </article>
        <article>
          <a href="https://external.example/any/posts/999">External link</a>
          <div data-ad-comet-preview="message">Other content</div>
        </article>
      </div></main>`, { url: 'https://www.facebook.com/', runScripts: 'outside-only' })
    const domWindow = dom.window
    Object.defineProperty(domWindow.HTMLElement.prototype, 'innerText', {
      get(this: HTMLElement) { return this.textContent },
    })
    Object.defineProperty(domWindow.Element.prototype, 'getClientRects', { value: () => [{}] })
    try {
      const read = reader('Facebook', 'F1')
      expect(await read(readContext(pageIn(dom)))).toEqual([{
        id: '12345', title: 'Visible message', content: 'Visible message', url: 'https://www.facebook.com/publisher/posts/12345',
      }])
      dom.reconfigure({ url: 'https://www.facebook.com/checkpoint/' })
      await expect(read(readContext(pageIn(dom)))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      domWindow.close()
    }
  })

  it('reads posts from the exact signed-in Facebook Feeds view and skips advertisements', async () => {
    const origin = 'https://www.facebook.com'
    const feeds = origin + '/?filter=all&sk=h_chr'
    const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
    const win = dom.window
    const nav = `<div role="banner"></div><aside><nav role="navigation">
      <a href="/?filter=all&amp;sk=h_chr">All</a>
      <a href="/?filter=pages&amp;sk=h_chr">Pages</a>
      <a href="/?filter=groups&amp;sk=h_chr">Groups</a>
    </nav></aside>`
    const cards = `<main role="main"><div role="feed">
      <article><a href="/publisher/posts/12345">Permalink</a><div data-ad-comet-preview="message">Followed publisher</div></article>
      <article><a href="/sponsor/posts/12346">Ad permalink</a><div data-ad-rendering-role="cta_button">Sponsor</div></article>
      <article><a href="/groups/91234/permalink/12347">Group permalink</a><div data-ad-preview="message">Group post</div></article>
    </div></main>`
    let actor = '23456'
    let destination = feeds
    let html = nav + cards
    Object.defineProperty(win, 'require', { value: (module: string) => module === 'CurrentUserInitialData' ? { USER_ID: actor } : undefined })
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
    Object.defineProperty(win.Element.prototype, 'getClientRects', { value: () => [{}] })
    const goto = vi.fn(async () => {
      dom.reconfigure({ url: destination })
      win.document.body.innerHTML = html
    })
    const page = pageIn(dom, { goto })
    const read = reader('Facebook', 'F2')
    try {
      await expect(read(readContext(page))).resolves.toEqual([
        expect.objectContaining({ id: '12345', content: 'Followed publisher' }),
        expect.objectContaining({ id: '12347', content: 'Group post' }),
      ])
      expect(goto).toHaveBeenCalledWith(feeds, { settleMs: 2500 })
      destination = origin + '/'
      await expect(read(readContext(page))).rejects.toThrow('Unrecognized Facebook post feed')
      destination = feeds
      html = cards
      await expect(read(readContext(page))).rejects.toThrow('Unrecognized Facebook post feed')
      html = nav + cards
      goto.mockImplementationOnce(async () => {
        dom.reconfigure({ url: feeds })
        win.document.body.innerHTML = html
        actor = '23457'
      })
      await expect(read(readContext(page))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      actor = '0'
      await expect(read(readContext(page))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      win.close()
    }
  })

  it('reads selected Facebook group and author posts by exact provider identity', async () => {
    const dom = new JSDOM('', { url: 'https://www.facebook.com/', runScripts: 'outside-only' })
    const win = dom.window
    Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
    Object.defineProperty(win.Element.prototype, 'getClientRects', { value: () => [{}] })
    const render = (url: string) => {
      dom.reconfigure({ url })
      const group = new URL(url).pathname.startsWith('/groups/')
      win.document.head.innerHTML = `<meta property="al:android:url" content="fb://${group ? 'group' : 'profile'}/123456">`
      win.document.body.innerHTML = `<main>
        <article><a href="/groups/123456/posts/1001">Selected group</a><div data-ad-preview="message">Group post</div></article>
        <article><a href="/story.php?story_fbid=1002&amp;id=123456">Selected profile</a><div data-ad-preview="message">Author post</div></article>
        <article><a href="/groups/999999/posts/1003">Foreign group</a><div data-ad-preview="message">Unrelated</div></article>
        <article><a href="/other/posts/1004">Foreign profile</a><div data-ad-preview="message">Unrelated</div></article>
      </main>`
    }
    const browserPage = pageIn(dom)
    const page = feedPageFixture({
      evaluate: browserPage.evaluate.bind(browserPage),
      goto: vi.fn(async (url: string) => { render(url) }),
    })
    try {
      const ctx = { ...readContext(page), args: { resource: 'selected' } }
      await expect(reader('Facebook', 'F3')(ctx)).resolves.toEqual([expect.objectContaining({ id: '1001', content: 'Group post' })])
      await expect(reader('Facebook', 'F5')(ctx)).resolves.toEqual([expect.objectContaining({ id: '1002', content: 'Author post' })])
      await expect(reader('Facebook', 'F3')({ ...ctx, args: { resource: '..' } })).rejects.toThrow('Invalid Facebook feed selection')
    } finally {
      dom.window.close()
    }
  })
})

describe('Pinterest home', () => {
  it('reads dated Pins only from explicitly followed profiles and rejects a changed account', async () => {
    const viewer = { username: 'owner', id: '12345' }
    const page = feedPageFixture({
      getCookies: vi.fn().mockResolvedValue([{ name: '_auth', value: '1' }]),
      evaluate: vi.fn().mockResolvedValue(viewer),
    })
    const response = (data: unknown, user = viewer, bookmark = '-end-') => Response.json({
      client_context: { is_authenticated: true, user },
      resource_response: { status: 'success', data, bookmark },
    })
    const follows = [{ type: 'user', id: '20', username: 'first' }, { type: 'user', id: '21', username: 'second' }]
    const pin = (id: string, pinner: { id: string; username: string }, day: string) =>
      ({ id, type: 'pin', pinner, created_at: `2026-11-${day}T09:00:00Z`, description: `Pin ${id}` })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(follows.slice(0, 1), viewer, 'next'))
      .mockResolvedValueOnce(response(follows.slice(1)))
      .mockResolvedValueOnce(response([pin('23', follows[0]!, '04'), pin('25', viewer, '05')]))
      .mockResolvedValueOnce(response([pin('24', follows[1]!, '05')]))
    const read = reader('Pinterest', 'F2')
    await expect(read(readContext(page, fetcher))).resolves.toMatchObject([
      { id: '24', url: 'https://www.pinterest.com/pin/24/', content: 'Pin 24' },
      { id: '23', url: 'https://www.pinterest.com/pin/23/', publishedAt: '2026-11-04T09:00:00.000Z' },
    ])
    const requests = fetcher.mock.calls.map(([url]) => new URL(requestUrl(url)))
    expect(requests.map(url => url.pathname)).toEqual([
      '/resource/UserFollowingResource/get/', '/resource/UserFollowingResource/get/',
      '/resource/UserPinsResource/get/', '/resource/UserPinsResource/get/',
    ])
    expect(JSON.parse(requests[0]!.searchParams.get('data')!)).toMatchObject({
      options: { username: viewer.username, explicit_following: true, exclude_not_explictly_followed: true },
    })
    expect(JSON.parse(requests[1]!.searchParams.get('data')!)).toMatchObject({ options: { bookmarks: ['next'] } })
    fetcher.mockResolvedValueOnce(response(follows))
      .mockResolvedValueOnce(response([pin('23', follows[0]!, '04')], { id: '77', username: 'other' }))
    await expect(read(readContext(page, fetcher))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('requires an authenticated session and keeps search on its separate command', async () => {
    const cookie = vi.fn().mockResolvedValue([{ name: '_auth', value: '1' }])
    const page = feedPageFixture({ getCookies: cookie })
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({
      resource_response: { status: 'success', data: [
        { node_id: Buffer.from('Pin:123456').toString('base64'), story_pin_data: { metadata: { pin_title: 'Pin' } }, description: 'Details' },
        { id: '3245', type: 'board', title: 'Unrelated board' },
      ] },
    }))
    const read = reader('Pinterest', 'F1')
    expect(await read(readContext(page, fetcher))).toEqual([{ id: '123456', title: 'Pin', content: 'Details', url: 'https://www.pinterest.com/pin/123456/' }])
    const request = new URL(requestUrl(fetcher.mock.calls[0]![0]))
    expect(request.pathname).toBe('/resource/UserHomefeedResource/get/')
    expect(request.searchParams.get('source_url')).toBe('/')
    expect(wave4D14Feeds.find(source => source.sourceName === 'Pinterest')?.search?.command).toMatchObject({
      name: 'search-pins', authentication: 'required',
      authCookies: { url: 'https://www.pinterest.com', names: ['__Secure-s_a', '_pinterest_sess'] },
    })
    cookie.mockResolvedValueOnce([{ name: '_auth', value: '0' }])
    await expect(read(readContext(page, fetcher))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reads only Pins from the signed-in owner’s saved boards', async () => {
    const page = feedPageFixture({
      getCookies: vi.fn().mockResolvedValue([{ name: '_auth', value: '1' }]),
      evaluate: vi.fn().mockResolvedValue({ username: 'owner', id: '12345' }),
    })
    const response = (data: unknown) => Response.json({ resource_response: { status: 'success', data } })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response([
        { id: '10', url: '/other/board/', owner: { username: 'other', id: '9123' } },
        { id: '11', url: '/owner/board/', owner: { username: 'owner', id: '12345' } },
      ]))
      .mockResolvedValueOnce(response([
        { id: '23', type: 'pin', board: { id: '11' }, title: 'Saved pin' },
        { id: '24', type: 'pin', board: { id: '10' }, title: 'Foreign pin' },
      ]))
    const read = reader('Pinterest', 'F6')
    await expect(read(readContext(page, fetcher))).resolves.toEqual([
      { id: '23', title: 'Saved pin', url: 'https://www.pinterest.com/pin/23/' },
    ])
    expect(fetcher.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/resource/BoardsFeedResource/get/', '/resource/BoardFeedResource/get/',
    ])
    const board = new URL(requestUrl(fetcher.mock.calls[1]![0]))
    expect(board.searchParams.get('source_url')).toBe('/owner/board/')
    expect(JSON.parse(board.searchParams.get('data')!)).toMatchObject({ options: { board_id: '11' } })
    fetcher.mockResolvedValueOnce(response([{ id: '10', url: '/other/board/', owner: { username: 'other', id: '9123' } }]))
    await expect(read(readContext(page, fetcher))).rejects.toThrow('Pinterest Saved board ownership could not be verified')
  })
})

describe('Dailymotion following videos', () => {
  it('reads videos only from the signed-in following feed', async () => {
    const dom = new JSDOM(`
      <body class="pg_following">
        <div id="content"><div class="pl_following_page">
          <a href="/video/x1234?ref=activity">Video</a>
          <a href="/video/x1234">Duplicate</a>
          <a href="/channel/creator">Channel</a>
        </div><a href="/video/x5555">Outside feed</a></div>
      </body>`, { url: 'https://www.dailymotion.com/following', runScripts: 'outside-only' })
    try {
      const read = reader('Dailymotion', 'F2')
      Reflect.set(dom.window, 'DM_Context', { route_name: 'following', is_logged: true })
      expect(await read(readContext(pageIn(dom)))).toEqual([{ id: 'x1234', title: 'Video', url: 'https://www.dailymotion.com/video/x1234' }])
      Reflect.set(dom.window, 'DM_Context', { route_name: 'following', is_logged: false })
      await expect(read(readContext(pageIn(dom)))).rejects.toBeInstanceOf(FeedAuthRequiredError)
      Reflect.set(dom.window, 'DM_Context', { route_name: 'other', is_logged: true })
      await expect(read(readContext(pageIn(dom)))).rejects.toThrow('Unrecognized Dailymotion following page')
      Reflect.set(dom.window, 'DM_Context', { route_name: 'following', is_logged: true })
      dom.window.document.querySelector('.pl_following_page')!.replaceChildren()
      await expect(read(readContext(pageIn(dom)))).rejects.toThrow('Unrecognized Dailymotion following page')
    } finally {
      dom.window.close()
    }
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}
