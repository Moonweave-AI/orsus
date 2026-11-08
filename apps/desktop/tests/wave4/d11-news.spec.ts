// @vitest-environment jsdom
/** Google actor and product isolation; VentureBeat author attribution. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { googleDiscoverFeeds, googleNewsRecommendations, ventureBeatAuthor } from '../../src/feed-sources/wave4/d11-news.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const googleAccount = (email: string) => `<header id="gb"><a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account: Fixture (${email})">Account</a></header>`
const actor = googleAccount('fixture@example.com')
const sampleId = 'CBMiZXhhbXBsZS1hcnRpY2xl'
const publisher = 'https://publisher.example/story'

function fixture(url: string, first: string, pages: Readonly<Record<string, string | undefined>> = {}) {
  const use = (target: string, html: string) => {
    vi.stubGlobal('document', new DOMParser().parseFromString(html, 'text/html'))
    vi.stubGlobal('location', new URL(target))
  }
  use(url, first)
  return feedPageFixture({
    goto: async (target: string) => {
      use(target, pages[target] ?? '')
    },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
}

afterEach(() => vi.unstubAllGlobals())

it('reads Google News For you in order with the selected account, ignoring the home briefing', async () => {
  const command = googleNewsRecommendations.commands.F1
  if (command?.driver !== 'local' || !command.origin || !command.authPage) throw new Error('Missing Google News reader')
  const home = command.origin
  const target = home.replace('/home?', '/foryou?')
  const homepage = `${actor}<main><a href="./read/CBMiZG9udC1pbnB1dC1ob21l">Home briefing</a></main>`
  const recommended = `${actor}<nav><a href="./read/CBMiZG9udC1pbnB1dC1ob21l">Navigation</a></nav>
    <main><a href="./read/${sampleId}?hl=en-US" aria-label="Thumbnail"></a>
    <a href="./read/${sampleId}?hl=en-US">An individual recommendation</a>
    <a href="./articles/${sampleId}">Duplicate</a><a href="https://other.example/read/${sampleId}">Offsite</a></main>`
  const page = fixture(home, homepage, { [home]: homepage, [target]: recommended })
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(command.read({ page, args: {}, fetch })).resolves.toEqual([{
    id: sampleId, url: `https://news.google.com/read/${sampleId}`, title: 'An individual recommendation',
  }])
  expect(fetch).not.toHaveBeenCalled()
  const switched = fixture(home, homepage, { [home]: homepage, [target]: recommended.replace('fixture@example.com', 'other@example.com') })
  await expect(command.read({ page: switched, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const guest = fixture(home, homepage.replace(actor, '<header id="gb">Sign in</header>'))
  await expect(command.authPage.verifyActor(guest)).resolves.toBeNull()
  await expect(command.read({ page: guest, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads Discover cards in the named region and rejects generic Google links', async () => {
  const command = googleDiscoverFeeds.commands.F1
  if (command?.driver !== 'local' || !command.origin) throw new Error('Missing Discover reader')
  const discovery = `${actor}<main><section><h2>Discover</h2>
    <article><a href="${publisher}"><h3>A Discover recommendation</h3></a></article>
    <article><a href="https://www.google.com/search?q=fixture"><h3>Search suggestions</h3></a></article>
    </section><section><h2>In the news</h2><a href="https://other.example/another-story">Public news</a></section></main>`
  await expect(command.read({ page: fixture(command.origin, discovery), args: {}, fetch: vi.fn() })).resolves.toEqual([{
    id: publisher, url: publisher, title: 'A Discover recommendation',
  }])
  await expect(command.read({ page: fixture(command.origin, discovery.replace('>Discover<', '>Highlights<')), args: {}, fetch: vi.fn() }))
    .rejects.toThrow('unavailable for this account or region')
})

it('reads the Discover-filtered My Activity view without importing unrelated activity', async () => {
  const command = googleDiscoverFeeds.commands.F6
  if (command?.driver !== 'local' || !command.origin) throw new Error('Missing Discover history reader')
  const home = command.origin
  const target = 'https://myactivity.google.com/myactivity?product=50&hl=en'
  const markup = `${actor}<main><button>Discover</button><article><a href="${publisher}">Visited A Discover article</a></article>
    <article><a href="https://other.example/result">Searched for a term</a></article>
    <article>12 cards were shown to you</article></main>`
  const run = (html: string) => command.read({
    page: fixture(home, actor, { [target]: html, [home]: actor }), args: {}, fetch: vi.fn(),
  })
  await expect(run(markup)).resolves.toEqual([{ id: publisher, url: publisher, title: 'A Discover article' }])
  await expect(run(markup.replace('>Discover<', '>Search<'))).rejects.toThrow('Discover filter is unavailable')
  await expect(run(markup.replace('fixture@example.com', 'other@example.com'))).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('collects only cards that link their author byline to the selected VentureBeat profile', async () => {
  const command = ventureBeatAuthor.commands.F5
  if (command?.driver !== 'local') throw new Error('Missing VentureBeat author reader')
  const origin = 'https://venturebeat.com'
  const author = `${origin}/author/shubham-sharma`
  const markup = `<link rel="canonical" href="${author}"><main><h1>Shubham Sharma</h1>
    <article><h2><a href="/technology/new-inference-story">An article by the selected author</a></h2>
    <a href="/author/shubham-sharma">Shubham Sharma</a><time datetime="2026-09-07"></time></article>
    <article><h2><a href="/technology/other-article">An unrelated article</a></h2><a href="/author/other-reporter">Other reporter</a></article>
    </main>`
  const run = (html: string) => command.read({ page: fixture(origin, '', { [author]: html }), args: { author }, fetch: vi.fn() })
  await expect(run(markup)).resolves.toEqual([{
    id: `${origin}/technology/new-inference-story`, url: `${origin}/technology/new-inference-story`,
    title: 'An article by the selected author', publishedAt: '2026-09-07T00:00:00.000Z',
  }])
  await expect(run('<title>Vercel Security Checkpoint</title>')).rejects.toThrow('author page is unavailable')
})

it('reads VentureBeat article details from the matching rendered article body', async () => {
  const command = ventureBeatAuthor.detail?.command
  if (command?.driver !== 'local') throw new Error('Missing VentureBeat detail reader')
  const origin = 'https://venturebeat.com'
  const article = `${origin}/technology/new-inference-story`
  const body = `<link rel="canonical" href="${article}"><main><article id="vb-article-new-inference-story">
    <h1>Selected story</h1><div class="article-body">
    <p>A public paragraph. <span hidden>Hidden text.</span></p>
    <p style="display:none">Another hidden paragraph.</p>
    <h2>Subheading</h2><p>More public text.</p></div>
    <aside><p>Promotion.</p></aside>
    </article></main>`
  const run = (html: string) => command.read({ page: fixture(origin, '', { [article]: html }), args: { article }, fetch: vi.fn() })
  await expect(run(body)).resolves.toEqual([{
    id: article, url: article, title: 'Selected story', content: 'A public paragraph.\n\nSubheading\n\nMore public text.',
  }])
  await expect(run(body.replace('rel="canonical"', 'rel="alternate"'))).rejects.toThrow('different article')
  await expect(run(body.replace('class="article-body"', 'class="article-body" hidden'))).rejects.toThrow('body is unavailable')
  expect(ventureBeatAuthor.publicVerificationUrl).toBe(`${origin}/`)
})
