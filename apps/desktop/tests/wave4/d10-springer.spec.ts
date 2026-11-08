// @vitest-environment jsdom
/** Springer provider selectors, publication cards, and access boundaries. */
import { afterEach, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { springerNatureLinkFeeds as source } from '../../src/feed-sources/wave4/d10-springer.ts'

function pageWith(markup: string) {
  const goto = vi.fn(async (target: string) => {
    vi.stubGlobal('location', new URL(target))
  })
  const evaluate = async <T, A>(fn: (args: A) => T, args: A) => {
    vi.stubGlobal('document', new DOMParser().parseFromString(markup, 'text/html'))
    return fn(args)
  }
  const page = feedPageFixture({ goto, evaluate })
  return { page, goto }
}

afterEach(() => vi.unstubAllGlobals())

it('uses the exact contributor field and publication-date sorting', async () => {
  const command = source.commands.F5
  if (command?.driver !== 'local') throw new Error('Missing Springer author reader')
  const { page, goto } = pageWith(`<ol data-test="darwin-search"><li data-test="search-result-item">
    <h3 data-test="title"><a href="/article/10.1007/s00521-026-11998-0">A &amp; B</a></h3>
    <span data-test="published">5 November 2026</span>
  </li></ol>`)
  const rows = await command.read({ page, args: { query: 'Bernhard Schölkopf' }, fetch: vi.fn() })
  const called = new URL(goto.mock.calls[0]![0])
  expect(called.origin).toBe('https://link.springer.com')
  expect(called.searchParams.get('contributor')).toBe('"Bernhard Schölkopf"')
  expect(called.searchParams.get('sortBy')).toBe('newestFirst')
  expect(rows).toEqual([{
    id: '10.1007/s00521-026-11998-0', title: 'A & B', url: 'https://link.springer.com/article/10.1007/s00521-026-11998-0',
    publishedAt: '2026-11-05', summary: 'Springer Nature Link · contributor Bernhard Schölkopf',
  }])
})

it('reads an openly accessible article and keeps a gated article at summary coverage', async () => {
  const command = source.detail?.command
  if (command?.driver !== 'local') throw new Error('Missing Springer article reader')
  const url = 'https://link.springer.com/article/10.1007/s40979-017-0024-3'
  const paragraphs = 'Research article body. '.repeat(20).trim()
  const markup = `<head><link rel="canonical" href="${url}"><meta name="citation_doi" content="10.1007/s40979-017-0024-3">
    <script type="application/ld+json">{"isAccessibleForFree":true}</script></head>
    <article id="main"><h1>Article title</h1><main>
    <section data-title="Abstract"><div class="c-article-section__content">An abstract.</div></section>
    <section data-title="Method"><div class="c-article-section__content">${paragraphs}</div></section>
    </main></article>`
  const open = pageWith(markup)
  const restricted = pageWith(markup.replace('true', 'false'))
  await expect(command.read({ page: open.page, args: { url }, fetch: vi.fn() }))
    .resolves.toMatchObject([{ content: paragraphs }])
  await expect(command.read({ page: restricted.page, args: { url }, fetch: vi.fn() }))
    .resolves.toEqual([{ id: '10.1007/s40979-017-0024-3', title: 'Article title', url, summary: 'An abstract.' }])
})

it('reads the public homepage trending research in display order', async () => {
  const command = source.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing Springer trending reader')
  const { page, goto } = pageWith(`
    <section><h2>Featured books</h2><article><h3><a href="/article/10.1007/other">Excluded</a></h3></article></section>
    <section id="trending-research-section"><h2>Trending research</h2>
      <div data-test="featured-trending-research">
        <article><h3><a href="/article/10.1007/paper">A &amp; B</a></h3><a href="/journal/108">Journal</a></article>
        <article><h3><a href="https://elsewhere.example/article/10.1007/external">External</a></h3></article>
        <article><h3><a href="/article/10.1007/second">Second paper</a></h3></article>
      </div>
    </section>`)
  expect(command.authentication).toBe('anonymous')
  expect(await command.read({ page, args: {}, fetch: vi.fn() })).toEqual([
    { id: '10.1007/paper', title: 'A & B', url: 'https://link.springer.com/article/10.1007/paper', summary: 'Springer Nature Link · homepage trending research' },
    { id: '10.1007/second', title: 'Second paper', url: 'https://link.springer.com/article/10.1007/second', summary: 'Springer Nature Link · homepage trending research' },
  ])
  expect(goto).toHaveBeenCalledExactlyOnceWith('https://link.springer.com/')
})
