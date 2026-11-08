/** Public feeds for wave 3 group c06. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const JISILU_USER = /^[A-Za-z0-9_\u4e00-\u9fff]{1,32}$/
const JISILU_HOT = /<li class="active[^"]*">\s*<a [^>]*id="sort_control_hot"/
const CSDN_ARTICLE = /https:\/\/blog\.csdn\.net\/([A-Za-z0-9_]{1,40})\/article\/details\/(\d{4,12})/

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function bounded(items: ParsedFeedItem[], message: string): readonly ParsedFeedItem[] {
  if (items.length === 0) throw new Error(message)
  return items.slice(0, 30)
}

function region(body: string, startMark: string, endMark: string, message: string): string {
  const start = body.indexOf(startMark)
  const end = start < 0 ? -1 : body.indexOf(endMark, start + startMark.length)
  if (start < 0 || end < 0) throw new Error(message)
  return body.slice(start, end)
}

function jisiluQuestions(section: string): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of section.matchAll(/href="https:\/\/www\.jisilu\.cn\/question\/(\d+)([^"]*)"[^>]*>([^<]+)<\/a>/g)) {
    const questionId = match[1] ?? ''
    const extra = match[2] ?? ''
    const title = decodeHtml(match[3] ?? '')
    if (!/^\d{4,12}$/.test(questionId) || !title) continue
    const answerId = /answer_id-(\d{4,12})/.exec(extra)?.[1]
    const id = answerId ?? questionId
    if (seen.has(id)) continue
    seen.add(id)
    const url = answerId
      ? `https://www.jisilu.cn/question/${questionId}#answer_${answerId}`
      : `https://www.jisilu.cn/question/${questionId}`
    items.push({ id, title, url })
  }
  return items
}

/** Parse questions inside a Jisilu topic page.
 * @param body - Topic page HTML.
 * @returns Questions in the platform's page order.
 */
export function parseJisiluTopic(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('id="c_question_list"')) throw new Error('Invalid Jisilu topic')
  const section = region(body, 'class="aw-question-list"', 'aw-footer', 'Invalid Jisilu topic')
  return bounded(jisiluQuestions(section), 'Invalid Jisilu topic')
}

function parseJisiluHot(body: string): readonly ParsedFeedItem[] {
  if (!JISILU_HOT.test(body)) throw new Error('Invalid Jisilu hot questions')
  const section = region(body, 'class="aw-question-list"', 'aw-footer', 'Invalid Jisilu hot questions')
  return bounded(jisiluQuestions(section), 'Invalid Jisilu hot questions')
}

function jisiluAuthorHeading(heading: string): boolean {
  if (heading.includes('关注') || heading.includes('资料')) return false
  return heading === '回复' || heading === '主题' || heading.endsWith('回复') || heading.endsWith('主题')
}

function parseJisiluAuthor(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('的个人主页')) throw new Error('Invalid Jisilu author')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const part of body.split('<h3>').slice(1)) {
    const close = part.indexOf('</h3>')
    if (close < 0) continue
    const heading = decodeHtml(part.slice(0, close).replace(/<[^>]+>/g, ''))
    if (!jisiluAuthorHeading(heading)) continue
    for (const item of jisiluQuestions(part.slice(close))) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  return bounded(items, 'Invalid Jisilu author')
}

function parseDaumMain(body: string): readonly ParsedFeedItem[] {
  const section = region(body, '이 시각 주요뉴스', 'box_comp', 'Invalid Daum main news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const pattern = new RegExp(
    String.raw`<a class="item_newsheadline2"[^>]*href="https:\/\/v\.daum\.net\/v\/(\d{14,20})"[^>]*>[\s\S`
    + String.raw`]*?<strong class="tit_txt">([^<]+)<\/strong>`,
    'g',
  )
  for (const match of section.matchAll(pattern)) {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://v.daum.net/v/${id}` })
  }
  return bounded(items, 'Invalid Daum main news')
}

function parseCsdnWeb(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('class="article-item"')) throw new Error('Invalid CSDN web channel')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const part of body.split('class="article-item"').slice(1)) {
    const link = CSDN_ARTICLE.exec(part)
    const title = decodeHtml(/class="[^"]*title[^"]*"[^>]*>\s*([^<]+)</.exec(part)?.[1] ?? '')
    const user = link?.[1]
    const id = link?.[2]
    if (!user || !id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://blog.csdn.net/${user}/article/details/${id}` })
  }
  return bounded(items, 'Invalid CSDN web channel')
}

function parseYicaiHot(body: string): readonly ParsedFeedItem[] {
  const section = region(body, 'id="hotest"', 'id="index_jgq"', 'Invalid Yicai hot list')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const block of section.split('<a ').slice(1)) {
    const id = /^href="\/news\/(\d{6,12})\.html"/.exec(block)?.[1]
    const title = decodeHtml(/<h2>([^<]+)<\/h2>/.exec(block)?.[1] ?? '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.yicai.com/news/${id}.html` })
  }
  return bounded(items, 'Invalid Yicai hot list')
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '集思录', flow: 'F3', url: 'https://www.jisilu.cn/topic/%E5%8F%AF%E8%BD%AC%E5%80%BA', userAgent, parse: parseJisiluTopic },
  { sourceName: '集思录', flow: 'F4', url: 'https://www.jisilu.cn/home/explore/category-__sort_type-hot__day-30', userAgent, parse: parseJisiluHot },
  { sourceName: 'Daum News', flow: 'F1', url: 'https://news.daum.net/', userAgent, parse: parseDaumMain },
  { sourceName: 'CSDN博客', flow: 'F3', url: 'https://blog.csdn.net/nav/web', userAgent, parse: parseCsdnWeb },
  { sourceName: '第一财经', flow: 'F4', url: 'https://www.yicai.com/', userAgent, parse: parseYicaiHot },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['集思录', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.jisilu.cn', parse: parseJisiluAuthor,
    resolve(input, flow) {
      if (flow !== 'F5' || !JISILU_USER.test(input)) return undefined
      return new URL(`/people/${encodeURIComponent(input)}`, 'https://www.jisilu.cn')
    },
  }],
])
