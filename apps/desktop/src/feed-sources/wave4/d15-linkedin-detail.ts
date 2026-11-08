/** Public detail for the exact job selected through Desktop search. */
import type { FeedSourceOptions } from '../../feed-descriptor.ts'

const origin = 'https://www.linkedin.com'
/** LinkedIn search publishes this URL with its decimal job posting identity. */
export const linkedInJobUrl = /https:\/\/www\.linkedin\.com\/jobs\/view\/([1-9][0-9]{0,19})\/?/

/** Read the public guest job posting only when the returned card and posting marker both match. */
export const linkedInJobDetail: NonNullable<FeedSourceOptions['detail']> = { input: 'url', command: {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  networkOrigins: [origin],
  input: { kind: 'url', argument: 'job', pattern: linkedInJobUrl.source },
  parameters: [{ name: 'job', required: true }],
  async read({ page, args }) {
    const input = args.job
    const id = typeof input === 'string' && linkedInJobUrl.exec(input)?.[1]
    if (!page || !id) throw new Error('Invalid LinkedIn job selection')
    const path = '/jobs-guest/jobs/api/jobPosting/' + id
    await page.goto(origin + path)
    const result = await page.evaluate(({ origin, path, id }) => {
      if (location.origin !== origin || location.pathname !== path) return null
      const marker = document.querySelector('code#decoratedJobPostingId')
      const markerId = Array.from(marker?.childNodes ?? []).find(node => node.nodeType === 8)?.textContent?.trim()
      if (markerId !== JSON.stringify(id)) return null
      const card = document.querySelector('section.top-card-layout')
      const link = [...(card?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? [])].find((anchor) => {
        const url = URL.parse(anchor.href)
        return url?.origin === origin && /^\/jobs\/view\/(?:[^/]+-)?([1-9][0-9]{0,19})\/?$/.exec(url.pathname)?.[1] === id
      })
      const title = card?.querySelector('h2, h1')?.textContent.trim()
      const content = document.querySelector<HTMLElement>('.show-more-less-html__markup')?.innerText.trim()
      return link && title && content ? { title, content } : null
    }, { origin, path, id })
    if (!result) throw new Error('LinkedIn job detail identity did not match')
    return [{ id, title: result.title, url: `${origin}/jobs/view/${id}/`, content: result.content }]
  },
} }
