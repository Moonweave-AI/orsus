import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { d11OkxFeed } from '../../src/feed-sources/wave4/d11-okx.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const OKX = 'https://www.okx.com'
const ORBIT = `${OKX}/en-us/orbit`
const TOPICS = `${ORBIT}/topics`
const CREATOR = `${OKX}/en-eu/orbit/user/822654156388433920`
const AUTHOR = '822654156388433920'
const POST = '92032976806144'
const TOPIC = '92002372075008'
const windows: JSDOM[] = []

afterEach(() => {
  for (const window of windows.splice(0)) window.window.close()
})

function reader(flow: 'F1' | 'F2' | 'F4' | 'F5'): LocalFeedReader {
  const command = d11OkxFeed.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing OKX Orbit command')
  return command.read
}

function state(orbit: object): string {
  return `<script id="appState" type="application/json">${JSON.stringify({
    appContext: { isSSRSuccess: true, initialProps: { orbit } },
  })}</script>`
}

function profile(url: string, profileUserInfo: object | null): string {
  return `<meta property="og:url" content="${url}">${state({ route: 'profile', profileUserInfo })}`
}

function page(html: string, url: string, args: Readonly<Record<string, string>> = {}) {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' })
  windows.push(dom)
  return {
    page: feedPageFixture({
      goto: async (href: string) => { if (href !== url) throw new Error('Unexpected OKX navigation') },
      wait: async ({ selector }: { selector: string }) => {
        if (!dom.window.document.querySelector(selector)) throw new Error('Expected OKX selector unavailable')
      },
      evaluate: async (fn: (...args: unknown[]) => unknown, arg?: unknown) =>
        dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
    }),
    args,
    fetch: vi.fn<typeof fetch>(),
  }
}

function card(path: string, id = POST): string {
  return `<div id="feed-card-0" class="okui-a11y-card itemContainer-fixture">
    <a class="okui-a11y-card-main-action" aria-labelledby="feed-card-0" href="${path}/post/${id}"></a>
    <div class="itemContent-fixture"><div class="textContainer-fixture">A creator post</div></div>
  </div>`
}

describe('OKX Orbit source', () => {
  it('opens the official sign-in and checks the account-only self profile', async () => {
    const verify = d11OkxFeed.commands.F1?.authCookies?.verifyActor
    const url = `${ORBIT}/user/me`
    if (!verify) throw new Error('Missing OKX actor verifier')
    expect(d11OkxFeed.loginUrl).toBe(`${OKX}/account/login`)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(profile(url, null)))
      .mockResolvedValueOnce(new Response(profile(url, { authorId: AUTHOR })))
      .mockResolvedValueOnce(new Response(profile(CREATOR, { authorId: AUTHOR })))
    await expect(verify(fetch, OKX)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verify(fetch, OKX)).resolves.toBe(AUTHOR)
    await expect(verify(fetch, OKX)).rejects.toThrow('Invalid OKX Orbit account page')
    expect(fetch.mock.calls.map(([target]) => target)).toEqual([url, url, url])
  })

  it.each([
    ['F1', ORBIT, 'feed'], ['F2', `${ORBIT}/following`, 'feed_following'],
  ] as const)('reads %s only from the active authenticated Orbit tab', async (flow, url, route) => {
    const navigation = (loggedIn: boolean, active: string = url) => `
      <a class="navItem-fixture navItemActive-fixture" href="${active}">Active tab</a>
      <a class="navItem-fixture ${loggedIn ? '' : 'navItemDisabled-fixture'}" href="${ORBIT}/user/me">Profile</a>`
    const html = `${state({ route })}<main>${card('/en-us/orbit')}</main>`
    await expect(reader(flow)(page(navigation(true) + html, url))).resolves.toEqual([
      { id: POST, title: 'A creator post', url: `${ORBIT}/post/${POST}` },
    ])
    await expect(reader(flow)(page(navigation(false) + html, url))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader(flow)(page(navigation(true, `${ORBIT}/news`) + html, url))).rejects.toThrow('did not render the authorized tab')
  })

  it('projects the ranked topics list with matching visible topic links', async () => {
    const row = `<a href="/en-us/orbit/topic/native-topic-${TOPIC}"><h2>#NativeTopic</h2></a>`
    const payload = (rank: number) => state({ route: 'topics', topicsData: {
      contentTopicList: [{ id: Number(TOPIC), rank, subText: '24-hour discussion +414%' }],
    } })
    await expect(reader('F4')(page(payload(1) + row, TOPICS))).resolves.toEqual([
      { id: TOPIC, title: '#NativeTopic', url: `${ORBIT}/topic/native-topic-${TOPIC}`, summary: '#1 · 24-hour discussion +414%' },
    ])
    await expect(reader('F4')(page(payload(2) + row, TOPICS))).rejects.toThrow('Invalid OKX Orbit trending topic identity or rank')
  })

  it('returns the selected creator’s feed cards, excluding unrelated recommendations', async () => {
    const creator = (id: string) => `
      <meta property="og:url" content="${CREATOR}">
      ${state({ route: 'profile', profileUserInfo: { authorId: id }, profileTimeline: {
        contentDataList: [{ contentId: POST, publishTime: '1793943148000' }],
      } })}
      <section class="feedSection-fixture"><div data-orbit-anchor-id="${POST}">${card('/en-eu/orbit')}</div></section>
      <aside>${card('/en-eu/orbit', '91984016632064')}</aside>`
    await expect(reader('F5')(page(creator(AUTHOR), CREATOR, { creator: CREATOR }))).resolves.toEqual([
      { id: POST, title: 'A creator post', url: `${OKX}/en-eu/orbit/post/${POST}`, publishedAt: '2026-11-06T05:32:28.000Z' },
    ])
    await expect(reader('F5')(page(creator('812345'), CREATOR, { creator: CREATOR }))).rejects.toThrow('different creator')
    await expect(reader('F5')(page(creator(AUTHOR), CREATOR, { creator: 'https://evil.example/orbit/user/812345' })))
      .rejects.toThrow('Invalid OKX Orbit creator URL')
  })
})
