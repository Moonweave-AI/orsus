// @vitest-environment jsdom
/** WeRead's signed-in homepage recommendations. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { d11WereadFeed } from '../../src/feed-sources/wave4/d11-weread.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://weread.qq.com'
const book = '7c632ef05a49197c62b53f0'
const markup = `
  <div class="wr_index_page_top_section_header_title_lang">继续阅读</div>
  <a class="wr_suggestion_card_wrapper" href="/web/reader/outsideshelf">
    <div class="wr_suggestion_card_content_title">Book from the shelf</div>
  </a>
  <div class="wr_index_page_top_section_content">
    <div class="wr_index_page_top_section_content_title"><div>猜你喜欢</div><div>换一批</div></div>
    <div class="wr_index_page_top_section_content_suggestions">
      <a class="wr_suggestion_card_wrapper" href="/web/reader/${book}?source=home">
        <div class="wr_suggestion_card_content_title">A recommended book</div>
        <div class="wr_suggestion_card_content_reason">推荐理由</div>
      </a>
      <a class="wr_suggestion_card_wrapper" href="https://elsewhere.example/web/reader/otherbook">
        <div class="wr_suggestion_card_content_title">Other site</div>
      </a>
    </div>
  </div>`

function reader() {
  const command = d11WereadFeed.commands.F1
  if (command?.driver !== 'local') throw new Error('Missing WeRead recommendations reader')
  return command
}

function pageWith(html: string, url = origin) {
  vi.stubGlobal('document', new DOMParser().parseFromString(html, 'text/html'))
  vi.stubGlobal('location', new URL(url))
  return feedPageFixture({
    wait: async () => {},
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
}

afterEach(() => vi.unstubAllGlobals())

it('uses the same browser login fence as the bookshelf and reads only personal cards', async () => {
  const command = reader()
  expect(command.authentication).toBe('required')
  expect(command.authCookies).toBe(d11WereadFeed.commands.F2?.authCookies)
  expect(command.origin).toBe(d11WereadFeed.loginUrl)
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(command.read({ page: pageWith(markup), args: {}, fetch })).resolves.toEqual([{
    id: book, title: 'A recommended book', url: `${origin}/web/reader/${book}`,
    summary: '微信读书 · 猜你喜欢 · 推荐理由',
  }])
  expect(fetch).not.toHaveBeenCalled()
})

it('reports the actual guest homepage as signed out even when public suggestions are present', async () => {
  const guest = markup.replace('继续阅读', '大家都在看').replace('猜你喜欢', '')
  const read = reader().read({ page: pageWith(guest), args: {}, fetch: vi.fn() })
  await expect(read).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it.each([
  [markup.replace('猜你喜欢', '热门书籍'), origin],
  [markup, origin + '/web/shelf'],
  [markup.replace(`/web/reader/${book}`, '/web/category/newbook'), origin],
])('fails when the personal region or provider book identities are missing', async (html, url) => {
  const read = reader().read({ page: pageWith(html, url), args: {}, fetch: vi.fn() })
  await expect(read).rejects.toThrow('WeRead personal recommendations unavailable')
})
