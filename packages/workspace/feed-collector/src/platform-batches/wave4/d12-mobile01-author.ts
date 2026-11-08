/** Original published topics on the selected Mobile01 member profile. */
import type { ParsedFeedItem } from '../../types.ts'

const MOBILE = 'https://www.mobile01.com'
const NUMBER = /^[1-9]\d{0,11}$/u
const PROFILE_PATH = '/userinfo.php'

/** Resolve a Mobile01 numeric member ID or its exact published-article profile URL.
 * @param input - A numeric member ID or the canonical profile URL.
 * @returns The native published-article page, or undefined for another resource.
 */
export function mobileAuthorProfile(input: string): URL | undefined {
  if (NUMBER.test(input)) return new URL(`${PROFILE_PATH}?id=${input}`, MOBILE)
  const url = URL.parse(input)
  if (url?.origin !== MOBILE || url.username || url.password || url.pathname !== PROFILE_PATH || url.hash) return undefined
  const id = url.searchParams.get('id')
  return id && NUMBER.test(id) && url.searchParams.size === 1 ? new URL(`${PROFILE_PATH}?id=${id}`, MOBILE) : undefined
}

/** Read the selected member’s own topic titles and canonical links from the published-article tab.
 * @param url - Resolved published-article page for the requested member.
 * @param fetcher - Bounded same-origin transport.
 * @returns The provider’s recent published topics in display order.
 */
export async function readMobileAuthor(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const id = url.searchParams.get('id')
  if (!id || mobileAuthorProfile(url.href)?.href !== url.href) throw new Error('Invalid Mobile01 member profile')
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Mobile01 member profile returned HTTP ${response.status}`)
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(await response.text(), { url: url.href })
  try {
    const doc = window.document
    const label = (element: Element) => element.textContent.replace(/\s+/gu, ' ').trim()
    const members = [...doc.querySelectorAll('li')].flatMap((node) => {
      const match = /^會員編號[：:]\s*([1-9]\d{0,11})$/u.exec(label(node))
      return match?.[1] ? [match[1]] : []
    })
    if (!doc.title.endsWith('的會員資訊 - Mobile01') || members.length !== 1 || members[0] !== id) {
      throw new Error('Mobile01 returned a different or unavailable member')
    }
    const start = [...doc.querySelectorAll<HTMLAnchorElement>('a[href]')]
      .find(link => label(link) === '發佈文章' && URL.parse(link.getAttribute('href') ?? '', url)?.href === url.href)
    const after = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & window.Node.DOCUMENT_POSITION_FOLLOWING)
    const end = start && [...doc.querySelectorAll('h2')].find(heading => after(start, heading)
      && /^(人氣作者|個人悄悄話|賣場|文章分佈|今日熱門文章)/u.test(label(heading)))
    if (!start || !end) throw new Error('Mobile01 published-article tab unavailable')
    const section = doc.createRange()
    section.setStartAfter(start)
    section.setEndBefore(end)
    const articles = section.cloneContents()
    const items = new Map<string, ParsedFeedItem>()
    for (const link of articles.querySelectorAll('a[href]')) {
      const target = URL.parse(link.getAttribute('href') ?? '', url)
      const title = label(link)
      if (!target || target.origin !== MOBILE || target.username || target.password || target.hash
        || target.pathname !== '/topicdetail.php' || target.searchParams.size !== 2 || !title || /^(\d+|更多)$/u.test(title)) continue
      const topic = target.searchParams.get('t')
      const board = target.searchParams.get('f')
      if (!topic || !board || !NUMBER.test(topic) || !NUMBER.test(board) || items.has(topic)) continue
      items.set(topic, { id: topic, title, url: `${MOBILE}/topicdetail.php?f=${board}&t=${topic}` })
    }
    if (!items.size && !articles.textContent.includes('近期沒有發佈文章')) throw new Error('Invalid Mobile01 published-article list')
    return [...items.values()]
  } finally {
    window.close()
  }
}
