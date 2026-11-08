import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nov7EpicPublisherFeed } from '../../src/feed-sources/wave6/nov7-epic-publisher.ts'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { loadOpenCliCommand } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

async function read(body: string, url = 'https://store.epicgames.com/news', publisher = 'epic-games') {
  const dom = new JSDOM(body, { url })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  const page = feedPageFixture({ evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  const command = nov7EpicPublisherFeed.commands.F5
  if (command?.driver !== 'local') throw new Error('Missing Epic publisher reader')
  try {
    return await command.read({ page, args: { account: publisher }, fetch: vi.fn() })
  } finally {
    dom.window.close()
  }
}

describe('Epic Games publisher announcements', () => {
  it('loads the registered native command with its required resource argument', async () => {
    const command = nov7EpicPublisherFeed.commands.F5
    if (!command) throw new Error('Missing Epic publisher reader')
    await expect(loadOpenCliCommand(command)).resolves.toMatchObject({
      args: [{ name: 'account', required: true }], access: 'read', browser: true,
    })
  })

  it('retains native news articles and available dates, excluding product rosters', async () => {
    expect(nov7EpicPublisherFeed.commands.F2).toBeUndefined()
    expect(nov7EpicPublisherFeed.publicVerificationUrl).toBe('https://store.epicgames.com/en-US/news')
    await expect(read(`<main>
      <article><time datetime="2026-08-15">August 15, 2026</time>
        <a href="/news/millennium-falcon"><h2>Millennium Falcon announcement</h2></a>
        <a href="/news/millennium-falcon">Read more</a></article>
      <div><p>August 10, 2026</p><a href="/news/kitbash-acquires-artstation?lang=en-US">KitBash update</a></div>
      <div><time datetime="2026-11-05">November 5, 2026</time><a href="https://store.epicgames.com/p/game">Product</a></div>
      <a href="/news/undated">Undated</a>
      <div><time datetime="2026-11-06">November 6, 2026</time><a href="https://evil.example/news/post">Offsite</a></div>
    </main>`)).resolves.toEqual([
      { id: 'https://store.epicgames.com/news/millennium-falcon', title: 'Millennium Falcon announcement',
        url: 'https://store.epicgames.com/news/millennium-falcon', publishedAt: '2026-08-15T00:00:00.000Z' },
      { id: 'https://store.epicgames.com/news/kitbash-acquires-artstation', title: 'KitBash update',
        url: 'https://store.epicgames.com/news/kitbash-acquires-artstation', publishedAt: '2026-08-10T00:00:00.000Z' },
      { id: 'https://store.epicgames.com/news/undated', title: 'Undated', url: 'https://store.epicgames.com/news/undated' },
    ])
  })

  it('does not assign a neighboring article date to an undated link', async () => {
    await expect(read(`<main><div><time datetime="2026-08-15"></time><a href="/news/dated">Dated</a></div>
      <div><a href="/news/undated">Undated</a></div></main>`)).resolves.toEqual([
      { id: 'https://store.epicgames.com/news/dated', title: 'Dated', url: 'https://store.epicgames.com/news/dated',
        publishedAt: '2026-08-15T00:00:00.000Z' },
      { id: 'https://store.epicgames.com/news/undated', title: 'Undated', url: 'https://store.epicgames.com/news/undated' },
    ])
  })

  it('reports the actual human security check and rejects shells, other publishers, and other pages', async () => {
    await expect(read('<main>One more step. Please complete a security check to continue</main>'))
      .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
    await expect(read('<main>News</main>')).rejects.toThrow('announcements unavailable')
    await expect(read('<main></main>', 'https://store.epicgames.com/news', 'remedy')).rejects.toThrow('Select the Epic Games publisher')
    await expect(read('<main></main>', 'https://store.epicgames.com/')).rejects.toThrow('different publisher page')
  })
})
