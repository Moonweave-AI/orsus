/** Instagram’s public Popular Reels for a selected topic page. */
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'
import { publicRelayDocument } from './d08-public-relay.ts'

const INSTAGRAM = 'https://www.instagram.com'
const TOPIC_PATH = /^\/popular\/([^/]+)\/?$/
const TOPIC_INPUT = 'https://www\\.instagram\\.com/popular/[^/?#\\s]{1,400}/?(?:\\?utm_source=[a-z0-9_-]{1,80})?'
const OPERATION = 'PolarisLoggedOutPopularSearchPageQuery'

const readPopularReels: LocalFeedReader = async ({ page, args }) => {
  const selection = typeof args.topic === 'string' && URL.parse(args.topic)
  const segment = selection && TOPIC_PATH.exec(selection.pathname)?.[1]
  if (!page || !selection || selection.origin !== INSTAGRAM || selection.username || selection.password || selection.hash || !segment) {
    throw new Error('Invalid Instagram Popular topic URL')
  }
  const topic = decodeURIComponent(segment)
  if (!topic.trim() || topic === '.' || topic === '..' || /[/?#\\\x00-\x1f\x7f]/.test(topic)) throw new Error('Invalid Instagram Popular topic')
  const target = `${INSTAGRAM}/popular/${encodeURIComponent(topic)}/`
  await page.goto(target)
  const payload = await page.evaluate(({ target, operation }) => {
    if (location.href !== target || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== target) {
      throw new Error('Instagram did not open the selected Popular topic')
    }
    const prefix = `adp_${operation}RelayPreloader_`
    const scripts = [...document.querySelectorAll('script[type="application/json"][data-sjs]')]
      .map(script => script.textContent).filter(body => body.includes(prefix))
    const reelCodes = new Set<string>()
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const link = URL.parse(anchor.href)
      if (!link || link.origin !== location.origin || link.username || link.password
        || link.searchParams.get('utm_source') !== 'popular_topic_grid') continue
      const code = /^\/reel\/([A-Za-z0-9_-]{4,30})\/?$/.exec(link.pathname)?.[1]
      if (code) reelCodes.add(code)
    }
    return { scripts, reelCodes: [...reelCodes] }
  }, { target, operation: OPERATION })

  const { preloads, roots } = publicRelayDocument(payload.scripts, OPERATION)
  const expected = topic.normalize('NFKC').toLowerCase()
  const matches = preloads.filter((preload) => {
    const vars = record(preload.variables)
    return preload.actorID === '0' && typeof vars.keyword === 'string' && vars.keyword.normalize('NFKC').toLowerCase() === expected
      && vars.include_reel_experience_fields === true && vars.after == null && vars.before == null
  })
  const [preload] = matches
  const key = preload?.preloaderID
  const edges = typeof key === 'string' && record(roots.get(key)?.xig_logged_out_popular_search_media_info).edges
  if (matches.length !== 1 || !Array.isArray(edges)) throw new Error('Instagram Popular topic data unavailable')
  const visible = new Set(payload.reelCodes)
  const seen = new Set<string>()
  const items = []
  for (const edge of edges) {
    const media = record(record(edge).node)
    const id = text(media.code)
    const author = text(record(media.user).username)
    if (media.__typename !== 'XIGPolarisVideoMedia' || !visible.has(id) || seen.has(id) || !/^[A-Za-z0-9._]{1,30}$/.test(author)) continue
    const body = text(record(media.caption).text)
    const title = body.split(/\r?\n/, 1)[0]?.slice(0, 512) || '@' + author
    const content = body ? { text: body.slice(0, 8000), format: 'text', ...(body.length > 8000 && { truncated: true }) } : undefined
    items.push({ id, title, url: `${INSTAGRAM}/reel/${id}/`, summary: `@${author} · Popular Reels · ${topic}`, ...(content && { content }) })
    seen.add(id)
    if (items.length === 20) break
  }
  if (edges.length > 0 && items.length === 0) throw new Error('Instagram Popular topic did not contain identifiable Reels')
  return items
}

/** First-page public Reels in the selected Popular topic’s provider order. */
export const instagramPopularReels: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  input: { kind: 'url', argument: 'topic', pattern: TOPIC_INPUT }, parameters: [{ name: 'topic', required: true }],
  read: readPopularReels,
}
