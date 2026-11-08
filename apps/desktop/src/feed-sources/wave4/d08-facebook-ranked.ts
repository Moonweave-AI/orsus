/** Public Facebook post rankings from Meta's quarterly US Feed transparency report. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'
import { facebookPublicPostDetail } from './d08-facebook-detail.ts'

const FACEBOOK = 'https://www.facebook.com'
const REPORT = 'https://transparency.meta.com/reports/widely-viewed-content-report/'
const POST_ID = '[1-9][0-9]{0,24}'
const RANKS = 20

const readReport: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing Meta transparency report page')
  return page.evaluate(({ report, facebook, idPattern, ranks }) => {
    if (location.href !== report) throw new Error('Unexpected Meta transparency report page')
    const main = document.querySelector('main#mdc-main-content')
    const markers = [...(main?.querySelectorAll('[id="widely-viewed-posts"]') ?? [])]
    const editions = markers.flatMap((marker) => {
      const heading = marker.parentElement?.querySelector('h3')?.textContent.trim()
      const match = heading && /^Q([1-4]) (20\d{2}) report$/.exec(heading)
      return match ? [{ marker, period: `Q${match[1]} ${match[2]}`, order: Number(match[2]) * 4 + Number(match[1]) }] : []
    }).sort((a, b) => b.order - a.order)
    const edition = editions[0]
    if (!edition || editions[1]?.order === edition.order) throw new Error('Missing latest Meta transparency report')

    const section = []
    for (let next = edition.marker.nextElementSibling; next && !next.id; next = next.nextElementSibling) section.push(next)
    const tables = section.flatMap(node => [...node.querySelectorAll('table')]).filter((table) => {
      const cells = [...(table.rows[0]?.cells ?? [])]
      const headings = ['Rank', 'Post Link', 'Post Image', 'Content Viewers']
      return cells.length === headings.length && cells.every((cell, index) => cell.tagName === 'TH' && cell.textContent.trim() === headings[index])
    })
    const caption = `Top posts by organic Feed content viewers in the US during ${edition.period}.`
    const table = tables[0]
    if (!table || tables.length !== 1 || !section.some(node => node.textContent.trim() === caption) || table.rows.length !== ranks + 1) {
      throw new Error('Missing Meta report post ranking')
    }

    const seen = new Set<string>()
    const pattern = new RegExp(`^/(${idPattern})/?$`)
    return [...table.rows].slice(1).flatMap((row, index) => {
      const rank = row.cells.item(0)
      const linkCell = row.cells.item(1)
      const imageCell = row.cells.item(2)
      const viewersCell = row.cells.item(3)
      if (row.cells.length !== 4 || !rank || !linkCell || !imageCell || !viewersCell) throw new Error('Invalid Meta report row')
      const viewers = viewersCell.textContent.trim()
      if (rank.textContent.trim() !== String(index + 1) || !/^\d[\d,.]*[KMB]?$/.test(viewers)) throw new Error('Invalid Meta report rank')
      const withdrawn = imageCell.querySelector('[data-testid="newsFeedStream"] [role="feed"] > b')
      if (withdrawn?.textContent.trim().startsWith('This post is no longer publicly available.')) return []
      const [link, other] = linkCell.querySelectorAll<HTMLAnchorElement>('a[href]')
      const url = link && !other && URL.parse(link.href)
      const id = url && url.origin === facebook && !url.username && !url.password && !url.search && !url.hash
        ? pattern.exec(url.pathname)?.[1] : undefined
      if (!id || seen.has(id)) throw new Error('Invalid Meta ranked post link')
      seen.add(id)
      const message = imageCell.querySelector('[data-testid="newsFeedStream"] [data-testid="post_message"]')
      const body = message?.textContent.trim()
      const title = body?.split(/\r?\n/, 1)[0]?.slice(0, 512) || `Facebook post #${index + 1} · ${edition.period}`
      const summary = `#${index + 1} · ${viewers} organic Feed viewers · US · ${edition.period}`
      const content = body ? { text: body.slice(0, 8000), format: 'text', ...(body.length > 8000 && { truncated: true }) } : undefined
      return [{ id, title, url: facebook + '/' + id, summary, ...(content && { content }) }]
    })
  }, { report: REPORT, facebook: FACEBOOK, idPattern: POST_ID, ranks: RANKS })
}

/** The latest published US Facebook post ranking and the exact public bodies of its retained posts. */
export const facebookRankedPosts = defineFeedSource('Facebook', FACEBOOK, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, origin: REPORT, read: readReport },
}, {
  detail: facebookPublicPostDetail,
})
