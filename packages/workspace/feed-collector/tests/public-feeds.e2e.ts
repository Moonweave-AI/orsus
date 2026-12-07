/** Opt-in public provider reads, retained searches, and item opens depend on upstream availability. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { describe, expect, it } from 'vitest'
import FeedController from '../src/index.ts'
import { routes } from '../src/routes.ts'

const cases = [
  ...routes.map(({ sourceName, flow }) => ({ sourceName, flow, input: undefined })),
  { sourceName: 'RSS / Atom 任意网站', flow: 'F2', input: 'https://github.com/nodejs/node/releases.atom' },
  { sourceName: 'JSON Feed任意网站', flow: 'F2', input: 'https://daringfireball.net/feeds/json' },
  { sourceName: 'Podcast通用RSS', flow: 'F2', input: 'https://feeds.npr.org/500005/podcast.xml' },
  { sourceName: 'GitHub Releases', flow: 'F5', input: 'microsoft/vscode' },
  { sourceName: 'Maven Central', flow: 'F5', input: 'org.apache.commons:commons-lang3' },
  { sourceName: 'Git提交Release Atom', flow: 'F2', input: 'nodejs/node' },
  { sourceName: 'Git提交Release Atom', flow: 'F5', input: 'nodejs/node' },
  { sourceName: 'YouTube频道Atom', flow: 'F2', input: 'UC_x5XG1OV2P6uZZ5FSM9Ttw' },
  { sourceName: 'YouTube频道Atom', flow: 'F5', input: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw' },
  { sourceName: 'YouTube', flow: 'F5', input: 'UCBR8-60-B28hp2BmDPdntcQ' },
  { sourceName: 'Discourse站点集群', flow: 'F3', input: 'https://meta.discourse.org' },
  { sourceName: 'WordPress自托管站点', flow: 'F5', input: 'https://hackaday.com/blog/' },
  { sourceName: 'Ghost出版平台', flow: 'F5', input: 'https://ghost.org/changelog' },
  { sourceName: '博客CMS公开API', flow: 'F2', input: 'https://wordpress.org/news/' },
  { sourceName: '博客CMS公开API', flow: 'F5', input: 'https://ghost.org/changelog/' },
  { sourceName: '博客CMS公开API', flow: 'F2', input: 'https://ghost.org/changelog/rss/' },
  { sourceName: 'Bluesky', flow: 'F5', input: 'atproto.com' },
  { sourceName: 'Bluesky', flow: 'F3', input: 'https://bsky.app/profile/bsky.app/feed/whats-hot' },
  { sourceName: 'Nostr', flow: 'F2', input: 'npub1sg6plzptd64u62a878hep2kev88swjh3tw00gjsfl8f237lmu63q0uf63m' },
  { sourceName: 'Mastodon', flow: 'F4', input: 'https://mastodon.social' },
  { sourceName: 'ActivityPub实例', flow: 'F5', input: 'https://social.vivaldi.net/users/Vivaldi' },
  { sourceName: 'ActivityPub实例', flow: 'F5', input: '@fosstodon@fosstodon.org' },
  { sourceName: 'PeerTube', flow: 'F5', input: 'https://peertube.v1.root42.de/c/root42' },
  { sourceName: 'Lemmy', flow: 'F2', input: 'https://lemmy.world/c/technology' },
  { sourceName: 'Substack', flow: 'F5', input: 'on' },
  { sourceName: 'Tumblr', flow: 'F5', input: 'staff' },
  { sourceName: 'Tumblr博客', flow: 'F5', input: 'staff' },
  { sourceName: 'Medium', flow: 'F5', input: 'medium-blog' },
  { sourceName: 'PubMed', flow: 'F5', input: 'asthma' },
  { sourceName: 'Hugging Face', flow: 'F3', input: 'model:openai/whisper-large-v3' },
  { sourceName: 'Hugging Face Daily Papers', flow: 'F5', input: 'akhaliq' },
  { sourceName: '豆瓣', flow: 'F5', input: '281976266' },
  { sourceName: 'Fantia', flow: 'F5', input: '30354' },
  { sourceName: 'Tripadvisor', flow: 'F4', input: '2025/beaches' },
  { sourceName: 'Tripadvisor', flow: 'F4', input: '2026/beaches' },
  { sourceName: 'Tripadvisor', flow: 'F4', input: '2026/hotels' },
  { sourceName: 'Booking.com', flow: 'F4', input: '2025' },
  { sourceName: 'Booking.com', flow: 'F4', input: '2026' },
  { sourceName: 'Airbnb', flow: 'F4', input: '2026/uk-rural' },
  { sourceName: 'Airbnb', flow: 'F4', input: '2026/uk-city-fringe' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/emea/searches' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/emea/growth' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/apac/searches' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/apac/growth' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/amer/searches' },
  { sourceName: 'Skyscanner', flow: 'F4', input: '2026/amer/growth' },
  { sourceName: '腾讯文档公开页', flow: 'F5', input: 'https://docs.qq.com/doc/DQUpZSWtBd0JLcWdT' },
  { sourceName: '石墨文档公开页', flow: 'F5', input: 'https://shimo.im/docs/WlArzbzMabtOm2A2' },
  { sourceName: 'MyAnimeList', flow: 'F4', input: 'https://myanimelist.net/topmanga.php' },
  { sourceName: 'LinkedIn', flow: 'F4', input: 'https://www.linkedin.com/top-content/innovation/ai-trends-and-innovations/top-emerging-ai-use-cases-and-their-capabilities/' },
  { sourceName: 'LinkedIn', flow: 'F4', input: 'https://www.linkedin.com/top-content/marketing/linkedin-content-and-ads/content-ideas-that-perform-well-on-linkedin/' },
  { sourceName: 'Naver News', flow: 'F5', input: 'https://media.naver.com/journalist/001/79488' },
  { sourceName: 'Naver News', flow: 'F5', input: 'https://media.naver.com/journalist/056/78964' },
  { sourceName: '携程', flow: 'F4', input: 'https://m.ctrip.com/webapp/xranking/cranking/crankingCity/100001406590.html' },
  { sourceName: '携程', flow: 'F4', input: '100001406672' },
] as const

describe.runIf(process.env.DSH_TEST_PUBLIC_FEEDS === '1')('public feeds', () => {
  it.concurrent.each(cases)('reads $sourceName $flow ($input)', async ({ sourceName, flow, input }) => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    const invocation: RemoteInvocation = {
      peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal,
      uplink: async function* () {},
    }
    const collector = new FeedController(ctx.extend({ invocation }), {
      timeoutMs: 10000,
      maxBytes: 2097152,
      maxItems: 30,
      refreshIntervalMs: 60000,
      maxInputReads: 4,
      maxInputRedirects: 3,
      mastodonAuthorizationTimeoutMs: 300000,
      authorizationBroker: 'https://auth.moonweaveai.org',
    })
    try {
      const source = collector.catalog().find(entry => entry.name === sourceName)
      if (!source) throw new Error(`Unknown catalog source: ${sourceName}`)
      const result = await (input ? collector.readInput(source.id, flow, input) : collector.read(source.id, flow))
      expect(result.status).toBe('ok')
      if (result.status === 'ok') {
        expect(result.items.length).toBeGreaterThan(0)
        expect(result.items.length).toBeLessThanOrEqual(30)
        const first = result.items[0]
        if (!first?.ref) throw new Error('Public feed did not retain its first item')
        const search = await collector.search({
          mode: 'collected', source: source.id, flow, query: first.title.slice(0, 80), limit: 30,
        })
        expect(search.status).toBe('ok')
        if (search.status === 'ok') expect(search.items.some(hit => hit.ref === first.ref)).toBe(true)
        const detail = await collector.readItem(first.ref)
        expect(detail).toMatchObject({ status: 'ok', hit: { ref: first.ref, source: source.id, flow, item: { id: first.id } } })
        if (sourceName === 'LinkedIn') {
          expect(first.summary).toMatch(/^#1 · LinkedIn Top Content · /)
          const expectedText1: unknown = expect.stringMatching(/.{100}/s)
          expect(detail).toMatchObject({ content: { kind: 'full', text: expectedText1 } })
        }
        if (sourceName === '博客CMS公开API') {
          const expectedText2: unknown = expect.stringMatching(/\S/)
          expect(detail).toMatchObject({ content: { kind: 'full', text: expectedText2 } })
        }
        if (sourceName === '界面新闻' && flow === 'F4') {
          expect(result.items.map(item => item.summary)).toEqual(result.items.map((_, index) => `最热 · #${index + 1}`))
          const expectedText3: unknown = expect.stringMatching(/.{100}/s)
          expect(detail).toMatchObject({ content: { kind: 'summary', text: expectedText3 } })
        }
        if (sourceName === 'Nikkei Asia' && flow === 'F4') {
          expect(result.items.map(item => item.summary)).toEqual(result.items.map((_, index) => `Most Read · #${index + 1}`))
          const expectedText4: unknown = expect.not.stringMatching(/^Most Read · #/)
          expect(detail).toMatchObject({ content: { kind: 'summary', text: expectedText4 } })
        }
        if (sourceName === '财新' && flow === 'F4') {
          expect(first.url).toMatch(new RegExp(`^https://[a-z-]+\\.caixin\\.com/\\d{4}-\\d{2}-\\d{2}/${first.id}\\.html$`))
          const expectedText5: unknown = expect.stringMatching(/\S/)
          expect(detail).toMatchObject({ content: { kind: 'summary', origin: 'native', text: expectedText5 } })
          const found = await collector.search({ mode: 'native', source: source.id, flow: 'F5', query: '人工智能', limit: 5 })
          expect(found.status).toBe('ok')
          if (found.status !== 'ok' || !found.items[0]) throw new Error('财新文章搜索未返回结果')
          const hit = found.items[0]
          expect(await collector.readItem(hit.ref)).toMatchObject({
            status: 'ok', hit: { item: { id: hit.item.id } }, content: { kind: 'summary', origin: 'native' },
          })
        }
        if (sourceName === 'YouTube') {
          expect(first.id).toBeTruthy()
          expect(first.title).toBeTruthy()
          expect(first.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/)
          expect(first).not.toHaveProperty('publishedAt')
        }
      }
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
    }
  })
})
