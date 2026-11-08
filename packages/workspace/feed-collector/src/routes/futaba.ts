/** Public threads and posts signed with a selected tripcode on a Futaba board. */
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { ParsedFeedItem } from '../types.ts'

type Element = DefaultTreeAdapterTypes.Element
type Node = DefaultTreeAdapterTypes.Node

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/u).includes(name) ?? false
}

function* elements(node: Node): IterableIterator<Element> {
  if ('attrs' in node) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function nodeText(node: Node): string {
  if ('value' in node) return node.value
  if (node.nodeName === 'br') return '\n'
  return 'childNodes' in node ? node.childNodes.map(nodeText).join('') : ''
}

function boardThreads(body: string, endpoint: URL): readonly ParsedFeedItem[] {
  const page = [...elements(parse(body))]
  const boardPath = endpoint.pathname.slice(0, -'futaba.htm'.length)
  if (!page.some(node => node.tagName === 'form' && attr(node, 'action') === `${boardPath}futaba.php?guid=on`)) {
    throw new Error('Invalid Futaba board')
  }
  return page.flatMap((thread): ParsedFeedItem[] => {
    const id = attr(thread, 'data-res')
    if (!id || !/^[1-9][0-9]{0,15}$/.test(id) || !hasClass(thread, 'thre') || hasClass(thread, 'deleted')) return []
    const opening = thread.childNodes.filter((node): node is Element => 'attrs' in node)
    const url = new URL(`res/${id}.htm`, endpoint)
    const link = opening.find(node => node.tagName === 'a' && hasClass(node, 'hsbn'))
    if (!link || URL.parse(attr(link, 'href') ?? '', endpoint)?.href !== url.href) return []
    const subject = opening.find(node => hasClass(node, 'csb'))
    const block = opening.find(node => node.tagName === 'blockquote')
    const text = block && nodeText(block).trim()
    const heading = subject && nodeText(subject).trim()
    const title = heading && heading !== '無題' && heading !== '無念' ? heading : text?.split('\n')[0]?.slice(0, 120) || `No.${id}`
    return [{ id: url.href, title, url: url.href,
      ...(block && text && { content: { text: serialize(block), format: 'html' } }) }]
  })
}

const TRIP = /^◆([A-Za-z0-9./]{10})$/u
const POST = /^[1-9]\d{0,15}$/u

function signedPost(parts: readonly Element[], threadUrl: URL, trip: string, threadId: string): ParsedFeedItem | undefined {
  const byline = parts.find(node => hasClass(node, 'cnm'))
  if (!byline || /◆([A-Za-z0-9./]{10})$/u.exec(nodeText(byline).trim())?.[1] !== trip) return undefined
  const number = parts.find(node => hasClass(node, 'cno'))
  const id = number && /^No\.([1-9]\d{0,15})$/u.exec(nodeText(number).trim())?.[1]
  const block = parts.find(node => node.tagName === 'blockquote')
  const body = block && nodeText(block).trim()
  if (!id || !block || !body || parts.some(node => hasClass(node, 'deleted'))) return undefined
  const url = new URL(threadUrl)
  if (id !== threadId) {
    const marker = `delcheck${id}`
    if (!parts.some(node => attr(node, 'id') === marker)) return undefined
    url.hash = marker
  }
  const clock = parts.find(node => hasClass(node, 'cnw'))
  const date = clock && /^(\d{2})\/(\d{2})\/(\d{2})\([^)]{1,3}\)(\d{2}:\d{2}:\d{2})\b/u.exec(nodeText(clock))
  const time = date ? `20${date[1]}-${date[2]}-${date[3]}T${date[4]}+09:00` : undefined
  const title = body.split('\n')[0]?.slice(0, 120) || `No.${id}`
  return { id: url.href, title, url: url.href,
    ...(time && Number.isFinite(Date.parse(time)) && { publishedAt: time }),
    content: { text: serialize(block), format: 'html' } }
}

function boardTripcodes(body: string, board: URL, trip: string, secondPage = false): {
  readonly items: readonly ParsedFeedItem[]
  readonly next: boolean
} {
  const doc = [...elements(parse(body))]
  const canonical = doc.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  const form = doc.find(node => node.tagName === 'form' && attr(node, 'id') === 'fm'
    && attr(node, 'action') === board.pathname.replace(/\.htm$/u, '.php?guid=on'))
  if (!canonical || URL.parse(attr(canonical, 'href') ?? '', board)?.href !== board.href
    || !form || ![...elements(form)].some(node => node.tagName === 'input' && attr(node, 'name') === 'name'
      && attr(node, 'type') === 'text')) throw new Error('Futaba did not return the selected named-post board')
  if (secondPage && !doc.some(node => node.tagName === 'a' && attr(node, 'accesskey') === '0'
    && URL.parse(attr(node, 'href') ?? '', board)?.href === board.href)) throw new Error('Futaba did not return the next board page')

  const items = doc.flatMap((thread): readonly ParsedFeedItem[] => {
    const id = attr(thread, 'data-res')
    if (!id || !POST.test(id) || !hasClass(thread, 'thre') || hasClass(thread, 'deleted')) return []
    const parts = thread.childNodes.filter((node): node is Element => 'attrs' in node)
    const link = parts.find(node => node.tagName === 'a' && hasClass(node, 'hsbn'))
    const target = new URL(`res/${id}.htm`, board)
    if (!link || URL.parse(attr(link, 'href') ?? '', board)?.href !== target.href) return []
    const opening = signedPost(parts, target, trip, id)
    if (opening && opening.url !== target.href) throw new Error('Futaba opening post did not match its thread')
    const replies = parts.filter(node => node.tagName === 'table').flatMap((table) => {
      const row = [...elements(table)].find(node => node.tagName === 'td' && hasClass(node, 'rtd'))
      if (!row || hasClass(row, 'deleted')) return []
      const reply = signedPost(row.childNodes.filter((node): node is Element => 'attrs' in node), target, trip, id)
      return reply && reply.url !== target.href ? [reply] : []
    })
    return opening ? [opening, ...replies] : replies
  })
  const next = doc.some(node => node.tagName === 'a' && attr(node, 'accesskey') === '1'
    && URL.parse(attr(node, 'href') ?? '', board)?.href === new URL('1.htm', board).href)
  return { items, next }
}

function boardUrl(url: URL | null): URL | undefined {
  if (url?.protocol !== 'https:' || !/^[a-z0-9-]+\.2chan\.net$/.test(url.hostname)
    || url.username || url.password || url.port || url.search || url.hash) return undefined
  const board = /^\/([A-Za-z0-9_-]{1,32})(?:\/(?:futaba\.htm)?)?$/.exec(url.pathname)?.[1]
  return board ? new URL(`/${board}/futaba.htm`, url.origin) : undefined
}

/** Read a Futaba board's opening posts, or its displayed posts carrying an exact public tripcode. */
export const futabaInput: FeedInputAdapter = {
  input: 'site', inputByFlow: { F5: 'actor' }, flows: ['F3', 'F5'], format: 'xml', accept: 'text/html', maxRequests: 2,
  resolve(input, flow) {
    const url = URL.parse(input)
    if (flow === 'F3') return boardUrl(url)
    if (flow !== 'F5' || !url || url.hash || [...url.searchParams.keys()].join() !== 'trip') return undefined
    const trip = TRIP.exec(url.searchParams.get('trip') ?? '')?.[1]
    url.search = ''
    const target = boardUrl(url)
    if (!target || !trip) return undefined
    target.hash = trip
    return target
  },
  async read(url, get) {
    if (!url.hash) return boardThreads(await get(url), url)
    const trip = decodeURIComponent(url.hash.slice(1))
    const board = new URL(url)
    board.hash = ''
    const first = boardTripcodes(await get(board), board, trip)
    const second = first.next ? boardTripcodes(await get(new URL('1.htm', board)), board, trip, true).items : []
    const posts = new Map([...first.items, ...second].map(item => [item.id, item]))
    return [...posts.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
  },
}
