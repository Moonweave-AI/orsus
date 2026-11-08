/** Read GitHub's protected notifications inbox without opening or marking threads. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const GITHUB = 'https://github.com'
const INBOX = `${GITHUB}/notifications`
const LIMIT = 25
type Flow = 'F2' | 'F5' | 'F6'
type Row = { id: string; title: string; url: string; publishedAt?: string }
type Snapshot = { actor: string; items: Row[] } | { actor: null }

async function notifications(page: Pick<IPage, 'evaluate'>, query?: string, flow?: Flow): Promise<Snapshot> {
  return page.evaluate(({ origin, query, flow, limit }): Snapshot => {
    if (location.origin !== origin || location.pathname !== '/notifications') return { actor: null }
    if (query !== undefined && (new URL(location.href).searchParams.get('query') ?? '') !== query) {
      throw new Error('GitHub did not open the requested notification filter')
    }
    const login = document.head.querySelector('meta[name="user-login"]')?.getAttribute('content')
    const actor = document.head.querySelector('meta[name="octolytics-actor-id"]')?.getAttribute('content')
    if (!actor && !login) return { actor: null }
    if (!actor || !/^[1-9][0-9]{0,19}$/.test(actor) || !login || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(login)) {
      throw new Error('Invalid GitHub inbox identity')
    }
    if (!flow) return { actor, items: [] }
    const rows = document.querySelectorAll('.notifications-list-item')
    if (!rows.length && !document.querySelector('.js-notifications-blankslate')) throw new Error('Invalid GitHub inbox')
    const items: Row[] = []
    for (const row of rows) {
      const reason = row.querySelector('.AvatarStack')?.nextElementSibling?.textContent.trim().toLowerCase()
      if (flow === 'F2' && reason !== 'subscribed' && reason !== 'manual') continue
      if (flow === 'F5' && reason !== 'mention' && reason !== 'review requested') continue
      if (flow === 'F6' && !row.classList.contains('notification-starred')) continue
      const title = row.querySelector('.markdown-title')?.textContent.trim().replace(/\s+/g, ' ').slice(0, 512)
      const href = row.querySelector('a.notification-list-item-link')?.getAttribute('href')
      const url = href && URL.parse(href, origin)
      if (!title || !url || url.origin !== origin || url.username || url.password || url.pathname === '/') continue
      url.search = ''
      url.hash = ''
      const date = row.querySelector('relative-time')?.getAttribute('datetime')
      const publishedAt = date && Number.isFinite(Date.parse(date)) ? date : undefined
      items.push({ id: url.href, title, url: url.href, ...(publishedAt && { publishedAt }) })
      if (items.length === limit) break
    }
    return { actor, items }
  }, { origin: GITHUB, query, flow, limit: LIMIT })
}

const authPage = {
  url: INBOX,
  async verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
    return (await notifications(page)).actor
  },
}

function command(flow: Flow, queries: readonly string[]): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: INBOX, authPage, args: {},
    async read({ page }) {
      if (!page) throw new Error('GitHub notifications require the inbox page')
      const account = await authPage.verifyActor(page)
      if (!account) throw new FeedAuthRequiredError()
      const items = new Map<string, Row>()
      for (const query of queries) {
        const target = new URL(INBOX)
        if (query) target.searchParams.set('query', query)
        await page.goto(target.href, { waitUntil: 'load' })
        const snapshot = await notifications(page, query, flow)
        if (snapshot.actor !== account) throw new FeedAuthRequiredError()
        for (const item of snapshot.items) if (!items.has(item.id)) items.set(item.id, item)
      }
      return [...items.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, LIMIT)
    },
  }
}

/** GitHub inbox subscriptions, mentions and reviews, and saved notifications. */
export const githubNotifications: OpenCliFeedDescriptor = defineFeedSource('GitHub通知流', GITHUB, {
  // Repository watch notifications use the subscribed label in the inbox. Direct subscriptions also have a native filter.
  F2: command('F2', ['', 'reason:manual']),
  F5: command('F5', ['reason:mention', 'reason:review-requested']),
  F6: command('F6', ['is:saved']),
}, { loginUrl: INBOX })
