/** The shipped Web composition reads, searches, and subscribes through the Feed Host. */
import { chromium, type Page } from 'playwright'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { ORGANIZATION_PROFILE, ensurePersonalSpace } from './customize-support.ts'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

/** Feed is a tab of the organization profile's Customize page. */
async function openFeed(page: Page): Promise<void> {
  await page.evaluate(() => { window.location.hash = '#/customize/feeds' })
  await page.getByRole('region', { name: 'All sources' }).waitFor()
}

describe('web e2e: feed reader', () => {
  it('reads and searches through the Host and renders account prerequisites', async () => {
    const originalFetch = globalThis.fetch
    let requests = 0
    let channelRequests = 0
    let platformSearches = 0
    let platformDetails = 0
    const channelId = 'UC_x5XG1OV2P6uZZ5FSM9Ttw'
    globalThis.fetch = (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`) {
        channelRequests++
        return Promise.resolve(new Response('<feed><entry><id>yt:video:test</id><title>Fixture upload</title><link href="https://www.youtube.com/watch?v=test"/></entry></feed>'))
      }
      if (url === 'https://hn.algolia.com/api/v1/search?query=feed+fixture&tags=story&hitsPerPage=30') {
        platformSearches++
        return Promise.resolve(Response.json({ hits: [{ objectID: '12345', title: 'Platform match' }] }))
      }
      if (url === 'https://hacker-news.firebaseio.com/v0/item/12345.json') {
        platformDetails++
        return Promise.resolve(Response.json({ id: 12345, text: '<p>Platform body</p><script>hidden markup</script>' }))
      }
      // The source's search also asks the web; only the Host's own loopback requests leave the fixtures.
      if (new URL(url).hostname === '127.0.0.1') return originalFetch(input, init)
      if (url !== 'https://feeds.bbci.co.uk/news/rss.xml') return Promise.resolve(new Response(null, { status: 404 }))
      requests++
      return Promise.resolve(new Response('<?xml version="1.0"?><rss version="2.0"><channel><title>BBC</title><item><guid>fixture-1</guid><title>Fixture headline</title><link>https://example.com/story</link><description>Fixture summary</description></item></channel></rss>', { headers: { 'content-type': 'application/rss+xml' } }))
    }
    onTestFinished(() => { globalThis.fetch = originalFetch })
    const scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, firstUse: true })
    onTestFinished(() => scaffold.close())
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl)
      await openFeed(page)
      const catalog = page.getByRole('region', { name: 'All sources' })
      // A chosen source replaces the catalog; its back button returns to it.
      const choose = async (name: RegExp) => {
        await page.getByRole('button', { name: 'Back to sources', exact: true }).click()
        await catalog.getByRole('button', { name }).click()
      }
      await catalog.getByRole('button', { name: /BBC/ }).click()
      await page.getByRole('button', { name: 'Creators · Available' }).click()
      await page.getByRole('button', { name: 'Read', exact: true }).click()
      expect(await page.getByRole('link', { name: 'Fixture headline' }).getAttribute('href')).toBe('https://example.com/story')
      expect(requests).toBe(1)
      await page.getByRole('tab', { name: 'Search', exact: true }).click()
      // The source's one search covers its live content and its saved items.
      const savedSearch = page.getByRole('region', { name: 'Free live search' })
      await savedSearch.getByRole('searchbox').fill('Fixture headline')
      await savedSearch.getByRole('button', { name: 'Search', exact: true }).click()
      await savedSearch.getByRole('link', { name: 'Fixture headline' }).waitFor()
      await savedSearch.getByRole('button', { name: 'Read item', description: 'Fixture headline' }).click()
      await savedSearch.getByRole('heading', { name: 'Saved summary' }).waitFor()
      expect(requests).toBe(1)
      await page.getByRole('tab', { name: 'Collection schedule', exact: true }).click()
      await page.getByRole('button', { name: 'Automatically collect' }).click()
      await page.getByRole('button', { name: 'Stop collecting' }).waitFor()
      await expect.poll(() => requests).toBeGreaterThan(1)
      await page.reload()
      await openFeed(page)
      await page.getByRole('button', { name: /BBC · Creators/ }).click()
      await page.getByRole('tab', { name: 'Collection schedule', exact: true }).click()
      await page.getByText('Saved snapshot', { exact: false }).waitFor()
      await page.getByRole('button', { name: 'Stop collecting' }).click()
      await page.getByRole('button', { name: 'Automatically collect' }).waitFor()

      await choose(/YouTube频道Atom/)
      await page.getByRole('button', { name: 'Creators · Resource required' }).click()
      const read = page.getByRole('button', { name: 'Read', exact: true })
      expect(await read.isDisabled()).toBe(true)
      await page.getByLabel('Channel', { exact: true }).fill(channelId)
      await read.click()
      expect(await page.getByRole('link', { name: 'Fixture upload' }).getAttribute('href')).toBe('https://www.youtube.com/watch?v=test')
      expect(channelRequests).toBe(1)

      await choose(/Hacker News/)
      await page.getByRole('tab', { name: 'Search', exact: true }).click()
      const platformSearch = page.getByRole('region', { name: 'Free live search' })
      await platformSearch.getByRole('searchbox').fill('feed fixture')
      await platformSearch.getByRole('button', { name: 'Search', exact: true }).click()
      await platformSearch.getByRole('link', { name: 'Platform match' }).waitFor()
      await platformSearch.getByRole('button', { name: 'Read item' }).click()
      await platformSearch.getByText('Platform body', { exact: true }).waitFor()
      await platformSearch.getByText('Fetched from the platform', { exact: true }).waitFor()
      expect(await platformSearch.getByText('hidden markup').count()).toBe(0)
      expect(platformSearches).toBe(1)
      expect(platformDetails).toBe(1)

      await choose(/Mastodon/)
      await page.getByRole('button', { name: 'Following · Connection required' }).click()
      await page.getByText('Connect a Mastodon account to read this flow.').waitFor()
      expect(await page.getByLabel('Mastodon server URL').isVisible()).toBe(true)
      expect(await page.getByLabel('App password').count()).toBe(0)

      await choose(/GMX Mail/)
      expect(await page.getByLabel('App password').getAttribute('type')).toBe('password')
      expect(await page.getByLabel('Mastodon server URL').count()).toBe(0)
    } finally {
      await browser.close()
    }
  })
})

describe('Web feed publisher operations', () => {
  it('opens the publisher article returned by native search', async () => {
    const transport = globalThis.fetch
    const origin = 'https://aiera.com.cn'
    const article = `${origin}/asi-post.html?id=123456`
    const searchTitle = 'AI publisher result'
    const articleBody = 'Publisher article body available after opening the item.'
    const calls: string[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const target = input instanceof Request ? input.url : String(input)
      if (!target.startsWith(`${origin}/`)) return transport(input, init)
      const url = new URL(target)
      calls.push(url.pathname)
      if (url.pathname === '/wp-json/wp/v2/search' && url.searchParams.get('search') === 'AI') {
        return Promise.resolve(Response.json([{ id: 123456, title: searchTitle, type: 'post', subtype: 'post' }]))
      }
      if (url.pathname === '/wp-json/wp/v2/posts/123456') {
        return Promise.resolve(Response.json({
          id: 123456, link: article, content: { protected: false, rendered: `<p>${articleBody}</p>` },
        }))
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const scaffold = await launchWebScaffold({ ...ORGANIZATION_PROFILE, firstUse: true })
    onTestFinished(() => scaffold.close())
    await ensurePersonalSpace(scaffold)
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      await page.goto(scaffold.authenticatedUrl)
      await openFeed(page)
      await page.getByRole('region', { name: 'All sources' }).getByRole('button', { name: /新智元/ }).click()
      await page.getByRole('tab', { name: 'Search', exact: true }).click()
      const search = page.getByRole('region', { name: 'Free live search' })
      await search.getByRole('searchbox').fill('AI')
      await search.getByRole('button', { name: 'Search', exact: true }).click()
      expect(await search.getByRole('link', { name: searchTitle }).getAttribute('href')).toBe(article)
      const item = search.getByRole('article').filter({ hasText: searchTitle })
      await item.getByRole('button', { name: 'Read item' }).click()
      await item.getByRole('heading', { name: 'Full text' }).waitFor()
      await item.getByText(articleBody, { exact: true }).waitFor()
      expect(calls).toEqual(['/wp-json/wp/v2/search', '/wp-json/wp/v2/posts/123456'])
    } finally {
      await browser.close()
    }
  })
})
