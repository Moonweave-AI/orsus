/** Itch.io developer logs for projects selected in Cantilune. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { InstanceFeedDetailRoute } from '../../public-api.ts'

const CREATOR = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.itch\.io$/
const PROJECT = /^\/([a-z0-9][a-z0-9_-]{0,99})\/?$/
const DEVLOG = /^\/[a-z0-9][a-z0-9_-]{0,99}\/devlog\/([1-9]\d{0,15})\/[^/]+\/?$/

function project(url: URL): string | undefined {
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash
    || url.hostname === 'www.itch.io' || !CREATOR.test(url.hostname)) return undefined
  return PROJECT.exec(url.pathname)?.[1]
}

/** Subscribe to one public project's developer log using its official RSS feed. */
export const itchProjectDevlogs: FeedInputAdapter = {
  input: 'url', flows: ['F2'], format: 'xml', accept: 'application/rss+xml, application/xml, text/xml',
  resolve(input, flow) {
    const url = URL.parse(input)
    if (flow !== 'F2' || !url) return undefined
    const slug = project(url)
    return slug ? new URL(`/${slug}/devlog.rss`, url.origin) : undefined
  },
  async read(url, get) {
    const prefix = url.pathname.replace(/\.rss$/, '/')
    return parseFeed(await get(url), url.href).map((item) => {
      const link = item.url ? URL.parse(item.url) : null
      if (!link || link.origin !== url.origin || link.username || link.password || link.search || link.hash
        || !link.pathname.startsWith(prefix) || !DEVLOG.test(link.pathname)) throw new Error('Invalid itch.io developer log identity')
      return { ...item, id: link.href }
    })
  },
}

/** Read the original developer post from a retained, project-scoped RSS entry. */
export const itchDevlogDetail: InstanceFeedDetailRoute = {
  sourceName: 'itch.io', instance: true, accept: 'text/html',
  resolve(item, flow, instance) {
    const slug = project(instance)
    const url = URL.parse(item.url ?? '')
    if (flow !== 'F2' || !slug || !url || url.origin !== instance.origin || url.username || url.password || url.search || url.hash
      || url.href !== item.id || !url.pathname.startsWith(`/${slug}/devlog/`) || !DEVLOG.test(url.pathname)) return undefined
    return url
  },
  async read(url, get) {
    const id = DEVLOG.exec(url.pathname)?.[1]
    const body = await get(url)
    const { JSDOM } = await import('jsdom')
    const { window } = new JSDOM(body, { url: url.href })
    try {
      const doc = window.document
      const alternate = URL.parse(doc.querySelector('link[rel="amphtml"]')?.getAttribute('href') ?? '')
      if (!id || alternate?.origin !== 'https://itch.io' || !alternate.pathname.startsWith(`/devlog/${id}/`)) return undefined
      const post = doc.querySelector('.game_devlog_post_page .primary_column > .post_body')
      for (const hidden of post?.querySelectorAll('script, style, template, [hidden], [aria-hidden="true" i]') ?? []) hidden.remove()
      const text = post?.textContent.trim()
      return text ? { format: 'text', text } : undefined
    } finally {
      window.close()
    }
  },
}
