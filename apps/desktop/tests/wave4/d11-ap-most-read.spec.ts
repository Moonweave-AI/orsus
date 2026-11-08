// @vitest-environment jsdom
/** AP's native public ranking and the browser's distinct challenge outcome. */
import { afterEach, expect, it, vi } from 'vitest'
import { readOpenCliFeed, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const home = 'https://apnews.com/'
const apMostReadFeed = openCliFeedDescriptors.find(source => source.sourceName === 'Associated Press AP')!
const articleA = '/article/11111111111111111111111111111111'
const articleB = '/article/22222222222222222222222222222222'

function fixture(html: string, address = home) {
  const load = () => {
    vi.stubGlobal('location', new URL(address))
    vi.stubGlobal('document', new DOMParser().parseFromString(html, 'text/html'))
    Object.defineProperty(document, 'readyState', { value: 'complete' })
  }
  load()
  const goto = vi.fn(async () => { load() })
  const page = feedPageFixture({ goto, sleep: async () => {}, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  return { page, goto }
}

afterEach(() => vi.unstubAllGlobals())


const author = 'https://apnews.com/author/sample-reporter'
const profile = `<link rel="canonical" href="${author}">
  <meta property="og:url" content="${author}"><meta property="og:type" content="profile">
  <meta property="og:title" content="SAMPLE REPORTER"><h1 class="AuthorLead-name">SAMPLE REPORTER</h1>`
const promo = (path: string, headline: string, excerptPath = path) => `<div class="PageList-items-item">
  <div class="PagePromo"><div class="PagePromo-content">
  <bsp-custom-headline><a href="${path}"><span class="PagePromoContentIcons-text">${headline}</span></a></bsp-custom-headline>
  <div class="PagePromo-description"><a href="${excerptPath}">Publisher synopsis</a></div></div></div></div>`
const listing = (cards: string) => `${profile}<main class="Page-main">
  ${promo('/article/33333333333333333333333333333333', 'Unrelated headline')}
  <div class="AuthorPage-related-content"><form class="SearchResultsModule-form">
    <input name="q" placeholder="Search for more articles by this reporter...">
    <div class="SearchResultsModule-ajaxContent"><bsp-list-loadmore class="PageListStandardD">
    <div class="PageList-items">${cards}</div></bsp-list-loadmore></div></form></div></main>`

it('reads only the selected AP reporter module and matching publisher synopsis', async () => {
  const body = listing(promo(articleA, 'First report') + promo(articleB, 'Second report', articleA)
    + promo('https://example.com' + articleA, 'Foreign story'))
  const { page } = fixture(body, author)
  await expect(readOpenCliFeed(apMostReadFeed, 'F5', page, 30, 2_097_152, author)).resolves.toEqual([
    { id: '11111111111111111111111111111111', url: 'https://apnews.com' + articleA, title: 'First report', summary: 'Publisher synopsis' },
    { id: '22222222222222222222222222222222', url: 'https://apnews.com' + articleB, title: 'Second report' },
  ])
  await expect(readOpenCliFeed(apMostReadFeed, 'F5', fixture(body.replaceAll(author, author + '-other'), author).page,
    30, 2_097_152, author)).rejects.toThrow('AP News reporter profile is unavailable')
  const challenge = '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>'
  await expect(readOpenCliFeed(apMostReadFeed, 'F5', fixture(challenge, author + '?__cf_chl_tk=fixture').page,
    30, 2_097_152, author)).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
})

it('opens the exact public AP story and falls back to the synopsis when its body is hidden', async () => {
  const command = apMostReadFeed.detail?.command
  if (!command) throw new Error('Missing AP article reader')
  const url = 'https://apnews.com' + articleA
  const article = `<link rel="canonical" href="${url}"><meta property="og:url" content="${url}">
    <meta property="og:type" content="article"><meta property="og:title" content="Article title">
    <meta property="og:description" content="Public article synopsis">
    <main class="Page-main"><bsp-story-page><div class="Page-storyBody">
      <div class="Page-byline"><div class="Page-authors"><a href="${author}">Sample Reporter</a></div></div>
      <div class="RichTextStoryBody RichTextBody"><p>Visible story text.</p><p hidden>Hidden article text.</p>
        <div class="Advertisement"><p>Advert text.</p></div></div></div></bsp-story-page></main>`
  await expect(runFeedCommand(apMostReadFeed, command, fixture(article, url).page, 1, 2_097_152, url)).resolves.toEqual([
    { id: '11111111111111111111111111111111', url, title: 'Article title', summary: 'Public article synopsis',
      content: { format: 'text', text: 'Visible story text.' } },
  ])
  const gated = article.replace('<div class="RichTextStoryBody', '<div hidden class="RichTextStoryBody')
  await expect(runFeedCommand(apMostReadFeed, command, fixture(gated, url).page, 1, 2_097_152, url)).resolves.toEqual([
    { id: '11111111111111111111111111111111', url, title: 'Article title', summary: 'Public article synopsis' },
  ])
  await expect(runFeedCommand(apMostReadFeed, command, fixture(article.replace(author, 'https://example.com/author/sample-reporter'), url).page,
    1, 2_097_152, url)).resolves.toEqual([
    { id: '11111111111111111111111111111111', url, title: 'Article title', summary: 'Public article synopsis' },
  ])
  await expect(runFeedCommand(apMostReadFeed, command, fixture(article.replaceAll(articleA, articleB), url).page,
    1, 2_097_152, url)).rejects.toThrow('AP News article synopsis is unavailable')
})
