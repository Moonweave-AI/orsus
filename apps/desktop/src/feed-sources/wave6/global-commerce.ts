/** Public Tripadvisor editorial suggestions and Expedia campaign destination recommendations. */
import { parseTripadvisorRecommendations, parseTripadvisorArticle, resolveTripadvisorArticle, readExpediaFanRecommendations } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.tripadvisor.com'
const HOME = ORIGIN + '/'

async function documentHtml(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, target: string): Promise<string> {
  const result = await page.evaluate((expected) => {
    if (location.origin !== new URL(expected).origin || location.pathname !== new URL(expected).pathname) {
      throw new Error('Tripadvisor opened another document')
    }
    if (document.title === 'tripadvisor.com' && document.querySelector('iframe[src*="captcha-delivery.com"],script[src*="captcha-delivery.com"]')) {
      return { status: 'verification' } as const
    }
    const html = document.documentElement.outerHTML
    if (!html || html.length > 2_097_152) throw new Error('Tripadvisor document exceeds its read limit')
    return { status: 'document', html } as const
  }, target)
  if (result.status === 'verification') throw new FeedPublicVerificationRequiredError()
  return result.html
}

const recommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Tripadvisor recommendations require the platform browser')
  await page.goto(HOME)
  return parseTripadvisorRecommendations(await documentHtml(page, HOME))
}

/** Read the exact retained editorial article using its native canonical identity.
 * @param context - Platform browser and retained article URL.
 * @returns One article with the complete rendered editorial text; unrelated pages reject.
 */
export const readTripadvisorEditorial: LocalFeedReader = async ({ page, args }) => {
  const expected = typeof args.url === 'string' && resolveTripadvisorArticle(args.url)
  if (!page || !expected) throw new Error('Select a Tripadvisor editorial article URL')
  await page.goto(expected.url)
  const item = parseTripadvisorArticle(await documentHtml(page, expected.url), expected)
  return [{ id: item.id, title: item.title, url: item.url, publishedAt: item.publishedAt, content: item.content?.text }]
}

/** Exact editorial URL alternative for the source's existing forum detail selector. */
export const tripadvisorEditorialPattern = 'https://www\\.tripadvisor\\.com/Articles-l[A-Za-z0-9_-]{11}-[A-Za-z0-9_%-]{1,240}\\.html'

/** Public homepage editorial recommendations; the signed-in personalized feed is a separate unverified scope. */
export const globalCommerceFeeds = [defineFeedSource('Tripadvisor', ORIGIN, {
  F1: { driver: 'local', browser: true, authentication: 'anonymous', origin: HOME, args: {}, read: recommendations },
}, { publicVerificationUrl: HOME })]

/** Read a public campaign destination's finite sponsored hotel recommendation playlist. */
export const expediaFanRecommendationFeeds = defineFeedSource('Expedia', 'https://www.expedia.com', {
  F1: {
    driver: 'local', browser: false, authentication: 'anonymous', args: {},
    networkOrigins: ['https://summerofsoccer.expedia.com', 'https://hotel-listing.expedia.pulselive.com'], maxRequests: 2,
    input: { kind: 'url', argument: 'query', pattern: 'https://summerofsoccer\\.expedia\\.com/fan-experience/[a-z]+(?:-[a-z]+)*' },
    parameters: [{ name: 'query', required: true }],
    read: ({ args, fetch }) => readExpediaFanRecommendations(typeof args.query === 'string' ? args.query : '', fetch),
  },
})
