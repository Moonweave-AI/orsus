/** Recent published works from a selected public Autohome Chejiahao profile. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://chejiahao.autohome.com.cn'
const decimal = '[1-9][0-9]{0,15}'
const authorUrl = `https://chejiahao\\.autohome\\.com\\.cn/Authors/${decimal}(?:\\?infotype=[13])?(?:#pvareaid=[0-9]+)?`
const authorInput = `(?:${decimal}|${authorUrl})`

const readCreator: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.author === 'string' ? args.author.trim() : ''
  if (!page || !new RegExp(`^${authorInput}$`).test(input)) throw new Error('Autohome requires a valid Chejiahao creator')
  const requested = URL.parse(input)
  const author = requested?.pathname.split('/').at(-1) ?? input
  const tab = requested?.searchParams.get('infotype') ?? '0'
  const target = `${origin}/Authors/${author}${tab === '0' ? '' : '?infotype=' + tab}`
  const limit = typeof args.limit === 'number' ? args.limit : 20
  await page.goto(target)
  const rows = await page.evaluate<unknown>(`(() => {
    const { target, author, tab, origin, limit } = ${JSON.stringify({ target, author, tab, origin, limit })};
    if (location.href !== target || String(window.Config?.UserId) !== author || String(window.Config?.InfoType) !== tab) return null;
    const header = document.querySelector('.author-header .author-message');
    const name = header?.querySelector('.topA .name')?.textContent?.trim();
    if (!name || header.querySelector('.author-fol')?.getAttribute('data-uid') !== author) return null;
    const list = document.querySelector('#divAuthorInfo .all-author');
    if (!list) return document.querySelector('.authorL #boxNone .zanwu')?.textContent?.includes('暂无内容') ? [] : null;
    const rows = new Map();
    for (const card of list.querySelectorAll(':scope > .identclass[data-infoid]')) {
      const id = card.getAttribute('data-infoid');
      const cursor = card.getAttribute('pageId')?.split(',');
      const href = card.querySelector(':scope > a[href]')?.href;
      const url = href && new URL(href);
      const title = card.querySelector(':scope > a .title')?.textContent?.trim();
      const byline = card.querySelector('.userInfo .cover a[href] span')?.parentElement;
      const authorUrl = byline?.href && new URL(byline.href);
      const date = card.querySelector('.userInfo .info > span')?.textContent?.trim();
      if (!/^[1-9][0-9]{0,15}$/.test(id ?? '') || !url || url.origin !== origin || url.pathname !== '/info/' + id
        || url.username || url.password || !title || !authorUrl || authorUrl.origin !== origin
        || authorUrl.username || authorUrl.password || authorUrl.pathname !== '/Authors/' + author
        || byline?.textContent?.trim() !== name || cursor?.[1] !== id) continue;
      const publishedAt = /^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}$/.test(date ?? '')
        ? date.replace(' ', 'T') + ':00+08:00' : undefined;
      rows.set(id, { id, title, url: origin + url.pathname, summary: name, publishedAt });
      if (rows.size >= limit) break;
    }
    return rows.size ? [...rows.values()] : null;
  })()`)
  if (!Array.isArray(rows)) throw new Error('Autohome did not show works for the selected Chejiahao creator')
  return rows.map((value: unknown): ParsedFeedItem => {
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string'
      || !('title' in value) || typeof value.title !== 'string' || !('url' in value) || typeof value.url !== 'string'
      || !('summary' in value) || typeof value.summary !== 'string'
      || 'publishedAt' in value && value.publishedAt !== undefined && typeof value.publishedAt !== 'string') {
      throw new Error('Autohome did not show works for the selected Chejiahao creator')
    }
    return { id: value.id, title: value.title, url: value.url, summary: value.summary,
      ...('publishedAt' in value && typeof value.publishedAt === 'string' && { publishedAt: value.publishedAt }) }
  })
}

/** Selected Chejiahao author's recent public works in the platform's displayed order. */
export const autohomeCreator: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous',
  args: { limit: 20 }, parameters: [{ name: 'author', required: true }, { name: 'limit' }],
  input: { kind: 'account', argument: 'author', pattern: authorInput }, read: readCreator,
}
