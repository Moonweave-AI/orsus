/** Recent works by the first authors listed in the signed-in Yiche following roster. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const authorOrigin = 'https://i.yiche.com'
const followingOrigin = 'https://hao.yiche.com'
const maxAuthors = 4
const maxWorksPerAuthor = 8

/** The provider's signed-in followed author page also starts its official login. */
export const yicheFollowingPage = `${followingOrigin}/following/`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function positiveId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id) ? id : undefined
}

async function readRoster(page: IPage): Promise<{ owner: string; ids: string[] }> {
  await page.goto(yicheFollowingPage)
  for (let attempt = 0; attempt < 8; attempt++) {
    const view = record(await page.evaluate<unknown>(`(() => {
      const path = location.origin + location.pathname;
      if (location.origin === ${JSON.stringify(authorOrigin)} && /^\\/authenservice\\/login\\.(?:html|aspx)$/i.test(location.pathname)) {
        return { signedOut: true };
      }
      if (path !== ${JSON.stringify(yicheFollowingPage)} && path !== 'https://hao.yiche.com/hao/following/') return null;
      if (window.isMySubscribe !== true) return null;
      const roster = document.querySelector('.atttention-ych-tab .list.ych-list-con');
      const count = document.querySelector('#attention_num')?.getAttribute('data-count');
      const ids = [];
      for (const card of roster?.querySelectorAll('.ych-list-item[data-uid]') ?? []) {
        const id = card.getAttribute('data-uid');
        const followed = card.querySelector('.cancel-follow-btn[data-uid]')?.getAttribute('data-uid');
        const link = card.closest('a.ych-list-item-wrap[href]');
        if (id === followed && link?.href === ${JSON.stringify(authorOrigin)} + '/u' + id + '/') ids.push(id);
      }
      const empty = document.querySelector('.no-data-box .no-attention')?.textContent?.trim() === '您还没有关注任何易车号';
      return { owner: window.myUid, count, ids, empty };
    })()`))
    if (view?.signedOut === true) throw new FeedAuthRequiredError()
    const owner = positiveId(view?.owner)
    if (owner && Array.isArray(view?.ids) && typeof view.count === 'string' && /^\d+$/.test(view.count)) {
      const ids = [...new Set(view.ids.map(positiveId).filter(id => id !== undefined))]
      if (ids.length >= Math.min(Number(view.count), maxAuthors) && (ids.length > 0 || view.empty === true)) {
        return { owner, ids: ids.slice(0, maxAuthors) }
      }
    }
    await page.wait(0.25)
  }
  throw new Error('Yiche did not show a signed-in following roster')
}

interface AuthorWork {
  id: string
  title: string
  url: string
  publishedAt: string
  summary: string
}

async function readWorks(page: IPage, id: string): Promise<AuthorWork[]> {
  const profile = `${authorOrigin}/u${id}/!all/`
  await page.goto(profile)
  const view = record(await page.evaluate<unknown>(`(() => {
    if (location.origin + location.pathname !== ${JSON.stringify(profile)}) return null;
    const author = document.querySelector('h1.user-info-showName')?.textContent?.trim();
    if (!author) return null;
    const rows = [];
    for (const card of document.querySelectorAll('.quanbu-list .list > :is(.video-item, .article-item)')) {
      const link = card.querySelector('h2.title > a[href]');
      const date = card.querySelector('.bottom-right > span')?.textContent?.trim();
      const excerpt = card.querySelector('.center .desc')?.textContent?.trim();
      rows.push({ url: link?.href, title: link?.textContent?.trim(), date, excerpt });
      if (rows.length >= ${maxWorksPerAuthor}) break;
    }
    const empty = document.querySelector('.pageNext-bottom .nodata .text')?.textContent?.trim() === '暂未发布任何内容';
    return { author, rows, empty };
  })()`))
  if (typeof view?.author !== 'string' || !Array.isArray(view.rows)) throw new Error('Yiche did not show the followed author’s work list')
  const rows = []
  for (const value of view.rows) {
    const row = record(value)
    const href = typeof row?.url === 'string' ? row.url : ''
    const video = /^https:\/\/vc\.yiche\.com\/vplay\/([1-9]\d{0,11})\.html$/.exec(href)?.[1]
    const article = /^https:\/\/(?:news\.yiche\.com\/hao|hao\.yiche\.com)\/wenzhang\/([1-9]\d{0,11})\/$/.exec(href)?.[1]
    if ((!video && !article) || typeof row?.title !== 'string' || !row.title
      || typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue
    const excerpt = typeof row.excerpt === 'string' && row.excerpt ? ` · ${row.excerpt}` : ''
    rows.push({
      id: video ? `video-${video}` : `article-${article}`, title: row.title, url: href, publishedAt: row.date,
      summary: `${view.author} · ${video ? '视频' : '文章'}${excerpt}`,
    })
  }
  if (!rows.length && (view.rows.length > 0 || view.empty !== true)) throw new Error('Yiche did not show recognizable authored work')
  return rows
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Yiche requires the signed-in browser')
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const first = await readRoster(page)
  const work = new Map<string, AuthorWork>()
  for (const id of first.ids) {
    for (const item of await readWorks(page, id)) work.set(item.id, item)
  }
  if (first.ids.length) {
    const current = await readRoster(page)
    if (first.owner !== current.owner || first.ids.some(id => !current.ids.includes(id))) {
      throw new Error('Yiche following roster changed during collection')
    }
  }
  return [...work.values()].sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, limit)
}

/** Read articles and videos from a bounded window of the current account's followed authors. */
export const yicheFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: { limit: 20 },
  origin: yicheFollowingPage,
  authPage: {
    url: yicheFollowingPage,
    async verifyActor(page) {
      const owner = await page.evaluate<unknown>(`(() => {
        if (!['/following/', '/hao/following/'].includes(location.pathname)) return null;
        return window.isMySubscribe === true ? window.myUid : null;
      })()`)
      if (owner === null) return null
      const id = positiveId(owner)
      if (!id) throw new Error('Yiche did not verify the current account')
      return id
    },
  },
  parameters: [{ name: 'limit' }], read: readFollowing,
}
