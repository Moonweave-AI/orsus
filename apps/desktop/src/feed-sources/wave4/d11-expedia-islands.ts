/** The Expedia Island Hot List and its ordinary provider verification page. */
import { EXPEDIA_ISLANDS, expediaIslandRanking } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = new URL(EXPEDIA_ISLANDS).origin
const maxHtml = 2_097_152

const read: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Expedia Island Hot List requires its platform browser')
  const result = await page.evaluate(({ target, limit }) => {
    if (location.href !== target) throw new Error('Expedia opened another Island Hot List page')
    const challenge = document.querySelector('.datadome-container')
    const heading = challenge?.querySelector('h1,h2')?.textContent.trim()
    const challengeScript = document.querySelector<HTMLScriptElement>('script#datadome-script[src]')
    const challengeStyle = document.querySelector('link[href="/cgp/simple/challenge.dynamic.styles"]')
    if (document.title.trim() === 'Bot or Not?' && heading === 'Show us your human side...'
      && challenge?.querySelector('p')?.textContent.trim() === "We can't tell if you're a human or a bot."
      && challengeScript?.src === new URL('/dd/tags.js', target).href && challengeStyle) {
      return { status: 'verify' } as const
    }
    const html = document.documentElement.outerHTML
    if (!html || html.length > limit) throw new Error('Expedia Island Hot List document exceeds its read limit')
    return { status: 'document', html } as const
  }, { target: EXPEDIA_ISLANDS, limit: maxHtml })
  if (result.status === 'verify') throw new FeedPublicVerificationRequiredError()
  return expediaIslandRanking(result.html).map(item => ({
    id: item.id, title: item.title, url: item.url, summary: item.summary,
    content: [item.title, item.summary].filter(Boolean).join('\n'),
  }))
}

/** Use Expedia's public browser page for the default Island Hot List. */
export const expediaIslandFeeds = defineFeedSource('Expedia', origin, {
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', origin: EXPEDIA_ISLANDS, args: {}, read,
    fields: { content: 'content', contentFormat: 'text' },
  },
}, { publicVerificationUrl: EXPEDIA_ISLANDS })
