/** ACM SIGCOMM 2026 Best Paper co-winners and their published conference abstracts. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text } from './d11-html.ts'

const PROGRAM = 'https://conferences.sigcomm.org/sigcomm/2026/program/papers/'
const PROCEEDINGS = 'https://dl.acm.org/doi/proceedings/10.1145/3789240'
const ARTICLE = 'https://dl.acm.org/doi/'
const DOI = /^10\.1145\/3789240\.[0-9]{7}$/
const AWARD = "SIGCOMM'26 Best Paper Awards (Co-Winners, listed in no particular order)"
const INVALID = 'Invalid ACM SIGCOMM 2026 Best Paper Awards'

function siblings(node: DefaultTreeAdapterTypes.Element): DefaultTreeAdapterTypes.Element[] {
  const children = node.parentNode?.childNodes ?? []
  return children.slice(children.indexOf(node) + 1).filter(child => defaultTreeAdapter.isElementNode(child))
}

function winners(body: string): readonly { item: ParsedFeedItem; abstract: string }[] {
  const page = parse(body)
  const title = element(page, node => node.tagName === 'title')
  const heading = element(page, node => node.tagName === 'h3' && text(node) === AWARD)
  const group = heading?.parentNode
  if (!title || text(title) !== 'Program Details | ACM SIGCOMM 2026' || !group
    || !defaultTreeAdapter.isElementNode(group) || !hasClass(group, 'subtitle-icon')
    || !element(page, node => node.tagName === 'a' && attribute(node, 'href') === PROCEEDINGS)) throw new Error(INVALID)

  const following = siblings(group)
  const boundary = following.findIndex(node => hasClass(node, 'subtitle-icon'))
  if (boundary < 0) throw new Error(INVALID)
  const citations = following.slice(0, boundary).filter(node => classText(node, 'text-color-primary'))
  const seen = new Set<string>()
  if (citations.length < 2) throw new Error(INVALID)
  return citations.map((row) => {
    const title = classText(row, 'text-color-primary').replace(/\s*\|$/, '')
    const link = element(row, node => node.tagName === 'a')
    const session = link && /^#(norm-[1-9][0-9]*)$/.exec(attribute(link, 'href') ?? '')?.[1]
    const table = session ? element(page, node => node.tagName === 'table' && attribute(node, 'id') === session) : undefined
    const papers = table && [...elements(table)].filter(node => hasClass(node, 'paper-title') && text(node) === title)
    const paper = papers?.length === 1 ? papers[0] : undefined
    const url = paper && attribute(paper, 'data-pdf')
    const id = url?.startsWith(ARTICLE) ? url.slice(ARTICLE.length) : ''
    const paragraph = paper && paper.parentNode
    if (!title || !url || !DOI.test(id) || seen.has(id) || !paragraph || !defaultTreeAdapter.isElementNode(paragraph)
      || paragraph.tagName !== 'p') throw new Error(INVALID)
    const abstractBox = siblings(paragraph)[0]
    const abstract = abstractBox && hasClass(abstractBox, 'paper-abstract') ? text(abstractBox).replace(/^Abstract:\s*/, '') : ''
    if (!abstract) throw new Error(INVALID)
    seen.add(id)
    return { item: { id, title, url, summary: 'ACM SIGCOMM 2026 · Best Paper Award co-winner' }, abstract }
  })
}

/** Collect the 2026 SIGCOMM Best Paper co-winners in the order displayed in the program. */
export const acmSigcommAwardRoute: FeedRoute = {
  sourceName: 'ACM Digital Library', flow: 'F4', url: PROGRAM,
  parse: body => winners(body).map(({ item }) => item),
}

/** Open the conference abstract for the exact ACM proceedings DOI of a co-winner. */
export const acmSigcommAwardDetail: NativeFeedDetailRoute = {
  sourceName: 'ACM Digital Library', accept: 'text/html', coverage: 'summary',
  resolve(item, flow) {
    if (flow === 'F4' && DOI.test(item.id) && item.url === ARTICLE + item.id) return new URL(PROGRAM)
  },
  parse(body, item) {
    if (!DOI.test(item.id) || item.url !== ARTICLE + item.id) return undefined
    const winner = winners(body).find(candidate => candidate.item.id === item.id && candidate.item.url === item.url)
    if (winner) return { text: winner.abstract, format: 'text' }
  },
}
