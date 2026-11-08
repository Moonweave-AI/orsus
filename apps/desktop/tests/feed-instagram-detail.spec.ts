import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const ORIGIN = 'https://www.instagram.com'
const CODE = 'DQr0leHAWYa'
const OPERATION = 'PolarisLoggedOutDesktopWWWPostRootContentQuery'

function detailPage(options: { actor?: string; wrongId?: boolean; wrongCode?: boolean; gated?: boolean; photo?: boolean } = {}) {
  const key = `adp_${OPERATION}RelayPreloader_sample`
  const actorID = options.actor ?? '0'
  const mediaId = '3759329587339814426'
  const canonical = `${ORIGIN}/${options.photo ? 'p' : 'reel'}/${CODE}/`
  const visible = { pk: mediaId, code: options.wrongCode ? 'Other1' : CODE, user: { username: 'publisher' }, taken_at: 1762367056,
    caption: { text: 'Exact original caption' }, ...(options.photo ? { product_type: 'feed', media_type: 1 } : { product_type: 'clips', media_type: 2 }) }
  const preload = { actorID, preloaderID: key, queryName: OPERATION,
    variables: { media_id: options.wrongId ? '3759329587339814427' : mediaId } }
  const response = { __bbox: { result: { data: { xig_polaris_media: {
    pk: mediaId, code: CODE, gating_ruling: options.gated ? { type: 'AGE' } : null,
    if_not_gated_logged_out: visible, comments_connection: { edges: [{ node: { text: 'Related comment' } }] },
  } } } } }
  const data = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
    ['CometPlatformRootClient', 'initialize', null, [{ expectedPreloaders: [preload] }]],
    ['RelayPrefetchedStreamCache', 'next', null, [key, response]],
  ] } }]]] }
  const dom = new JSDOM(`<link rel="canonical" href="${canonical}">
    <script type="application/json" data-sjs>${JSON.stringify(data)}</script>`, { url: ORIGIN, runScripts: 'outside-only' })
  return {
    dom,
    page: feedPageFixture({
      goto: vi.fn((url: string) => { dom.reconfigure({ url }) }),
      evaluate: (fn: (arg: never) => unknown, arg: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
    }),
  }
}

function source(name: 'Instagram' | 'Instagram Reels') {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === name)
  if (!descriptor?.detail) throw new Error('Missing public Instagram detail')
  return { descriptor, command: descriptor.detail.command }
}

describe('Instagram public post detail', () => {
  it.each([['Instagram', 'p'], ['Instagram Reels', 'reel']] as const)('opens %s %s by exact shortcode and returns only the caption',
    async (name, kind) => {
      const { descriptor, command } = source(name)
      const { dom, page } = detailPage({ photo: kind === 'p' })
      try {
        const url = `${ORIGIN}/${kind}/${CODE}/`
        await expect(runFeedCommand(descriptor, command, page, 1, 16000, url)).resolves.toEqual([
          { id: CODE, title: 'Exact original caption', url, publishedAt: '2025-11-05T18:24:16.000Z',
            content: { text: 'Exact original caption', format: 'text' } },
        ])
      } finally {
        dom.window.close()
      }
    })

  it.each([{ actor: '42' }, { wrongId: true }, { wrongCode: true }, { gated: true }])('rejects wrong actor or media identity and provider gating',
    async (options) => {
      const { descriptor, command } = source('Instagram Reels')
      const { dom, page } = detailPage(options)
      try {
        await expect(runFeedCommand(descriptor, command, page, 1, 16000, `${ORIGIN}/reel/${CODE}/`))
          .rejects.toThrow('Instagram public post unavailable')
      } finally {
        dom.window.close()
      }
    })
})
