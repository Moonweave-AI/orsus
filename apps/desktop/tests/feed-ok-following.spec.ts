import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { loadOpenCliCommand, openCliFeedDescriptors, readOpenCliFeed } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const OK = 'https://ok.ru'
const OWNER = '101001'
const FOLLOWED = '202002'
const OTHER = '303003'
const ROSTER = `/profile/${OWNER}/subscriptions`
const descriptor = openCliFeedDescriptors.find(source => source.sourceName === 'Odnoklassniki')
const command = descriptor?.commands.F2
if (!descriptor || command?.driver !== 'local' || !command.authPage) throw new Error('Missing Odnoklassniki Following command')

function currentUser(uid: string | null): string {
  const data = JSON.stringify({ isLoginIn: uid !== null, ...(uid && { uid }) })
  return `<script>\nwindow.inline_resources.pms['currentUser']=${JSON.stringify({ data })};\n</script>`
}

function browser(fetch: typeof globalThis.fetch, actor: string | null = OWNER, url = OK) {
  const dom = new JSDOM(currentUser(actor), { url, runScripts: 'outside-only' })
  Object.assign(dom.window, { fetch, TextDecoder })
  const page = feedPageFixture({
    goto: async () => {},
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { page, close: () => { dom.window.close() } }
}

function html(path: string, content: string, actor: string | null = OWNER): Response {
  return new Response(`<!doctype html><html><head><link rel="canonical" href="${OK}${path}"></head><body>${currentUser(actor)}${content}</body></html>`)
}

function member(profile: string, menuProfile: string = profile): string {
  return `<div class="ugrid_i"><div class="user-grid-card"><div class="user-grid-card_name"><a href="/profile/${profile}?st._aid=UserFriend_Visit">Profile</a></div>
    <div class="sc-menu_w" data-url="/dk?cmd=ShortcutMenu&amp;t=UserSubscriptionsControlMenu&amp;id=${menuProfile}"></div></div></div>`
}

function roster(): string {
  return `<main><div id="hook_Block_FriendSubscriptionsPageMRB"><div class="ugrid">${member(FOLLOWED)}</div></div>
    <aside><div class="ugrid">${member(OTHER)}</div></aside></main>`
}

function status(owner: string, topic: string, linkOwner: string = owner): string {
  return `<div class="feed_cnt" data-l="ownerUserId,${owner},topicId,${topic}">
    <a class="media-text_a" href="/profile/${linkOwner}/statuses/${topic}">Open</a><div class="media-text_cnt_tx" data-l="ti,${topic},t,text">Owned &amp; readable</div></div>`
}

it('loads the required browser reader and joins only followed profiles to their authored statuses', async () => {
  const posts = `<div class="user-statuses-list">${status(FOLLOWED, '3411')}${status(OTHER, '3412')}${status(FOLLOWED, '3413', OTHER)}</div>`
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(url.origin).toBe(OK)
    expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' })
    if (url.pathname === ROSTER) return html(ROSTER, roster())
    if (url.pathname === `/profile/${FOLLOWED}/statuses`) return html(`${url.pathname}/all`, posts)
    throw new Error(`Unexpected Odnoklassniki request ${url.pathname}`)
  })
  const { page, close } = browser(fetch)
  try {
    await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ browser: true, access: 'read' })
    await expect(command.authPage!.verifyActor(page)).resolves.toBe(OWNER)
    await expect(readOpenCliFeed(descriptor, 'F2', page, 15, 4_096)).resolves.toEqual([{
      id: '3411', title: 'Owned & readable', summary: 'Owned & readable', url: `${OK}/profile/${FOLLOWED}/statuses/3411`,
    }])
  } finally {
    close()
  }
})

it('discards signed-out and switched sessions and rejects a missing subscriptions list', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  const owner = browser(fetch)
  const guest = browser(fetch, null)
  const foreign = browser(fetch, OWNER, 'https://example.com')
  const run = () => command.read({ page: owner.page, args: {}, fetch: vi.fn() })
  try {
    await expect(command.authPage!.verifyActor(guest.page)).resolves.toBeNull()
    await expect(command.authPage!.verifyActor(foreign.page)).resolves.toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(html(ROSTER, roster(), OTHER))
    await expect(run()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(html(ROSTER, '<aside>Recommendations</aside>'))
    await expect(run()).rejects.toThrow('Missing Odnoklassniki subscriptions list')
    fetch.mockResolvedValueOnce(html(ROSTER, roster()))
      .mockResolvedValueOnce(html(`/profile/${FOLLOWED}/statuses/all`, `<div class="user-statuses-list">${status(FOLLOWED, '3411')}</div>`))
      .mockResolvedValueOnce(html(ROSTER, roster(), null))
    await expect(run()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    fetch.mockResolvedValueOnce(html(ROSTER, roster()))
      .mockResolvedValueOnce(html(`/profile/${FOLLOWED}/statuses/all`, `<div class="user-statuses-list">${status(FOLLOWED, '3411')}</div>`))
      .mockResolvedValueOnce(html(ROSTER, '<div id="hook_Block_FriendSubscriptionsPageMRB"><div class="ugrid"></div></div>'))
    await expect(run()).rejects.toThrow('Odnoklassniki subscriptions changed during collection')
  } finally {
    owner.close()
    guest.close()
    foreign.close()
  }
})

it.each([
  { lastPage: member(OTHER), valid: true },
  { lastPage: member(OTHER) + member('404004', FOLLOWED), valid: false },
])('verifies all cards on the native final page (valid=$valid)', async ({ lastPage, valid }) => {
  const first = `<div id="hook_Block_FriendSubscriptionsPageMRB"><div class="ugrid">
    <div data-module="Loader"><div class="ugrid_cnt">${member(FOLLOWED)}</div>
    <a class="js-show-more" href="#">More</a></div></div></div>`
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const { pathname } = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (pathname === ROSTER) return html(ROSTER, first)
    if (pathname === `/profile/${FOLLOWED}/statuses`) return html(`${pathname}/all`, '<div class="user-statuses-list"></div>')
    if (pathname === `/profile/${OTHER}/statuses`) {
      return html(`${pathname}/all`, `<div class="user-statuses-list">${status(OTHER, '5501')}</div>`)
    }
    throw new Error('Unexpected Odnoklassniki request')
  })
  const dom = new JSDOM(currentUser(OWNER), { url: OK, runScripts: 'outside-only' })
  Object.assign(dom.window, { fetch, TextDecoder })
  const page = feedPageFixture({
    goto: async (url: string) => {
      expect(url).toBe(`${OK}${ROSTER}`)
      dom.reconfigure({ url })
      dom.window.document.head.innerHTML = `<link rel="canonical" href="${url}">`
      dom.window.document.body.innerHTML = currentUser(OWNER) + first
      const button = dom.window.document.querySelector('.js-show-more')
      button?.addEventListener('click', (event) => {
        event.preventDefault()
        const loader = dom.window.document.querySelector('[data-module="Loader"]')
        loader?.querySelector('.ugrid_cnt')?.insertAdjacentHTML('beforeend', lastPage)
        loader?.classList.add('loader__done')
      })
    },
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  try {
    const read = command.read({ page, args: {}, fetch })
    if (valid) {
      await expect(read).resolves.toMatchObject([{ id: '5501', url: `${OK}/profile/${OTHER}/statuses/5501` }])
    } else {
      await expect(read).rejects.toThrow('Odnoklassniki subscription cards could not be verified')
      expect(fetch.mock.calls.map(([input]) => new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname)).toEqual([ROSTER, ROSTER])
    }
  } finally {
    dom.window.close()
  }
})
