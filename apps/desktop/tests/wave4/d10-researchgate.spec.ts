// @vitest-environment jsdom
/** ResearchGate validates selected public resources and account lists. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { researchGateFeeds } from '../../src/feed-sources/wave4/d10-researchgate.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.researchgate.net'
const profile = origin + '/profile/Selected-Researcher'
const post = origin + '/post/A-question'
const id = '59f8333f3d7f4bbad870897a'
const paper = '<div class="gtm-research-item"><h3 itemprop="headline"><a href="/publication/399377127_Paper">Selected paper</a></h3></div>'
const replies = `<h1>A question</h1><div class="post-details__answers-list"><a id="answers"></a><h2>All Answers (1)</h2>
  <div class="nova-legacy-v-activity-item"><a href="profile/Selected-Researcher">Researcher</a>
  <div class="nova-legacy-v-activity-item__entity-list"><div class="redraft-text">Actual reply text.</div></div>
  <a href="post/A-question/${id}/citation/download">Cite</a></div></div>`

function fixture(markup: string, canonical: string, reached?: string) {
  return feedPageFixture({
    goto: async (url: string) => {
      vi.stubGlobal('document', new DOMParser().parseFromString(`<link rel="canonical" href="${canonical}">${markup}`, 'text/html'))
      vi.stubGlobal('location', new URL(reached ?? url))
    },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
}

afterEach(() => vi.unstubAllGlobals())

function reader(flow: 'F2' | 'F3' | 'F4' | 'F5' | 'F6') {
  const command = researchGateFeeds.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing ResearchGate reader')
  return command.read
}

it('reads the publication list of the selected researcher and rejects a redirected author', async () => {
  const markup = `<h1>Selected researcher</h1><div id="research-items"><h2 id="publications">Publications</h2>${paper}</div>`
  const run = (canonical: string, reached?: string) => reader('F5')({
    page: fixture(markup, canonical, reached), args: { profile: 'Selected-Researcher' }, fetch: vi.fn(),
  })
  await expect(run(profile)).resolves.toEqual([{
    id: '399377127', title: 'Selected paper', url: origin + '/publication/399377127_Paper', summary: 'ResearchGate · selected researcher publications',
  }])
  await expect(run(origin + '/profile/Other')).rejects.toThrow('opened another profile')
  await expect(run(profile, origin + '/directory/profiles')).rejects.toThrow('opened another profile')
})

it('retains the provider answer ID and text from the exact question, rejecting a sibling reply ID', async () => {
  const read = (html: string) => reader('F3')({ page: fixture(html, post), args: { post }, fetch: vi.fn() })
  await expect(read(replies)).resolves.toEqual([{
    id, title: 'Answer by Researcher · A question', url: post + '#answers',
    summary: 'ResearchGate · answer to selected question', content: 'Actual reply text.',
  }])
  await expect(read(replies.replace('post/A-question/', 'post/A-different-question/'))).rejects.toThrow('answers unavailable')
})

const journal = origin + '/journal/Scientific-Reports-2045-2322'
const journalMarkup = `<h1>Scientific Reports</h1><section><h2>Top-read articles</h2>
  <article><p><span>1,320</span> reads in the past 30 days</p>
  <a href="/publication/413850461_First?tracking=1">First ranked paper</a><span>1,890 Reads</span></article>
  <article><p>905 reads in the past 30 days</p><a href="/publication/399377127_Paper">Second ranked paper</a></article>
  </section><section><h2>Aims and scope</h2></section><section><h2>Recent articles</h2>
  <p>500 reads in the past 30 days</p><a href="/publication/111111111_Recent">Recent paper</a>
  <a href="/journal/publication/111111111_Recent">Article</a></section>
  <aside><h2>Journal metrics</h2><a href="/publication/222222222_Other">Unrelated publication</a></aside>`

it('retains only the selected journal’s native readership ranking in provider order', async () => {
  await expect(reader('F4')({ page: fixture(journalMarkup, journal), args: { journal }, fetch: vi.fn() })).resolves.toEqual([{
    id: '413850461', title: 'First ranked paper', url: origin + '/publication/413850461_First',
    summary: 'ResearchGate · Scientific Reports · #1 · 1320 reads in the past 30 days',
  }, {
    id: '399377127', title: 'Second ranked paper', url: origin + '/publication/399377127_Paper',
    summary: 'ResearchGate · Scientific Reports · #2 · 905 reads in the past 30 days',
  }])
})

it('rejects journal redirects, challenge pages and incomplete or inconsistent rankings', async () => {
  const read = (markup: string, reached?: string) => reader('F4')({
    page: fixture(markup, journal, reached), args: { journal: 'Scientific-Reports-2045-2322' }, fetch: vi.fn(),
  })
  await expect(read(journalMarkup, origin + '/journal/Other-2045-2322')).rejects.toThrow('opened another journal')
  await expect(read('<h1>Verify you are human</h1>')).rejects.toThrow('ranking is unavailable')
  await expect(read(journalMarkup.replace('399377127_Paper', '413850461_First'))).rejects.toThrow('invalid article identities')
  await expect(read(journalMarkup.replace('905 reads', '1,905 reads'))).rejects.toThrow('not in readership order')
  await expect(read(journalMarkup.replace('/publication/399377127_Paper', '/profile/Other'))).rejects.toThrow('ranking is unavailable')
  await expect(reader('F4')({ page: fixture(journalMarkup, journal), args: { journal: journal + '/2' }, fetch: vi.fn() }))
    .rejects.toThrow('Select a ResearchGate journal')
})

const home = origin + '/'
const following = profile + '/following'
const saved = profile + '/saved-list'
const followedAuthor = origin + '/profile/Followed-Author'

function account(initialActor: number, switchedAt?: string) {
  const pages: Record<string, string> = {
    [home]: '<header><a href="/profile/Selected-Researcher">Your profile</a><a href="/profile/Selected-Researcher/saved-list">Your Saved List</a></header>',
    [profile]: '<nav><a href="/profile/Selected-Researcher/following">Following</a></nav>',
    [following]: `<main><h2>Following</h2><article><a href="/profile/Followed-Author">Followed author</a><button>Following</button></article>
      <article><a href="/post/A-question">A question</a><button>Unfollow</button></article>
      <article><a href="/journal/Scientific-Reports-2045-2322">Scientific Reports</a><button>Following</button></article>
      <article><a href="/profile/Recommended-Author">Suggested author</a><button>Follow</button></article></main>`,
    [followedAuthor]: `<link rel="canonical" href="${followedAuthor}"><h1>Followed author</h1>
      <div id="research-items"><h2 id="publications">Publications</h2>${paper}</div>`,
    [post]: `<link rel="canonical" href="${post}">${replies}`,
    [journal]: journalMarkup,
    [saved]: `<main><h2>Your Saved List</h2><p>This is your private Saved List.</p><article>
      <a href="/publication/399377127_Paper">A saved paper</a><a href="/profile/Other-Author">Other author</a><button>Move to Archive</button>
      </article><article><a href="/publication/111111111_Other">Related paper</a><button>Save</button></article></main>`,
  }
  const use = (url: string) => {
    const id = url === switchedAt ? 999 : initialActor
    vi.stubGlobal('requestConfig', { isLoggedIn: Boolean(id), accountId: id })
    vi.stubGlobal('document', new DOMParser().parseFromString(pages[url] ?? '', 'text/html'))
    vi.stubGlobal('location', new URL(url))
  }
  use(home)
  const goto = vi.fn(async (url: string) => { use(url) })
  return { page: feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) }), goto, pages }
}

it('reads one explicitly selected followed researcher, question or journal without arbitrary target truncation', async () => {
  const actor = account(123)
  await expect(reader('F2')({ page: actor.page, args: { subscription: followedAuthor }, fetch: vi.fn() })).resolves.toEqual([{
    id: '399377127', title: 'Selected paper', url: origin + '/publication/399377127_Paper', summary: 'ResearchGate · publication by followed researcher',
  }])
  const question = account(123)
  await expect(reader('F2')({ page: question.page, args: { subscription: post }, fetch: vi.fn() })).resolves.toEqual([{
    id, title: 'Answer by Researcher · A question', url: post + '#answers',
    summary: 'ResearchGate · answer to followed question', content: 'Actual reply text.',
  }])
  const publisher = account(123)
  await expect(reader('F2')({ page: publisher.page, args: { subscription: journal }, fetch: vi.fn() })).resolves.toEqual([{
    id: '111111111', title: 'Recent paper', url: origin + '/publication/111111111_Recent',
    summary: 'ResearchGate · recent article in followed journal Scientific Reports',
  }])
  expect(actor.goto.mock.calls).toEqual([[profile], [following], [followedAuthor], [home]])
  const library = account(123)
  await expect(reader('F6')({ page: library.page, args: {}, fetch: vi.fn() })).resolves.toEqual([{
    id: '399377127', title: 'A saved paper', url: origin + '/publication/399377127_Paper', summary: 'ResearchGate · saved publication',
  }])
  expect(library.goto.mock.calls).toEqual([[saved], [home]])
})

it('rejects guests and switches before returning private account items', async () => {
  const guest = account(0)
  await expect(reader('F6')({ page: guest.page, args: {}, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest.goto).not.toHaveBeenCalled()
  const switched = account(123, following)
  await expect(reader('F2')({ page: switched.page, args: { subscription: journal }, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const switchedDuringUpdates = account(123, journal)
  await expect(reader('F2')({ page: switchedDuringUpdates.page, args: { subscription: journal }, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('requires an explicit followed resource and rejects suggested or unrelated selections', async () => {
  for (const subscription of [undefined, origin + '/profile/Recommended-Author', origin + '/profile/Other', journal + '/other', 'https://evil.test/profile/Followed-Author']) {
    const actor = account(123)
    await expect(reader('F2')({ page: actor.page, args: { subscription }, fetch: vi.fn() })).rejects.toThrow()
    expect(actor.goto.mock.calls.flat()).not.toContain(origin + '/profile/Recommended-Author')
  }
})

it('finds the selected relationship on a later native following page and retains more than three updates', async () => {
  const actor = account(123)
  const next = following + '?page=2'
  actor.pages[following] = `<main><h2>Following</h2>${Array.from({ length: 45 }, (_, n) =>
    `<article><a href="/profile/Other-${n}">Other ${n}</a><button>Following</button></article>`).join('')}</main><a rel="next" href="${next}">Next</a>`
  actor.pages[next] = '<main><h2>Following</h2><article><a href="/profile/Followed-Author">Chosen author</a><button>Following</button></article></main>'
  actor.pages[followedAuthor] = `<link rel="canonical" href="${followedAuthor}"><h1>Chosen author</h1><div id="research-items"><h2 id="publications">Publications</h2>${Array.from({ length: 6 }, (_, n) => paper.replaceAll('399377127', String(399377127 + n))).join('')}</div>`
  const result = await reader('F2')({ page: actor.page, args: { subscription: followedAuthor }, fetch: vi.fn() })
  expect(result).toHaveLength(6)
  expect(actor.goto.mock.calls).toEqual([[profile], [following], [next], [followedAuthor], [home]])
})

it('rejects cyclic and foreign native following pagination without publishing updates', async () => {
  const cyclic = account(123)
  cyclic.pages[following] = '<main><h2>Following (0)</h2></main><a rel="next" href="' + following + '">Next</a>'
  await expect(reader('F2')({ page: cyclic.page, args: { subscription: followedAuthor }, fetch: vi.fn() })).rejects.toThrow('pagination did not advance')
  const foreign = account(123)
  foreign.pages[following] = '<main><h2>Following (0)</h2></main><a rel="next" href="https://evil.test/steal">Next</a>'
  await expect(reader('F2')({ page: foreign.page, args: { subscription: followedAuthor }, fetch: vi.fn() })).rejects.toThrow('Invalid ResearchGate following page')
})
