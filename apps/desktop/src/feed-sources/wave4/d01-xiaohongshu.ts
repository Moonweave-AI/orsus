/** Read Xiaohongshu creator posts and the connected account's saved and viewed notes. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capture, date, list, record, text } from './d01-transport.ts'

const origin = 'https://www.xiaohongshu.com'
const api = 'https://edith.xiaohongshu.com'
const idPattern = /^[a-f0-9]{24}$/i
const contextPattern = /^[A-Za-z0-9_=-]{1,512}$/
const mutualPageSize = 200

function successful(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload.code === -100 || payload.code === -101) throw new FeedAuthRequiredError()
  if (payload.success !== true || payload.code !== 0) throw new Error('Xiaohongshu rejected the note request')
  return record(payload.data)
}

function notePage(data: Record<string, unknown>, label: string): readonly unknown[] {
  const notes = list(data.notes, label)
  if (typeof data.has_more !== 'boolean' || data.has_more && !notes.length) throw new Error(`Invalid ${label} page`)
  return notes.slice(0, 30)
}

function noteRow(note: Record<string, unknown>, source: 'pc_user' | 'pc_history' | '' = 'pc_user') {
  const id = text(note.note_id)
  const token = text(note.xsec_token)
  if (!idPattern.test(id) || !contextPattern.test(token)) throw new Error('Invalid Xiaohongshu note')
  const url = new URL('/explore/' + id, origin)
  url.search = new URLSearchParams({ xsec_token: token, xsec_source: source }).toString()
  return { id, title: text(note.display_title) || id, url: url.href }
}

async function creatorNotes(page: IPage | null, id: string) {
  const path = '/user/profile/' + id
  const payload = await capture(page, {
    origin: api, path: '/api/sns/web/v1/user_posted', method: 'GET',
    matches: url => url.searchParams.get('user_id') === id && (url.searchParams.get('cursor') ?? '') === '',
  }, async (active) => { await active.goto(origin + path) }, async active => active.evaluate(() =>
    location.origin === 'https://www.xiaohongshu.com' && /^\/(?:login|website-login\/error)\/?$/.test(location.pathname)))
  const notes = notePage(successful(payload), 'Xiaohongshu published notes')
  return notes.map((value) => {
    const note = record(value)
    if (text(record(note.user).user_id).toLowerCase() !== id) throw new Error('Xiaohongshu returned a different creator')
    const timestamp = note.time
    const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp >= 1e12 ? date(timestamp, 1) : undefined
    return { ...noteRow(note), publishedAt }
  })
}

/** Capture the first page of notes published by the selected profile. */
export const readXiaohongshuCreator: LocalFeedReader = async ({ page, args }) => {
  const id = text(args.id).toLowerCase()
  if (!idPattern.test(id)) throw new Error('Invalid Xiaohongshu creator')
  const notes = await creatorNotes(page, id)
  if (!notes.length) throw new Error('Xiaohongshu did not return readable creator notes')
  return notes
}

async function connectedUser(page: IPage | null): Promise<string> {
  const payload = await capture(page, {
    origin: api, path: '/api/sns/web/v2/user/me', method: 'GET',
  }, async (active) => { await active.goto(origin + '/explore') })
  const account = successful(payload)
  const id = text(account.user_id)
  if (account.guest === true) throw new FeedAuthRequiredError()
  if (account.guest !== false || !idPattern.test(id)) throw new Error('Xiaohongshu did not identify the connected account')
  return id.toLowerCase()
}

/** Read recent first-page notes from the connected user's paginated Web chat mutual follows. */
export const readXiaohongshuMutualUpdates: LocalFeedReader = async ({ page }) => {
  const actor = await connectedUser(page)
  const creators = new Set<string>()
  let expectedPage = 1
  await capture(page, {
    origin: api, path: '/api/im/web/users/following/all', method: 'GET',
    matches: url => url.searchParams.get('size') === String(mutualPageSize),
    acceptResponse(payload, url) {
      if (url.searchParams.get('page') !== String(expectedPage)) throw new Error('Incomplete Xiaohongshu mutual follow pages')
      const roster = successful(payload)
      const users = list(roster.followUserDTOList ?? roster.follow_user_dto_list, 'Xiaohongshu mutual follows')
      if (users.length > mutualPageSize) throw new Error('Invalid Xiaohongshu mutual follow page')
      for (const entry of users) {
        const user = record(entry)
        if (user.status !== 1) continue
        const id = text(user.userId ?? user.user_id).toLowerCase()
        if (!idPattern.test(id) || id === actor) throw new Error('Invalid Xiaohongshu mutual follow')
        creators.add(id)
      }
      expectedPage++
      return users.length < mutualPageSize
    },
  }, async (active) => { await active.goto(origin + '/chat') })
  const items = new Map<string, Awaited<ReturnType<typeof creatorNotes>>[number]>()
  for (const id of creators) {
    for (const note of await creatorNotes(page, id)) items.set(note.id, note)
  }
  if (await connectedUser(page) !== actor) throw new FeedAuthRequiredError()
  const result = [...items.values()]
  if (result.length && !result.some(note => note.publishedAt)) throw new Error('Xiaohongshu mutual updates have no publication times')
  return result.sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, 30)
}

/** Read the hydrated recommendation cards while the provider verifies the saved account. */
export const readXiaohongshuRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Xiaohongshu recommendations require a platform window')
  const actor = await connectedUser(page)
  await page.wait({ time: 2 })
  const result: unknown = await page.evaluate(() => {
    if (location.origin !== 'https://www.xiaohongshu.com' || location.pathname !== '/explore') return null
    const get = (object: unknown, key: string): unknown => object && typeof object === 'object' ? Reflect.get(object, key) : undefined
    const application = get(document.querySelector('#app'), '__vue_app__')
    const pinia = get(get(get(application, 'config'), 'globalProperties'), '$pinia')
    const stores = get(pinia, '_s')
    const feeds = get(stores instanceof Map ? stores.get('feed') : undefined, 'feeds')
    if (!Array.isArray(feeds)) return null
    return feeds.slice(0, 20).map(entry => ({
      note_id: get(entry, 'id'), xsec_token: get(entry, 'xsecToken'), display_title: get(get(entry, 'noteCard'), 'displayTitle'),
    }))
  })
  const notes = list(result, 'Xiaohongshu recommendations')
  if (!notes.length) throw new Error('Xiaohongshu recommendations are unavailable')
  if (await connectedUser(page) !== actor) throw new FeedAuthRequiredError()
  return notes.map(value => noteRow(record(value), ''))
}

async function savedNotes(page: IPage | null, id: string) {
  const profile = new URL('/user/profile/' + id, origin)
  profile.search = new URLSearchParams({ tab: 'fav', subTab: 'note' }).toString()
  const payload = await capture(page, {
    origin: api, path: '/api/sns/web/v2/note/collect/page', method: 'GET',
    matches: url => url.searchParams.get('user_id') === id && (url.searchParams.get('cursor') ?? '') === '',
  }, async (active) => { await active.goto(profile.href) })
  return notePage(successful(payload), 'Xiaohongshu saved notes').map(value => noteRow(record(value)))
}

async function viewedNotes(page: IPage | null, id: string) {
  let payload: Record<string, unknown>
  try {
    payload = await capture(page, {
      origin: api, path: '/api/sns/web/v1/common/dual_feed', method: 'GET',
      matches: url => url.searchParams.get('scene') === 'browse_history'
        && (url.searchParams.get('cursor_score') ?? '') === '' && url.searchParams.get('note_index') === '0'
        && !url.searchParams.has('search_key'),
    }, async (active) => { await active.goto(origin + '/user/profile/' + id + '?tab=browseHistory') })
  } catch (error) {
    if (!page || error instanceof FeedAuthRequiredError) throw error
    // The platform only offers the history tab to accounts in its rollout.
    const tabUnavailable = await page.evaluate((actor: string) => {
      if (location.origin !== 'https://www.xiaohongshu.com' || location.pathname !== '/user/profile/' + actor) return false
      const get = (value: unknown, key: string): unknown =>
        value && typeof value === 'object' ? Reflect.get(value, key) : undefined
      const application = get(document.querySelector('#app'), '__vue_app__')
      const pinia = get(get(get(application, 'config'), 'globalProperties'), '$pinia')
      const stores = get(pinia, '_s')
      const user: unknown = stores instanceof Map ? stores.get('user') : undefined
      const tabs = get(user, 'userPageTabs')
      return get(user, 'loggedIn') === true && get(user, 'isOwnPage') === true
        && get(user, 'visitTargetUserId') === actor && get(user, 'userFetchingStatus') === 'resolved'
        && Array.isArray(tabs) && tabs.some(tab => get(tab, 'query') === 'note')
        && !tabs.some(tab => get(tab, 'query') === 'browseHistory')
    }, id)
    if (tabUnavailable) return []
    throw error
  }
  const history = successful(payload)
  if (record(history.result).success === false) throw new Error('Xiaohongshu rejected the viewing history request')
  return list(history.data, 'Xiaohongshu viewed notes').slice(0, 30).map((value) => {
    const note = record(value)
    const card = record(note.note_card ?? note.noteCard)
    return noteRow({
      note_id: note.id,
      xsec_token: note.xsec_token ?? note.xsecToken,
      display_title: card.display_title ?? card.displayTitle ?? note.title,
    }, 'pc_history')
  })
}

/** Read recent saved and viewed notes from the same connected account. */
export const readXiaohongshuPersonal: LocalFeedReader = async ({ page }) => {
  const id = await connectedUser(page)
  const saved = await savedNotes(page, id)
  const viewed = await viewedNotes(page, id)
  if (id !== await connectedUser(page)) throw new FeedAuthRequiredError()
  const items = new Map<string, (typeof saved)[number]>()
  for (let index = 0; index < Math.max(saved.length, viewed.length) && items.size < 30; index++) {
    for (const note of [saved[index], viewed[index]]) {
      if (note && !items.has(note.id)) items.set(note.id, note)
      if (items.size === 30) break
    }
  }
  return [...items.values()]
}
