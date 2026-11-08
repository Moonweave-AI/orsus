/** GETTR Following posts from the platform's own authenticated browser request. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture, date, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://gettr.com'
const SESSION = 'LS_SESSION_INFO'
const USER = /^[A-Za-z0-9_]{2,32}$/
const POST = /^p[a-z0-9]{1,31}$/

function owner(page: IPage): Promise<string | null> {
  return page.evaluate(({ origin, key }) => {
    if (location.origin !== origin) return null
    const value = localStorage.getItem(key)
    if (!value) return null
    const payload: unknown = JSON.parse(value)
    if (payload === null || typeof payload !== 'object' || !('authenticated' in payload) || payload.authenticated !== true
      || !('userinfo' in payload) || payload.userinfo === null || typeof payload.userinfo !== 'object' || !('_id' in payload.userinfo)) return null
    return typeof payload.userinfo._id === 'string' ? payload.userinfo._id : null
  }, { origin: ORIGIN, key: SESSION })
}

const readFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing GETTR session')
  const account = await owner(page)
  if (!account || !USER.test(account)) throw new FeedAuthRequiredError()
  const result = await capture(page, {
    origin: ORIGIN, path: `/api/u/user/${account}/timeline`, method: 'GET',
    matches: url => url.searchParams.get('offset') === '0' && url.searchParams.get('incl')?.split('|').includes('posts') === true,
  }, browser => browser.goto(`${ORIGIN}/following`), async browser => await owner(browser) === null)
  const active = await owner(page)
  if (active !== account) throw new FeedAuthRequiredError()
  const error = record(result.error)
  if (error.code === 'E_AUTH' || error.code === 'E_BAD_TOKEN') throw new FeedAuthRequiredError()
  if (result.rc !== 'OK') throw new Error('GETTR Following unavailable')
  const envelope = record(result.result)
  const timeline = record(envelope.data)
  const posts = record(record(envelope.aux).post)
  const seen = new Set<string>()
  return list(timeline.list, 'GETTR Following posts').flatMap((value) => {
    const row = record(value)
    const action = record(row.activity)
    const id = text(action.pstid)
    if (!POST.test(id) || seen.has(id) || action.tgt_type !== 'post' || action.tgt_id !== id
      || (action.action !== 'pub_pst' && action.action !== 'shares_pst')) return []
    const post = record(posts[id])
    const author = text(post.uid)
    if (post._id !== id || !USER.test(author) || author !== action.uid) return []
    const content = text(post.txt)
    const publishedAt = date(row.cdate, 1)
    const title = content.split(/\r?\n/, 1)[0]?.slice(0, 512) || `@${author}`
    seen.add(id)
    return [{ id, title, url: `${ORIGIN}/post/${id}`, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
  }).slice(0, 20)
}

/** Read and retain the first page of posts from the signed-in account's Following tab. */
export const gettrFollowing: OpenCliFeedDescriptor = defineFeedSource('GETTR', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: ORIGIN,
    authStorage: { origin: ORIGIN, names: [SESSION] }, read: readFollowing,
  },
}, { loginUrl: `${ORIGIN}/login` })
