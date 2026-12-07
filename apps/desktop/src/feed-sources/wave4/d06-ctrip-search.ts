/** Ctrip's public global travel search and exact community question identities. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, record, text } from './d01-transport.ts'

const community = 'https://you.ctrip.com'
const endpoint = 'https://m.ctrip.com/restapi/soa2/20591/getGsOnlineResult'
const questionPath = /\/asks\/[1-9]\d{0,15}\/([1-9]\d{0,15})\.html/
/** Canonical question URL emitted by the Ctrip search service. */
export const ctripQuestionPattern = 'https://you\\.ctrip\\.com' + questionPath.source
const questionUrl = new RegExp(`^${ctripQuestionPattern}$`)
const locationPaths = new Map([
  ['district', /^\/place\/[A-Za-z0-9_-]+\.html$/],
  ['sight', /^\/sight\/[A-Za-z0-9_-]+\/[1-9]\d{0,15}\.html$/],
  ['traffic', /^\/traffic\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.html$/],
])

/** Search the first page of Ctrip's own public index, keeping its questions and destination links separate. */
export const searchCtripCommunity: LocalFeedReader = async ({ args, fetch }) => {
  const keyword = text(args.query)
  if (!keyword) throw new Error('Invalid Ctrip search query')
  const response = await json(fetch, endpoint, 'Ctrip search', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
      origin: community, referer: `${community}/globalsearch/` },
    body: JSON.stringify({ keyword, pageIndex: 1, pageSize: 12, tab: 'all', sourceFrom: '', profile: false }),
  })
  if (record(response.ResponseStatus).Ack !== 'Success') throw new Error('Ctrip search failed')
  if (response.total === 0 && response.homeItems === undefined) return []
  if (!Array.isArray(response.homeItems)) throw new Error('Invalid Ctrip search response')
  const items = new Map<string, ParsedFeedItem>()
  const questions = new Map<string, ParsedFeedItem>()
  for (const group of response.homeItems) {
    const data = record(group)
    const kind = text(record(data.tab).type)
    const locationPath = locationPaths.get(kind)
    if (kind !== 'gsask' && !locationPath) continue
    if (!Array.isArray(data.items)) throw new Error('Invalid Ctrip search result group')
    for (const row of data.items) {
      const item = record(row)
      const id = decimal(item.id)
      const title = text(item.word)
      const url = text(item.url)
      if (!id || !title || !url) continue
      if (kind === 'gsask') {
        if (item.type !== 'gsask' || questionUrl.exec(url)?.[1] !== id) continue
        const summary = text(item.subTitle)
        questions.set(id, { id: `ask:${id}`, title, url, ...(summary && { summary }) })
      } else {
        const link = URL.parse(url)
        if (link?.origin !== community || link.username || link.password || link.search || link.hash
          || !locationPath?.test(link.pathname)) continue
        items.set(id, { id, title, url: link.href })
      }
    }
  }
  return [...questions.values(), ...items.values()]
}

/** Read the exact public question and the answers currently displayed on its page. */
export const readCtripQuestion: LocalFeedReader = async ({ page, args }) => {
  const url = text(args.url)
  const id = questionUrl.exec(url)?.[1]
  if (!id || !page) throw new Error('Invalid Ctrip question selection')
  await page.goto(url)
  const result = await page.evaluate(({ origin, url, id }) => {
    if (location.href !== url) return null
    const canonical = URL.parse(document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '')
    if (!canonical || !['http:', 'https:'].includes(canonical.protocol) || canonical.host !== new URL(origin).host
      || canonical.username || canonical.password || canonical.pathname !== '/asks/detail'
      || canonical.searchParams.getAll('askId').length !== 1 || canonical.searchParams.get('askId') !== id) return null
    const question = document.querySelector('h1')
    const title = question?.textContent.trim()
    const answerHeader = Array.from(document.querySelectorAll('h2')).find(node => /^全部回答\s*\(\d+\)$/.test(node.textContent.trim()))
    if (!title || !answerHeader) return null
    const total = Number(/\((\d+)\)$/.exec(answerHeader.textContent.trim())?.[1])
    const answers = Array.from(answerHeader.parentElement?.parentElement?.querySelectorAll('h3.whitespace-pre-line') ?? [],
      node => node.textContent.trim()).filter(Boolean)
    if (answers.length > total || (total > 0 && answers.length === 0)) return null
    const paragraphs = Array.from(question?.parentElement?.querySelectorAll('p') ?? [], node => node.textContent.trim()).filter(Boolean)
    const content = [title, ...paragraphs, ...answers].join('\n\n')
    return { title, content: content.slice(0, 24000), truncated: answers.length < total || content.length > 24000 }
  }, { origin: community, url, id })
  if (!result) throw new Error('Ctrip question detail identity did not match')
  return [{ id: `ask:${id}`, title: result.title, url,
    content: { text: result.content, format: 'text', ...(result.truncated && { truncated: true }) } }]
}
