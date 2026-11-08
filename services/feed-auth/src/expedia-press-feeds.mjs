/** Official Expedia Group investor press releases from its licensed Q4 Studio feed. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem, workspaceUrl } from './workspace-request.mjs'

const ORIGIN = 'https://ir.expediagroup.com'
const RELEASES = ORIGIN + '/feed/PressRelease.svc/GetPressReleaseList'
const RELEASE_PATH = /^\/news-and-events\/news\/news-details\/20[0-9]{2}\/[A-Za-z0-9_-]{1,300}\/default\.aspx$/i
const LIMIT = 20

function publicationDate(value) {
  const match = typeof value === 'string' && /^\/Date\(([1-9]\d{11,12})(?:[+-]\d{4})?\)\/$/.exec(value)
  return match ? new Date(Number(match[1])).toISOString() : undefined
}

/** Return the current Expedia Group newsroom's headline metadata without embedded press bodies.
 * @param {object} env - Publisher-approved Q4 Studio application key.
 * @param {typeof fetch} upstream - Bounded broker transport with redirects blocked.
 * @returns {Promise<object[]>} Up to 20 native press releases.
 */
export async function readExpediaPress(env, upstream) {
  const key = env.FEED_EXPEDIA_Q4_API_KEY
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/.test(key)) throw new Response(null, { status: 503 })
  const url = workspaceUrl(RELEASES, {
    apiKey: key, languageId: '1', pageNumber: '0', pageSize: String(LIMIT), bodyType: '0', includeTags: 'false',
  })
  const response = await upstream(url, { headers: { accept: 'application/json' }, redirect: 'error' })
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retry = status === 429 && response.headers.get('retry-after')
    await response.body?.cancel().catch(error => {
      void error // Keep the provider's failure status.
    })
    throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
  }
  const result = await readWorkspaceJson(response)
  const rows = result?.GetPressReleaseListResult
  if (!Array.isArray(rows) || rows.length > LIMIT) throw invalidWorkspaceResponse()
  const items = new Map()
  for (const row of rows) {
    if (row?.ExcludeFromLatest === true) continue
    const id = row?.PressReleaseId
    const link = typeof row?.LinkToDetailPage === 'string' && URL.parse(row.LinkToDetailPage, ORIGIN)
    const date = publicationDate(row?.PressReleaseDate)
    if (!Number.isSafeInteger(id) || id <= 0 || row?.LanguageId !== 1 || !link
      || link.origin !== ORIGIN || link.username || link.password || link.search || link.hash
      || !RELEASE_PATH.test(link.pathname) || !date) throw invalidWorkspaceResponse()
    if (!items.has(id)) items.set(id, workspaceItem(String(id), row.Headline, link.href, date))
  }
  return [...items.values()]
}
