/** Public posts in a selected Autohome vehicle or community forum. */
import { defineFeedSource, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://club.m.autohome.com.cn'
const canonicalOrigin = 'https://club.autohome.com.cn'
const forumId = '[1-9][0-9]{0,8}'
const forumPattern = `(?:${forumId}|(?:c|o)-${forumId}|https://club(?:\\.m)?\\.autohome\\.com\\.cn/bbs/forum-(?:c|o)-${forumId}-1\\.html(?:\\?[^#\\r\\n]{1,300})?)`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

const readForum: LocalFeedReader = async ({ page, args }) => {
  const input = typeof args.forum === 'string' ? args.forum : ''
  if (!new RegExp(`^${forumPattern}$`).test(input)) throw new Error('Autohome requires a forum ID or URL')
  const selection = new RegExp(`(?:([co])-)?(${forumId})(?:-1\\.html)?$`).exec(input.split('?')[0] ?? '')
  const forum = selection?.[2]
  const kind = selection?.[1] ?? 'c'
  if (!forum) throw new Error('Autohome requires a forum ID or URL')
  if (!page) throw new Error('Autohome forum requires the platform browser')
  const path = `/bbs/forum-${kind}-${forum}-1.html`
  const url = `${origin}${path}?sort=Lastest`
  await page.goto(url)
  const script = `(() => {
    const expected = ${JSON.stringify({ origin, path, forum, kind })};
    if (location.origin !== expected.origin || location.pathname !== expected.path
      || String(window.tz?.bbs?.BbsId) !== expected.forum || window.tz?.bbs?.Bbs !== expected.kind) return null;
    const list = document.querySelector('ul.module-list-post');
    if (!list) return null;
    return { pageIndex: window.tz.topic?.pageIndex, pageCount: window.tz.topic?.pageCount,
      rows: Array.from(list.querySelectorAll(':scope > li[data-topicid]'), card => {
      const link = card.querySelector('.athm-card a[href]');
      return { id: card.getAttribute('data-topicid'), href: link?.href,
        title: link?.querySelector('[class*="__caption"]')?.textContent?.trim(),
        author: card.querySelector('.post-user dt a')?.textContent?.trim() };
    }) };
  })()`
  let view = record(await page.evaluate<unknown>(script))
  const limit = typeof args.limit === 'number' ? args.limit : 20
  const seen = new Set<string>()
  const rows = []
  for (let batch = 1; batch <= 3; batch++) {
    if (!Array.isArray(view?.rows) || view.pageIndex !== batch || typeof view.pageCount !== 'number') {
      throw new Error('Autohome did not show the selected forum page')
    }
    for (const value of view.rows) {
      const row = record(value)
      const id = typeof row?.id === 'string' ? row.id : ''
      const parsed = typeof row?.href === 'string' ? URL.parse(row.href) : null
      const match = parsed && /^\/bbs\/thread\/([0-9a-f]{16})\/([1-9]\d{0,15})-1\.html$/.exec(parsed.pathname)
      const title = typeof row?.title === 'string' ? row.title.trim() : ''
      if (!parsed || parsed.origin !== origin || parsed.username || parsed.password || !match || match[2] !== id
        || !title || seen.has(id)) continue
      seen.add(id)
      rows.push({ id, title, url: canonicalOrigin + parsed.pathname,
        ...(typeof row?.author === 'string' && row.author.trim() && { summary: row.author.trim() }) })
      if (rows.length >= limit) return rows
    }
    if (batch === 3 || view.pageCount <= batch) break
    await page.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
    for (let attempt = 0; attempt < 10; attempt++) {
      await page.wait(0.25)
      view = record(await page.evaluate<unknown>(script))
      if (view?.pageIndex !== batch || (typeof view.pageCount === 'number' && view.pageCount <= batch)) break
    }
    if (view?.pageIndex === batch && typeof view.pageCount === 'number' && view.pageCount <= batch) break
  }
  if (!rows.length) throw new Error('Autohome did not show recognizable posts in the selected forum')
  return rows
}

const forum: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: { limit: 60 },
  parameters: [{ name: 'forum', required: true }, { name: 'limit' }],
  input: { kind: 'community', argument: 'forum', pattern: forumPattern }, read: readForum,
}

/** Recent posts from up to three pages of the selected vehicle or community forum. */
export const autohomeForumFeeds = [defineFeedSource('汽车之家', 'https://www.autohome.com.cn', { F3: forum })]
