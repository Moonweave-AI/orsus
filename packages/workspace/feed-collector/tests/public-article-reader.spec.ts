/** Retained publisher identity, anonymous fetch results, and visible article extraction. */
import { describe, expect, it, vi } from 'vitest'
import { hasPublicArticleReader, publicArticleUrl, readPublicArticle } from '../src/public-article-reader.ts'

const source = 'GitLab'
const url = 'https://about.gitlab.com/blog/public-article/'
const guardian = 'https://www.theguardian.com/world/2026/nov/04/anc-south-africa-local-elections-water-outages-power-cuts'
const prose = 'A small neighborhood library hosts a weekly repair workshop. Volunteers teach visitors to mend clothes, fix toys, and care for tools. Local shops donate spare parts, and the library keeps a guide to the most common fixes.'
const html = (extra = '', text = prose) => `<!doctype html>
  <html><head><title>Weekly repair workshop</title><link rel="canonical" href="${url}">${extra}</head>
  <body><nav>Header navigation</nav><article><h1>Weekly repair workshop</h1>
    <p>${text}</p><p>${prose}</p><p hidden>Hidden copy</p>
    <script>document.querySelector('article').textContent = 'Executed page script'</script>
  </article></body></html>`

const response = (content = html()) => ({ url, statusCode: 200, truncated: false, body: { kind: 'html', content } })

describe('public article reader', () => {
  it('extracts article text on the verified publisher and removes tracking parameters', async () => {
    const fetchPage = vi.fn(async (_url: URL) => response())
    const body = await readPublicArticle(source, `${url}?utm_source=feed#comments`, fetchPage)
    expect(fetchPage.mock.calls[0]?.[0].href).toBe(url)
    const expectedText: unknown = expect.stringContaining(prose)
    expect(body).toEqual({ format: 'text', text: expectedText })
    expect(body?.text).not.toMatch(/Header navigation|Hidden copy|Executed page script/)
    expect(hasPublicArticleReader(source)).toBe(true)
    expect(hasPublicArticleReader('Google News')).toBe(false)
  })

  it.each([
    ['Ars Technica', 'https://arstechnica.com/space/2026/11/blue-origin-announces-rocket-upgrades-aimed-at-lower-costs-more-performance/'],
    ['BBC', 'https://www.bbc.co.uk/news/articles/crvg9yyz5437o'],
    ['CNBC', 'https://www.cnbc.com/2026/11/06/defense-military-tech-earnings.html'],
    ['Cointelegraph', 'https://cointelegraph.com/news/zcash-nu7-upgrade-15m-sprout-funds-unspendable'],
    ['Engadget', 'https://www.engadget.com/2308832/airbnb-ai-travel-agent-2027-launch/'],
    ['InfoQ中国', 'https://www.infoq.cn/article/lGoA1ZSw6ojeh68GVlBl'],
    ['MIT Technology Review', 'https://www.technologyreview.com/2026/11/05/1148062/permitting-reform/'],
    ['TechCrunch', 'https://techcrunch.com/2026/11/05/palo-alto-networks-in-talks-to-buy-ai-agent-security-startup-clutch-for-500m/'],
    ['The Guardian', guardian],
    ['凤凰科技', 'https://tech.ifeng.com/c/8xpqjSY5nSY'],
    ['澎湃新闻', 'https://www.thepaper.cn/newsDetail_forward_34421293'],
    ['虎嗅', 'https://www.huxiu.com/article/4903617.html'],
  ])('accepts retained %s articles on the verified origin and path', (publisher, articleUrl) => {
    const { hostname, origin, pathname } = new URL(articleUrl)
    expect(hasPublicArticleReader(publisher)).toBe(true)
    expect(publicArticleUrl(publisher, `${articleUrl}?utm_source=feed#comments`)?.href).toBe(articleUrl)
    expect(publicArticleUrl(publisher, `https://${hostname}.invalid${pathname}`)).toBeUndefined()
    expect(publicArticleUrl(publisher, `${origin}/search`)).toBeUndefined()
  })

  it('reads a public publisher article and withholds a paid or differently identified page', async () => {
    const canonical = new URL(guardian).pathname
    const page = html().replace(url, canonical)
    const paid = html('<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":"false"}</script>')
      .replace(url, canonical)
    const expectedText: unknown = expect.stringContaining(prose)
    await expect(readPublicArticle('The Guardian', guardian, async () => ({ ...response(page), url: guardian })))
      .resolves.toMatchObject({ format: 'text', text: expectedText })
    await expect(readPublicArticle('The Guardian', guardian, async () => ({ ...response(paid), url: guardian })))
      .resolves.toBeUndefined()
    const wrongCanonical = page.replace(canonical, '/world/2026/nov/04/a-different-article')
    await expect(readPublicArticle('The Guardian', guardian, async () => ({ ...response(wrongCanonical), url: guardian })))
      .resolves.toBeUndefined()
  })

  it('declines unregistered origins and non-article paths before fetching', async () => {
    const fetchPage = vi.fn(async () => response())
    for (const value of [
      'https://attacker.test/blog/public-article/',
      'https://about.gitlab.com.evil.test/blog/public-article/',
      'https://user:pass@about.gitlab.com/blog/public-article/',
      'http://about.gitlab.com/blog/public-article/',
      'https://about.gitlab.com:444/blog/public-article/',
      'https://about.gitlab.com/users/sign_in',
      'https://about.gitlab.com/blog/',
    ]) {
      expect(publicArticleUrl(source, value)).toBeUndefined()
      await expect(readPublicArticle(source, value, fetchPage)).resolves.toBeUndefined()
    }
    expect(fetchPage).not.toHaveBeenCalled()
  })

  it('limits note.com article reads to the publisher’s official account', () => {
    const official = 'https://note.com/info/n/n57d04305a6f4'
    expect(publicArticleUrl('note.com', official)?.href).toBe(official)
    expect(publicArticleUrl('note.com', official.replace('/info/', '/other/'))).toBeUndefined()
    expect(publicArticleUrl('note.com', 'https://note.com/info/rss')).toBeUndefined()
  })

  it.each([
    { url: 'https://attacker.test/blog/public-article/' },
    { url: 'https://about.gitlab.com/blog/other-article/' },
    { statusCode: 403 },
    { statusCode: 206 },
    { truncated: true },
    { body: { kind: 'pdf' } },
  ])('declines unsuitable fetch metadata %j', async (fields) => {
    await expect(readPublicArticle(source, url, async () => ({ ...response(), ...fields }))).resolves.toBeUndefined()
  })

  it.each([
    html().replace(url, 'https://about.gitlab.com/blog/other-article/'),
    html().replace('<title>Weekly repair workshop</title>', '<title>Sign in to keep reading</title>'),
    html().replace('<body>', '<body><form id="challenge-form"></form>'),
    html().replace('<body>', '<body><div class="paywall"></div>'),
    html('<script type="application/ld+json">{"isAccessibleForFree": false}</script>'),
    html('', `${prose} Subscribe to continue reading.`),
  ])('declines mismatched and explicitly gated article pages (%#)', async (content) => {
    await expect(readPublicArticle(source, url, async () => response(content))).resolves.toBeUndefined()
  })
})
