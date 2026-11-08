import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const FACEBOOK = 'https://www.facebook.com'
const REPORT = 'https://transparency.meta.com/reports/widely-viewed-content-report/'

function facebook() {
  const source = openCliFeedDescriptors.find(source => source.sourceName === 'Facebook')
  if (!source?.commands.F4 || !source.detail) throw new Error('Missing Facebook ranked posts')
  return { source, ranked: source.commands.F4, detail: source.detail.command }
}

function report(period: string, offset: number, captionPeriod = period) {
  const rows = Array.from({ length: 20 }, (_, index) => {
    const id = String(offset + index)
    const rank = index + 1
    const body = rank === 2 ? '<div data-testid="newsFeedStream"><div data-testid="post_message">An embedded post</div></div>'
      : rank === 17 ? '<div data-testid="newsFeedStream"><div role="feed"><b>This post is no longer publicly available.</b></div></div>' : ''
    return `<tr><td>${rank}</td><td><a href="${FACEBOOK}/${id}">${id}</a></td><td>${body}</td><td>38.9M</td></tr>`
  }).join('')
  return `<div><h3>${period} report</h3>
    <div id="widely-viewed-posts" aria-hidden="true"></div><div><h2>Widely viewed posts</h2></div>
    <div><table><tr><th>Rank</th><th>Post Link</th><th>Post Image</th><th>Content Viewers</th></tr>${rows}</table></div>
    <div>Top posts by organic Feed content viewers in the US during ${captionPeriod}.</div>
    <div id="removed-content"></div></div>`
}

function documentFixture(html: string, url = REPORT) {
  return new JSDOM(html, { url, runScripts: 'outside-only' })
}

function browser(dom: JSDOM, goto = (url: string) => { dom.reconfigure({ url }) }) {
  return feedPageFixture({
    goto: vi.fn(goto),
    evaluate: (fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`),
  })
}

describe('Facebook quarterly post rankings', () => {
  it('collects the latest US post table in rank order and skips a withdrawn post', async () => {
    const { source, ranked } = facebook()
    const dom = documentFixture(`<main id="mdc-main-content">${report('Q2 2026', 200)}${report('Q1 2026', 100)}</main>`)
    try {
      const items = await runFeedCommand(source, ranked, browser(dom), 20, 16000)
      expect(items.map(item => item.id)).toEqual(Array.from({ length: 20 }, (_, index) => String(200 + index)).filter(id => id !== '216'))
      expect(items[0]).toEqual({
        id: '200', title: 'Facebook post #1 · Q2 2026', url: `${FACEBOOK}/200`,
        summary: '#1 · 38.9M organic Feed viewers · US · Q2 2026',
      })
      expect(items[1]).toMatchObject({ title: 'An embedded post', content: { text: 'An embedded post', format: 'text' } })
      expect(items[16]?.summary).toMatch(/^#18 /)
    } finally {
      dom.window.close()
    }
  })

  it('rejects a stale or malformed latest edition without substituting a different ranking', async () => {
    const { source, ranked } = facebook()
    const dom = documentFixture(`<main id="mdc-main-content">${report('Q1 2026', 100)}${report('Q2 2026', 200, 'Q1 2026')}</main>`)
    try {
      await expect(runFeedCommand(source, ranked, browser(dom), 20, 16000)).rejects.toThrow('Missing Meta report post ranking')
      dom.window.document.body.innerHTML = `<main id="mdc-main-content">${report('Q2 2026', 200).replace(FACEBOOK, 'https://example.org')}</main>`
      await expect(runFeedCommand(source, ranked, browser(dom), 20, 16000)).rejects.toThrow('Invalid Meta ranked post link')
    } finally {
      dom.window.close()
    }
  })

  it('reads only the exact ranked story from a canonical Facebook post or Reel redirect', async () => {
    const { source, detail } = facebook()
    const fixture = (operation: string, variables: unknown, data: unknown, actorID = '0', fragments: readonly unknown[] = []) => {
      const preloaderID = `adp_${operation}RelayPreloader_1`
      return `<script type="application/json" data-sjs>${JSON.stringify({ require: [
        ['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
          ['CometPlatformRootClient', 'initialize', null, [{ expectedPreloaders: [{ preloaderID, queryName: operation, actorID, variables }] }]],
          ['RelayPrefetchedStreamCache', 'next', null, [preloaderID, { __bbox: { result: { data } } }]],
          ...fragments.map(result => ['RelayPrefetchedStreamCache', 'next', null, [preloaderID, { __bbox: { result } }]]),
        ] } }]],
      ] })}</script>`
    }
    const permalink = `${FACEBOOK}/somepage/posts/pfbid0SomeOpaquePost`
    const story = { __typename: 'Story', id: 'story-key', post_id: '200', sponsored_data: null,
      actors: [{ id: '400' }], permalink_url: permalink,
      comet_sections: { content: { story: { message: { text: 'Ranked post body' } } } } }
    const postData = { node_v2: story }
    const ordinary = fixture('CometSinglePostDialogContentQuery', { storyID: story.id }, postData)
    const reelVariables = { initial_node_id: '300', root_video_id: '300' }
    const reel = fixture('FBReelsRootWithEntrypointQuery', reelVariables, { video: {
      id: '300', creation_story: { ...story, message: { text: 'Ranked Reel caption' }, short_form_video_context: {
        shareable_url: `${FACEBOOK}/reel/300`, video: { __typename: 'Video', id: '300' },
      } },
    } })
    const dom = documentFixture(`<body>${ordinary}</body>`)
    try {
      const post = `${FACEBOOK}/200`
      const page = browser(dom, () => { dom.reconfigure({ url: permalink }) })
      await expect(runFeedCommand(source, detail, page, 1, 16000, post)).resolves.toMatchObject([
        { id: '200', url: post, content: { text: 'Ranked post body', format: 'text' } },
      ])
      const storyLink = `${FACEBOOK}/story.php?story_fbid=200&id=400`
      for (const input of [permalink, storyLink, storyLink.replace('/story.php?', '/permalink.php?')]) {
        await expect(runFeedCommand(source, detail, browser(dom), 1, 16000, input)).resolves.toMatchObject([
          { id: input, url: input, content: { text: 'Ranked post body' } },
        ])
      }
      await expect(runFeedCommand(source, detail, browser(dom), 1, 16000, storyLink.replace('400', '401')))
        .rejects.toThrow('Facebook story identity changed')
      await expect(runFeedCommand(source, detail, browser(dom), 1, 16000, permalink.replace('Opaque', 'Another')))
        .rejects.toThrow('Facebook story identity changed')
      dom.window.document.body.innerHTML = fixture('CometSinglePostDialogContentQuery', { storyID: story.id }, postData, '400')
      await expect(runFeedCommand(source, detail, browser(dom), 1, 16000, permalink)).rejects.toThrow('Facebook post body unavailable')
      dom.window.document.body.innerHTML = reel
      const videoPage = browser(dom, () => { dom.reconfigure({ url: `${FACEBOOK}/reel/300` }) })
      await expect(runFeedCommand(source, detail, videoPage, 1, 16000, post)).resolves.toMatchObject([
        { id: '200', url: post, content: { text: 'Ranked Reel caption', format: 'text' } },
      ])
      const reelLink = `${FACEBOOK}/reel/300`
      await expect(runFeedCommand(source, detail, videoPage, 1, 16000, reelLink)).resolves.toMatchObject([
        { id: reelLink, url: reelLink, content: { text: 'Ranked Reel caption' } },
      ])
      await expect(runFeedCommand(source, detail, videoPage, 1, 16000, `${FACEBOOK}/reel/301`)).rejects.toThrow('Facebook post page unavailable')
      await expect(runFeedCommand(source, detail, videoPage, 1, 16000, `${FACEBOOK}/201`)).rejects.toThrow('Facebook post body unavailable')
      await expect(runFeedCommand(source, detail, page, 1, 16000, 'https://example.org/200')).rejects.toThrow('Invalid feed resource')

      const videoVariables = { videoID: '301', videoIDStr: '301' }
      const videoData = { video: { id: '301', story: { attachments: [{ media: { __typename: 'Video', id: '301' } }] } } }
      const fragment = { label: 'CometVideoHomeHeroUnit_story$defer$CometVideoHomeHeroUnitLeftBottomSection_video',
        path: ['video', 'story', 'attachments', 0, 'media'],
        data: { id: '301', creation_story: { message: { text: 'Exact Watch caption' } } } }
      const operation = 'CometVideoHomeNewPermalinkHeroUnitQuery'
      dom.window.document.body.innerHTML = fixture(operation, videoVariables, videoData, '0', [
        { ...fragment, label: 'CometVideoHomeHeroUnitPlayerSurface_video$defer$VideoPlayerWithVideoCardsOverlay_video' },
        fragment,
      ])
      const watch = `${FACEBOOK}/watch/?v=301`
      const direct = `${FACEBOOK}/somepage/videos/301/`
      const watchPage = browser(dom, () => { dom.reconfigure({ url: direct }) })
      for (const input of [watch, direct]) {
        await expect(runFeedCommand(source, detail, watchPage, 1, 16000, input)).resolves.toMatchObject([
          { id: input, url: input, content: { text: 'Exact Watch caption' } },
        ])
      }
      dom.window.document.body.innerHTML = fixture(operation, videoVariables, videoData, '0', [
        { ...fragment, path: ['video', 'story', 'attachments', 1, 'media'] },
      ])
      await expect(runFeedCommand(source, detail, watchPage, 1, 16000, watch)).rejects.toThrow('Facebook video identity changed')
    } finally {
      dom.window.close()
    }
  })
})
