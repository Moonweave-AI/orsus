/** Journal download rankings published on ScienceDirect and KeAi. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.sciencedirect.com'
const JOURNAL = /^(?:https:\/\/www\.sciencedirect\.com\/journal\/)?([a-z0-9][a-z0-9-]{1,119})\/?$/
const KEAI = 'https://www.keaipublishing.com'
const KEAI_JOURNALS = new Map([['ai-open', '26666510'], ['natural-hazards-research', '26665921']])
const KEAI_JOURNAL = new RegExp(`^keai:(${[...KEAI_JOURNALS.keys()].join('|')})$`)
const TAB = '[role="tab"][aria-controls], button[aria-controls]'
const DOWNLOADS_TAB_LABEL = '^Most downloaded(?: articles)?$'
const UNAVAILABLE = 'ScienceDirect journal Most downloaded tab unavailable'

async function readKeAiRank(page: IPage, journal: string, issn: string, limit: number) {
  const target = `${KEAI}/en/journals/${journal}/most-downloaded-articles/`
  await page.goto(target)
  return page.evaluate(({ target, articleOrigin, issn, limit }) => {
    const unavailable = 'KeAi journal Most Downloaded Articles unavailable'
    const current = new URL(location.href)
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (current.origin + current.pathname !== target || canonical !== target
      || document.querySelector('h1')?.textContent.trim() !== 'Most Downloaded Articles') throw new Error(unavailable)
    const articleHost = new URL(articleOrigin).hostname
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of document.querySelectorAll('section.panelled-container > .panel > .article-listing > h2.article-title > a[href]')) {
      const href = URL.parse(anchor.getAttribute('href') ?? '')
      const id = href && /^\/science\/article\/pii\/(S\d{7}[\dX][A-Z0-9]{8})$/.exec(href.pathname)?.[1]
      const title = anchor.textContent.replace(/\s+/g, ' ').trim()
      if (!href || href.hostname !== articleHost || !['http:', 'https:'].includes(href.protocol)
        || href.username || href.password || href.port || !id?.startsWith(`S${issn}`) || !title || items.has(id)) throw new Error(unavailable)
      const preview = anchor.closest('.article-listing')?.querySelector('.article-abstract')?.textContent
        .replace(/\s+/g, ' ').trim().slice(0, 900)
      items.set(id, {
        id, title, url: articleOrigin + href.pathname,
        summary: `KeAi · journal Most Downloaded Articles #${items.size + 1}${preview ? '\n\n' + preview : ''}`,
      })
      if (items.size >= limit) break
    }
    if (!items.size) throw new Error(unavailable)
    return [...items.values()]
  }, { target, articleOrigin: ORIGIN, issn, limit })
}

const mostDownloaded: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.journal !== 'string') throw new Error('Invalid ScienceDirect journal selector')
  const limit = typeof args.limit === 'number' ? args.limit : 30
  const keai = KEAI_JOURNAL.exec(args.journal)?.[1]
  const issn = keai && KEAI_JOURNALS.get(keai)
  if (keai && issn) return readKeAiRank(page, keai, issn, limit)
  const journal = JOURNAL.exec(args.journal)?.[1]
  if (!journal) throw new Error('Invalid ScienceDirect journal selector')
  const target = `${ORIGIN}/journal/${journal}`
  await page.goto(target)
  const panel = await page.evaluate(({ target, selector, label }) => {
    const current = new URL(location.href)
    if (current.origin + current.pathname.replace(/\/$/, '') !== target) return undefined
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (canonical?.replace(/\/$/, '') !== target) return undefined
    const pattern = new RegExp(label)
    const tabs = [...document.querySelectorAll(selector)].filter(tab =>
      pattern.test((tab.getAttribute('aria-label') ?? tab.textContent).replace(/\s+/g, ' ').trim()))
    const tab = tabs[0]
    const id = tab?.getAttribute('aria-controls')
    if (tabs.length !== 1 || !(tab instanceof HTMLElement) || !id || !/^[A-Za-z][A-Za-z0-9_-]{0,100}$/.test(id)) return undefined
    if (tab.getAttribute('aria-selected') !== 'true') tab.click()
    return id
  }, { target, selector: TAB, label: DOWNLOADS_TAB_LABEL })
  if (!panel) throw new Error(UNAVAILABLE)
  await page.wait({ selector: `#${panel}[role="tabpanel"]:not([hidden]) a[href*="/science/article/"]` })
  return page.evaluate(({ target, selector, label, panel, limit, unavailable }) => {
    const current = new URL(location.href)
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (current.origin + current.pathname.replace(/\/$/, '') !== target || canonical?.replace(/\/$/, '') !== target) {
      throw new Error(unavailable)
    }
    const pattern = new RegExp(label)
    const tab = [...document.querySelectorAll(selector)].find(node => node.getAttribute('aria-controls') === panel
      && pattern.test((node.getAttribute('aria-label') ?? node.textContent).replace(/\s+/g, ' ').trim()))
    const list = document.getElementById(panel)
    if (tab?.getAttribute('aria-selected') !== 'true' || !list || list.getAttribute('role') !== 'tabpanel'
      || list.hidden || list.getAttribute('aria-hidden') === 'true') throw new Error(unavailable)
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of list.querySelectorAll('a[href]')) {
      const href = anchor.getAttribute('href')
      const url = href ? URL.parse(href, target) : null
      const id = url && /^\/science\/article\/(?:abs\/)?pii\/(S\d{7}[\dX][A-Z0-9]{8})$/.exec(url.pathname)?.[1]
      const title = anchor.textContent.replace(/\s+/g, ' ').trim()
      if (!url || url.origin !== current.origin || url.username || url.password || !id || !title
        || /^(?:download|view|purchase)(?:\s+(?:article|full text|pdf))?$/i.test(title)) continue
      if (!items.has(id)) items.set(id, {
        id, title, url: current.origin + url.pathname, summary: 'ScienceDirect · journal most downloaded over the past 90 days',
      })
      if (items.size >= limit) break
    }
    if (!items.size) throw new Error(unavailable)
    return [...items.values()]
  }, { target, selector: TAB, label: DOWNLOADS_TAB_LABEL, panel, limit, unavailable: UNAVAILABLE })
}

/** A selected journal's public download ranking on the platform or co-publisher. */
export const scienceDirectRankFeeds = defineFeedSource('ScienceDirect', ORIGIN, {
  F4: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    parameters: [{ name: 'journal', required: true }, { name: 'limit' }],
    input: { kind: 'channel', argument: 'journal', pattern: `${JOURNAL.source}|${KEAI_JOURNAL.source}` },
    fields: { summary: 'summary' }, read: mostDownloaded,
  },
})
