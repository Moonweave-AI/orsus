// @vitest-environment jsdom
/** Media-distinct cards (Video, Image + Lightbox, Article + Reader Drawer), free cross-source search, and zero raw F1-F6 codes. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedItemRef, FeedItemResult, FeedSearchResult, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { FeedItem } from '../src/client/FeedItems.tsx'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const auth = {
  mastodonConnection: async () => null, beginMastodon: async () => null,
  finishMastodon: async () => null, disconnectMastodon: async () => true,
  finishMastodonResult: async () => ({ ok: false as const, code: 'pending' as const }),
}

describe('media-distinct feed cards and cross-source search UI', () => {
  it('renders distinct Video, Image (with collage + Lightbox), and Article (with Reader Drawer) cards', async () => {
    const ref = 'a'.repeat(64) as FeedItemRef
    const readItem = vi.fn(async (): Promise<FeedItemResult> => ({
      status: 'ok',
      hit: {
        ref,
        source: 'hn' as FeedSourceId,
        fetchedAt: '2026-12-01T10:00:00Z',
        item: { id: 'art-1', title: 'Editorial Deep Dive', ref },
      },
      content: { kind: 'full', format: 'text', text: 'Full formatted editorial article text.' },
    }))

    const { container } = render(
      <div>
        <FeedItem
          item={{
            id: 'vid-1',
            title: 'Agent Architecture Keynote',
            mediaType: 'video',
            author: 'Ada',
            sourceName: 'YouTube',
            coverUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
            videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
            durationText: '12:45',
            excerpt: 'Walkthrough of deterministic agent pipelines.',
            publishedAt: '2026-12-01T10:00:00Z',
          }}
          t={makeTranslate(en)}
        />
        <FeedItem
          item={{
            id: 'img-1',
            title: 'Minimal UI Explorations',
            mediaType: 'image',
            author: 'Mina',
            sourceName: 'Dribbble',
            images: [
              'https://cdn.example.org/1.png',
              'https://cdn.example.org/2.png',
              'https://cdn.example.org/3.png',
              'https://cdn.example.org/4.png',
              'https://cdn.example.org/5.png',
            ],
            excerpt: 'Neutral obsidian and crisp white card studies.',
          }}
          t={makeTranslate(en)}
        />
        <FeedItem
          item={{
            id: 'art-1',
            ref,
            title: 'Editorial Deep Dive',
            mediaType: 'article',
            author: 'Grace',
            sourceName: 'Engineering Blog',
            coverUrl: 'https://cdn.example.org/cover.webp',
            url: 'https://eng.example.org/deep-dive',
            summary: '<p>Substantive <b>clean</b> excerpt without raw tags.</p>',
            tags: ['Systems', 'AI'],
          }}
          readItem={readItem}
          t={makeTranslate(en)}
        />
      </div>,
    )

    // 1. Video card
    const videoCard = container.querySelector('[data-media-type="video"]')!
    expect(videoCard).toBeTruthy()
    expect(within(videoCard as HTMLElement).getByText('12:45')).toBeTruthy()
    expect(within(videoCard as HTMLElement).getByText('Video')).toBeTruthy()
    expect(within(videoCard as HTMLElement).getByText('Ada')).toBeTruthy()
    fireEvent.click(within(videoCard as HTMLElement).getByRole('button', { name: 'Preview' }))
    expect(within(videoCard as HTMLElement).getByRole('dialog', { name: en.videoDrawerTitle })).toBeTruthy()

    // 2. Image collage card + overflow + Lightbox
    const imageCard = container.querySelector('[data-media-type="image"]')!
    expect(imageCard).toBeTruthy()
    expect(within(imageCard as HTMLElement).getByText('+2')).toBeTruthy()
    fireEvent.click(within(imageCard as HTMLElement).getByRole('button', { name: 'Minimal UI Explorations (1)' }))
    const lightbox = screen.getByRole('dialog', { name: en.lightboxTitle })
    expect(within(lightbox).getByText('1 / 5')).toBeTruthy()
    fireEvent.click(within(lightbox).getByRole('button', { name: en.lightboxNext }))
    expect(within(lightbox).getByText('2 / 5')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en.lightboxTitle })).toBeNull()

    // 3. Article card (clean excerpt without raw HTML + Reader Drawer)
    const articleCard = container.querySelector('[data-media-type="article"]')!
    expect(articleCard).toBeTruthy()
    expect(articleCard.textContent).toContain('Substantive clean excerpt without raw tags.')
    expect(articleCard.textContent).not.toContain('<b>')
    expect(within(articleCard as HTMLElement).getByText('Systems')).toBeTruthy()
    fireEvent.click(within(articleCard as HTMLElement).getByRole('button', { name: en.readItem }))
    expect(await within(articleCard as HTMLElement).findByText('Full formatted editorial article text.')).toBeTruthy()
    expect(readItem).toHaveBeenCalledWith(ref)
  })

  it('omits Ask AI without an agent service, opens an agent session when provided, and reports failures inline', async () => {
    const item = {
      id: 'ask-1', title: 'Release notes', mediaType: 'article' as const, author: 'Ada', sourceName: 'Lobsters',
      url: 'https://example.org/notes', excerpt: 'A short summary.',
    }
    const { rerender } = render(<FeedItem item={item} t={makeTranslate(en)} />)
    expect(screen.queryByRole('button', { name: en.askAgent })).toBeNull()

    const askAgent = vi.fn()
    rerender(<FeedItem item={item} askAgent={askAgent} t={makeTranslate(en)} />)
    fireEvent.click(screen.getByRole('button', { name: en.askAgent }))
    await vi.waitFor(() => {
      expect(askAgent).toHaveBeenCalledExactlyOnceWith(
        ['Analyze this article item from Lobsters:', 'Title: Release notes', 'Author: Ada',
          'URL: https://example.org/notes', 'Summary: A short summary.'].join('\n'),
      )
    })

    const askPlain = vi.fn()
    rerender(<FeedItem item={{ ...item, excerpt: '<p></p>' }} askAgent={askPlain} t={makeTranslate(en)} />)
    fireEvent.click(screen.getByRole('button', { name: en.askAgent }))
    await vi.waitFor(() => { expect(askPlain).toHaveBeenCalledOnce() })
    expect(askPlain.mock.calls[0]?.[0]).not.toContain('Summary:')

    const failingAsk = vi.fn(async () => { throw new Error('Open a workspace first to ask AI.') })
    rerender(<FeedItem item={item} askAgent={failingAsk} t={makeTranslate(en)} />)
    fireEvent.click(screen.getByRole('button', { name: en.askAgent }))
    expect((await screen.findByRole('alert')).textContent).toBe('Open a workspace first to ask AI.')
  })

  it('previews official feed URLs and stores each selected publication only after a successful read', async () => {
    const upsertSubscription = vi.fn(async () => {})
    const readInput = vi.fn(async (_source: FeedSourceId, _flow: string, resource: string) => ({
      status: 'ok' as const, items: [{ id: '1', title: resource }], fetchedAt: '2026-12-01T00:00:00Z',
    }))
    render(<FeedPage {...auth} t={makeTranslate(en)} readInput={readInput} upsertSubscription={upsertSubscription}
      read={async () => ({ status: 'failed' })} catalog={async () => [
        { id: 'rss' as FeedSourceId, name: 'RSS / Atom 任意网站', category: 'Media', flows: ['F2'], available: ['F2'] },
        { id: 'gh' as FeedSourceId, name: 'GitHub', category: 'Code', flows: ['F2'], available: ['F2'], inputFlows: ['F2'] },
      ]} />)
    fireEvent.click(await screen.findByRole('button', { name: en.quickRssToggle }))
    expect(screen.queryByRole('button', { name: '+ GitHub' })).toBeNull()
    for (const [label, resource] of [
      [en.publisherChinanewsFinance, 'https://www.chinanews.com.cn/rss/finance.xml'],
      [en.publisherBbcBusiness, 'https://feeds.bbci.co.uk/news/business/rss.xml'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.quickRssHeading }).value).toBe(resource)
      expect(readInput).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: en.quickRssSubmit }))
      await waitFor(() => { expect(upsertSubscription).toHaveBeenCalledWith({ source: 'rss', flow: 'F2', resource, enabled: true }) })
      expect(readInput).toHaveBeenCalledWith('rss', 'F2', resource)
      readInput.mockClear()
    }
    expect(document.querySelectorAll('[data-media-type] li, li[data-media-type]')).toHaveLength(2)
  })

  it('refuses quick RSS and preset subscriptions when reading fails or subscription storage is absent', async () => {
    const upsertSubscription = vi.fn(async () => {})
    const readInput = vi.fn(async () => ({ status: 'failed' as const }))
    const read = vi.fn(async () => ({ status: 'unavailable' as const }))
    const catalog = async () => [
      { id: 'rss' as FeedSourceId, name: 'RSS / Atom 任意网站', category: 'Media', flows: ['F2' as const], available: ['F2' as const] },
      { id: 'hn' as FeedSourceId, name: 'Hacker News', category: 'Development', flows: ['F4' as const], available: ['F4' as const] },
    ]

    const { rerender } = render(
      <FeedPage
        {...auth}
        t={makeTranslate(en)}
        catalog={catalog}
        read={read}
        readInput={readInput}
        upsertSubscription={upsertSubscription}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: en.quickRssToggle }))
    const urlInput = screen.getByRole<HTMLInputElement>('textbox', { name: en.quickRssHeading })
    fireEvent.change(urlInput, { target: { value: 'https://example.org/broken.xml' } })
    fireEvent.click(screen.getByRole('button', { name: en.quickRssSubmit }))
    expect((await screen.findByRole('alert')).textContent).toBe(en.failed)
    expect(urlInput.value).toBe('https://example.org/broken.xml')
    expect(upsertSubscription).not.toHaveBeenCalled()
    expect(screen.queryByText(en.quickRssSubscribed)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '+ Hacker News' }))
    await vi.waitFor(() => { expect(read).toHaveBeenCalledWith('hn', 'F4') })
    expect((await screen.findByRole('alert')).textContent).toBe(en.failed)
    expect(upsertSubscription).not.toHaveBeenCalled()
    expect(screen.queryByText(en.quickRssSubscribed)).toBeNull()

    // Without upsertSubscription, quick subscribe fails in place instead of claiming subscription succeeded.
    rerender(
      <FeedPage
        {...auth}
        t={makeTranslate(en)}
        catalog={catalog}
        read={async () => ({ status: 'ok', items: [], fetchedAt: '2026-12-01T00:00:00Z' })}
        readInput={async () => ({ status: 'ok', items: [], fetchedAt: '2026-12-01T00:00:00Z' })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: en.quickRssSubmit }))
    expect((await screen.findByRole('alert')).textContent).toBe(en.subscriptionError)
    expect(urlInput.value).toBe('https://example.org/broken.xml')
    expect(screen.queryByText(en.quickRssSubscribed)).toBeNull()
  })

  it('supports free cross-source search, media filters, Customize sync, and shows no F1-F6 codes or Source center banner', async () => {
    const vidRef = 'b'.repeat(64) as FeedItemRef
    const artRef = 'c'.repeat(64) as FeedItemRef
    const searchItems = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok',
      mode: 'all',
      truncated: false,
      items: [
        {
          ref: vidRef,
          source: 'yt' as FeedSourceId,
          origin: 'discovery',
          fetchedAt: '2026-12-01T10:00:00Z',
          item: {
            id: 'yt:1',
            ref: vidRef,
            title: 'TypeScript 6 Keynote',
            mediaType: 'video',
            sourceName: 'YouTube',
            durationText: '18:05',
            coverUrl: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg',
          },
        },
        {
          ref: artRef,
          source: 'hn' as FeedSourceId,
          origin: 'discovery',
          fetchedAt: '2026-12-01T09:00:00Z',
          item: {
            id: 'hn:2',
            ref: artRef,
            title: 'TypeScript Compiler Speedups',
            mediaType: 'article',
            sourceName: 'Hacker News',
            excerpt: 'Detailed benchmark analysis across monorepos.',
          },
        },
      ],
    }))

    const props: FeedPageProps = {
      ...auth,
      t: makeTranslate(en),
      catalog: async () => [
        { id: 'yt' as FeedSourceId, name: 'YouTube', category: 'Video', flows: ['F1', 'F2', 'F4'], available: ['F4'] },
        { id: 'hn' as FeedSourceId, name: 'Hacker News', category: 'Development', flows: ['F1', 'F4'], available: ['F4'] },
      ],
      read: async () => ({ status: 'unavailable' }),
      readInput: async () => ({ status: 'unavailable' }),
      searchItems,
    }

    const { container } = render(<FeedPage {...props} />)
    await screen.findByRole('button', { name: 'YouTube' })

    // No duplicate "Source center" banner and no cryptic F1-F6 codes anywhere.
    expect(container.textContent).not.toContain('Source center')
    expect(container.textContent).not.toMatch(/\bF[1-6]\b/)

    // Trigger free cross-source search via Customize sync event (Enter submit).
    fireEvent(window, new CustomEvent('orsus:feed-query-sync', { detail: { query: 'typescript', submit: true } }))
    expect(await screen.findByText('TypeScript 6 Keynote')).toBeTruthy()
    expect(screen.getByText('TypeScript Compiler Speedups')).toBeTruthy()
    expect(searchItems).toHaveBeenCalledWith(expect.objectContaining({
      query: 'typescript',
      mode: 'all',
      live: true,
    }))

    // Filter results to Videos only via media filter pills.
    const mediaGroup = screen.getByRole('group', { name: en.mediaFilterGroup })
    fireEvent.click(within(mediaGroup).getByRole('button', { name: en.mediaFilterVideo }))
    expect(await screen.findByText('TypeScript 6 Keynote')).toBeTruthy()
    expect(screen.queryByText('TypeScript Compiler Speedups')).toBeNull()

    // Pick a specific source in FeedDiscoveryBar -> triggers source-scoped live search.
    fireEvent.click(screen.getByRole('button', { name: en.sourceFilterLabel }))
    fireEvent.click(screen.getByRole('option', { name: 'YouTube' }))
    expect(searchItems).toHaveBeenLastCalledWith(expect.objectContaining({
      query: 'typescript',
      mode: 'all',
      live: true,
      source: 'yt',
    }))

    // Clear Customize query sync, open a source detail view, and confirm its flow cards contain zero F1-F6 codes.
    fireEvent(window, new CustomEvent('orsus:feed-query-sync', { detail: { query: '', submit: false } }))
    fireEvent.click(await screen.findByRole('button', { name: 'YouTube' }))
    expect(screen.getByRole('button', { name: /Trending/ })).toBeTruthy()
    expect(container.textContent).not.toMatch(/\bF[1-6]\b/)

    // Verify Chinese labels also omit raw F1-F6 codes.
    expect(zh.F1).not.toMatch(/F1/)
    expect(zh.F2).not.toMatch(/F2/)
    expect(zh.F3).not.toMatch(/F3/)
    expect(zh.F4).not.toMatch(/F4/)
    expect(zh.F5).not.toMatch(/F5/)
    expect(zh.F6).not.toMatch(/F6/)
  })

  it('normalizes protocol-relative covers with referrerPolicy="no-referrer", omits lone "-" summaries, and falls back to a compact video banner', () => {
    const { container } = render(
      <div>
        <FeedItem
          item={{
            id: 'bili-1',
            title: 'Bilibili Protocol-Relative Cover',
            mediaType: 'video',
            author: 'UP主',
            sourceName: 'Bilibili',
            coverUrl: '//i0.hdslb.com/bfs/archive/test.jpg',
            url: 'https://www.bilibili.com/video/BV1test',
            durationText: '06:20',
            summary: '-',
          }}
          t={makeTranslate(en)}
        />
        <FeedItem
          item={{
            id: 'bili-no-cover',
            title: 'Video Without Cover',
            mediaType: 'video',
            author: 'Creator',
            sourceName: 'Bilibili',
            url: 'https://www.bilibili.com/video/BV1nocover',
            durationText: '04:10',
            summary: '暂无简介',
          }}
          t={makeTranslate(en)}
        />
      </div>,
    )

    const cards = container.querySelectorAll('[data-media-type="video"]')
    expect(cards).toHaveLength(2)

    // First video normalizes // -> https://, sets referrerPolicy="no-referrer", and strips lone "-" summary.
    const img = cards[0]!.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('https://i0.hdslb.com/bfs/archive/test.jpg')
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(cards[0]!.textContent).not.toContain(' - ')
    expect(Array.from(cards[0]!.querySelectorAll('p')).some(p => p.textContent?.trim() === '-')).toBe(false)

    // Simulating an image load failure switches cleanly to the compact fallback banner.
    fireEvent.error(img!)
    expect(cards[0]!.querySelector('[data-fallback="true"]')).not.toBeNull()

    // Second video without cover renders compact fallback banner immediately and omits "暂无简介".
    expect(cards[1]!.querySelector('[data-fallback="true"]')).not.toBeNull()
    expect(cards[1]!.textContent).not.toContain('暂无简介')
  })

  it('offers unified free live search inside any opened source Search tab and Board/List layout toggle in FeedDiscoveryBar', async () => {
    const hitRef = 'd'.repeat(64) as FeedItemRef
    const searchItems = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok',
      mode: 'all',
      truncated: false,
      items: [{
        ref: hitRef,
        source: 'bili' as FeedSourceId,
        origin: 'discovery',
        fetchedAt: '2026-12-01T10:00:00Z',
        item: {
          id: 'bili:BV1',
          ref: hitRef,
          title: 'Live Search Bilibili Video',
          mediaType: 'video',
          sourceName: 'Bilibili',
          coverUrl: 'https://i0.hdslb.com/bfs/archive/live.jpg',
          durationText: '09:15',
        },
      }],
    }))

    render(
      <FeedPage
        {...auth}
        t={makeTranslate(en)}
        catalog={async () => [
          { id: 'bili' as FeedSourceId, name: 'Bilibili', category: 'Video', flows: ['F1', 'F4'], available: ['F4'] },
        ]}
        read={async () => ({ status: 'unavailable' })}
        readInput={async () => ({ status: 'unavailable' })}
        searchItems={searchItems}
      />,
    )

    // Discovery bar layout toggle defaults to Board and switches to List.
    const layoutGroup = await screen.findByRole('group', { name: en.layoutToggleGroup })
    expect(within(layoutGroup).getByRole('button', { name: en.viewBoard })).toHaveProperty('ariaPressed', 'true')
    fireEvent.click(within(layoutGroup).getByRole('button', { name: en.viewCompactList }))
    expect(within(layoutGroup).getByRole('button', { name: en.viewCompactList })).toHaveProperty('ariaPressed', 'true')

    // Open Bilibili source -> Search tab -> unified free live search is available without nativeUnsupported roadblock.
    fireEvent.click(await screen.findByRole('button', { name: /Bilibili/ }))
    fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
    expect(screen.queryByText(en.nativeUnsupported)).toBeNull()
    const freeSearch = within(screen.getByRole('region', { name: en.freeSourceSearch }))
    fireEvent.change(freeSearch.getByRole('searchbox'), { target: { value: 'orsus' } })
    fireEvent.click(freeSearch.getByRole('button', { name: en.submitSearch }))
    expect(await freeSearch.findByText('Live Search Bilibili Video')).toBeTruthy()
    expect(searchItems).toHaveBeenCalledWith(expect.objectContaining({
      query: 'orsus',
      mode: 'all',
      live: true,
      source: 'bili',
    }))
  })

  it('uses equal-height card grids on Feeds and aligned list rows on Customize and Automations stylesheets', () => {
    const feedCss = readFileSync(resolve(process.cwd(), 'packages/client/ui-feed/src/client/FeedPage.module.css'), 'utf8')
    const customizeCss = readFileSync(
      resolve(process.cwd(), 'packages/experimental/client-ui-customize/src/client/Customize.module.css'),
      'utf8',
    )
    const automationsCss = readFileSync(
      resolve(process.cwd(), 'packages/experimental/client-ui-customize/src/client/Automations.module.css'),
      'utf8',
    )
    expect(feedCss).toMatch(
      /\.items\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(300px,\s*1fr\)\)[^}]*align-items:\s*stretch/,
    )
    expect(feedCss).toMatch(
      /\.mediaGrid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(300px,\s*1fr\)\)[^}]*align-items:\s*stretch/,
    )
    expect(feedCss).toContain("data-drawer='true'")
    expect(feedCss).toMatch(/\.itemFooter\s*\{[^}]*margin-top:\s*auto/)
    expect(feedCss).toMatch(/\.videoBanner\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/)
    // Customize shelves are one-column list rows with fixed meta and action columns, so row edges line up.
    expect(customizeCss).toMatch(/\.shelfGrid\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/)
    expect(customizeCss).toMatch(/\.shelfPills\s*\{[^}]*width:\s*clamp\(/)
    expect(customizeCss).toMatch(/\.shelfAct\s*\{[^}]*width:\s*104px/)
    // Automations are one table: the heading and every row share the same columns.
    expect(automationsCss).toMatch(/\.headRow, \.row\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*var\(--rule-columns\)/)
    expect(customizeCss).toMatch(/\.shelfCard\s*\{[^}]*align-items:\s*center;[^}]*min-height:\s*52px/)
    expect(customizeCss).toMatch(/\.shelfPills\s*\{[^}]*flex-wrap:\s*nowrap/)
  })

  it('drops the answer to a cleared search and repeats a running or failed one for another kind', async () => {
    const answers: ((result: FeedSearchResult) => void)[] = []
    const searchItems = vi.fn(() => new Promise<FeedSearchResult>((resolve) => { answers.push(resolve) }))
    render(
      <FeedPage {...auth} t={makeTranslate(en)} catalog={async () => []}
        read={async () => ({ status: 'unavailable' })} readInput={async () => ({ status: 'unavailable' })} searchItems={searchItems} />,
    )
    const box = await screen.findByRole('searchbox', { name: en.crossSearchLabel })
    const search = async () => {
      fireEvent.change(box, { target: { value: 'coffee' } })
      fireEvent.submit(box.closest('form') as HTMLFormElement)
      await waitFor(() => { expect(answers.length).toBeGreaterThan(0) })
    }
    await search()
    fireEvent.change(box, { target: { value: '' } })
    await act(async () => { answers.pop()?.({ status: 'failed' }) })
    expect(screen.queryByText(en.searchFailed)).toBeNull()

    await search()
    const kinds = within(screen.getByRole('group', { name: en.mediaFilterGroup })).getAllByRole('button')
    fireEvent.click(kinds[1] as HTMLElement)
    expect(searchItems).toHaveBeenCalledTimes(3)
    await act(async () => { answers.pop()?.({ status: 'failed' }) })
    fireEvent.click(kinds[0] as HTMLElement)
    expect(searchItems).toHaveBeenCalledTimes(4)
  })

  it('renders strictly one searchbox per Feed surface and offers an inline Desktop sign-in button when signed out', async () => {
    const openDesktop = vi.fn(async () => {})
    const searchItems = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'all', items: [], truncated: false,
    }))
    render(
      <FeedPage
        {...auth}
        t={makeTranslate(en)}
        catalog={async () => [
          {
            id: 'xhs' as FeedSourceId,
            name: '小红书',
            category: 'Social',
            flows: ['F1', 'F2'],
            available: [],
            capabilities: { collectedSearch: true, collectedRead: true, nativeSearch: true },
            webSearch: 'fixed',
          },
        ]}
        desktop={{
          catalog: async () => [{ id: 'xhs' as FeedSourceId, flows: ['F1', 'F2'], loginFlows: ['F1', 'F2'], canConnect: true, nativeSearch: true, nativeSearchFlow: 'F1' }],
          connection: async () => 'signed-out',
          open: openDesktop,
          disconnect: async () => {},
          read: async () => ({ status: 'auth-required' }),
          search: async () => ({ status: 'ok', mode: 'all', items: [], truncated: false }),
        }}
        read={async () => ({ status: 'unavailable' })}
        readInput={async () => ({ status: 'unavailable' })}
        searchItems={searchItems}
      />,
    )
    await screen.findByRole('button', { name: '小红书' })
    // Catalog view has strictly ONE searchbox (FeedDiscoveryBar), never a duplicate catalog searchbox or bottom saved search.
    expect(screen.getAllByRole('searchbox')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '小红书' }))
    fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
    // Source Search tab has strictly ONE searchbox (unified mode="all").
    expect(screen.getAllByRole('searchbox')).toHaveLength(1)
    const search = within(screen.getByRole('region', { name: en.freeSourceSearch }))
    fireEvent.change(search.getByRole('searchbox'), { target: { value: '咖啡' } })
    fireEvent.click(search.getByRole('button', { name: en.submitSearch }))
    expect(await search.findByText(en.desktopSearchSignInEmptyHint)).toBeTruthy()
    fireEvent.click(search.getByRole('button', { name: en.desktopLogin }))
    expect(openDesktop).toHaveBeenCalledWith('xhs')
  })

  it('preserves user-edited query across media filter changes inside data-feed-query and re-shows dismissed quick RSS errors', async () => {
    render(
      <div data-feed-query="initial-topic">
        <FeedPage
          {...auth}
          t={makeTranslate(en)}
          catalog={async () => [
            { id: 'rss' as FeedSourceId, name: 'RSS / Atom 任意网站', category: 'Media', flows: ['F2'], available: ['F2'] },
          ]}
          read={async () => ({ status: 'unavailable' })}
          readInput={async () => ({ status: 'failed' })}
        />
      </div>,
    )
    const box = await screen.findByRole<HTMLInputElement>('searchbox')
    expect(box.value).toBe('initial-topic')
    fireEvent.change(box, { target: { value: 'windows-11' } })
    const mediaGroup = screen.getByRole('group', { name: en.mediaFilterGroup })
    fireEvent.click(within(mediaGroup).getByRole('button', { name: en.mediaFilterVideo }))
    expect(box.value).toBe('windows-11')

    fireEvent.click(screen.getByRole('button', { name: en.quickRssToggle }))
    const urlInput = screen.getByRole<HTMLInputElement>('textbox', { name: en.quickRssHeading })
    fireEvent.change(urlInput, { target: { value: 'http://insecure.example/feed.xml' } })
    fireEvent.click(screen.getByRole('button', { name: en.quickRssSubmit }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(en.quickRssInvalidUrl)
    fireEvent.click(within(alert).getByRole('button'))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.quickRssSubmit }))
    expect((await screen.findByRole('alert')).textContent).toBe(en.quickRssInvalidUrl)
  })
})
