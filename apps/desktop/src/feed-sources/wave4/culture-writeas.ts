/** Most-viewed posts from the connected Write.as account's own blog stats. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { json, record, text } from './d01-transport.ts'

const ORIGIN = 'https://write.as'
const ACCOUNT = ORIGIN + '/api/me'
const BLOG = '[a-z0-9](?:-?[a-z0-9]){0,31}'
const INPUT = `(?:https://write\\.as/)?(${BLOG})/?`
const POST = new RegExp(`^(${BLOG}):([a-zA-Z0-9%_-]{1,200})$`)
const ACCOUNT_NAME = /^[a-z0-9_-]{1,64}$/i

const actor: FeedPageActor = {
  url: ACCOUNT,
  async verifyActor(page) {
    const account = await page.evaluate((origin) => {
      if (location.origin !== origin || location.pathname !== '/api/me') return undefined
      const body = document.querySelector('body > pre')?.textContent ?? document.body.textContent
      if (!body || body.length > 4096) return undefined
      const field = (value: unknown, key: string): unknown =>
        value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
      const response: unknown = JSON.parse(body)
      const data = field(response, 'data')
      if (field(response, 'code') !== 200 || !data) return undefined
      return field(data, 'username') ?? null
    }, ORIGIN)
    if (account === null) return null
    if (typeof account !== 'string' || !ACCOUNT_NAME.test(account)) throw new Error('Write.as account identity unavailable')
    return account
  },
}

async function readRankedPosts(page: IPage, sessionFetch: typeof fetch, blog: string) {
  const path = `/me/c/${blog}/stats`
  const response = await sessionFetch(ORIGIN + path, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Write.as stats returned HTTP ${response.status}`)
  return page.evaluate(({ html, origin, path, blog }) => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const stats = doc.querySelector('header.admin nav.pager a.selected')
    const scope = doc.querySelector('.content-container.snug')
    const heading = scope && [...scope.querySelectorAll('h3')].find(node => /^Top \d+ posts$/i.test(node.textContent.trim()))
    const table = heading?.nextElementSibling
    const count = Number(/^Top (\d+) posts$/i.exec(heading?.textContent.trim() ?? '')?.[1])
    if (stats?.getAttribute('href') !== path || scope?.querySelector('#posts-header')?.textContent.trim() !== 'Stats'
      || table?.tagName !== 'TABLE' || !Number.isSafeInteger(count) || count < 0 || count > 25) {
      throw new Error('Write.as did not return the selected blog’s ranking')
    }
    const [header, ...rows] = [...table.querySelectorAll('tr')]
    const columns = header ? [...header.querySelectorAll('th')].map(node => node.textContent.trim()) : []
    if (columns[0] !== 'Post' || columns[1] !== 'Total Views' || rows.length !== count) {
      throw new Error('Invalid Write.as ranking table')
    }
    const items: { id: string; title: string; url: string; summary: string }[] = []
    const seen = new Set<string>()
    let previous = Infinity
    for (const [index, row] of rows.entries()) {
      const [post, views] = row.querySelectorAll('td')
      const link = post?.querySelector('a[href]')
      const title = link?.textContent.trim()
      const url = URL.parse(link?.getAttribute('href') ?? '', origin)
      const permalink = url && /^(?:\/[a-z0-9-]+)?\/([a-z0-9%_-]{1,200})\/?$/i.exec(url.pathname)?.[1]
      const value = views?.textContent.trim() ?? ''
      const total = /^\d+$/.test(value) ? Number(value) : NaN
      if (url?.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !permalink || !title
        || (url.origin === origin && !url.pathname.startsWith(`/${blog}/`))
        || !Number.isSafeInteger(total) || total > previous || seen.has(permalink)) {
        throw new Error('Invalid Write.as ranked post')
      }
      previous = total
      seen.add(permalink)
      items.push({ id: `${blog}:${permalink}`, title: title.slice(0, 512), url: url.href,
        summary: `#${index + 1} · ${total} all-time views` })
    }
    return items
  }, { html: await response.text(), origin: ORIGIN, path, blog })
}

async function confirmActor(page: IPage, viewer: string) {
  await page.goto(ACCOUNT)
  if (await actor.verifyActor(page) !== viewer) throw new FeedAuthRequiredError()
}

const connected = { driver: 'local', browser: true, authentication: 'required', args: {}, origin: ACCOUNT,
  authPage: actor, networkOrigins: [ORIGIN] } as const

/** The provider's all-time Top Posts by views for a selected blog owned by the connected account. */
export const writeAsStatsFeed = defineFeedSource('Write.as', ORIGIN, {
  F4: {
    ...connected, maxRequests: 1,
    input: { kind: 'account', argument: 'blog', pattern: INPUT },
    parameters: [{ name: 'blog', required: true }],
    async read({ args, page, sessionFetch }: Parameters<LocalFeedReader>[0]) {
      if (!page || !sessionFetch) throw new FeedAuthRequiredError()
      const blog = typeof args.blog === 'string' && new RegExp(`^${INPUT}$`).exec(args.blog)?.[1]
      if (!blog) throw new Error('Invalid Write.as blog')
      const viewer = await actor.verifyActor(page)
      if (!viewer) throw new FeedAuthRequiredError()
      const items = await readRankedPosts(page, sessionFetch, blog)
      await confirmActor(page, viewer)
      return items
    },
  },
}, {
  loginUrl: ORIGIN + '/login',
  detail: { input: 'id', command: {
    ...connected, maxRequests: 2,
    input: { kind: 'url', argument: 'id', pattern: POST.source },
    parameters: [{ name: 'id', required: true }],
    async read({ args, page, sessionFetch }: Parameters<LocalFeedReader>[0]) {
      if (!page || !sessionFetch) throw new FeedAuthRequiredError()
      const match = typeof args.id === 'string' ? POST.exec(args.id) : null
      const blog = match?.[1]
      const encoded = match?.[2]
      if (!blog || !encoded) throw new Error('Invalid Write.as ranked post identity')
      const slug = decodeURIComponent(encoded)
      if (!/^[\p{L}\p{M}\p{N}_-]+$/u.test(slug)) throw new Error('Invalid Write.as post slug')
      const viewer = await actor.verifyActor(page)
      if (!viewer) throw new FeedAuthRequiredError()
      const item = (await readRankedPosts(page, sessionFetch, blog)).find(row => row.id === match[0])
      if (!item) {
        await confirmActor(page, viewer)
        return []
      }
      const payload = await json(sessionFetch, `${ORIGIN}/api/collections/${blog}/posts/${encodeURIComponent(slug)}`, 'Write.as article',
        { headers: { accept: 'application/json' } })
      const article = record(payload.data)
      const collection = record(article.collection).alias
      const body = article.paid === false ? text(article.body) : ''
      if (payload.code !== 200 || article.slug !== slug || (collection !== undefined && collection !== blog)
        || !/^[a-z0-9]{6,64}$/i.test(text(article.id))) {
        throw new Error('Write.as returned a different ranked post')
      }
      await confirmActor(page, viewer)
      return [{ ...item, ...(body && { content: { text: body, format: 'text' as const } }) }]
    },
  } },
})
