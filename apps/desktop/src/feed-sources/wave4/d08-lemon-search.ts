/** Keyword discovery from Lemon8's public US web pages. */
import { defineFeedSource } from '../../feed-descriptor.ts'

const LEMON = 'https://www.lemon8-app.com'
const QUERY = '(?=[^\\r\\n]*\\S)[^\\x00-\\x1F\\x7F/?#%\\\\]{1,120}'

/** Search the provider's keyword pages and retain only matching articles. */
export const lemonKeywordSearch = defineFeedSource('Lemon8', LEMON, {}, {
  search: {
    flow: 'F5',
    command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {},
      input: { kind: 'query', argument: 'query', pattern: QUERY },
      parameters: [{ name: 'query', required: true }],
      async read({ page, args }) {
        if (!page || typeof args.query !== 'string' || !new RegExp(`^${QUERY}$`).test(args.query)) throw new Error('Invalid Lemon8 query')
        const query = args.query.trim()
        await page.goto(`${LEMON}/discover/${encodeURIComponent(query)}?region=us`)
        for (let attempt = 0; attempt < 16; attempt++) {
          const rows = await page.evaluate(({ origin, query }) => {
            if (location.origin !== origin || new URL(location.href).searchParams.get('region') !== 'us') return null
            const [, kind, slug] = /^\/(discover|experience)\/([^/]+)\/?$/.exec(location.pathname) ?? []
            if (!slug) return null
            const searchText = {
              normalize(value: string) {
                return value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
              },
            }
            const field = (value: unknown, key: string): unknown =>
              value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
            const keyword = searchText.normalize(query)
            const actual = decodeURIComponent(slug)
            let articles: unknown
            if (kind === 'discover' && searchText.normalize(actual) === keyword) {
              const key = `$DiscoverData+${encodeURIComponent(actual)}`
              for (const script of document.querySelectorAll('script[async]:not([src]), script[type="application/json"]')) {
                const source = script.textContent.trim()
                if (!source.includes(key)) continue
                let dataset: unknown
                if (script.getAttribute('type') === 'application/json' && source.startsWith('{"fn":"r","args":')) {
                  const payload: unknown = JSON.parse(source)
                  const args = field(payload, 'args')
                  if (!Array.isArray(args)) continue
                  const values: readonly unknown[] = args
                  if (values[0] !== 'routes/discover.$keyword' || values[1] !== key) continue
                  dataset = values[2]
                } else {
                  const match = /^__remixContext\.r\("routes\/discover\.\$keyword",\s*("(?:[^"\\]|\\.)*"),\s*/.exec(source)
                  const end = /\)\s*;?$/.exec(source)
                  const encodedKey = match?.[1]
                  if (!match || !encodedKey || !end || JSON.parse(encodedKey) !== key) continue
                  dataset = JSON.parse(source.slice(match[0].length, end.index))
                }
                const datasetQuery = field(dataset, 'query')
                if (typeof datasetQuery !== 'string' || searchText.normalize(datasetQuery) !== keyword || field(dataset, 'isBanned') !== false) return null
                const entries = field(field(dataset, 'article_v2'), 'items')
                if (Array.isArray(entries)) {
                  const values: readonly unknown[] = entries
                  articles = values.map(entry => field(entry, 'article'))
                }
                break
              }
            } else if (kind === 'experience') {
              const bootstrap = document.querySelector('script[type="application/json"][data-ttark="__remixContext"]')?.textContent.trim()
              if (!bootstrap) return undefined
              const data: unknown = JSON.parse(bootstrap.startsWith('%7B') ? decodeURIComponent(bootstrap) : bootstrap)
              const route = field(field(field(data, 'state'), 'loaderData'), 'routes/experience.$keyword')
              const traffic = field(route, '$SEOCurrentTraffic')
              const canonicalUrl = field(traffic, 'canonicalUrl')
              const canonical = typeof canonicalUrl === 'string' ? URL.parse(canonicalUrl) : undefined
              const standardKeyword = field(traffic, 'standardKeyword')
              if (field(traffic, 'pageType') !== 'experience_article' || typeof standardKeyword !== 'string'
                || searchText.normalize(standardKeyword) !== keyword || canonical?.origin !== origin
                || canonical.pathname !== location.pathname || canonical.searchParams.get('region') !== 'us') return null
              articles = field(field(route, `$ExperienceRelatedPost+${actual}`), 'items')
            } else return null
            if (!Array.isArray(articles)) return undefined
            const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
            const values: readonly unknown[] = articles
            for (const value of values) {
              const id = field(value, 'groupId')
              const handle = field(field(value, 'author'), 'linkName')
              const rawTitle = field(value, 'title')
              const rawSummary = field(value, 'shortContent')
              const title = typeof rawTitle === 'string' && rawTitle.trim()
              const summary = typeof rawSummary === 'string' ? rawSummary.trim() : ''
              if (typeof id !== 'string' || !/^[1-9]\d{15,19}$/.test(id) || items.has(id) || !title
                || typeof handle !== 'string' || !/^[A-Za-z0-9](?:[A-Za-z0-9._]{0,29}[A-Za-z0-9])?$/.test(handle)
                || field(value, 'articleRegion') !== 'us' || (!searchText.normalize(title).includes(keyword) && !searchText.normalize(summary).includes(keyword))) continue
              const publishTime = field(value, 'publishTime')
              const timestamp = typeof publishTime === 'string' && /^[1-9]\d{9}$/.test(publishTime)
                ? new Date(Number(publishTime) * 1000).toISOString() : undefined
              items.set(id, {
                id, title: title.slice(0, 512), url: `${origin}/@${handle}/${id}?region=us`,
                ...(summary && { summary: summary.slice(0, 8000) }), ...(timestamp && { publishedAt: timestamp }),
              })
              if (items.size === 20) break
            }
            return [...items.values()]
          }, { origin: LEMON, query })
          if (rows === null) break
          if (rows !== undefined) return rows
          await page.sleep(0.25)
        }
        throw new Error('Lemon8 keyword results unavailable')
      },
    },
  },
})
