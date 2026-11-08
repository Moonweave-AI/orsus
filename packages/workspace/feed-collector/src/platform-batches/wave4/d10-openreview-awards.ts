/** TMLR's annual Outstanding Certification award list and exact OpenReview abstracts. */
import { defaultTreeAdapter, parseFragment } from 'parse5'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, elements, text } from './d11-html.ts'

const AWARD_FEED = 'https://blog.tmlr.org/feed.xml'
const ANNOUNCEMENT = /^https:\/\/blog\.tmlr\.org\/(20[0-9]{2})\/announcing-the-(?:first|\1)-tmlr-outstanding-certification\/$/
const WINNERS = /\bawards? (?:the )?(?:first )?Outstanding Certifications? to\b/
const FORUM = /^https:\/\/openreview\.net\/forum\?id=([A-Za-z0-9_-]{6,20})$/
const INVALID_AWARDS = 'Invalid TMLR Outstanding Certification announcement'

function awardPapers(announcement: ParsedFeedItem, year: string): readonly ParsedFeedItem[] {
  if (announcement.content?.format !== 'html') throw new Error(INVALID_AWARDS)
  const blocks = parseFragment(announcement.content.text).childNodes.filter(node => defaultTreeAdapter.isElementNode(node))
  const index = blocks.findIndex(block => block.tagName === 'p' && WINNERS.test(text(block)))
  const introduction = blocks[index]
  if (!introduction) throw new Error(INVALID_AWARDS)
  const next = blocks[index + 1]
  // The first award announcement links its winner inline. Later announcements use the immediately following list.
  const section = next?.tagName === 'ul' ? next : introduction
  const papers = [...elements(section)].flatMap((link): ParsedFeedItem[] => {
    if (link.tagName !== 'a') return []
    const url = attribute(link, 'href')
    const id = url && FORUM.exec(url)?.[1]
    const title = text(link).replace(/^[“"]|[”"]$/g, '').trim()
    if (!url || !id || !title) return []
    return [{ id, title, url, summary: `TMLR · ${year} Outstanding Certification` }]
  })
  if (!papers.length || new Set(papers.map(paper => paper.id)).size !== papers.length) throw new Error(INVALID_AWARDS)
  return papers
}

/** Collect papers in TMLR's Outstanding Certification award announcements, newest award year first. */
export const openReviewOutstandingAwardRoute: FeedRoute = {
  sourceName: 'OpenReview', flow: 'F4', url: AWARD_FEED,
  parse(body) {
    const awards = parseFeed(body, AWARD_FEED).flatMap((announcement) => {
      const year = announcement.url && ANNOUNCEMENT.exec(announcement.url)?.[1]
      return year ? [{ year, announcement }] : []
    })
    if (!awards.length) throw new Error(INVALID_AWARDS)
    return awards.toSorted((a, b) => Number(b.year) - Number(a.year))
      .flatMap(({ announcement, year }) => awardPapers(announcement, year))
  },
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

/** Read the native abstract only when OpenReview returns the exact certified submission. */
export const openReviewOutstandingAwardDetail: NativeFeedDetailRoute = {
  sourceName: 'OpenReview', accept: 'application/json', coverage: 'summary',
  resolve(item, flow) {
    if (flow !== 'F4' || !item.url || FORUM.exec(item.url)?.[1] !== item.id) return undefined
    const url = new URL('https://api2.openreview.net/notes/search')
    url.searchParams.set('term', item.title)
    url.searchParams.set('type', 'exact')
    return url
  },
  parse(body, item) {
    if (!item.url || FORUM.exec(item.url)?.[1] !== item.id) return undefined
    const notes = record(JSON.parse(body)).notes
    if (!Array.isArray(notes)) throw new Error('Invalid OpenReview notes response')
    const matches = notes.map(record).filter(note => note.id === item.id && note.forum === item.id)
    if (matches.length !== 1) return undefined
    const content = record(matches[0]?.content)
    const certificates = record(content.certifications).value
    const abstract = record(content.abstract).value
    if (record(content.venueid).value !== 'TMLR' || !Array.isArray(certificates)
      || !certificates.includes('Outstanding Certification') || typeof abstract !== 'string' || !abstract.trim()) return undefined
    return { text: abstract.trim(), format: 'text' }
  },
}
