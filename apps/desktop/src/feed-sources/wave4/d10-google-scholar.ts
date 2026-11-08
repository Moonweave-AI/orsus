/** Google Scholar alerts delivered to Gmail and saved papers in My library. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { scholarGmailCommand } from './d10-scholar-gmail.ts'

const ORIGIN = 'https://scholar.google.com'
const HOME = `${ORIGIN}/?hl=en`
const LIBRARY = `${ORIGIN}/scholar?scilib=1&hl=en`
const MAX_ROWS = 40

type Row = { id: string; title: string; url?: string; summary: string }

const captureScholarPage = ({ origin, library, maxRows }: {
  origin: string
  library: boolean
  maxRows: number
}): { actor: string | null; rows: readonly Row[] } => {
  if (location.origin !== origin) throw new Error('Google Scholar requires verification in its browser window')
  const signin = document.querySelector('#gs_hdr_act_s[href]')
  const login = signin && URL.parse(signin.getAttribute('href') ?? '', location.href)
  const primary = document.querySelector('#gs_hdr_act_d #gs_hdr_act_ap')
  const avatar = document.querySelector('#gs_hdr_act_i')
  if (!avatar && login?.origin === 'https://accounts.google.com' && login.pathname === '/Login') return { actor: null, rows: [] }

  const emails = new Set<string>()
  if (primary) {
    const texts = document.createTreeWalker(primary, NodeFilter.SHOW_TEXT)
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const address = node.textContent?.trim()
      if (address && address.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address)) {
        emails.add(address.toLowerCase())
      }
    }
  }
  const actor = avatar && emails.size === 1 ? [...emails][0] : undefined
  if (!actor) throw new Error('Google Scholar requires verification in its browser window')
  if (!library) return { actor, rows: [] }

  const view = new URL(location.href)
  const content = document.querySelector('#gs_res_ccl_mid')
  const normalize = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  const librarySearch = document.querySelector('#gs_hdr_tsi')?.getAttribute('placeholder')?.trim().toLowerCase()
  const labels = [...document.querySelectorAll('a, button, [role="menuitem"], [role="tab"]')]
    .some(node => /^Manage labels(?:\.{3}|…)?$/.test(normalize(node)))
  if (view.pathname !== '/scholar' || view.searchParams.get('scilib') !== '1'
    || [...view.searchParams.keys()].some(key => key !== 'scilib' && key !== 'hl') || !content
    || (librarySearch !== 'search my library' && !labels)) {
    throw new Error('Google Scholar My library is unavailable')
  }

  const rows = new Map<string, Row>()
  for (const card of content.querySelectorAll('.gs_r.gs_or.gs_scl[data-cid]')) {
    const id = card.getAttribute('data-cid')
    const titleNode = card.querySelector('.gs_rt')
    const link = titleNode?.querySelector('a[href]') ?? null
    const title = normalize(link ?? titleNode).replace(/^\[(?:PDF|HTML|BOOK|CITATION)\]\s*/i, '')
    if (!id || !/^[A-Za-z0-9_-]{8,80}$/.test(id) || !title || title.length > 512 || rows.has(id)) continue
    const href = link?.getAttribute('href')
    const url = href && URL.parse(href, location.href)
    const article = url && url.protocol === 'https:' && !url.username && !url.password && !url.port
      && url.origin !== origin && url.href.length <= 2048 ? url.href : undefined
    rows.set(id, { id, title, ...(article && { url: article }), summary: 'Google Scholar · My library saved paper' })
    if (rows.size >= maxRows) break
  }
  if (!rows.size) throw new Error('Google Scholar My library returned no readable papers')
  return { actor, rows: [...rows.values()] }
}

const authPage: FeedPageActor = {
  url: HOME,
  verifyActor: async page => (await page.evaluate(captureScholarPage, { origin: ORIGIN, library: false, maxRows: MAX_ROWS })).actor,
}

const readLibrary: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const actor = await authPage.verifyActor(page)
  if (!actor) throw new FeedAuthRequiredError()
  await page.goto(LIBRARY)
  const capture = await page.evaluate(captureScholarPage, { origin: ORIGIN, library: true, maxRows: MAX_ROWS })
  if (capture.actor !== actor) throw new FeedAuthRequiredError()
  await page.goto(HOME)
  if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
  return capture.rows
}

/** Recent Gmail alerts and the first page of the same browser partition’s Scholar library. */
export const googleScholarLibraryFeeds = defineFeedSource('Google Scholar', ORIGIN, {
  F2: scholarGmailCommand,
  F6: { driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage, read: readLibrary },
}, { loginUrl: HOME })
