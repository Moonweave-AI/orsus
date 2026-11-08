/** Public ResearchGate journal rankings and publication lists. */
import type { FeedCommand, LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.researchgate.net'
const JOURNAL = '[A-Za-z0-9][A-Za-z0-9-]{0,160}-[0-9]{4}-[0-9]{3}[0-9X]'
const JOURNAL_INPUT = `(?:${JOURNAL}|https://www\\.researchgate\\.net/journal/${JOURNAL}/?)`
const journalPath = new RegExp(`^/journal/(${JOURNAL})/?$`)

function journalArticles(view: 'ranking' | 'recent') {
  return async ({ page, args }: Parameters<LocalFeedReader>[0]) => {
    const selected = typeof args.journal === 'string' ? URL.parse(args.journal, ORIGIN + '/journal/') : null
    if (!page || selected?.origin !== ORIGIN || selected.username || selected.password || selected.search || selected.hash
      || !journalPath.test(selected.pathname)) throw new Error('Select a ResearchGate journal')
    selected.pathname = selected.pathname.replace(/\/$/, '')
    await page.goto(selected.href)
    return page.evaluate(({ target, origin, view }) => {
      if (location.href !== target) throw new Error('ResearchGate opened another journal')
      const clean = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim() ?? ''
      const title = clean(document.querySelector('h1')?.textContent)
      const sections = [...document.querySelectorAll('h2')]
      const sectionName = view === 'ranking' ? 'Top-read articles' : 'Recent articles'
      const afterSection = view === 'ranking' ? ['Aims and scope', 'Recent articles'] : ['Journal metrics', 'Editors']
      const section = sections.findIndex(node => clean(node.textContent) === sectionName)
      const heading = section >= 0 ? sections[section] : undefined
      const next = section >= 0 ? sections[section + 1] : undefined
      if (!title || !heading || !next || !afterSection.includes(clean(next.textContent))) {
        throw new Error(`ResearchGate journal ${view === 'ranking' ? 'ranking' : 'articles'} is unavailable`)
      }
      const board = document.createRange()
      board.setStartAfter(heading)
      board.setEndBefore(next)
      const contents = board.cloneContents()
      const metric = /^([1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2}) reads? in the past 30 days$/i
      const ids = new Set<string>()
      const rows: { id: string; title: string; url: string; summary: string }[] = []
      let reads: number | undefined
      let previousReads = Infinity
      for (const node of contents.querySelectorAll('*')) {
        const count = metric.exec(clean(node.textContent))?.[1]
        if (view === 'ranking' && count && ![...node.children].some(child => metric.test(clean(child.textContent)))) {
          if (reads !== undefined) throw new Error('ResearchGate journal ranking is incomplete')
          reads = Number(count.replaceAll(',', ''))
          if (reads > previousReads) throw new Error('ResearchGate journal ranking is not in readership order')
          continue
        }
        if (!node.matches('a[href]')) continue
        const href = node.getAttribute('href')
        const url = href ? URL.parse(href, origin) : null
        const id = url?.origin === origin && !url.username && !url.password
          ? /^\/publication\/([1-9]\d{3,15})(?:_[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined
        const name = clean(node.textContent)
        if (!id || !url || !name) continue
        if (view === 'recent') {
          if (!ids.has(id)) rows.push({ id, title: name.slice(0, 512), url: origin + url.pathname,
            summary: `ResearchGate · recent article in followed journal ${title.slice(0, 160)}` })
          ids.add(id)
          continue
        }
        if (reads === undefined) continue
        if (ids.has(id) || rows.length >= 20) throw new Error('ResearchGate journal ranking has invalid article identities')
        ids.add(id)
        rows.push({ id, title: name.slice(0, 512), url: origin + url.pathname,
          summary: `ResearchGate · ${title.slice(0, 160)} · #${rows.length + 1} · ${reads} reads in the past 30 days` })
        previousReads = reads
        reads = undefined
      }
      if (!rows.length || reads !== undefined) throw new Error(`ResearchGate journal ${view === 'ranking' ? 'ranking' : 'articles'} is unavailable`)
      return rows
    }, { target: selected.href, origin: ORIGIN, view })
  }
}

/** Read recent public papers after the account verifies that it follows the selected journal. */
export const readRecentJournalArticles = journalArticles('recent')

/** Read the named journal's native Top-read articles board in the published order. */
export const researchGateJournalRank: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: journalArticles('ranking'),
  input: { kind: 'channel', argument: 'journal', pattern: JOURNAL_INPUT },
  parameters: [{ name: 'journal', required: true }],
}
