/** Provider-selected volumes and native proceedings search. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedSearchHit, ParsedFeedItem } from '../../types.ts'
import { localSubscription } from './d10-subscriptions.ts'

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

const ACL = 'https://aclanthology.org'
const CVF = 'https://openaccess.thecvf.com'
const PMLR = 'https://proceedings.mlr.press'
const ICML = 'https://icml.cc'
const NEURIPS = 'https://proceedings.neurips.cc'
const NEURIPS_CONFERENCE = 'https://neurips.cc'
const ARXIV = 'https://arxiv.org'
const ARXIV_PAPER = /^\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?$/

const ACL_PAPER = /^\/(?:\d{4}\.[a-z0-9]{1,24}-[a-z0-9-]{1,28}\.[1-9]\d{0,5}|[A-Z]\d{2}-[1-9]\d{3})\/$/
const ACL_AUTHOR = /^(?:person:|https:\/\/aclanthology\.org\/people\/)([a-z0-9][a-z0-9-]{0,119})\/?$/
const ACL_VOLUME = /^\d{4}\.[a-z0-9]{1,24}-[a-z0-9-]{1,28}$/
const PMLR_VOLUME = /^v?([1-9]\d{0,3})$/
const PMLR_PAPER = /^(\/v[1-9]\d{0,3})\/([a-z0-9][a-z0-9-]{0,80})\.html$/
const CVF_SELECTION = /^(CVPR|ICCV|WACV)(20\d{2})\/(\d{4}-\d{2}-\d{2}|[A-Za-z][A-Za-z0-9_-]{0,39})$/
const CVF_PAPER = /^\/content\/((?:CVPR|ICCV|WACV)20\d{2})(W\/([A-Za-z0-9_-]+))?\/html\/([A-Za-z0-9][A-Za-z0-9_.-]{0,200})\.html$/
const NEURIPS_VOLUME = /^(19[89]\d|20\d{2})(?:\/(vol[1-9]\d{0,2}-[a-z][a-z0-9-]{0,50}))?$/
const NEURIPS_PAPER = /^\/paper_files\/paper\/(\d{4})\/hash\/([a-f0-9]{32})-Abstract(?:-[A-Za-z0-9_-]+)?\.html$/
const CONFERENCE_POSTER = /^\/virtual\/(20\d{2})\/poster\/([1-9]\d{0,9})$/

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function hasClass(node: Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/).includes(name) === true
}

function* elements(node: Node, tag?: string): Generator<Element> {
  if ('tagName' in node && (tag === undefined || node.tagName === tag)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child, tag)
}

function nodeText(node: Node): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(nodeText).join('') : ''
}

function text(node: Node | undefined): string {
  return node ? nodeText(node).replace(/\s+/g, ' ').trim() : ''
}

function link(node: Element, base: string): URL | undefined {
  const href = attr(node, 'href')
  const url = href && URL.parse(href, base)
  return url && url.origin === base && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function subscribedPapers(
  origin: string, selection: (input: string) => URL | undefined,
  papers: (body: string, url: URL) => readonly ParsedFeedItem[],
): FeedInputAdapter {
  return {
    input: 'channel', flows: ['F2'], format: 'xml', fixedOrigin: origin,
    resolve(input, flow) { return flow === 'F2' ? selection(input) : undefined },
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
      const items = papers(await response.text(), url)
      if (items.length === 0) throw new Error('Proceedings page has no papers in the selected scope')
      return items
    },
  }
}

const acl = subscribedPapers(ACL,
  (input) => {
    const author = ACL_AUTHOR.exec(input)?.[1]
    if (author) return new URL(`/people/${author}/`, ACL)
    return ACL_VOLUME.test(input) ? new URL(`/volumes/${input}/`, ACL) : undefined
  },
  (body, page) => {
    const scope = page.pathname.split('/')[2]
    const isAuthor = page.pathname.startsWith('/people/')
    const prefix = `/${scope}.`
    const doc = parse(body)
    if (isAuthor) {
      const canonical = [...elements(doc, 'link')].find(node => attr(node, 'rel') === 'canonical')
      if (!canonical || attr(canonical, 'href') !== page.href) throw new Error('Invalid ACL Anthology author page')
    }
    const items = new Map<string, ParsedFeedItem>()
    for (const anchor of elements(doc, 'a')) {
      if (!hasClass(anchor, 'align-middle')) continue
      const url = link(anchor, ACL)
      if (!url || !ACL_PAPER.test(url.pathname) || (!isAuthor && !url.pathname.startsWith(prefix))) continue
      const id = url.pathname.slice(1, -1)
      const title = text(anchor)
      if (title) items.set(id, { id, title, url: url.href })
    }
    return localSubscription([...items.values()], `ACL Anthology ${isAuthor ? 'author ' : ''}${scope}`)
  })

function aclPaperUrl(item: FeedSearchHit['item']): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== ACL || url.username || url.password || url.search || url.hash) return undefined
  return ACL_PAPER.test(url.pathname) && url.pathname === `/${item.id}/` ? url : undefined
}

/** The published abstract of a retained ACL Anthology paper. */
export const aclAnthologyAbstract: NativeFeedDetailRoute = {
  sourceName: 'ACL Anthology', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: aclPaperUrl,
  parse(body, item) {
    const url = aclPaperUrl(item)
    if (!url) return undefined
    const doc = parse(body)
    const canonical = [...elements(doc, 'link')].find(node => attr(node, 'rel') === 'canonical')
    if (!canonical || attr(canonical, 'href') !== url.href) return undefined
    const block = [...elements(doc, 'div')].find(node => hasClass(node, 'acl-abstract'))
    const abstract = block && [...elements(block, 'span')][0]
    const content = text(abstract)
    return content ? { text: content, format: 'text' } : undefined
  },
}

function pmlrPaperIdentity(url: URL): { volume: string; id: string } | undefined {
  const paper = PMLR_PAPER.exec(url.pathname)
  if (paper?.[1] && paper[2]) return { volume: paper[1], id: `${paper[1].slice(1)}/${paper[2]}` }
}

const pmlr = subscribedPapers(PMLR,
  (input) => {
    const volume = PMLR_VOLUME.exec(input)?.[1]
    return volume ? new URL(`/v${volume}/`, PMLR) : undefined
  },
  (body, page) => {
    const volume = page.pathname.slice(0, -1)
    const items = new Map<string, ParsedFeedItem>()
    for (const entry of elements(parse(body), 'div')) {
      if (!hasClass(entry, 'paper')) continue
      const title = text([...elements(entry, 'p')].find(value => hasClass(value, 'title')))
      const anchor = [...elements(entry, 'a')].find(value => text(value) === 'abs')
      const url = anchor && link(anchor, PMLR)
      const identity = url && pmlrPaperIdentity(url)
      if (!identity || identity.volume !== volume || !title) continue
      items.set(identity.id, { id: identity.id, title, url: url.href })
    }
    return localSubscription([...items.values()], `PMLR ${volume.slice(1)}`)
  })

function pmlrAbstractUrl(item: FeedSearchHit['item']): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== PMLR || url.username || url.password || url.search || url.hash) return undefined
  if (pmlrPaperIdentity(url)?.id === item.id) return url
}

function conferencePosterUrl(item: FeedSearchHit['item'], origin: string): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash) return undefined
  const poster = CONFERENCE_POSTER.exec(url.pathname)
  if (poster && item.id === `poster:${poster[1]}:${poster[2]}`) return url
}

function conferencePosterAbstract(doc: Node, url: URL): { text: string; format: 'text' } | undefined {
  const canonical = [...elements(doc, 'link')].find(node => attr(node, 'rel') === 'canonical')
  const href = canonical && attr(canonical, 'href')
  if (!href || URL.parse(href)?.href !== url.href) return undefined
  const abstract = text([...elements(doc, 'div')].find(node => attr(node, 'id') === 'abstractText'))
  return abstract ? { text: abstract, format: 'text' } : undefined
}

/** Read the abstract of a retained PMLR paper or an official ICML paper award. */
export const pmlrAbstractDetail: NativeFeedDetailRoute = {
  sourceName: 'PMLR', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item, flow) {
    if (flow === 'F2') return pmlrAbstractUrl(item)
    if (flow === 'F4') return conferencePosterUrl(item, ICML)
  },
  parse(body, item) {
    const poster = conferencePosterUrl(item, ICML)
    if (poster) return conferencePosterAbstract(parse(body), poster)
    const url = pmlrAbstractUrl(item)
    if (!url) return undefined
    const doc = parse(body)
    const citation = [...elements(doc, 'meta')].find(node => attr(node, 'name') === 'citation_abstract_html_url')
    if (!citation || attr(citation, 'content') !== url.href) return undefined
    const abstract = text([...elements(doc, 'div')].find(node => attr(node, 'id') === 'abstract' && hasClass(node, 'abstract')))
    return abstract ? { text: abstract, format: 'text' } : undefined
  },
}

const cvf = subscribedPapers(CVF,
  (input) => {
    const selection = CVF_SELECTION.exec(input)
    if (!selection) return undefined
    const [, name, year, scope] = selection
    if (!name || !year || !scope) return undefined
    const conference = name + year
    if (/^\d/.test(scope)) {
      const time = new Date(scope)
      if (!Number.isFinite(time.valueOf()) || time.toISOString().slice(0, 10) !== scope || !scope.startsWith(year + '-')) return undefined
      return new URL(`/${conference}?day=${scope}`, CVF)
    }
    return new URL(`/${conference}_workshops/${scope}`, CVF)
  },
  (body, page) => {
    const [event, workshop] = page.pathname.slice(1).split('/')
    const conference = event?.replace(/_workshops$/, '')
    const day = page.searchParams.get('day')
    const items = new Map<string, ParsedFeedItem>()
    for (const entry of elements(parse(body), 'dt')) {
      if (!hasClass(entry, 'ptitle')) continue
      for (const anchor of elements(entry, 'a')) {
        const url = link(anchor, CVF)
        const identity = url && CVF_PAPER.exec(url.pathname)
        const title = text(anchor)
        if (!url || !identity?.[4] || identity[1] !== conference || identity[3] !== workshop || !title) continue
        const id = identity[4]
        items.set(id, { id, title, url: url.href })
      }
    }
    return localSubscription([...items.values()], `CVF ${conference} ${workshop ?? day}`)
  })

function cvfPaperUrl(item: FeedSearchHit['item']): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== CVF || url.username || url.password || url.search || url.hash) return undefined
  return CVF_PAPER.exec(url.pathname)?.[4] === item.id ? url : undefined
}

/** The published abstract of a retained CVF paper. */
export const cvfAbstract: NativeFeedDetailRoute = {
  sourceName: 'CVF Open Access', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: cvfPaperUrl,
  parse(body, item) {
    const url = cvfPaperUrl(item)
    if (!url) return undefined
    const doc = parse(body)
    const citation = [...elements(doc, 'meta')].find(node => attr(node, 'name') === 'citation_pdf_url')
    const pdf = url.href.replace('/html/', '/papers/').replace(/\.html$/, '.pdf')
    if (!citation || attr(citation, 'content') !== pdf) return undefined
    const abstract = [...elements(doc, 'div')].find(node => attr(node, 'id') === 'abstract')
    const content = text(abstract)
    return content ? { text: content, format: 'text' } : undefined
  },
}

function neuripsPapers(body: string, scope: 'search' | 'volume', year?: string): readonly ParsedFeedItem[] {
  const doc = parse(body)
  const container = [...elements(doc)].find(value => hasClass(value, scope === 'search' ? 'search-results' : 'paper-list'))
  if (!container) throw new Error('Invalid NeurIPS proceedings response')
  const items = new Map<string, ParsedFeedItem>()
  for (const anchor of elements(container, 'a')) {
    const url = link(anchor, NEURIPS)
    const paper = url && NEURIPS_PAPER.exec(url.pathname)
    const title = text(anchor)
    if (!url || !paper?.[2] || (year !== undefined && paper[1] !== year) || !title) continue
    items.set(paper[2], { id: paper[2], title, url: url.href })
  }
  if (scope === 'search') return [...items.values()]
  const title = text([...elements(doc, 'h1')][0])
  if (!title) throw new Error('Missing NeurIPS volume title')
  return localSubscription([...items.values()], title)
}

const neurips = subscribedPapers(NEURIPS,
  input => NEURIPS_VOLUME.test(input) ? new URL(`/paper_files/paper/${input}`, NEURIPS) : undefined,
  (body, url) => neuripsPapers(body, 'volume', url.pathname.split('/')[3]))

/** User-selected ACL, CVF, PMLR, and NeurIPS proceedings subscriptions. */
export const proceedingsSubscriptionInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['ACL Anthology', acl], ['CVF Open Access', cvf], ['PMLR', pmlr], ['NeurIPS Proceedings', neurips],
])

/** The NeurIPS Proceedings site's public title and author query. */
export const neuripsNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'NeurIPS Proceedings', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/papers/search', NEURIPS)
    url.searchParams.set('q', query)
    return url
  },
  parse: body => neuripsPapers(body, 'search'),
}

function neuripsAbstractUrl(item: FeedSearchHit['item']): URL | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.username || url.password || url.search || url.hash) return undefined
  if (url.origin === NEURIPS && NEURIPS_PAPER.exec(url.pathname)?.[2] === item.id) return url
  return conferencePosterUrl(item, NEURIPS_CONFERENCE)
}

/** Read the published abstract of a retained proceedings paper or conference award poster. */
export const neuripsAbstractDetail: NativeFeedDetailRoute = {
  sourceName: 'NeurIPS Proceedings', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve: neuripsAbstractUrl,
  parse(body, item) {
    const url = neuripsAbstractUrl(item)
    if (!url) return undefined
    const doc = parse(body)
    if (url.origin === NEURIPS_CONFERENCE) return conferencePosterAbstract(doc, url)
    const citation = [...elements(doc, 'meta')].find(node => attr(node, 'name') === 'citation_pdf_url')
    const pdfPath = url.pathname.replace('/hash/', '/file/').replace(/-Abstract(.*)\.html$/, '-Paper$1.pdf')
    if (!citation || attr(citation, 'content') !== NEURIPS + pdfPath) return undefined
    for (const section of elements(doc, 'section')) {
      if (!hasClass(section, 'paper-section')) continue
      const heading = [...elements(section, 'h2')].find(node => hasClass(node, 'section-label'))
      if (text(heading) !== 'Abstract') continue
      const abstract = [...elements(section, 'p')].map(text).filter(Boolean).join('\n\n')
      if (abstract) return { text: abstract, format: 'text' }
    }
  },
}

function arxivPaperId(id: string): string | undefined {
  const value = id.startsWith('oai:arXiv.org:') ? id.slice('oai:arXiv.org:'.length) : id
  if (ARXIV_PAPER.test(value)) return value
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.host !== 'arxiv.org'
    || url.username || url.password || url.search || url.hash) return undefined
  const paper = /^\/abs\/([^/]+)$/.exec(url.pathname)?.[1]
  return paper && ARXIV_PAPER.test(paper) ? paper : undefined
}

/** Read an available arXiv HTML conversion with an abstract and paper sections. */
export const arxivPaperDetail: NativeFeedDetailRoute = {
  sourceName: 'arXiv', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const id = arxivPaperId(item.id) ?? (item.url ? arxivPaperId(item.url) : undefined)
    return id ? new URL(`/html/${id}`, ARXIV) : undefined
  },
  parse(body) {
    const article = [...elements(parse(body), 'article')].find(node => hasClass(node, 'ltx_document'))
    if (!article) return undefined
    const children = [...elements(article)]
    if (!children.some(node => hasClass(node, 'ltx_abstract')) || !children.some(node => hasClass(node, 'ltx_section'))) return undefined
    const content = children.filter(node => /^(?:p|h[1-6]|figcaption)$/.test(node.tagName)).map(text).filter(Boolean).join('\n\n')
    return content.length > 300 ? { text: content, format: 'text' } : undefined
  },
}
