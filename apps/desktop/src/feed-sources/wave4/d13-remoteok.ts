/** Remote OK’s publisher demand table, native tag search, and exact public postings. */
import { defineFeedSource, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://remoteok.com'
const RANK = `${ORIGIN}/remote-work-statistics`
const JOB = 'https://remoteok\\.com/remote-jobs/[a-z0-9][a-z0-9-]{0,200}-[1-9][0-9]{2,14}'
const browser = { driver: 'local', browser: true, authentication: 'anonymous' } as const
type Context = Parameters<LocalFeedReader>[0]

const rank: FeedCommand = {
  ...browser, args: { limit: 20 }, parameters: [{ name: 'limit' }],
  async read({ page, args }: Context) {
    if (!page) throw new Error('Remote OK requires a browser')
    await page.goto(RANK)
    const rows = await page.evaluate((url, limit) => {
      if (location.href !== url) return null
      const tables = [...document.querySelectorAll('table.stats')].filter(table =>
        /^🏆\s*Most hired for remote jobs in [0-9]{4}$/.test(table.querySelector('h2')?.textContent.trim() ?? ''))
      const table = tables.length === 1 ? tables[0] : undefined
      if (!table) return null
      const year = table.querySelector('h2')?.textContent.trim().slice(-4)
      const rows = [...table.querySelectorAll('tbody > tr')]
        .filter(row => !/^n=[\d,]+$/.test(row.textContent.trim())).slice(0, limit)
      if (!rows.length) return null
      let prior = Number.POSITIVE_INFINITY
      const seen = new Set<string>()
      const ranked = []
      for (const [index, row] of rows.entries()) {
        const cells = [...row.querySelectorAll(':scope > td')]
        const position = Number(cells[0]?.textContent.trim())
        const anchor = cells[1]?.querySelector<HTMLAnchorElement>('a[href]')
        const target = anchor && URL.parse(anchor.href)
        const id = target?.origin === location.origin && !target.username && !target.password && !target.search && !target.hash
          ? /^\/remote-([a-z0-9][a-z0-9-]{0,39})-jobs$/.exec(target.pathname)?.[1] : undefined
        const title = anchor?.textContent.trim().slice(0, 512)
        const count = /^([\d,]+) jobs?$/.exec(cells[2]?.textContent.trim() ?? '')?.[1]
        const number = count && Number(count.replaceAll(',', ''))
        const median = cells[3]?.textContent.trim()
        if (position !== index + 1 || !target || !id || !title || typeof number !== 'number' || !Number.isSafeInteger(number)
          || number <= 0 || number > prior || seen.has(id)) return null
        seen.add(id)
        prior = number
        ranked.push({ id, title: `#${position} ${title}`, url: target.href,
          summary: [`Remote OK · Most hired for remote jobs in ${year} · ${count} postings`, median && median !== 'n/a' && `Median ${median}`].filter(Boolean).join(' · ') })
      }
      return ranked
    }, RANK, typeof args.limit === 'number' ? args.limit : 20)
    if (!rows) throw new Error('Remote OK did not return its most hired for ranking')
    return rows
  },
}

const search: FeedCommand = {
  ...browser, args: { limit: 20 }, parameters: [{ name: 'tag', required: true }, { name: 'limit' }],
  input: { kind: 'query', argument: 'tag', pattern: '[a-z0-9][a-z0-9-]{0,39}' },
  async read({ page, args }: Context) {
    if (!page || typeof args.tag !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(args.tag)) throw new Error('Invalid Remote OK job tag')
    const target = `${ORIGIN}/remote-${args.tag}-jobs`
    await page.goto(target)
    const rows = await page.evaluate((expected, tag, limit) => {
      if (location.href !== expected || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== expected) return null
      const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
      for (const row of [...document.querySelectorAll('tr.job[data-id][data-href]')].slice(0, 100)) {
        const id = row.getAttribute('data-id')
        const path = row.getAttribute('data-href')
        const tags = [...row.querySelectorAll<HTMLAnchorElement>('a[href$="-jobs"]')]
        if (!tags.some((link) => {
          const target = URL.parse(link.href)
          return target?.origin === location.origin && /^\/remote-([a-z0-9+-]+)-jobs$/.exec(target.pathname)?.[1]?.split('+').includes(tag)
        })) continue
        const title = row.querySelector('h2[itemprop="title"]')?.textContent.trim().slice(0, 512)
        if (!id || !/^[1-9][0-9]{2,14}$/.test(id) || !path || !/^\/remote-jobs\/[a-z0-9][a-z0-9-]{0,215}$/.test(path)
          || !path.endsWith(`-${id}`) || !title || items.has(id)) continue
        const summary = [row.getAttribute('data-company'), 'Remote OK'].filter(Boolean).join(' · ')
        items.set(id, { id, title, url: location.origin + path, summary })
        if (items.size >= limit) break
      }
      return items.size ? [...items.values()] : null
    }, target, args.tag, typeof args.limit === 'number' ? args.limit : 20)
    if (!rows) throw new Error('Remote OK did not return the selected job tag')
    return rows
  },
}

const detail: FeedCommand = {
  ...browser, args: {}, parameters: [{ name: 'url', required: true }],
  input: { kind: 'url', argument: 'url', pattern: JOB },
  async read({ page, args }: Context) {
    const id = typeof args.url === 'string' && new RegExp(`^${JOB}$`).test(args.url) ? /-([0-9]+)$/.exec(args.url)?.[1] : undefined
    if (!page || typeof args.url !== 'string' || !id) throw new Error('Invalid Remote OK job URL')
    await page.goto(args.url)
    const result = await page.evaluate((expected, id) => {
      if (location.href !== expected || document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== expected) return null
      const row = document.querySelector(`tr.job[data-id="${id}"]`)
      const body = row?.nextElementSibling
      const title = row?.querySelector('h2[itemprop="title"]')?.textContent.trim().slice(0, 512)
      const html = body?.getAttribute('data-id') === id && body.classList.contains('expand')
        ? body.querySelector('.description .markdown')?.innerHTML.trim() : undefined
      if (!row || row.getAttribute('data-href') !== location.pathname || !title || !html) return null
      const limit = 24_000
      return { id, title, url: expected, summary: 'Remote OK',
        content: { format: 'html', text: html.slice(0, limit), ...(html.length > limit && { truncated: true }) } }
    }, args.url, id)
    if (!result) throw new Error('Remote OK did not return the requested public job')
    return [result]
  },
}

/** Public Remote OK ranking, tag search, and verified posting bodies. */
export const remoteOkDiscoveryFeed: OpenCliFeedDescriptor = defineFeedSource('Remote OK', ORIGIN, { F4: rank }, {
  search: { flow: 'F5', command: search }, detail: { input: 'url', command: detail },
})
