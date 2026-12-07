/** Conference paper award lists from first-party proceedings metadata. */
import { parse } from 'parse5'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, hasClass, text } from './d11-html.ts'

const ACL = 'https://aclanthology.org'
const VOLUME = /^\d{4}\.[a-z0-9]{1,24}-[a-z0-9-]{1,28}$/

function aclAwards(body: string, scope: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  if (!element(page, node => node.tagName === 'a' && attribute(node, 'href') === `/volumes/${scope}.bib`)) {
    throw new Error('Unexpected ACL Anthology proceedings volume')
  }
  const items = new Map<string, ParsedFeedItem>()
  const paperPath = `/${scope}.`
  for (const row of elements(page)) {
    if (!hasClass(row, 'd-sm-flex') || !hasClass(row, 'align-items-stretch')) continue
    const awards = [...elements(row)].flatMap((node) => {
      const name = attribute(node, 'aria-label')
      return name && name === attribute(node, 'title') && element(node, icon => hasClass(icon, 'fa-award')) ? [name] : []
    })
    if (!awards.length) continue
    const link = element(row, node => node.tagName === 'a' && attribute(node, 'class') === 'align-middle')
    const path = link && attribute(link, 'href')
    const paper = path?.startsWith(paperPath) && path.slice(paperPath.length)
    const title = link && text(link)
    if (!path || !paper || !/^[1-9]\d{0,5}\/$/.test(paper) || !title) throw new Error('Invalid ACL Anthology awarded paper')
    const id = path.slice(1, -1)
    if (items.has(id)) throw new Error('Duplicate ACL Anthology awarded paper')
    items.set(id, {
      id, title: title.slice(0, 512), url: ACL + path,
      summary: `ACL Anthology · ${scope} · ${awards.join(', ')}`.slice(0, 512),
    })
  }
  return [...items.values()]
}

/** Paper awards displayed by the ACL Anthology in the selected proceedings volume. */
export const aclVolumeAwards: FeedInputAdapter = {
  input: 'channel', flows: ['F4'], format: 'xml', fixedOrigin: ACL, maxRequests: 1,
  resolve(input, flow) {
    return flow === 'F4' && VOLUME.test(input) ? new URL(`/volumes/${input}/`, ACL) : undefined
  },
  async readFixed(url, fetcher) {
    const scope = url.pathname.split('/')[2]
    if (!scope || !VOLUME.test(scope) || this.resolve(scope, 'F4')?.href !== url.href) throw new Error('Invalid ACL Anthology award volume')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`ACL Anthology volume returned HTTP ${response.status}`)
    return aclAwards(await response.text(), scope)
  },
}

const NEURIPS = 'https://neurips.cc'
const NEURIPS_PROCEEDINGS = 'https://proceedings.neurips.cc'
const ICML = 'https://icml.cc'
const PMLR = 'https://proceedings.mlr.press'

function latestNeuripsYear(body: string): string {
  const page = parse(body)
  const years = [...elements(page)].flatMap((node) => {
    const path = attribute(node, 'href')
    const year = path && /^\/paper_files\/paper\/(20\d{2})(?:\/vol\d+-main-conference)?$/.exec(path)?.[1]
    return node.tagName === 'a' && year && text(node).startsWith('Advances in Neural Information Processing Systems ') ? [year] : []
  })
  const year = years.sort().at(-1)
  if (!year) throw new Error('Missing NeurIPS proceedings year')
  return year
}

function conferenceAwards(
  body: string, conference: string, origin: string, year: string, awardName: RegExp,
): readonly ParsedFeedItem[] {
  const page = parse(body)
  if (!element(page, node => node.tagName === 'title' && text(node) === `${conference} ${year} Awards`)) {
    throw new Error(`Unexpected ${conference} awards page`)
  }
  const poster = new RegExp(`^/virtual/${year}/poster/([1-9]\\d{0,9})$`)
  const seen = new Set<string>()
  const awards = [...elements(page)].flatMap((node) => {
    if (node.tagName !== 'tr') return []
    const award = element(node, cell => cell.tagName === 'td')
    const label = award && text(award)
    if (!label || !awardName.test(label)) return []
    const card = element(node, value => hasClass(value, 'displaycards'))
    const link = card && element(card, value => value.tagName === 'a')
    const href = link && attribute(link, 'href')
    const id = href && poster.exec(href)?.[1]
    const title = link && text(link)
    if (!card || !href || !id || attribute(card, 'id') !== `event-${id}` || !title || seen.has(id)) {
      throw new Error(`Invalid ${conference} paper award`)
    }
    seen.add(id)
    const abstractPanel = element(card, node => node.tagName === 'details'
      && element(node, label => label.tagName === 'summary' && text(label) === 'Abstract') !== undefined)
    const abstract = abstractPanel && element(abstractPanel, node => node.tagName === 'div')
    const labelText = `${conference} ${year} · ${label} · conference paper awards`
    return [{ id: `poster:${year}:${id}`, title: title.slice(0, 512), url: origin + href,
      summary: abstract ? `${labelText}\n\n${text(abstract)}`.slice(0, 1024) : labelText }]
  })
  if (!awards.length) throw new Error(`Invalid ${conference} best paper award list`)
  return awards
}

async function fetchPage(url: URL, fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`${url.hostname} returned HTTP ${response.status}`)
  return response.text()
}

/** Official Best Paper and Runner-up lists for the latest published NeurIPS edition. */
export const neuripsBestPapers: FeedRoute = {
  sourceName: 'NeurIPS Proceedings', flow: 'F4', url: NEURIPS_PROCEEDINGS + '/',
  read: {
    origins: [NEURIPS_PROCEEDINGS, NEURIPS], maxRequests: 2,
    async collect(fetcher) {
      const year = latestNeuripsYear(await fetchPage(new URL(NEURIPS_PROCEEDINGS), fetcher))
      const board = await fetchPage(new URL(`/virtual/${year}/awards_detail`, NEURIPS), fetcher)
      return conferenceAwards(board, 'NeurIPS', NEURIPS, year, /^Best Paper(?: Runner-up| \(DB track\))?$/i)
    },
  },
}

/** Official ICML Outstanding Paper awards for the latest ICML edition published by PMLR. */
export const pmlrIcmlAwards: FeedRoute = {
  sourceName: 'PMLR', flow: 'F4', url: PMLR + '/',
  read: {
    origins: [PMLR, ICML], maxRequests: 2,
    async collect(fetcher) {
      const index = parse(await fetchPage(new URL(PMLR), fetcher))
      const years = [...elements(index)].flatMap((node) => {
        const year = node.tagName === 'li' && /\bProceedings of ICML (20\d{2})$/.exec(text(node))?.[1]
        return year && element(node, link => link.tagName === 'a' && /^\/?v[1-9]\d{0,3}\/?$/.test(attribute(link, 'href') ?? '')) ? [year] : []
      })
      const year = years.sort().at(-1)
      if (!year) throw new Error('Missing ICML proceedings year in PMLR')
      const board = await fetchPage(new URL(`/virtual/${year}/awards_detail`, ICML), fetcher)
      return conferenceAwards(board, 'ICML', ICML, year, /^Outstanding Paper(?: Award| Honorable Mention)?$/i)
    },
  },
}

const CVF = 'https://openaccess.thecvf.com'
const CVF_AWARDS = 'https://www.thecvf.com/?page_id=413'
const CVF_SEARCH_MENU = CVF + '/menu'
const CVPR_BEST_PAPER = 'CVPR Best Paper Award'

function cvprAwardRows(body: string): { year: string; titles: readonly string[] } {
  const page = parse(body)
  const heading = element(page, node => node.tagName === 'h1' && text(node) === CVPR_BEST_PAPER)
  if (!heading?.parentNode) throw new Error('Missing CVPR Best Paper Award list')
  const sections = heading.parentNode.childNodes.slice(heading.parentNode.childNodes.indexOf(heading) + 1)
  const table = sections.find(node => 'tagName' in node && node.tagName === 'table')
  if (!table) throw new Error('Missing CVPR Best Paper Award table')
  const rows = [...elements(table)].filter(node => node.tagName === 'tr')
  const winners = rows.map(row => [...elements(row)].filter(node => node.tagName === 'td').map(node => text(node)))
  const year = winners[0]?.[0]
  if (!year || !/^20\d{2}$/.test(year)) throw new Error('Invalid CVPR Best Paper Award year')
  const titles = winners.filter(row => row[0] === year).map((row) => {
    const title = row[1]?.replace(/^“|”$/g, '').trim()
    if (!title) throw new Error('Invalid CVPR Best Paper Award entry')
    return title
  })
  if (!titles.length || titles.length > 6) throw new Error('Invalid CVPR Best Paper Award entries')
  return { year, titles }
}

function cvprQuery(year: string, query: string): URL {
  const url = new URL('/CVPR' + year, CVF)
  url.searchParams.set('query', query)
  return url
}

function cvprResults(body: string, query: string, year?: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const scope = element(page, node => node.tagName === 'form' && /^\/CVPR20\d{2}$/.test(attribute(node, 'action') ?? ''))
  const edition = scope && attribute(scope, 'action')?.slice(-4)
  const queryLabel = `Results for "${query.replace(/\s+/g, ' ').trim()}".`
  if (!edition || (year && edition !== year) || !element(page, node => node.tagName === 'i' && text(node) === queryLabel)) {
    throw new Error('Unexpected CVPR paper search page')
  }
  const entries = new Map<string, ParsedFeedItem>()
  for (const row of elements(page)) {
    if (row.tagName !== 'dt' || !hasClass(row, 'ptitle')) continue
    const link = element(row, node => node.tagName === 'a')
    const href = link && attribute(link, 'href')
    const title = link && text(link)
    const prefix = `/content/CVPR${edition}/html/`
    const id = href?.startsWith(prefix) && href.endsWith('.html') ? href.slice(prefix.length, -5) : undefined
    if (!href || !id || !title || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,200}$/.test(id)) continue
    entries.set(id, { id, title: title.slice(0, 512), url: CVF + href })
  }
  return [...entries.values()]
}

/** Latest CVPR Best Paper winners from the Computer Vision Foundation award archive. */
export const cvfBestPapers: FeedRoute = {
  sourceName: 'CVF Open Access', flow: 'F4', url: CVF_AWARDS,
  read: {
    origins: [new URL(CVF_AWARDS).origin, CVF], maxRequests: 7,
    async collect(fetcher) {
      const { year, titles } = cvprAwardRows(await fetchPage(new URL(CVF_AWARDS), fetcher))
      return Promise.all(titles.map(async (title) => {
        const response = await fetchPage(cvprQuery(year, title), fetcher)
        const results = cvprResults(response, title, year).filter(item => item.title === title)
        const match = results[0]
        if (!match || results.length !== 1) throw new Error('CVPR award lacks an exact open access paper')
        return { ...match, summary: `CVPR ${year} · Best Paper Award` }
      }))
    },
  },
}

/** Search papers from the latest CVPR main conference listed in CVF Open Access. */
export const cvfAwardPaperSearch: NativeFeedSearchRoute = {
  sourceName: 'CVF Open Access', flow: 'F4', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve() { return new URL(CVF_SEARCH_MENU) },
  read: {
    maxRequests: 2,
    async get(url, fetcher, query) {
      const menu = parse(await fetchPage(url, fetcher))
      const years = [...elements(menu)].flatMap((node) => {
        const href = node.tagName === 'a' && attribute(node, 'href')
        const year = href && /^\/?CVPR(20\d{2})$/.exec(href)?.[1]
        return year && text(node) === 'Main Conference' ? [year] : []
      })
      const year = years.sort().at(-1)
      if (!year) throw new Error('Missing latest CVPR Open Access edition')
      return fetchPage(cvprQuery(year, query), fetcher)
    },
  },
  parse(body, query) { return query ? cvprResults(body, query).slice(0, 20) : [] },
}
