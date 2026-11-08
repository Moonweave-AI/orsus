/** Bloomberg's daily net-worth ranking and matching public profiles. */
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://www.bloomberg.com'
const index = origin + '/billionaires/'
const profilePath = '/billionaires/profiles/[a-z0-9]+(?:-[a-z0-9]+)*/'
const profilePattern = new RegExp(`^${profilePath}$`)
const label = 'Bloomberg Billionaires Index'
const maxRows = 30
const verificationPath = '/tosv.html'

function profileUrl(input: string | undefined): URL | undefined {
  const url = input && URL.parse(input)
  return url && url.origin === origin && !url.username && !url.password && !url.search && !url.hash
    && url.pathname.length <= 150 && profilePattern.test(url.pathname) ? url : undefined
}

function readIndex(kind: 'index' | 'profile'): LocalFeedReader {
  return async ({ page, args }) => {
    const selected = kind === 'index' ? new URL(index) : profileUrl(typeof args.url === 'string' ? args.url : undefined)
    if (!page || !selected) {
      throw new Error('Select a Bloomberg Billionaires Index profile')
    }
    const target = selected.href
    // The ranking and profiles render before third-party resources finish loading.
    await page.evaluate((url) => {
      if (location.href !== url) setTimeout(() => { location.assign(url) }, 0)
    }, target)
    const read = () => page.evaluate(({ target, kind, label, profilePath, maxRows, verificationPath }) => {
      const current = new URL(location.href)
      const expected = new URL(target)
      if (current.origin === expected.origin && (current.href === target || (current.pathname === verificationPath
        && current.searchParams.get('url') === btoa(expected.pathname))) && document.title === 'Bloomberg - Are you a robot?'
        && document.querySelector('script[src^="https://captcha.px-cloud.net/PX8FCGYgk4/captcha.js?"]')) {
        return 'verify' as const
      }
      if (location.href !== target || document.readyState === 'loading') return undefined
      const meta = (key: string) => document.querySelector(`meta[property="og:${key}"]`)?.getAttribute('content')
      if (document.querySelector('link[rel="canonical"]')?.getAttribute('href') !== target || meta('url') !== target) return undefined
      const text = (node: Element | null | undefined) => node instanceof HTMLElement && node.getClientRects().length
        && getComputedStyle(node).visibility === 'visible' ? node.innerText.replace(/\s+/g, ' ').trim() : ''
      const main = document.querySelector('main.dvz-content')
      if (!main || !/^A daily ranking of the world[’']s richest people$/.test(text(main.querySelector('h2.tagline')))) return undefined
      const date = text(main.querySelector('time'))
      if (!date || date.length > 40) return undefined
      const ranking = (rank: string, worth: string) => `${label} · ${date} · #${rank} · Net worth ${worth}`
      const netWorth = /^\$[\d,.]+[MBT]$/
      if (kind === 'profile') {
        const profile = main.querySelector('bbi-profile')
        const title = text(profile?.querySelector('h2.name'))
        const rank = /^#([1-9][0-9]{0,2})$/.exec(text(profile?.querySelector('cell.rank-box .rank')))?.[1]
        const worth = text(profile?.querySelector('.v-worth'))
        if (!title || meta('title') !== `${title}: ${label}` || !rank || !netWorth.test(worth)) return undefined
        const overview = [...profile?.querySelectorAll('section.copy-width') ?? []].find(section => text(section.querySelector('h2.sub-hed')) === 'Overview')
        const synopsis = text(overview?.querySelector('p.copy-width'))
        const summary = [ranking(rank, worth), synopsis.length <= 2000 ? synopsis : ''].filter(Boolean).join('\n')
        return [{ id: target, title, url: target, summary }]
      }
      if (!new RegExp(`^${label}: World[’']s [0-9]+ Richest People$`).test(meta('title') ?? '')) return undefined
      const lists = [...main.querySelectorAll('section.bottom-less')].filter(block =>
        text(block.querySelector(':scope > bbi-list-head .blh-block > .flex-sect > h2.sub-hed')) === 'The List')
      const list = lists.length === 1 ? lists[0] : undefined
      if (!list || text(list.querySelector('#select-sort .selected-item')) !== 'Net worth') return undefined
      const links = [...list.querySelectorAll(':scope > bbi-index-list > ol.list-box > a[href]:has(> bbi-index-row)')].slice(0, maxRows)
      if (!links.length) return undefined
      const identity = new RegExp(`^${profilePath}$`)
      const seen = new Set<string>()
      return links.map((link, position) => {
        const url = URL.parse(link.getAttribute('href') ?? '', target)
        const title = text(link.querySelector('bbi-index-row h3.name'))
        const rank = text(link.querySelector('bbi-index-row cell.rank'))
        const worth = text(link.querySelector('bbi-index-row .v-worth'))
        if (!url || url.origin !== location.origin || url.username || url.password || url.search || url.hash !== '#bbi'
          || !identity.test(url.pathname) || seen.has(url.pathname) || !title || title.length > 150
          || rank !== String(position + 1) || !netWorth.test(worth)) throw new Error('Invalid Bloomberg Billionaires Index row')
        seen.add(url.pathname)
        const canonical = url.origin + url.pathname
        return { id: canonical, title, url: canonical, summary: ranking(rank, worth) }
      })
    }, { target, kind, label, profilePath, maxRows, verificationPath })
    let items = await read()
    for (let attempt = 0; !items && attempt < 14; attempt++) {
      await page.sleep(0.5)
      items = await read()
    }
    if (items === 'verify') throw new FeedPublicVerificationRequiredError()
    if (!items) throw new Error('Bloomberg Billionaires Index page is unavailable')
    return items
  }
}

/** Collect the first 30 daily net-worth ranks and read the retained profile. */
export const bloombergBillionairesFeed = defineFeedSource('Bloomberg', origin, {
  F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readIndex('index') },
}, {
  publicVerificationRoute: {
    target: (operation, input) => operation === 'F4' ? new URL(index) : operation === 'detail' ? profileUrl(input) : undefined,
    allowsNavigation(target, original) {
      if (target.href === original.href) return true
      const fields = target.searchParams
      const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
      return target.origin === origin && !target.username && !target.password && !target.hash && target.pathname === verificationPath
        && [...fields.keys()].sort().join(',') === 'url,uuid,vid' && fields.get('url') === btoa(original.pathname)
        && uuid.test(fields.get('uuid') ?? '') && (fields.get('vid') === '' || uuid.test(fields.get('vid') ?? ''))
    },
  },
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readIndex('profile'),
    input: { kind: 'url', argument: 'url', pattern: origin.replaceAll('.', '\\.') + profilePath },
    parameters: [{ name: 'url', required: true }],
  } },
})
