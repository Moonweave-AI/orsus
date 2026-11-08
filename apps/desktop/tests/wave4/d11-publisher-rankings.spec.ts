// @vitest-environment jsdom
/** Publisher labels, rank order, and matching article previews. */
import { afterEach, expect, it, vi } from 'vitest'
import { publisherRankingFeeds } from '../../src/feed-sources/wave4/d11-publisher-rankings.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

const samples = [
  {
    name: 'CNBC', first: '/2026/11/06/first.html', second: '/2026/11/05/second.html', label: 'Trending Now',
    rank: (one: string, two: string) => `<div class="TrendingNow-container"><h2 class="TrendingNow-heading">Trending Now</h2><ul>
      <li class="TrendingNowItem-storyItem"><div class="TrendingNowItem-number">1</div><a class="TrendingNowItem-title" href="${one}">First</a></li>
      <li class="TrendingNowItem-storyItem"><div class="TrendingNowItem-number">2</div><a class="TrendingNowItem-title" href="${two}">Second</a></li></ul></div>`,
  },
  {
    name: 'Science Magazine', first: '/content/article/first', second: '/content/article/second', label: 'Most Read · Past Month',
    rank: (one: string, two: string) => `<div class="row"><div class="col-12"><h2><span>most read</span>
      <i class="section-info" data-original-title="Our most popular articles from the past month"></i></h2></div>
      <div class="col-12"><div class="multi-search--numbered"><div class="card--numeric"><h3><a href="${one}">First</a></h3></div>
      <div class="card--numeric"><h3><a href="${two}">Second</a></h3></div></div></div></div>`,
  },
  {
    name: 'The Wall Street Journal', first: '/opinion/first-12345678', second: '/opinion/second-aabbccdd', label: 'Most Popular · Opinion',
    rank: (one: string, two: string) => `<div data-layout-type="most-popular-opinion"><h2>Most Popular</h2>
      <a data-testid="flexcard-headline" href="${one}?mod=opinion_trendingnow_article_pos1">First</a>
      <a data-testid="flexcard-headline" href="${two}?mod=opinion_trendingnow_article_pos2">Second</a></div>`,
  },
]

it.each(samples)('collects and opens ranked $name articles', async ({ name, first, second, label, rank }) => {
  const source = publisherRankingFeeds.find(item => item.sourceName === name)
  const command = source?.commands.F4
  const detail = source?.detail?.command
  if (!source || command?.driver !== 'local' || detail?.driver !== 'local' || !source.publicVerificationUrl) throw new Error('Missing ranking reader')
  let identity = source.origin + first
  const open = (url: string, markup: string) => {
    vi.stubGlobal('location', Object.assign(new URL(url), { assign: (target: string) => { open(target, article(identity)) } }))
    vi.stubGlobal('document', new DOMParser().parseFromString(markup, 'text/html'))
  }
  const url = source.origin + first
  const article = (identity: string) => `<meta property="og:url" content="${identity}"><meta property="og:type" content="article">
    <meta property="og:title" content="First"><meta property="og:description" content="Publisher synopsis">`
  const page = feedPageFixture({
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
    goto: async (target: string) => { open(target, article(identity)) },
  })
  const context = { page, args: {}, fetch: vi.fn() }
  const preview = name === 'The Wall Street Journal' ? '<p data-testid="flexcard-text">First preview</p>' : 'First'
  open(source.publicVerificationUrl, `<section><a href="/other/latest">Latest</a><a href="${first}">${preview}</a></section>${rank(first, second)}`)
  await expect(command.read(context)).resolves.toEqual([first, second].map((path, index) => ({
    id: source.origin + path, url: source.origin + path, title: index ? 'Second' : 'First',
    summary: `${label} · #${index + 1}${!index && name === 'The Wall Street Journal' ? '\nFirst preview' : ''}`,
  })))
  open(source.publicVerificationUrl, rank(first, 'https://different.example' + second))
  await expect(command.read(context)).rejects.toThrow('Invalid publisher ranking article')
  await expect(detail.read({ ...context, args: { url } })).resolves.toEqual([{ id: url, url, title: 'First', summary: 'Publisher synopsis' }])
  identity = source.origin + second
  open(source.publicVerificationUrl, rank(first, second))
  await expect(detail.read({ ...context, args: { url } })).resolves.toEqual([])
})
