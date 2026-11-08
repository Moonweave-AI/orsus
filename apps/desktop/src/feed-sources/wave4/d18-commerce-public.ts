/** Public JD rankings, storefront arrivals, and Qyer forum search from consumer websites. */
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'

const jdOrigin = 'https://www.jd.com'
const jdRankPattern = 'https://www\\.jd\\.com/phb/key_[a-f0-9]{20,21}\\.html'
const jdStoreOrigin = 'https://mall.jd.com'
const jdStorePattern = 'https://mall\\.jd\\.com/(?:index|view_page)-[1-9][0-9]{0,15}\\.html'
const qyerSearchOrigin = 'https://search.qyer.com'
const qyerThreadOrigin = 'https://bbs.qyer.com'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

async function readJdHtml<T = unknown>(
  { page, args, fetch }: Parameters<LocalFeedReader>[0], pattern: string, extract: string,
): Promise<T> {
  const url = typeof args.url === 'string' ? args.url : ''
  if (!page || new RegExp(`^${pattern}$`).exec(url)?.[0] !== url) throw new Error('Invalid JD page URL')
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const response = await fetch(url, { headers: { accept: 'text/html', 'user-agent': 'Mozilla/5.0' } })
  if (!response.ok) throw new Error('JD did not return the selected page')
  const html = await response.text()
  return page.evaluate<T>(`(() => {
    const expected = ${JSON.stringify({ url, limit, html })};
    const documentTemplate = document.createElement('template');
    documentTemplate.innerHTML = expected.html;
    const source = documentTemplate.content;
    function product(link) {
      const title = link?.textContent?.trim();
      const url = link && new URL(link.getAttribute('href'), expected.url);
      const id = url?.origin === 'https://item.jd.com' && !url.username && !url.password
        ? /^\\/([1-9][0-9]{0,19})\\.html$/.exec(url.pathname)?.[1] : null;
      return id && title ? { id, title, url: url.origin + url.pathname } : null;
    }
    ${extract}
  })()`)
}

const readJdRank: LocalFeedReader = async (context) => {
  const rows = await readJdHtml(context, jdRankPattern, `
    const board = source.querySelector('.brand-header h1.icon-center')?.textContent?.trim();
    if (!board || !/榜/.test(board)) return null;
    const rows = [];
    for (const row of source.querySelectorAll('.brand-content-wrapper > .content-item')) {
      const position = row.querySelector(':scope > .rank > span')?.textContent?.trim();
      const item = product(row.querySelector(':scope > .hot-product .product-details .detail > a[href]'));
      if (!item || position !== String(rows.length + 1)) return null;
      rows.push({ ...item, summary: board + ' · 第 ' + position + ' 名' });
      if (rows.length >= expected.limit) break;
    }
    return rows;
  `)
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('JD did not show the requested product ranking')
  const items: readonly unknown[] = rows
  return items
}

type JdStoreArrival = { id: string; title: string; url: string; summary: string }

/** Read a verified JD storefront's explicit New Arrivals module.
 * @param context - Browser and exact storefront URL, with a bounded row limit.
 * @returns Published products, or an empty list when the storefront has no items in that module.
 */
export async function readJdStoreArrivals(context: Parameters<LocalFeedReader>[0]): Promise<JdStoreArrival[]> {
  const rows = await readJdHtml<JdStoreArrival[] | null>(context, jdStorePattern, `
    const shop = source.querySelector('#shop_id[type="hidden"]')?.value;
    const requestedShop = /\\/index-([1-9][0-9]*)\\.html$/.exec(expected.url)?.[1];
    const shopName = source.querySelector('title')?.textContent?.trim().replace(/\\s*-\\s*京东$/, '');
    if (!/^[1-9][0-9]{0,15}$/.test(shop ?? '') || requestedShop && shop !== requestedShop || !shopName) return null;
    const rows = [];
    const seen = new Set();
    for (const heading of source.querySelectorAll('.j-module .jTitle > .jTitleName')) {
      if (heading.textContent?.trim() !== '新品上架') continue;
      const module = heading.closest('.j-module');
      for (const link of module.querySelectorAll(':scope > ul .jItem .jDesc > a[href]')) {
        const item = product(link);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        rows.push({ ...item, summary: shopName + ' · 新品上架' });
        if (rows.length >= expected.limit) return rows;
      }
    }
    return rows;
  `)
  if (!Array.isArray(rows)) throw new Error('JD did not show a new arrivals section for the selected shop')
  return rows
}

const readJdArrivals: LocalFeedReader = async (context) => {
  const rows = await readJdStoreArrivals(context)
  if (rows.length === 0) throw new Error('JD did not show a new arrivals section for the selected shop')
  return rows
}

/** Read the explicit new arrivals section on a selected JD storefront. */
export const jdNewArrivals: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: [jdStoreOrigin], maxRequests: 1,
  args: { limit: 20 }, parameters: [{ name: 'url', required: true }, { name: 'limit' }],
  input: { kind: 'url', argument: 'url', pattern: jdStorePattern }, read: readJdArrivals,
}

/** Read ordered products from a selected official JD ranking page. */
export const jdProductRanking: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', networkOrigins: [jdOrigin], maxRequests: 1,
  args: { limit: 20 },
  parameters: [{ name: 'url', required: true }, { name: 'limit' }],
  input: { kind: 'url', argument: 'url', pattern: jdRankPattern }, read: readJdRank,
}

const searchQyer: LocalFeedReader = async ({ args, fetch }) => {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!/^[^\r\n]{1,100}$/.test(query)) throw new Error('Qyer search requires a keyword')
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const url = new URL('/newBbs', qyerSearchOrigin)
  url.search = new URLSearchParams({
    ajaxID: '5be149fd7b20e5c1476b7117', keyword: query, tab: 'bbs', page: '1',
    post_time_mode: '1', post_time_start: '', post_time_end: '', post_order: '1', post_type: '0',
  }).toString()
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new Error('Qyer forum search failed')
  const envelope = record(await response.json())
  const category = record(envelope?.data)
  const results = record(category?.data)
  if (envelope?.error_code !== 0 || envelope.result !== 'ok' || category?.type !== 'bbs'
    || typeof results?.total !== 'number' || !Number.isSafeInteger(results.total) || results.total < 0
    || !Array.isArray(results.list) || (results.total === 0) !== (results.list.length === 0)) {
    throw new Error('Qyer did not return forum search results')
  }
  const seen = new Set<string>()
  const rows = []
  for (const item of results.list) {
    const row = record(item)
    const id = typeof row?.tid === 'number' && Number.isSafeInteger(row.tid) ? String(row.tid) : row?.tid
    const title = typeof row?.t_title === 'string' ? row.t_title.trim() : ''
    const link = typeof row?.t_url === 'string' && URL.canParse(row.t_url, qyerThreadOrigin)
      ? new URL(row.t_url, qyerThreadOrigin) : undefined
    if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id) || !title || seen.has(id)
      || !link || link.origin !== qyerThreadOrigin || link.username || link.password
      || link.pathname !== `/thread-${id}-1.html`) continue
    seen.add(id)
    rows.push({ id, title, url: link.origin + link.pathname,
      ...(typeof row?.c_time === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.c_time) && { publishedAt: row.c_time }),
      ...(typeof row?.content === 'string' && row.content.trim() && { summary: row.content.trim() }),
    })
    if (rows.length >= limit) break
  }
  if (results.total > 0 && rows.length === 0) throw new Error('Qyer search returned no recognizable forum threads')
  return rows
}

/** Search the forum's own keyword results without changing the community reader. */
export const qyerForumSearch: FeedCommand = {
  driver: 'local', browser: false, networkOrigins: [qyerSearchOrigin], maxRequests: 1,
  args: { limit: 20 }, parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,100}' }, read: searchQyer,
}
