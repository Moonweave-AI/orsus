/** Indeed recommendation mail and exact-company native job pages. */
import { defineFeedSource, FeedPublicVerificationRequiredError, FeedUnavailableError,
  type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { publisherGmailCommand } from '../wave4/d10-scholar-gmail.ts'

const INDEED = 'https://www.indeed.com'
const COMPANY_INPUT = 'https://www\\.indeed\\.com/cmp/[A-Za-z0-9%_(),&\u0027.-]{1,160}(?:/jobs)?'

function companyResource(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value)
  if (url?.origin !== INDEED || url.username || url.password || url.search || url.hash
    || !/^\/cmp\/[A-Za-z0-9%_(),&'.-]{1,160}(?:\/jobs)?$/.test(url.pathname)) return undefined
  return url.origin + url.pathname.replace(/\/jobs$/, '')
}

/** Native recommendation messages; ordinary keyword alerts do not satisfy the recommendation markers. */
export const indeedRecommendedMail = publisherGmailCommand({
  sender: 'alert@indeed.com',
  label: 'Indeed recommended jobs',
  subject: /^You have new recommended jobs:/iu,
  body: /(?:^|\n)Recommended Jobs for You(?:\n|$)/iu,
  requireDirectRecipient: true,
  requireNonempty: true,
  mailboxInput: false,
})

/** The first native company job page; each job must echo the selected canonical company in its server model. */
export const indeedCompanyJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', origin: INDEED + '/',
  args: { limit: 3 }, networkOrigins: [INDEED], maxRequests: 1,
  input: { kind: 'account', argument: 'company', pattern: COMPANY_INPUT },
  parameters: [{ name: 'company', required: true }, { name: 'limit' }],
  async read({ page, args }) {
    if (!page) throw new FeedUnavailableError('Indeed company browser is unavailable')
    const company = companyResource(args.company)
    if (!company) throw new Error('Select the exact native Indeed company URL')
    await page.goto(company + '/jobs')
    const listing = await page.evaluate(() => {
      const main = document.querySelector('main, [role="main"]')
      const ids = new Set<string>()
      for (const anchor of main?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []) {
        const url = URL.parse(anchor.href)
        if (url?.origin !== 'https://www.indeed.com' || url.username || url.password) continue
        const nativeId = anchor.getAttribute('data-jk')
        const linkedId = url.searchParams.get('jk')
        const id = nativeId ?? linkedId
        if (!id || !/^[a-f0-9]{16}$/.test(id) || (linkedId && linkedId !== id)) continue
        if (!['/viewjob', '/rc/clk'].includes(url.pathname) && !/^\/cmp\/[^/]+\/jobs$/.test(url.pathname)) continue
        ids.add(id)
      }
      return { url: location.href, canonical: document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href,
        challenge: /Just a moment|Security Check/i.test(document.title) || !!document.querySelector('[id^="cf-"]'),
        ids: [...ids] }
    })
    if (listing.challenge) throw new FeedPublicVerificationRequiredError()
    if (companyResource(listing.url) !== company || companyResource(listing.canonical) !== company || !listing.ids.length) {
      throw new FeedUnavailableError('Indeed did not return the selected canonical company job page')
    }
    const limit = Math.min(typeof args.limit === 'number' ? args.limit : 20, 20)
    const jobs: { id: string; title: string; url: string; content: string }[] = []
    for (const id of listing.ids.slice(0, limit)) {
      const url = `${INDEED}/viewjob?jk=${id}`
      await page.goto(url)
      const detail = await page.evaluate(() => {
        function object(value: unknown): Record<string, unknown> {
          return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
        }
        const data = object(Reflect.get(globalThis, '_initialData'))
        const header = object(object(object(data.jobInfoWrapperModel).jobInfoModel).jobInfoHeaderModel)
        return { url: location.href, id: data.jobKey, company: header.companyOverviewLink,
          title: document.querySelector('h1')?.textContent.trim(),
          content: document.querySelector<HTMLElement>('#jobDescriptionText')?.innerText.trim(),
          challenge: /Just a moment|Security Check/i.test(document.title) || !!document.querySelector('[id^="cf-"]') }
      })
      if (detail.challenge) throw new FeedPublicVerificationRequiredError()
      const detailUrl = URL.parse(detail.url)
      const owner = typeof detail.company === 'string' ? URL.parse(detail.company, INDEED) : null
      if (detailUrl?.origin !== INDEED || detailUrl.pathname !== '/viewjob' || detailUrl.searchParams.get('jk') !== id
        || detail.id !== id || !owner || owner.username || owner.password
        || companyResource(owner.origin + owner.pathname) !== company
        || !detail.title || !detail.content) {
        throw new FeedUnavailableError('Indeed job did not confirm its identity and selected canonical company')
      }
      jobs.push({ id, title: detail.title, url, content: detail.content })
    }
    return jobs
  },
}

/** Recommendation delivery retains the original message identity and complete inert message text. */
export const indeedLagouFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Indeed', INDEED, { F1: indeedRecommendedMail, F5: indeedCompanyJobs }),
]
