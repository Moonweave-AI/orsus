/** Retained first-party download lists remain dated archives after SSRN retired live rankings. */
import { defineFeedSource, FeedUnavailableError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://blog.ssrn.com'
const issuePattern = 'https://blog\\.ssrn\\.com/20[0-9]{2}/[01][0-9]/[0-3][0-9]/top-papers-[a-z0-9-]{1,160}/'

const read: LocalFeedReader = async ({ page, args }) => {
  const issue = args.issue
  if (!page || typeof issue !== 'string' || !new RegExp(`^${issuePattern}$`).test(issue)) {
    throw new FeedUnavailableError('Select a dated SSRN Top Papers archive issue')
  }
  await page.goto(issue)
  return page.evaluate((expected) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (location.href !== expected || canonical !== expected) throw new Error('SSRN opened another archive issue')
    const article = document.querySelector('article')
    const title = article?.querySelector('h1.entry-title')?.textContent.replace(/\s+/gu, ' ').trim()
    const content = article?.querySelector('.entry-content')
    const quarter = title && /^Top Papers on .+\b(Q[1-4] 20[0-9]{2})$/.exec(title)?.[1]
    const explanation = content && [...content.querySelectorAll(':scope > p')].map(node => node.textContent)
      .find(text => /\btop downloaded papers\b/iu.test(text) && quarter && text.replace(/\s+/gu, ' ').includes(quarter))
    if (!title || !quarter || !content || !explanation) throw new Error('SSRN archive download scope unavailable')
    const seen = new Set<string>()
    const rows = [...content.querySelectorAll(':scope > ul > li')].map((row, index) => {
      const links = [...row.querySelectorAll('a')]
      if (links.length !== 1) throw new Error('SSRN archive paper identity unavailable')
      const link = links[0]
      const url = link && URL.parse(link.href)
      const id = url?.searchParams.get('abstract_id')
      const paperTitle = link?.textContent.replace(/\s+/gu, ' ').trim()
      const authors = row.textContent.replace(/\s+/gu, ' ').trim()
      if (!url || url.origin !== 'https://papers.ssrn.com' || url.pathname !== '/sol3/papers.cfm'
        || url.username || url.password || url.hash || [...url.searchParams.keys()].join() !== 'abstract_id'
        || !id || !/^[1-9][0-9]{0,9}$/.test(id) || !paperTitle || !authors || seen.has(id)) {
        throw new Error('SSRN archive paper identity unavailable')
      }
      seen.add(id)
      return { id, title: paperTitle, url: url.href,
        summary: `SSRN archived download list · ${title} · publisher list position ${index + 1} · ${authors} · List metadata only; archive: ${expected}` }
    })
    if (!rows.length) throw new Error('SSRN archive papers unavailable')
    return rows
  }, issue)
}

/** Read one explicitly selected quarterly download-list archive; live SSRN rankings remain retired. */
export const ssrnArchivedDownloadFeed = defineFeedSource('SSRN', 'https://api.ssrn.com', {
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin, networkOrigins: [origin], read,
    input: { kind: 'channel', argument: 'issue', pattern: issuePattern },
    parameters: [{ name: 'issue', required: true }],
  },
})
