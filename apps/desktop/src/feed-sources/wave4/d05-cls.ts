/** Public article links and titles from the Cailian Press Panzhongbao column. */
import { defineFeedSource, type FeedCommand } from '../../feed-descriptor.ts'

const origin = 'https://www.cls.cn'
const column = origin + '/vip?column=20015'

function articles(section: 'latest' | 'rank'): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'anonymous', origin: column, args: {},
    fields: { publishedAt: 'publishedAt', summary: 'summary' },
    async read({ page }) {
      if (!page) throw new Error('Cailian Press requires a browser session')
      const items = await page.evaluate(async (mode) => {
        if (location.origin !== 'https://www.cls.cn' || location.pathname !== '/vip'
          || new URLSearchParams(location.search).get('column') !== '20015') return undefined
        const text = (node: Element | null | undefined) => node?.textContent.trim() ?? ''
        for (let attempt = 0; attempt < 40; attempt++) {
          const columnHeader = document.querySelector('.column-detail-box .column-detail img[src$="/column-detail-image-20015.png"]')
          const tab = document.querySelector('.column-article-list-title-active')
          const latest = text(tab) === '最新文章' ? tab?.parentElement?.parentElement?.parentElement?.nextElementSibling : undefined
          const rank = document.querySelector('.vip-unlock-list-box')
          const ranked = text(rank?.previousElementSibling).replace(/\s/g, '') === '热门解锁榜默认' ? rank : undefined
          const rows = mode === 'rank' ? ranked?.querySelectorAll('a[href^="/detail/"]') : latest?.querySelectorAll('.vip-article-list-box')
          if (columnHeader && rows?.length) {
            const found = new Map<string, { id: string; title: string; url: string; publishedAt?: string; summary?: string }>()
            for (const row of rows) {
              if (found.size >= 30) break
              const link = mode === 'rank' ? row : row.querySelector('.vip-article-list > div > a[href^="/detail/"]')
              const href = link?.getAttribute('href') ?? ''
              const id = /^\/detail\/([1-9]\d{0,15})$/.exec(href)?.[1]
              const headline = text(link)
              if (!id || !headline || found.has(id)) continue
              const url = `https://www.cls.cn/detail/${id}`
              if (mode === 'rank') {
                found.set(id, { id, title: headline.slice(0, 512), url, summary: '热门解锁榜 · 默认排序（解锁金额）' })
                continue
              }
              const label = [...row.querySelectorAll('span')].find(node => text(node).startsWith('所属专栏：'))
              if (text(label) !== '所属专栏：盘中宝') continue
              const time = text(link?.firstElementChild)
              const day = /^\d{4}-\d{2}-\d{2}/.exec(text(row.parentElement?.firstElementChild))?.[0]
              const timestamp = day && /^\d{2}:\d{2}$/.test(time) ? Date.parse(`${day}T${time}:00+08:00`) : NaN
              const title = (headline.startsWith(time) ? headline.slice(time.length) : headline).trim().slice(0, 512)
              if (title) found.set(id, {
                id, title, url, ...(Number.isFinite(timestamp) && { publishedAt: new Date(timestamp).toISOString() }),
              })
            }
            return [...found.values()]
          }
          await new Promise(resolve => setTimeout(resolve, 125))
        }
        return undefined
      }, section)
      if (!items?.length) throw new Error('Cailian Press Panzhongbao list unavailable')
      return items
    },
  }
}

/** Public metadata for the native popular-unlocks ranking and latest column articles. */
export const panzhongbaoFeed = defineFeedSource('财联社盘中宝', origin, {
  F4: articles('rank'),
  F5: articles('latest'),
})
