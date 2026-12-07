/** SSRN author RSS in the anonymous Desktop browser. */
import { parseSsrnAuthorRss, resolveSsrnAuthorRss } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const API = 'https://api.ssrn.com'
const ID = '[1-9]\\d{0,9}'
const SELECTOR = `(?:${ID}|https://ssrn\\.com/author=${ID}/?|https://papers\\.ssrn\\.com/sol3/cf_dev/AbsByAuth\\.cfm\\?per_id=${ID}|https://(?:api|papers)\\.ssrn\\.com/content/v1/authors/${ID}/papers/rss)`

const readAuthor: LocalFeedReader = async ({ page, args }) => {
  const url = typeof args.author === 'string' && resolveSsrnAuthorRss(args.author)
  if (!page || !url) throw new Error('Select an SSRN author')
  await page.goto(url.href)
  const { challenge, body } = await page.evaluate((expected) => {
    const target = new URL(expected)
    if (location.origin !== target.origin || location.pathname !== target.pathname) throw new Error('SSRN opened another author feed')
    const challenge = document.title.trim() === 'Just a moment...'
      && Boolean(document.querySelector('form#challenge-form, #challenge-running, script[src*="/cdn-cgi/challenge-platform/"]'))
    if (challenge) return { challenge }
    if (location.href !== expected) throw new Error('SSRN opened another author feed')
    const root = document.documentElement
    const readHtmlBody = (): HTMLElement | null => document.body
    const bodyElement = readHtmlBody()
    const body = root.localName === 'rss' ? new XMLSerializer().serializeToString(root)
      : bodyElement?.childElementCount === 1 ? document.querySelector('body > pre')?.textContent : undefined
    return { challenge, body }
  }, url.href)
  if (challenge) throw new FeedPublicVerificationRequiredError()
  if (!body) throw new Error('SSRN author RSS is unavailable')
  return parseSsrnAuthorRss(body, url)
}

/** Read one exact SSRN author’s official RSS without using a signed-in session. */
export const ssrnAuthorBrowserFeed = defineFeedSource('SSRN', API, {
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readAuthor,
    input: { kind: 'account', argument: 'author', pattern: SELECTOR },
    parameters: [{ name: 'author', required: true }],
  },
}, { publicVerificationUrl: API + '/' })
