/** Tripadvisor's native public destination forums, forum search and discussion pages. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'
import { readTripadvisorEditorial, tripadvisorEditorialPattern } from '../wave6/global-commerce.ts'

const origin = 'https://www.tripadvisor.com'
const site = 'https://www\\.tripadvisor\\.com'
const key = '([1-9][0-9]{0,11})'
const forumPath = `/ShowForum-g${key}-i${key}-[A-Za-z0-9_.%-]{1,220}\\.html`
const topicPath = `/ShowTopic-g${key}-i${key}-k${key}(?:-o${key})?-([A-Za-z0-9_.%-]{1,280})\\.html`
const topicInput = `${site}${topicPath}`

type Row = { id: string; title: string; url: string; summary?: string }

function captureTopics({ origin: expected, forum, query, pattern }: {
  origin: string
  forum?: { path: string; geo: string; id: string }
  query?: string
  pattern: string
}) {
  if (location.origin !== expected) throw new Error('Tripadvisor opened another site')
  const clean = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim() || ''
  let links: NodeListOf<HTMLAnchorElement>
  if (forum) {
    const form = document.querySelector('form#SHOW_FORUM_TOP_SEARCH_form[action="/SearchForums"]')
    if (location.pathname !== forum.path || form?.querySelector<HTMLInputElement>('input[name="geo"]')?.value !== forum.geo
      || form.querySelector<HTMLInputElement>('input[name="ff"]')?.value !== forum.id) {
      throw new Error('Tripadvisor opened another destination forum')
    }
    links = document.querySelectorAll<HTMLAnchorElement>('table#SHOW_FORUMS_TABLE tr > td > b > a[href]')
  } else {
    const form = document.querySelector('form[action="/SearchForums"] input[name="q"]')
    if (location.pathname !== '/SearchForums' || new URL(location.href).searchParams.get('q') !== query
      || form?.getAttribute('value') !== query) throw new Error('Tripadvisor opened another forum search')
    links = document.querySelectorAll<HTMLAnchorElement>('table.forumsearchresults tr.topicrow > td:first-child > a[href]')
  }
  const items = new Map<string, Row>()
  for (const link of links) {
    const url = URL.parse(link.href)
    const match = url && new RegExp(`^${pattern}$`).exec(url.pathname)
    const title = clean(link)
    if (!url || url.origin !== expected || url.username || url.password || !match || !match[3] || !title || items.has(match[3])
      || forum && (forum.geo !== match[1] || forum.id !== match[2])) continue
    const row = link.closest('tr')
    const replyCount = clean(row?.querySelector('td.reply') ?? null)
    const canonical = `${expected}/ShowTopic-g${match[1]}-i${match[2]}-k${match[3]}-${match[5]}.html`
    items.set(match[3], { id: match[3], title, url: canonical, ...(/^\d+$/.test(replyCount) && { summary: `${replyCount} replies` }) })
    if (items.size === 20) break
  }
  if (!items.size) throw new Error('Tripadvisor did not show recognizable forum topics')
  return [...items.values()]
}

const readForum: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.forum === 'string' ? args.forum : ''
  const match = new RegExp(`^${site}${forumPath}$`).exec(input)
  if (!page || !match?.[1] || !match[2]) throw new Error('Select a Tripadvisor destination forum URL')
  const url = new URL(input)
  await page.goto(url.href)
  return page.evaluate(captureTopics, { origin, forum: { path: url.pathname, geo: match[1], id: match[2] }, pattern: topicPath })
}

const search: LocalFeedReader = async ({ page, args }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!page || !query || query.length > 120) throw new Error('Select a Tripadvisor forum query')
  const url = new URL('/SearchForums', origin)
  url.searchParams.set('q', query)
  await page.goto(url.href)
  return page.evaluate(captureTopics, { origin, query, pattern: topicPath })
}

function captureThread({ origin: expected, geo, forum, topic, offset, pattern }: {
  origin: string
  geo: string
  forum: string
  topic: string
  offset?: string
  pattern: string
}) {
  const resolve = (address: string) => {
    const url = URL.parse(address)
    if (!url || url.origin !== expected || url.username || url.password) return undefined
    const match = new RegExp(`^${pattern}$`).exec(url.pathname)
    return match && match[1] === geo && match[2] === forum && match[3] === topic ? { url, offset: match[4] } : undefined
  }
  const actual = resolve(location.href)
  const main = document.querySelector('#BODYCON')
  const thread = main?.querySelector('#SHOW_TOPIC')
  const title = main?.querySelector('.wrpHeader #HEADING')?.textContent.trim()
  if (!actual || actual.offset !== offset || !thread || !title) throw new Error('Tripadvisor opened another discussion')
  const posts: { id: string; text: string; author?: string }[] = []
  for (const body of thread.querySelectorAll<HTMLElement>('.post .postcontent > .postBody')) {
    const nativeId = body.querySelector('[id^="pst_adm_"]')?.id
    const id = /^pst_adm_([1-9][0-9]{0,11})$/.exec(nativeId ?? '')?.[1]
    if (!id || !body.querySelector(`[id="top_adm_${topic}"]`)) continue
    const copy = body.cloneNode(true)
    if (!(copy instanceof HTMLElement)) continue
    for (const node of copy.querySelectorAll('script,style,[hidden],[aria-hidden="true"]')) node.remove()
    for (const node of copy.querySelectorAll('br')) node.replaceWith(document.createTextNode('\n'))
    for (const node of copy.querySelectorAll('p,li')) node.append(document.createTextNode('\n'))
    const text = copy.textContent.split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').trim()
    const author = body.closest('.post')?.querySelector('.username a')?.textContent.trim()
    if (text) posts.push({ id, text, ...(author && { author }) })
  }
  if (!posts.length) throw new Error('Tripadvisor did not show the selected thread posts')
  const nextLink = thread.querySelector<HTMLAnchorElement>('.pgLinks a.sprite-pageNext[href]')
  const next = nextLink && resolve(nextLink.href)
  const nextOffset = next?.offset
  if (nextLink && (!next || !nextOffset || Number(nextOffset) <= Number(offset ?? 0))) {
    throw new Error('Tripadvisor returned another discussion page')
  }
  return { title, posts, ...(next && nextOffset && { next: { url: next.url.origin + next.url.pathname, offset: nextOffset } }) }
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.url === 'string' ? args.url : ''
  const match = new RegExp(`^${topicInput}$`).exec(input)
  if (!page || !match?.[1] || !match[2] || !match[3] || match[4]) throw new Error('Select a Tripadvisor discussion URL')
  const keys = { origin, geo: match[1], forum: match[2], topic: match[3], pattern: topicPath }
  await page.goto(input)
  const first = await page.evaluate(captureThread, keys)
  const posts = new Map(first.posts.map(post => [post.id, post]))
  let more = false
  if (first.next) {
    await page.goto(first.next.url)
    const second = await page.evaluate(captureThread, { ...keys, offset: first.next.offset })
    for (const post of second.posts) if (!posts.has(post.id)) posts.set(post.id, post)
    more = second.next !== undefined
  }
  const text = [...posts.values()].map((post, index) => {
    const heading = index === 0 ? 'Original post' : `Reply ${index}`
    return `${heading}${post.author ? ` · ${post.author}` : ''}\n${post.text}`
  }).join('\n\n')
  return [{ id: keys.topic, title: first.title, url: input, content: { format: 'text', text, ...(more && { truncated: true }) } }]
}

/** Collect forum topics and open either the selected discussion or a homepage editorial article. */
export const tripadvisorForumFeeds = defineFeedSource('Tripadvisor', origin, {
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'community', argument: 'forum', pattern: `${site}${forumPath}` },
    parameters: [{ name: 'forum', required: true }], read: readForum,
  },
}, {
  search: { flow: 'F3', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'query', argument: 'query', pattern: '[^\\s][^\\r\\n]{0,119}' },
    parameters: [{ name: 'query', required: true }], read: search,
  } },
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'url', pattern: `(?:${topicInput}|${tripadvisorEditorialPattern})` },
    parameters: [{ name: 'url', required: true }],
    read: context => typeof context.args.url === 'string' && new RegExp(`^${tripadvisorEditorialPattern}$`).test(context.args.url)
      ? readTripadvisorEditorial(context) : detail(context),
    fields: { content: 'content', contentFormat: 'text' },
  } },
})
