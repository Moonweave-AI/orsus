import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://www.instagram.com'
const TOPIC = ORIGIN + '/popular/coffee/'
const OPERATION = 'PolarisLoggedOutPopularSearchPageQuery'

function fixture(options: { actor?: string; keyword?: string; canonical?: string; edges?: unknown[] } = {}) {
  const video = (code: string, text: string, play_count: number) => ({
    node: { __typename: 'XIGPolarisVideoMedia', code, user: { username: 'publisher' }, caption: { text }, play_count },
  })
  const edges = options.edges ?? [video('ClipA1', 'A coffee recipe', 12), video('ClipB2', 'Another coffee recipe', 5000),
    video('ClipA1', 'Duplicate', 2), video('ClipC3', 'No Popular grid link', 1),
    { node: { ...video('Photo4', 'Still image', 0).node, __typename: 'XIGPolarisImageMedia' } }]
  const key = `adp_${OPERATION}RelayPreloader_sample`
  const preload = { actorID: options.actor ?? '0', preloaderID: key, queryName: OPERATION,
    variables: { keyword: options.keyword ?? 'coffee', include_reel_experience_fields: true, media_count: 12 } }
  const response = { __bbox: { result: { data: { xig_logged_out_popular_search_media_info: { edges } } } } }
  const data = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
    ['CometPlatformRootClient', 'initialize', null, [{ expectedPreloaders: [preload] }]],
    ['RelayPrefetchedStreamCache', 'next', null, [key, response]],
  ] } }]]] }
  return new JSDOM(`<link rel="canonical" href="${options.canonical ?? TOPIC}">
    <script type="application/json" data-sjs>${JSON.stringify(data)}</script>
    <a href="/reel/ClipB2/?utm_source=popular_topic_grid">Second Reel</a>
    <a href="/reel/ClipA1/?utm_source=popular_topic_grid">First Reel</a>
    <a href="/reel/ClipC3/">Unrelated Reel</a>
    <a href="/p/Photo4/?utm_source=popular_topic_grid">Image</a>`, { url: ORIGIN, runScripts: 'outside-only' })
}

async function read(dom: JSDOM, input = TOPIC, sourceName = 'Instagram Reels') {
  const source = openCliFeedDescriptors.find(source => source.sourceName === sourceName)
  if (!source?.commands.F4) throw new Error('Missing Instagram Popular Reels')
  const page = feedPageFixture({
    goto: vi.fn((url: string) => { dom.reconfigure({ url }) }),
    evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  return runFeedCommand(source, source.commands.F4, page, 20, 16000, input)
}

describe('Instagram public Popular topic', () => {
  it('keeps the exact topic’s native Reel edges in provider order', async () => {
    const dom = fixture()
    try {
      const rows = await read(dom, TOPIC + '?utm_source=popular_home')
      expect(rows.map(row => row.id)).toEqual(['ClipA1', 'ClipB2'])
      expect(rows[0]).toEqual({
        id: 'ClipA1', title: 'A coffee recipe', url: ORIGIN + '/reel/ClipA1/',
        summary: '@publisher · Popular Reels · coffee', content: { text: 'A coffee recipe', format: 'text' },
      })
    } finally {
      dom.window.close()
    }
  })

  it('exposes the same selected Popular Reels scope under Instagram', async () => {
    const dom = fixture()
    try {
      await expect(read(dom, TOPIC, 'Instagram')).resolves.toMatchObject([{ id: 'ClipA1' }, { id: 'ClipB2' }])
    } finally {
      dom.window.close()
    }
  })

  it.each([
    [{ keyword: 'sports' }, 'Instagram Popular topic data unavailable'],
    [{ actor: '42' }, 'Instagram Popular topic data unavailable'],
    [{ canonical: ORIGIN + '/popular/sports/' }, 'Instagram did not open the selected Popular topic'],
  ] as const)('rejects a mismatched topic, account, or canonical page (%o)', async (options, error) => {
    const dom = fixture(options)
    try {
      await expect(read(dom)).rejects.toThrow(error)
    } finally {
      dom.window.close()
    }
  })

  it('accepts an explicit empty native connection and rejects non-Popular resources', async () => {
    const dom = fixture({ edges: [] })
    try {
      await expect(read(dom)).resolves.toEqual([])
      await expect(read(dom, ORIGIN + '/reel/ClipA1/')).rejects.toThrow('Invalid feed resource')
      await expect(read(dom, 'https://example.org/popular/coffee/')).rejects.toThrow('Invalid feed resource')
    } finally {
      dom.window.close()
    }
  })
})
