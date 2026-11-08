// @vitest-environment jsdom
/** Journal identity and tab selection for the ScienceDirect popularity stream. */
import { afterEach, expect, it, vi } from 'vitest'
import { scienceDirectRankFeeds } from '../../src/feed-sources/wave4/d10-sciencedirect.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const journal = 'future-generation-computer-systems'
const url = 'https://www.sciencedirect.com/journal/' + journal
const id = 'S0167739X26004317'
const article = '/science/article/pii/' + id

function pageWith(markup: string, enableTab = true) {
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const tab = doc.getElementById('downloads-tab')
  if (enableTab) tab?.addEventListener('click', () => {
    tab.setAttribute('aria-selected', 'true')
    doc.getElementById('downloads')?.removeAttribute('hidden')
  })
  vi.stubGlobal('document', doc)
  const goto = vi.fn(async (value: string) => { vi.stubGlobal('location', new URL(value)) })
  const wait = vi.fn(async () => {})
  const page = feedPageFixture({ goto, wait, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  return { page, goto, wait }
}

const markup = `<head><link rel="canonical" href="${url}"></head>
  <div role="tablist">
    <button role="tab" aria-controls="latest" aria-selected="true">Latest published</button>
    <button id="downloads-tab" role="tab" aria-label="Most downloaded articles" aria-controls="downloads" aria-selected="false">Most downloaded</button>
  </div>
  <div id="latest" role="tabpanel"><a href="/science/article/pii/S0167739X26004310">New article</a></div>
  <div id="downloads" role="tabpanel" hidden>
    <a href="${article}">View PDF</a><a href="${article}">A &amp; B</a>
    <a href="https://evil.example${article}">Other site</a><a href="/journal/other">Other journal</a>
  </div>`

function reader() {
  const command = scienceDirectRankFeeds.commands.F4
  if (command?.driver !== 'local') throw new Error('Missing ScienceDirect rank reader')
  return command.read
}

afterEach(() => vi.unstubAllGlobals())

it('selects Most downloaded in the exact chosen journal and reads only the article titles in that panel', async () => {
  const { page, goto, wait } = pageWith(markup)
  const rows = await reader()({ page, args: { journal: url }, fetch: vi.fn() })
  expect(goto).toHaveBeenCalledExactlyOnceWith(url)
  expect(wait).toHaveBeenCalledExactlyOnceWith({ selector: '#downloads[role="tabpanel"]:not([hidden]) a[href*="/science/article/"]' })
  expect(rows).toEqual([{
    id, title: 'A & B', url: 'https://www.sciencedirect.com' + article,
    summary: 'ScienceDirect · journal most downloaded over the past 90 days',
  }])
})

it('rejects a mismatched canonical journal and a panel whose tab never became selected', async () => {
  const wrongJournal = pageWith(markup.replace(url, 'https://www.sciencedirect.com/journal/other'))
  await expect(reader()({ page: wrongJournal.page, args: { journal }, fetch: vi.fn() })).rejects.toThrow('Most downloaded tab unavailable')
  expect(wrongJournal.wait).not.toHaveBeenCalled()
  const inactive = pageWith(markup, false)
  await expect(reader()({ page: inactive.page, args: { journal }, fetch: vi.fn() })).rejects.toThrow('Most downloaded tab unavailable')
})

const keaiUrl = 'https://www.keaipublishing.com/en/journals/ai-open/most-downloaded-articles/'
const keaiPii = 'S2666651021000012'
const keaiMarkup = `
  <head><link rel="canonical" href="${keaiUrl}"></head>
  <h1>Most Downloaded Articles</h1>
  <h2><a href="https://www.sciencedirect.com${article}">Outside the publisher ranking</a></h2>
  <section class="panelled-container">
    <div class="panel"><div class="article-listing"><h2 class="article-title">
      <a href="http://www.sciencedirect.com/science/article/pii/${keaiPii}">A ranked AI Open article</a>
    </h2><p class="article-abstract">Publisher article preview</p></div></div>
  </section>`

it('reads a selected co-publisher journal in its published order and returns HTTPS paper links', async () => {
  const { page, goto } = pageWith(keaiMarkup)
  await expect(reader()({ page, args: { journal: 'keai:ai-open' }, fetch: vi.fn() })).resolves.toEqual([{
    id: keaiPii,
    title: 'A ranked AI Open article',
    url: 'https://www.sciencedirect.com/science/article/pii/' + keaiPii,
    summary: 'KeAi · journal Most Downloaded Articles #1\n\nPublisher article preview',
  }])
  expect(goto).toHaveBeenCalledExactlyOnceWith(keaiUrl)
})

it.each([
  keaiMarkup.replace(keaiUrl, keaiUrl.replace('ai-open', 'natural-hazards-research')),
  keaiMarkup.replace(keaiPii, id),
  keaiMarkup.replace('Most Downloaded Articles', 'Recent Articles'),
])('rejects co-publisher ranks with the wrong canonical journal, ISSN, or heading', async (html) => {
  const { page } = pageWith(html)
  await expect(reader()({ page, args: { journal: 'keai:ai-open' }, fetch: vi.fn() }))
    .rejects.toThrow('KeAi journal Most Downloaded Articles unavailable')
})
