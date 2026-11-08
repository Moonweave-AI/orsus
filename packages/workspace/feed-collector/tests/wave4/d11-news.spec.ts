/** Public publisher identity, rank, search, and detail constraints. */
import { expect, it } from 'vitest'
import { wave4D11NewsDetailRoutes, wave4D11NewsInputs, wave4D11NewsRoutes, wave4D11NewsSearchRoutes } from '../../src/platform-batches/wave4/d11-news.ts'

const wapo = 'https://www.washingtonpost.com'
const news = 'https://news.google.com'
const reporter = 'Kyle Melnick'
const story = `${wapo}/lifestyle/2026/11/05/local-volunteer-story/`
const sampleId = 'CBMiZXhhbXBsZS1hcnRpY2xl'
const exampleNews = `${news}/rss/articles/${sampleId}`

function rss(title: string, link: string, entries: string) {
  return `<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
    <title>${title}</title><link>${link}</link><description>Feed</description>${entries}</channel></rss>`
}

function row(url: string, byline: string) {
  return `<item><title>Selected story</title><link>${url}</link><guid>${url}</guid><dc:creator>${byline}</dc:creator>
    <pubDate>Thu, 05 Nov 2026 10:00:00 +0000</pubDate><description>Publisher preview</description></item>`
}

it('selects the official author feed and retains articles with the requested byline', async () => {
  const author = wave4D11NewsInputs[0]?.[1]
  if (!author?.readFixed) throw new Error('Missing author RSS reader')
  const target = author.resolve(`${wapo}/people/kyle-melnick/`, 'F5')
  if (!target) throw new Error('Missing author RSS URL')
  expect(target.href).toBe(`${wapo}/arcio/rss/author/kyle-melnick/`)
  expect(author.resolve(`${wapo}/arcio/rss/author/Kyle-Melnick/`, 'F5')?.pathname).toBe('/arcio/rss/author/Kyle-Melnick/')
  expect(author.resolve(`${wapo}/people/kyle-melnick/?redirect=https://another.example`, 'F5')).toBeUndefined()
  expect(author.resolve('https://another.example/people/kyle-melnick/', 'F5')).toBeUndefined()
  const body = rss(reporter, wapo, row(story, reporter)
    + row(`${wapo}/lifestyle/2026/11/05/another-story/`, 'Other Reporter')
    + row('https://another.example/lifestyle/2026/11/05/external-story/', reporter))
  const fetcher: typeof fetch = async (input) => {
    expect(input).toBe(target)
    return new Response(body)
  }
  await expect(author.readFixed(target, fetcher)).resolves.toMatchObject([{
    id: story, url: story, title: 'Selected story', summary: 'Publisher preview',
  }])
  await expect(author.readFixed(target, async () => new Response(body.replace('<title>Kyle Melnick</title>', '<title>Other Reporter</title>'))))
    .rejects.toThrow('another author feed')
  await expect(author.readFixed(target, async () => new Response(rss(reporter, wapo, row(story, 'Other Reporter')))))
    .rejects.toThrow('no articles by the selected author')
  await expect(author.readFixed(target, async () => new Response(rss(reporter, wapo, '')))).resolves.toEqual([])
})

it('keeps the publisher’s explicitly numbered Most Read cards in their source order', () => {
  const route = wave4D11NewsRoutes[0]
  if (!route?.parse) throw new Error('Missing Most Read reader')
  const cards = [1, 2, 3, 4].map(rank => rank % 2 === 0
    ? `<article><a href="/local/2026/11/05/news-${rank}/"><span>${rank}</span><h2>Reader story ${rank}</h2></a></article>`
    : `<article><div>${rank}</div><h2><a href="/local/2026/11/05/news-${rank}/">Reader story ${rank}</a></h2></article>`)
  const page = `<main><div><a href="${story}">Unranked lead story</a></div><section><p>Most Read</p>${cards.join('')}</section></main>`
  expect(route.parse(page).map(item => [item.title, item.summary])).toEqual([1, 2, 3, 4]
    .map(rank => [`Reader story ${rank}`, `Most Read · #${rank}`]))
  expect(() => route.parse?.(page.replace('Most Read', 'Trending'))).toThrow('no readable Most Read')
  expect(() => route.parse?.(page.replace('<span>4</span>', '<span>5</span>'))).toThrow('no readable Most Read')
})

it('exposes only the selected public article’s summary', () => {
  const route = wave4D11NewsDetailRoutes[0]
  if (!route) throw new Error('Missing public teaser reader')
  const item = { id: story, url: story, title: 'Selected story' }
  const html = `<link rel="canonical" href="${story}">
    <meta property="og:type" content="article"><meta property="og:description" content="Publisher &amp; editor preview">
    <script type="application/ld+json">{"articleBody":"Do not read metadata-only article body"}</script>`
  expect(route.resolve(item, 'F5')?.href).toBe(story)
  expect(route.parse(html, item)).toEqual({ text: 'Publisher & editor preview', format: 'text' })
  expect(route.parse(html.replace(story, story.replace('local-volunteer-story', 'other-story')), item)).toBeUndefined()
  expect(route.resolve({ ...item, url: 'https://another.example/story' }, 'F5')).toBeUndefined()
})

it('validates the Google News query before returning native RSS search results', () => {
  const route = wave4D11NewsSearchRoutes[0]
  if (!route) throw new Error('Missing Google News search')
  const query = 'energy & weather'
  expect(route.resolve(query).searchParams.get('q')).toBe(query)
  const body = rss('Google News', `${news}/search?q=energy+%26+weather&amp;hl=en-US`,
    row(exampleNews, 'Publisher') + row('https://example.org/articles/another-story', 'Publisher'))
  expect(route.parse(body, query)).toMatchObject([{ id: sampleId, url: exampleNews, title: 'Selected story' }])
  expect(() => route.parse(body, 'other query')).toThrow('another search feed')
})
