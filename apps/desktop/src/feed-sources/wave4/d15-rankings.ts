/** Public rankings with exact provider list selection. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedCommand, FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'

const krOrigin = 'https://www.36kr.com'
const giteeOrigin = 'https://gitee.com'
const articleId = /^[1-9]\d{5,19}$/
/** 36Kr article URLs share a decimal identity across both publisher hostnames. */
export const krArticleUrl = /https:\/\/(?:www\.)?36kr\.com\/p\/([0-9]{6,24})\/?/
const repoPart = '[A-Za-z0-9][A-Za-z0-9_.-]{0,99}'
const repoPath = new RegExp(`^/(${repoPart}/${repoPart})/?$`)

async function readRendered<T>(page: IPage, read: () => Promise<T[] | null>): Promise<T[]> {
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const rows = await read()
      if (rows?.length) return rows
    } catch (error) {
      if (!(error instanceof Error) || !/execution context was destroyed|cannot find context with specified id/i.test(error.message)) {
        throw error
      }
    }
    if (attempt < 11) await page.sleep(0.4)
  }
  throw new Error('The provider page data is unavailable')
}

const readKrRanking: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('36Kr ranking requires a browser page')
  const rows = await readRendered<unknown>(page, () => page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/hot-list/catalog') return null
    const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : undefined
    const ranking = object(object(Reflect.get(globalThis, 'initialState'))?.hotListData)?.topList
    return Array.isArray(ranking) ? ranking.slice(0, 10) : null
  }, krOrigin))
  const items: ParsedFeedItem[] = []
  const ids = new Set<string>()
  for (const [index, value] of rows.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid 36Kr popularity ranking')
    const row = value as Record<string, unknown>
    const id = Number.isSafeInteger(row.itemId) ? String(row.itemId) : typeof row.itemId === 'string' ? row.itemId : ''
    const title = typeof row.widgetTitle === 'string' ? row.widgetTitle.replace(/<\/?em>/g, '').trim() : ''
    if (row.rank !== index + 1 || !articleId.test(id) || ids.has(id) || !title || row.route !== `detail_article?itemId=${id}`) {
      throw new Error('Invalid 36Kr ranked article')
    }
    const time = row.publishTime
    const publishedAt = typeof time === 'number' && Number.isSafeInteger(time) && time > 0 && time <= 8.64e15
      ? new Date(time).toISOString() : undefined
    ids.add(id)
    items.push({ id, title, url: `${krOrigin}/p/${id}`, summary: `36氪人气榜 · #${row.rank}`, ...(publishedAt && { publishedAt }) })
  }
  return items
}

const readGiteeRanking: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Gitee trending requires a browser page')
  const rows = await readRendered(page, () => page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/explore') return null
    const section = document.querySelector('.explore-trending-projects__index-container')
    if (section?.querySelector('.title-item')?.textContent.trim() !== '热门项目') return null
    return Array.from(section.querySelectorAll('[data-tab="daily-trending"].tab .explore-trending-projects__list-item'))
      .slice(0, 20).map(row => ({
        url: row.querySelector<HTMLAnchorElement>('.title a')?.href,
        title: row.querySelector('.title a')?.textContent.trim(),
        summary: row.querySelector('.description')?.textContent.trim(),
      }))
  }, giteeOrigin))
  const items = new Map<string, ParsedFeedItem>()
  for (const row of rows) {
    const url = row.url && URL.parse(row.url)
    const repository = url && url.origin === giteeOrigin && !url.username && !url.password && repoPath.exec(url.pathname)?.[1]
    if (!repository || !row.title) throw new Error('Invalid Gitee trending project')
    const id = `${giteeOrigin}/${repository}`
    if (!items.has(id)) items.set(id, { id, title: row.title, url: id, ...(row.summary && { summary: row.summary }) })
  }
  return [...items.values()]
}

/** The ten articles in the official 36Kr popularity ranking. */
export const krPopularityRanking: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: `${krOrigin}/hot-list/catalog`,
  networkOrigins: [krOrigin], maxRequests: 1, read: readKrRanking,
}

/** Read the article currently rendered under the retained 36Kr article ID. */
export const krArticleDetail: NonNullable<FeedSourceOptions['detail']> = { input: 'url', command: {
  driver: 'local', browser: true, authentication: 'anonymous', args: {},
  input: { kind: 'url', argument: 'article', pattern: krArticleUrl.source },
  parameters: [{ name: 'article', required: true }],
  networkOrigins: [krOrigin, 'https://36kr.com'],
  async read({ page, args }) {
    const input = args.article
    const id = typeof input === 'string' && krArticleUrl.exec(input)?.[1]
    if (!page || !id) throw new Error('Invalid 36Kr article selection')
    const url = `${krOrigin}/p/${id}`
    await page.goto(url)
    return readRendered(page, () => page.evaluate(({ origin, id, url }) => {
      if ((location.origin !== origin && location.origin !== 'https://36kr.com')
        || location.pathname.replace(/\/$/, '') !== '/p/' + id) return null
      const title = document.querySelector('.article-title, h1')?.textContent.trim()
      const publishedAt = document.querySelector('.title-icon-item.item-time')?.textContent.trim().replace(/^[·\s]+/, '')
      const body = [...document.querySelectorAll('[class*="article-content"] p, [class*="rich-text"] p, .article p')]
        .map(node => node.textContent.trim()).filter(Boolean).join('\n\n')
      if (!title || !body) return null
      return [{ id, title, url, ...(publishedAt && { publishedAt }), content: { text: body.slice(0, 24000), format: 'text',
        ...(body.length > 24000 && { truncated: true }) } }]
    }, { origin: krOrigin, id, url }))
  },
} }

/** The daily Hot Projects list from Gitee's public Explore page. */
export const giteeDailyTrending: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: `${giteeOrigin}/explore`,
  networkOrigins: [giteeOrigin], maxRequests: 1, read: readGiteeRanking,
}
