/** Large-cap Top Gainers from the owner's Glassnode Studio dashboard. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const studio = 'https://studio.glassnode.com'
const studioHome = `${studio}/`
const api = 'https://api.glassnode.com'
const gainers = `${api}/v1/asset-list/topics?m=topMovers&cap=large&period=24h`
const percentage = new Intl.NumberFormat('en-US', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2 })

const actor: FeedPageActor = {
  url: studioHome,
  verifyActor: page => page.evaluate(async () => {
    if (location.origin !== 'https://studio.glassnode.com') throw new Error('Unexpected Glassnode Studio page')
    const response = await fetch('https://api.glassnode.com/v1/user/info', {
      credentials: 'include', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6_000),
    })
    if (response.status === 401) return null
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Glassnode Studio account unavailable')
    }
    const body = await response.text()
    if (body.length > 128 * 1024) throw new Error('Glassnode Studio account response exceeded its limit')
    const account: unknown = JSON.parse(body)
    if (!account || typeof account !== 'object' || !('uuid' in account)
      || typeof account.uuid !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(account.uuid)) {
      throw new Error('Invalid Glassnode Studio account')
    }
    return account.uuid
  }),
}

const read: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Glassnode Top Gainers requires the Studio browser')
  const response = await sessionFetch(gainers)
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Glassnode Studio Top Gainers unavailable')
  }
  const data: unknown = await response.json()
  if (!Array.isArray(data) || !data.length) throw new Error('Invalid Glassnode Studio Top Gainers response')
  const seen = new Set<string>()
  return data.slice(0, 8).map((entry, index) => {
    const row: unknown = entry
    if (!row || typeof row !== 'object' || !('assetId' in row) || !('change' in row)) throw new Error('Invalid Glassnode Top Gainers entry')
    const id = row.assetId
    const change = row.change
    if (typeof id !== 'string' || !/^[A-Za-z\d._-]{1,50}$/.test(id) || typeof change !== 'number'
      || !Number.isFinite(change) || seen.has(id)) throw new Error('Invalid Glassnode Top Gainers entry')
    seen.add(id)
    const url = new URL('/dashboards/asset-overview', studio)
    url.searchParams.set('a', id)
    return { id, title: id, url: url.href, summary: `Top Gainers - Large · 24h · #${index + 1} · ${percentage.format(change)}` }
  })
}

/** Glassnode Studio's account-scoped 24-hour large-cap asset movement ranking. */
export const glassnodeStudioGainers = defineFeedSource('Glassnode', studio, {
  F4: {
    driver: 'local', browser: true, authentication: 'required', origin: studioHome,
    authPage: actor, networkOrigins: [api], maxRequests: 1, args: {}, read,
  },
}, { loginUrl: studioHome })
