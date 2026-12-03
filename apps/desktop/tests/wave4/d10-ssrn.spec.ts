// @vitest-environment jsdom
/** SSRN uses the actual native author channel in the anonymous browser. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { ssrnAuthorBrowserFeed } from '../../src/feed-sources/wave4/d10-ssrn.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const url = 'https://api.ssrn.com/content/v1/authors/759326/papers/rss'
const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>SSRN RSS for author with id 759326</title>
  <link>https://ssrn.com/author=759326</link><description>Author papers</description>
  <item><title>Selected paper</title><link>https://ssrn.com/abstract=7654321</link></item></channel></rss>`

afterEach(() => vi.unstubAllGlobals())

function run(content: string, reached?: string, html = '<pre></pre>') {
  const command = ssrnAuthorBrowserFeed.commands.F5
  if (command?.driver !== 'local') throw new Error('Missing SSRN author reader')
  const goto = vi.fn(async (target: string) => {
    const page = new DOMParser().parseFromString(html, 'text/html')
    const pre = page.querySelector('pre')
    if (pre) pre.textContent = content
    vi.stubGlobal('document', page)
    vi.stubGlobal('location', new URL(reached ?? target))
  })
  const page = feedPageFixture({ goto, evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args) })
  const read = command.read({ page, args: { author: 'https://ssrn.com/author=759326' }, fetch: vi.fn() })
  return { goto, read }
}

it('normalizes papers from the exact RSS document shown in the browser', async () => {
  const result = run(rss)
  await expect(result.read).resolves.toEqual([{
    id: '7654321', title: 'Selected paper', url: 'https://papers.ssrn.com/sol3/papers.cfm?abstract_id=7654321',
    mediaType: 'article', sourceName: 'SSRN RSS for author with id 759326',
  }])
  expect(result.goto.mock.calls).toEqual([[url]])
})

it('rejects another author channel, a redirected page and non-RSS content', async () => {
  await expect(run(rss.replace('with id 759326', 'with id 12')).read).rejects.toThrow('Invalid SSRN author feed')
  await expect(run(rss, 'https://other.example/').read).rejects.toThrow('another author feed')
  await expect(run('Provider challenge').read).rejects.toThrow()
})

it('reports an actual publisher challenge separately from invalid RSS', async () => {
  await expect(run('', url + '?__cf_chl_rt_tk=fixture', '<title>Just a moment...</title><form id="challenge-form"></form>').read)
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  await expect(run('', url, '<title>Just a moment...</title>').read).rejects.toThrow('author RSS is unavailable')
})
