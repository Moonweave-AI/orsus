/** Engadget's published Best of 2026 product awards and category synopses. */
import { createHash } from 'node:crypto'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parse } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, hasClass, text } from './d11-html.ts'

const sourceName = 'Engadget'
const edition = 'https://www.engadget.com/2274600/engadgets-best-of-2026/'
const methodology = 'How we picked the Engadget Best of 2026 awards'

function awardId(title: string): string {
  return 'best-of-2026-' + createHash('sha256').update(title).digest('hex').slice(0, 32)
}

function readAwards(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const post = element(page, node => node.tagName === 'article' && hasClass(node, 'news-post'))
  const headline = post && element(post, node => node.tagName === 'h1')
  if (!canonical || attribute(canonical, 'href') !== edition || !post || !headline || text(headline) !== "Engadget's best of 2026") {
    throw new Error('Engadget Best of 2026 awards are unavailable')
  }

  const sections = new Map<string, string>()
  for (const child of post.childNodes) {
    if (!('tagName' in child) || !hasClass(child, 'news-article')) continue
    const heading = child.childNodes.find(node => 'tagName' in node && node.tagName === 'h2')
    if (!heading) continue
    const title = text(heading)
    if (sections.has(title)) throw new Error('Duplicate Engadget award heading')
    const rationale = element(child, node => hasClass(node, 'columns-holder'))
    const firstParagraph = rationale && element(rationale, node => node.tagName === 'p')
    sections.set(title, firstParagraph ? text(firstParagraph) : '')
  }

  if (!sections.get(methodology)?.includes('100-point scale')) throw new Error('Engadget award methodology is unavailable')
  const winners = [...sections].filter(([title]) => /^Best [^:]+: .+$/.test(title))
  if (!winners.length || winners.length > 40) throw new Error('Engadget award winners are unavailable')
  return winners.map(([title, summary]) => {
    if (!summary || title.length > 250) throw new Error('Invalid Engadget award category')
    return { id: awardId(title), title, summary, url: edition }
  })
}

/** Collect the winners of Engadget's Best of 2026 award categories in publisher order. */
export const engadgetBestOf2026: FeedRoute = {
  sourceName, flow: 'F4', url: edition, userAgent: DEFAULT_USER_AGENT, parse: readAwards,
}

/** Open the public rationale for the exact retained category and winner. */
export const engadgetAwardDetails: NativeFeedDetailRoute = {
  sourceName, coverage: 'summary', accept: 'text/html', userAgent: DEFAULT_USER_AGENT,
  resolve(item, flow) {
    return flow === 'F4' && item.url === edition && item.id === awardId(item.title) ? new URL(edition) : undefined
  },
  parse(body, item) {
    if (item.url !== edition || item.id !== awardId(item.title)) return undefined
    const summary = readAwards(body).find(award => award.id === item.id && award.title === item.title)?.summary
    return summary ? { text: summary, format: 'text' } : undefined
  },
}
