/** Provider-rendered anonymous paper search and ACM article detail. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const ACL = 'https://aclanthology.org'
const ACM = 'https://dl.acm.org'
const BIORXIV = 'https://www.biorxiv.org'
const MEDRXIV = 'https://www.medrxiv.org'
const NATURE = 'https://www.nature.com'
const DBLP = 'https://dblp.org'
const DBLP_PROLIFIC = `${DBLP}/statistics/prolific1.html`
const ACL_PAPER = /^\/((?:\d{4}\.[a-z0-9]{1,24}-[a-z0-9-]{1,28}\.[1-9]\d{0,5}|[A-Z]\d{2}-[1-9]\d{3}))(?:\/|\.pdf)$/
const ACM_PAPER = /^\/doi\/(?:abs\/|full\/)?(10\.\d{4,9}\/[A-Za-z0-9._;()\-]{1,180})$/
const HIGHWIRE_DOI = '(?:10\\.(?:1101|64898)/)?(?:\\d{4}(?:\\.\\d{2}){2}\\.)?\\d{5,10}'
const HIGHWIRE_PAPER = new RegExp(`^/content/(?:early/\\d{4}/\\d{2}/\\d{2}/)?${HIGHWIRE_DOI}(?:v[1-9]\\d{0,5})?/?$`)
const NATURE_NEWS_PATH = /^\/(?:articles\/d41586-\d{3}-\d{5}-[a-z0-9]|nature-index\/news\/[a-z0-9]+(?:-[a-z0-9]+)*)$/

type SearchLayout = {
  origin: string
  selector: string
  paper: RegExp
  empty: string
  queryParameter?: string
}

const highwire = {
  selector: '.highwire-search-results-list a.highwire-cite-linked-title[href]',
  paper: HIGHWIRE_PAPER,
  empty: '.highwire-search-summary',
}

async function waitForPublication(
  page: NonNullable<Parameters<LocalFeedReader>[0]['page']>, target: string, selector: string, timeoutMs = 12_000,
): Promise<void> {
  await page.goto(target, { waitUntil: 'none' })
  const expires = Date.now() + timeoutMs
  do {
    try {
      if (await page.evaluate(selector => Boolean(document.querySelector(selector)), selector)) return
    } catch (error) {
      // A provider-initiated reload can replace the document during a read-only observation.
      void error
    }
    await page.wait({ time: 0.25 })
  } while (Date.now() < expires)
  throw new Error('Publication page did not become readable')
}

const dblpProlific: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('DBLP ranked authors require a browser')
  const selector = 'ul#scroll > li.entry'
  try {
    await waitForPublication(page, DBLP_PROLIFIC, selector, 22_000)
  } catch (error) {
    if (await page.evaluate(() => Boolean(document.querySelector('#anubis_challenge')))) throw new FeedPublicVerificationRequiredError()
    throw error
  }
  return page.evaluate(({ target, selector, limit }) => {
    const expected = new URL(target)
    const current = new URL(location.href)
    const invalid = 'Invalid DBLP Most prolific authors list'
    if (current.origin !== expected.origin || current.pathname !== expected.pathname
      || document.querySelector('h1')?.textContent.trim() !== 'Most prolific dblp authors') throw new Error(invalid)
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    let previous = Infinity
    for (const row of document.querySelectorAll(selector)) {
      const count = Number(/^([1-9]\d*) publications:/.exec(row.textContent.trim())?.[1])
      const links = row.querySelectorAll(':scope > a[href]')
      if (!Number.isSafeInteger(count) || count > previous || !links.length) throw new Error(invalid)
      previous = count
      const rank = items.size + 1
      for (const anchor of links) {
        const url = URL.parse(anchor.getAttribute('href') ?? '', expected)
        const title = anchor.textContent.replace(/\s+/g, ' ').trim()
        const query = url?.searchParams.get('q')
        if (!url || url.origin !== expected.origin || url.username || url.password || url.hash
          || url.pathname !== '/search/author' || url.searchParams.size !== 1 || !query?.endsWith('$') || !title || items.has(url.href)) {
          throw new Error(invalid)
        }
        items.set(url.href, { id: url.href, title, url: url.href, summary: `#${rank} · ${count} publications indexed by DBLP` })
        if (items.size >= limit) return [...items.values()]
      }
    }
    if (!items.size) throw new Error(invalid)
    return [...items.values()]
  }, { target: DBLP_PROLIFIC, selector, limit: typeof args.limit === 'number' ? args.limit : 20 })
}

function search(layout: SearchLayout): FeedCommand {
  const { origin, selector, paper, empty, queryParameter } = layout
  return {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    parameters: [{ name: 'query', required: true }, { name: 'limit' }],
    input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,512}' },
    async read({ page, args }) {
      if (!page || typeof args.query !== 'string') throw new Error('Missing publication query')
      const query = args.query.trim()
      if (!query || query === '.' || query === '..') throw new Error('Invalid publication query')
      const path = origin === ACL ? '/search/' : origin === ACM ? '/action/doSearch' : '/search/' + encodeURIComponent(query)
      const target = new URL(path, origin)
      if (queryParameter) target.searchParams.set(queryParameter, query)
      await waitForPublication(page, target.href, selector + ', ' + empty)
      return page.evaluate(({ href, selector, empty, sourcePattern, limit }) => {
        const expected = new URL(href)
        const current = new URL(location.href)
        if (current.origin !== expected.origin || current.pathname !== expected.pathname
          || [...expected.searchParams].some(([key, value]) => current.searchParams.get(key) !== value)) {
          throw new Error('Publication results belong to another query')
        }
        const pattern = new RegExp(sourcePattern)
        const rows = new Map<string, { id: string; title: string; url: string }>()
        const links = document.querySelectorAll(selector)
        for (const anchor of links) {
          const href = anchor.getAttribute('href')
          const url = href && URL.parse(href, expected)
          if (!url || url.origin !== expected.origin || url.username || url.password || url.search || url.hash) continue
          const paper = pattern.exec(url.pathname)
          const title = anchor.textContent.replace(/\s+/g, ' ').trim().replace(/ - ACL Anthology$/, '')
          if (!paper || !title) continue
          const path = expected.hostname === 'aclanthology.org' ? `/${paper[1]}/`
            : expected.hostname === 'dl.acm.org' ? `/doi/${paper[1]}` : url.pathname
          const canonical = expected.origin + path
          const id = paper[1] ?? canonical
          if (!rows.has(id)) rows.set(id, { id, title, url: canonical })
          if (rows.size >= limit) break
        }
        if (!links.length && !/^(?:0\b|no (?:results|matches|articles))/i.test(document.querySelector(empty)?.textContent.trim() ?? '')) {
          throw new Error('Publication results unavailable')
        }
        return [...rows.values()]
      }, { href: target.href, selector, empty, sourcePattern: paper.source,
        limit: typeof args.limit === 'number' ? args.limit : 20 })
    },
  }
}

const acmDetail: LocalFeedReader = async ({ page, args }) => {
  const source = typeof args.url === 'string' ? URL.parse(args.url) : null
  if (!page || !source || source.username || source.password || source.search || source.hash) throw new Error('Invalid ACM publication')
  const path = source.origin === 'https://doi.org' && /^\/10\.1145(?:\/|%2f)/i.test(source.pathname)
    ? '/doi' + decodeURIComponent(source.pathname) : source.origin === ACM ? source.pathname : ''
  const id = ACM_PAPER.exec(path)?.[1]
  if (!id) throw new Error('Invalid ACM publication identifier')
  const url = ACM + '/doi/' + id
  await waitForPublication(page, url, 'article #abstract, article #bodymatter')
  return page.evaluate(({ url, id }) => {
    const current = new URL(location.href)
    const expected = new URL(url)
    const doi = document.querySelector('meta[name="dc.Identifier"][scheme="doi"]')?.getAttribute('content')
    const article = document.querySelector('article[typeof]')
    const title = article?.querySelector('h1')?.textContent.replace(/\s+/g, ' ').trim()
    if (current.origin !== expected.origin || current.pathname !== expected.pathname || doi !== id || !title || !article) return []
    const prose = article.querySelector('#bodymatter[property="articleBody"]')
    if (prose && !prose.querySelector('.denial-block') && document.querySelector('meta[name="citation_fulltext_world_readable"]')) {
      const content = prose instanceof HTMLElement ? prose.innerText.trim() : ''
      if (content && prose.querySelector('p, [role="paragraph"]')) return [{ id, title, url, content }]
    }
    const summary = [...article.querySelectorAll('section#abstract[role="doc-abstract"] :is(p, [role="paragraph"])')]
      .map(node => node.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n')
    return summary ? [{ id, title, url, summary }] : []
  }, { url, id })
}

const natureNewsDetail: LocalFeedReader = async ({ page, args }) => {
  const url = typeof args.url === 'string' ? URL.parse(args.url) : null
  if (!page || !url || url.origin !== NATURE || url.username || url.password || url.search || url.hash
    || !NATURE_NEWS_PATH.test(url.pathname)) throw new Error('Invalid Nature News article')
  await waitForPublication(page, url.href, 'h1')
  return page.evaluate(({ href, id }) => {
    const current = new URL(location.href)
    const canonical = document.querySelector('meta[property="og:url"]')?.getAttribute('content')
    const title = document.querySelector('h1')?.textContent.trim()
    const summary = document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim()
    if (current.origin + current.pathname !== href || canonical !== href || !title || !summary) return []
    return [{ id, title, url: href, summary }]
  }, { href: url.href, id: url.pathname })
}

/** Anonymous publication searches and detail on publisher pages. */
export const academicBrowserFeeds = [
  defineFeedSource('DBLP', DBLP, {
    F4: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {},
      parameters: [{ name: 'limit' }], read: dblpProlific,
    },
  }, { publicVerificationUrl: DBLP_PROLIFIC }),
  defineFeedSource('Nature News', NATURE, {}, {
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: ['https://idp.nature.com'],
      parameters: [{ name: 'url', required: true }],
      input: { kind: 'url', argument: 'url', pattern: `https://www\\.nature\\.com${NATURE_NEWS_PATH.source.slice(1, -1)}` },
      read: natureNewsDetail,
    } },
  }),
  defineFeedSource('ACL Anthology', ACL, {}, { search: { flow: 'F5', command: search({
    origin: ACL, selector: '.gsc-webResult.gsc-result .gs-title > a.gs-title[href]',
    empty: '.gs-no-results-result .gs-snippet', paper: ACL_PAPER, queryParameter: 'q',
  }) } }),
  defineFeedSource('bioRxiv', BIORXIV, {}, { search: { flow: 'F5', command: search({ ...highwire, origin: BIORXIV }) } }),
  defineFeedSource('medRxiv', MEDRXIV, {}, { search: { flow: 'F5', command: search({ ...highwire, origin: MEDRXIV }) } }),
  defineFeedSource('ACM Digital Library', ACM, {}, {
    search: { flow: 'F5', command: search({
      origin: ACM, selector: '.search-result__xsl-body .issue-item__title a[href]', empty: '.result__count', paper: ACM_PAPER, queryParameter: 'AllField',
    }) },
    detail: {
      input: 'url',
      command: {
        driver: 'local', browser: true, authentication: 'anonymous', args: {},
        parameters: [{ name: 'url', required: true }],
        input: { kind: 'url', argument: 'url', pattern: 'https://(?:dl\\.acm\\.org/doi|doi\\.org)/[^?#\\s]+' },
        fields: { content: 'content', contentFormat: 'text', summary: 'summary' },
        read: acmDetail,
      },
    },
  }),
] as const
