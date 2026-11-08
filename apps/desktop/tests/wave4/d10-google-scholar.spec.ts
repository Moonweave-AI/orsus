// @vitest-environment jsdom
/** Google Scholar uses the current account’s saved papers and rejects adjacent views. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { googleScholarLibraryFeeds } from '../../src/feed-sources/wave4/d10-google-scholar.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://scholar.google.com'
const home = origin + '/?hl=en'
const library = origin + '/scholar?scilib=1&hl=en'
const account = (email: string) => `<header><button id="gs_hdr_act_i">Account</button>
  <div id="gs_hdr_act_d" hidden><section id="gs_hdr_act_ap"><div>Example Name</div><div>${email}</div></section>
  <section class="gs_hdr_act_am">other@example.com</section></div></header>`
const actor = account('owner@example.com')
const guest = '<a id="gs_hdr_act_s" href="https://accounts.google.com/Login?hl=en">Sign in</a>'
const rows = `<input id="gs_hdr_tsi" placeholder="Search my library">
  <div id="gs_res_ccl_mid">
    <div class="gs_r gs_or gs_scl" data-cid="saved-item-1"><h3 class="gs_rt"><a href="https://publisher.example/paper">Saved paper</a></h3></div>
    <div class="gs_r gs_or gs_scl" data-cid="saved-item-2"><h3 class="gs_rt">[CITATION] Saved citation</h3></div>
    <div class="gs_r gs_or gs_scl" data-cid="saved-item-1"><h3 class="gs_rt">Duplicate</h3></div>
  </div>
  <div class="gs_r gs_or gs_scl" data-cid="outside-list"><h3 class="gs_rt">Other paper</h3></div>`

function fixture(first: string, contents: string, target = library, after = first) {
  const use = (url: string, html: string) => {
    vi.stubGlobal('document', new DOMParser().parseFromString(html, 'text/html'))
    vi.stubGlobal('location', new URL(url))
  }
  use(home, first)
  const goto = vi.fn(async (url: string) => {
    if (url === library) use(target, contents)
    else use(url, after)
  })
  return {
    goto,
    page: feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) }),
  }
}

afterEach(() => vi.unstubAllGlobals())

function command() {
  const reader = googleScholarLibraryFeeds.commands.F6
  if (reader?.driver !== 'local' || !reader.authPage) throw new Error('Missing Google Scholar library reader')
  return { read: reader.read, authPage: reader.authPage }
}

it('reads the signed-in library and keeps citations without a publisher link', async () => {
  const browser = fixture(actor, actor + rows)
  const reader = command()
  await expect(reader.authPage.verifyActor(browser.page)).resolves.toBe('owner@example.com')
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(reader.read({ page: browser.page, args: {}, fetch })).resolves.toEqual([
    { id: 'saved-item-1', title: 'Saved paper', url: 'https://publisher.example/paper', summary: 'Google Scholar · My library saved paper' },
    { id: 'saved-item-2', title: 'Saved citation', summary: 'Google Scholar · My library saved paper' },
  ])
  expect(browser.goto.mock.calls).toEqual([[library], [home]])
  expect(fetch).not.toHaveBeenCalled()
})

it('requires a real account and rejects an account switch during or after capture', async () => {
  const reader = command()
  const anonymous = fixture(guest, rows)
  await expect(reader.authPage.verifyActor(anonymous.page)).resolves.toBeNull()
  const read = (page: typeof anonymous.page) => reader.read({ page, args: {}, fetch: vi.fn() })
  await expect(read(anonymous.page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(anonymous.goto).not.toHaveBeenCalled()
  await expect(read(fixture(actor, account('switch@example.com') + rows).page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read(fixture(actor, actor + rows, library, guest).page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('rejects search, label filters and provider verification pages', async () => {
  const read = command().read
  const run = (contents: string, url: string) => read({ page: fixture(actor, contents, url).page, args: {}, fetch: vi.fn() })
  await expect(run(actor + rows, origin + '/scholar?q=paper')).rejects.toThrow('My library is unavailable')
  await expect(run(actor + rows, library + '&scila=1')).rejects.toThrow('My library is unavailable')
  await expect(run('<h1>Verify</h1>', 'https://www.google.com/sorry/index')).rejects.toThrow('requires verification')
  await expect(run(actor + rows.replace('Search my library', 'Search papers'), library)).rejects.toThrow('My library is unavailable')
})
