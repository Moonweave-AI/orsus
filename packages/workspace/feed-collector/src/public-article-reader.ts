/** Anonymous visible article text for the retained URLs of verified publisher feeds. */
import type { FeedItemBody } from './types.ts'

interface Publisher {
  origin: string
  path: RegExp
  content?: string
  identity?(doc: Document): string | undefined
  publicPage?(doc: Document): boolean
}

const publishers = new Map<string, Publisher>([
  ['Ars Technica', { origin: 'https://arstechnica.com', path: /^\/[a-z][a-z-]+\/\d{4}\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/ }],
  ['BBC', { origin: 'https://www.bbc.co.uk', path: /^\/news\/articles\/[a-z0-9]{13}\/?$/ }],
  ['CNBC', { origin: 'https://www.cnbc.com', path: /^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\.html$/ }],
  ['Cointelegraph', { origin: 'https://cointelegraph.com', path: /^\/news\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/ }],
  ['Engadget', { origin: 'https://www.engadget.com', path: /^\/[1-9]\d{5,8}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/ }],
  ['GitLab', { origin: 'https://about.gitlab.com', path: /^\/blog\/[a-z0-9][a-z0-9-]+\/?$/ }],
  ['Hugging Face', { origin: 'https://huggingface.co', path: /^\/blog\/(?:[\w-]+\/)?[a-z0-9][a-z0-9-]+\/?$/i }],
  ['InfoQ中国', { origin: 'https://www.infoq.cn', path: /^\/article\/[A-Za-z0-9]{18,24}\/?$/ }],
  ['MIT Technology Review', { origin: 'https://www.technologyreview.com', path: /^\/\d{4}\/\d{2}\/\d{2}\/[1-9]\d{4,8}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/ }],
  ['note.com', { origin: 'https://note.com', path: /^\/info\/n\/n[a-f0-9]{12}\/?$/ }],
  ['TechCrunch', { origin: 'https://techcrunch.com', path: /^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/ }],
  ['The Guardian', { origin: 'https://www.theguardian.com', path: /^\/[a-z][a-z-]+\/\d{4}\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/ }],
  ['WordPress.com', { origin: 'https://wordpress.com', path: /^\/blog\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9][a-z0-9-]+\/?$/ }],
  ['凤凰科技', { origin: 'https://tech.ifeng.com', path: /^\/c\/[A-Za-z0-9]{11}\/?$/ }],
  ['澎湃新闻', { origin: 'https://www.thepaper.cn', path: /^\/newsDetail_forward_[1-9]\d{5,9}\/?$/ }],
  ['虎嗅', { origin: 'https://www.huxiu.com', path: /^\/article\/[1-9]\d{5,8}\.html$/ }],
  ['钛媒体', { origin: 'https://www.tmtpost.com', path: /^\/[1-9]\d{5,8}\.html$/,
    content: 'article', identity: tmtPublicIdentity }],
  ['极客公园', { origin: 'https://www.geekpark.net', path: /^\/news\/[1-9]\d{4,8}\/?$/, content: '.article-content' }],
  ['IT之家', { origin: 'https://www.ithome.com', path: /^\/[1-9]\d?\/\d{3}\/\d{3}\.htm$/, content: '#paragraph.post_content' }],
  ['界面新闻', { origin: 'https://www.jiemian.com', path: /^\/article\/[1-9]\d{5,9}\.html$/, content: '.article-content',
    identity: (doc) => {
      const id = attribute(doc, '.article-opt .jm_like[data-id]', 'data-id')
      return id && /^\d+$/.test(id) ? `/article/${id}.html` : undefined
    } }],
  ['雷峰网', { origin: 'https://www.leiphone.com', path: /^\/category\/[a-z0-9-]+\/[A-Za-z0-9]{16}\.html$/,
    content: '.lphArticle-detail', identity: doc => attribute(doc, '.lphArticle-detail[data-article_url]', 'data-article_url'),
    publicPage: (doc) => {
      // The site adds this password creation dialog to public article pages.
      doc.querySelector('#setPwBox.yzEmail_box.lph-pops')?.remove()
      return true
    } }],
  ['CSDN资讯', { origin: 'https://blog.csdn.net', path: /^\/[A-Za-z0-9_-]{1,40}\/article\/details\/[1-9]\d{5,10}\/?$/,
    content: '#article_content', publicPage: csdnPublicPage }],
  ['观察者网', { origin: 'https://www.guancha.cn', path: /^\/[A-Za-z0-9][A-Za-z0-9_-]*\/\d{4}_\d{2}_\d{2}_[1-9]\d{4,8}\.shtml$/,
    content: '.content.all-txt', identity: guanchaIdentity }],
])

function attribute(doc: Document, selector: string, name: string): string | undefined {
  return doc.querySelector(selector)?.getAttribute(name) ?? undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function tmtPublicIdentity(doc: Document): string | undefined {
  const script = doc.querySelector('script#__NUXT_DATA__[type="application/json"]')?.textContent
  if (!script) return undefined
  let payload: unknown
  try {
    payload = JSON.parse(script)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
  if (!Array.isArray(payload)) return undefined
  const at = (index: unknown): unknown => typeof index === 'number' && Number.isSafeInteger(index) && index > 0 ? payload[index] : undefined
  const state = record(payload[1])
  const data = record(at(state?.data))
  const response = record(at(data?.getPostInfo))
  const article = record(at(response?.data))
  if (at(response?.result) !== 'ok' || at(article?.status) !== 'published' || at(article?.available) !== true
    || at(article?.access) !== null || at(article?.is_paid_special_column_post) !== false) return undefined
  const id = at(article?.post_guid)
  const path = at(state?.path)
  const link = at(article?.short_url)
  return typeof id === 'string' && /^\d+$/.test(id) && path === `/${id}.html`
    && link === `https://www.tmtpost.com${path}` ? link : undefined
}

function csdnPublicPage(doc: Document): boolean {
  const scripts = [...doc.querySelectorAll('script:not([src])')].map(node => node.textContent).join('\n')
  const paidColumn = [...scripts.matchAll(/\bvar payColumn\s*=\s*(true|false)\b/g)]
  const vipArticle = [...scripts.matchAll(/\bvar isVipArticle\s*=\s*(true|false)\b/g)]
  return paidColumn.length === 1 && paidColumn[0]?.[1] === 'false' && vipArticle.length === 1 && vipArticle[0]?.[1] === 'false'
}

function guanchaIdentity(doc: Document): string | undefined {
  const id = attribute(doc, '#comments-container[data-from="cms"]', 'data-id')
  if (!id || !/^\d+$/.test(id)) return undefined
  const scripts = [...doc.querySelectorAll('script:not([src])')].map(node => node.textContent).join('\n')
  const share = /\bshare_options\s*=\s*\{"url":"https:\/\/m\.guancha\.cn([^"]+\.shtml)"/.exec(scripts)?.[1]
  return share?.endsWith(`_${id}.shtml`) ? share : undefined
}

const GATED_MARKUP = [
  'meta[http-equiv="refresh" i]', '#challenge-form', '#cf-challenge-running', '#captcha-form',
  'input[type="password"]', '#paywall', '.paywall', '[data-paywall="true" i]',
].join(', ')
const GATED_TITLE = /^(?:just a moment|access denied|verify (?:you are human|your identity)|log ?in|sign ?in)(?:\b|$)/i
const GATED_TEXT = new RegExp(
  String.raw`\b(?:(?:subscribe|sign in|log in) to (?:continue reading|read the full article)|` +
  String.raw`this article is (?:only )?(?:for|available to) (?:paid )?(?:subscribers|members))\b|` +
  String.raw`付费后(?:方可)?阅读|登录后(?:方可)?继续阅读|(?:本[文篇]|此[文篇])仅(?:限|供)(?:付费)?会员阅读`,
  'i',
)

type PageResponse = {
  readonly url: string
  readonly statusCode: number
  readonly truncated: boolean
  readonly body: { readonly kind: string; readonly content?: unknown }
}

/**
 * Whether a catalog source has verified anonymous article pages.
 * @param sourceName - Catalog display name.
 * @returns Whether retained links from this source can be checked for article reading.
 */
export function hasPublicArticleReader(sourceName: string): boolean {
  return publishers.has(sourceName)
}

/**
 * Return the canonical anonymous article origin.
 * @param sourceName - Catalog display name.
 * @returns The verified origin, if one is known.
 */
export function publicArticleOrigin(sourceName: string): string | undefined {
  return publishers.get(sourceName)?.origin
}

/**
 * Validate a retained HTTPS article link against its publisher's origin and path.
 * @param sourceName - Catalog display name.
 * @param value - URL of the retained item.
 * @returns The article URL with query and fragment removed, when eligible.
 */
export function publicArticleUrl(sourceName: string, value: string | undefined): URL | undefined {
  const publisher = publishers.get(sourceName)
  const url = value ? URL.parse(value) : null
  if (!publisher || !url || url.origin !== publisher.origin || url.username || url.password
    || !publisher.path.test(url.pathname)) return undefined
  return new URL(url.pathname, publisher.origin)
}

function articlePath(url: URL): string {
  return url.pathname.replace(/\/$/, '')
}

/**
 * Read visible plain text from an eligible article page using a credential-free bounded fetcher.
 * @param sourceName - Catalog display name.
 * @param value - Retained public item URL.
 * @param fetchPage - Anonymous GET provider that enforces public DNS, size and time limits, and same-origin redirects.
 * @returns Visible article text when the response has matching identity and no explicit access gate.
 */
export async function readPublicArticle(
  sourceName: string,
  value: string | undefined,
  fetchPage: (url: URL) => Promise<PageResponse>,
): Promise<FeedItemBody | undefined> {
  const url = publicArticleUrl(sourceName, value)
  const publisher = publishers.get(sourceName)
  if (!url || !publisher) return undefined
  return readArticle(publisher, url, value => publicArticleUrl(sourceName, value), fetchPage)
}

/**
 * Extract a visible article excerpt only when its canonical URL matches the retained public web hit.
 * @param url - Exact source-scoped hit URL.
 * @param fetchPage - Anonymous, public-address-pinned fetcher.
 * @param title - Publisher title pattern required for a named subsection, when the site shares article URLs.
 * @returns Visible article text; gated pages or unverified identities return no text.
 */
export async function readPublicWebArticle(url: URL, fetchPage: (url: URL) => Promise<PageResponse>,
  title?: RegExp): Promise<FeedItemBody | undefined> {
  return readArticle({ origin: url.origin, path: /^\//, ...(title && { publicPage: doc => title.test(doc.title.trim()) }) },
    url, (value) => {
      const candidate = URL.parse(value)
      return candidate?.origin === url.origin && !candidate.username && !candidate.password && !candidate.search
      && articlePath(candidate) === articlePath(url) ? candidate : undefined
    }, fetchPage)
}

async function readArticle(publisher: Publisher, url: URL, checkUrl: (value: string) => URL | undefined,
  fetchPage: (url: URL) => Promise<PageResponse>): Promise<FeedItemBody | undefined> {
  const response = await fetchPage(url)
  const final = checkUrl(response.url)
  if (!final || articlePath(final) !== articlePath(url) || response.statusCode !== 200 || response.truncated
    || response.body.kind !== 'html' || typeof response.body.content !== 'string') return undefined

  const [{ JSDOM }, { Readability }] = await Promise.all([import('jsdom'), import('@mozilla/readability')])
  const { window } = new JSDOM(response.body.content, { url: final.href })
  try {
    const doc = window.document
    const canonical = attribute(doc, 'link[rel="canonical"]', 'href')
    const declared = publisher.identity?.(doc)
    const identityUrl = canonical ?? declared
    const resolve = (value: string) => {
      const target = URL.parse(value, final)
      return target === null ? undefined : checkUrl(target.href)
    }
    const identity = identityUrl && resolve(identityUrl)
    const declaredIdentity = declared && resolve(declared)
    if ((publisher.identity && !declaredIdentity)
      || !identity || articlePath(identity) !== articlePath(final)
      || (declaredIdentity && articlePath(declaredIdentity) !== articlePath(final))
      || (publisher.publicPage && !publisher.publicPage(doc)) || GATED_TITLE.test(doc.title.trim())
      || doc.querySelector(GATED_MARKUP)
      || !doc.querySelector(publisher.content ?? 'article, meta[property="og:type"][content="article" i]')) return undefined
    for (const metadata of doc.querySelectorAll('script[type="application/ld+json"]')) {
      if (/"isAccessibleForFree"\s*:\s*(?:false\b|"false")/i.test(metadata.textContent)) return undefined
    }
    for (const node of doc.querySelectorAll('[hidden], [aria-hidden="true" i], template')) node.remove()
    if (publisher.content) {
      const content = doc.querySelector(publisher.content)
      if (!content) return undefined
      doc.body.replaceChildren(content)
    }
    const article = new Readability(doc, { maxElemsToParse: 20_000 }).parse()
    const text = article?.textContent?.trim().replace(/\n[\t ]*\n(?:[\t ]*\n)+/g, '\n\n')
    return text && (publisher.content || text.length >= 300) && !GATED_TEXT.test(text) ? { format: 'text', text } : undefined
  } finally {
    window.close()
  }
}
