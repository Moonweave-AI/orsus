/** Read the active Notion account's Library Favorites and Recents from the saved app session. */
import { createHash } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://app.notion.com'
const ACTOR_PATH = '/api/v3/getSpaces'
const RECORDS_PATH = '/api/v3/getRecordValues'
const RECENTS_PATH = '/api/v3/getRecentPageVisits'
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const WORKSPACE_LIMIT = 4
const ITEM_LIMIT = 20
const RETAINED_PER_KIND = 15
const READ_ROLES = new Set(['reader', 'comment_only', 'read_and_write', 'editor', 'read_and_write_without_sharing'])
type JsonObject = Record<string, unknown>

function object(value: unknown): JsonObject | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
}

function id(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : undefined
}

function record(entry: unknown, expectedId: string, wrapped = false): JsonObject | undefined {
  const wrapper = object(entry)
  const row = wrapped ? object(wrapper?.value) : wrapper
  const value = object(row?.value)
  return typeof row?.role === 'string' && READ_ROLES.has(row.role) && id(value?.id) === expectedId ? value : undefined
}

function mapRecord(map: JsonObject, table: string, expectedId: string): JsonObject | undefined {
  return record(object(map[table])?.[expectedId], expectedId, map.__version__ === 3)
}

async function request(
  sessionFetch: typeof fetch,
  origin: string,
  path: string,
  body: object,
  userId?: string,
  spaceId?: string,
): Promise<unknown> {
  const response = await sessionFetch(new URL(path, origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json',
      ...(userId && { 'x-notion-active-user-header': userId }),
      ...(spaceId && { 'x-notion-space-id': spaceId }),
    },
    body: JSON.stringify(body),
  })
  return readJson(response)
}

async function readJson(response: Response): Promise<unknown> {
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Notion Library request failed')
  return response.json()
}

function accountMaps(value: unknown): Map<string, JsonObject> {
  const payload = object(value)
  if (!payload) throw new Error('Invalid Notion account response')
  const users = object(payload.users) ?? payload
  const maps = new Map<string, JsonObject>()
  for (const [key, value] of Object.entries(users)) {
    const userId = id(key)
    const map = object(value)
    if (userId && map && mapRecord(map, 'notion_user', userId)) maps.set(userId, map)
  }
  if (!maps.size) throw new FeedAuthRequiredError()
  return maps
}

const verifyNotionActor: FeedActorVerifier = async (sessionFetch, origin) => {
  const response = await sessionFetch(new URL(ACTOR_PATH, origin), { method: 'POST' })
  const accounts = [...accountMaps(await readJson(response)).keys()].sort()
  return createHash('sha256').update(JSON.stringify(accounts)).digest('hex')
}

async function activeUser(page: IPage): Promise<string> {
  const selected = await page.evaluate((origin) => {
    if (location.origin !== origin) return null
    const key = 'notion_user_id='
    return document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(key))?.slice(key.length) ?? null
  }, ORIGIN)
  const userId = id(selected)
  if (!userId) throw new FeedAuthRequiredError()
  return userId
}

interface WorkspaceView {
  id: string
  spaceId: string
}

function viewPointers(map: JsonObject, root: JsonObject): WorkspaceView[] {
  const pointers = root.space_view_pointers ?? root.space_views ?? []
  if (!Array.isArray(pointers)) throw new Error('Invalid Notion workspace list')
  const workspaces = new Map<string, WorkspaceView>()
  for (const raw of pointers) {
    const pointer = object(raw)
    const viewId = id(pointer?.id ?? raw)
    if (!viewId) throw new Error('Invalid Notion workspace view')
    const spaceId = id(pointer?.spaceId ?? mapRecord(map, 'space_view', viewId)?.space_id)
    if (!spaceId) throw new Error('Invalid Notion workspace identifier')
    if (!workspaces.has(spaceId)) workspaces.set(spaceId, { id: viewId, spaceId })
  }
  return [...workspaces.values()].slice(0, WORKSPACE_LIMIT)
}

async function records(
  sessionFetch: typeof fetch,
  userId: string,
  spaceId: string | undefined,
  table: 'user_root' | 'space_view' | 'block',
  ids: readonly string[],
): Promise<(JsonObject | undefined)[]> {
  if (!ids.length) return []
  const body = object(await request(sessionFetch, ORIGIN, RECORDS_PATH,
    { requests: ids.map(id => ({ table, id, ...(spaceId && { spaceId }) })) }, userId, spaceId))
  if (!Array.isArray(body?.results) || body.results.length !== ids.length) throw new Error('Invalid Notion record response')
  const rows: unknown[] = body.results
  return ids.map((id, index) => record(rows[index], id))
}

async function favorites(sessionFetch: typeof fetch, map: JsonObject, userId: string, view: WorkspaceView): Promise<string[]> {
  const row = mapRecord(map, 'space_view', view.id)
    ?? (await records(sessionFetch, userId, view.spaceId, 'space_view', [view.id]))[0]
  if (!row || id(row.space_id) !== view.spaceId || row.alive === false
    || (row.parent_id !== undefined && id(row.parent_id) !== userId)) throw new Error('Invalid Notion workspace view')
  const pages = row.bookmarked_pages ?? []
  if (!Array.isArray(pages)) throw new Error('Invalid Notion Favorites')
  return [...new Set(pages.slice(0, ITEM_LIMIT).map((value) => {
    const pageId = id(value)
    if (!pageId) throw new Error('Invalid Notion favorite identifier')
    return pageId
  }))]
}

async function recents(sessionFetch: typeof fetch, userId: string, spaceId: string): Promise<Map<string, number>> {
  const response = object(await request(sessionFetch, ORIGIN, RECENTS_PATH,
    { spaceId, limit: ITEM_LIMIT, beforeTimestamp: Date.now() }, userId, spaceId))
  if (!Array.isArray(response?.pages)) throw new Error('Invalid Notion Recents')
  const visits = new Map<string, number>()
  for (const raw of response.pages.slice(0, ITEM_LIMIT)) {
    const visit = object(raw)
    const pageId = id(visit?.id)
    const visitedAt = visit?.visitedAt
    if (!pageId || typeof visitedAt !== 'number' || !Number.isSafeInteger(visitedAt) || visitedAt <= 0 || visitedAt > 8.64e15) {
      throw new Error('Invalid Notion page visit')
    }
    visits.set(pageId, Math.max(visits.get(pageId) ?? 0, visitedAt))
  }
  return visits
}

function titleOf(block: JsonObject, fallback: string): string {
  const spans = object(block.properties)?.title
  if (!Array.isArray(spans)) return fallback
  return spans.flatMap(span => Array.isArray(span) && typeof span[0] === 'string' ? [span[0]] : []).join('').trim().slice(0, 512) || fallback
}

async function libraryEntries(sessionFetch: typeof fetch, map: JsonObject, userId: string, view: WorkspaceView) {
  const [saved, viewed] = await Promise.all([favorites(sessionFetch, map, userId, view), recents(sessionFetch, userId, view.spaceId)])
  const ids = [...new Set([...saved, ...viewed.keys()])]
  const rows = await records(sessionFetch, userId, view.spaceId, 'block', ids)
  const pages = new Map(ids.flatMap((pageId, index) => {
    const row = rows[index]
    if (!row || row.alive !== true || id(row.space_id) !== view.spaceId
      || (row.type !== 'page' && row.type !== 'collection_view_page')) return []
    const url = new URL('/' + pageId.replaceAll('-', ''), ORIGIN).href
    return [[pageId, { title: titleOf(row, url), url }] as const]
  }))
  const savedItems = saved.flatMap((pageId) => {
    const page = pages.get(pageId)
    return page ? [{ ...page, id: `favorite:${view.spaceId}:${pageId}`, summary: 'Notion Favorites' }] : []
  })
  const viewedItems = [...viewed].flatMap(([pageId, visitedAt]) => {
    const page = pages.get(pageId)
    return page ? [{ ...page, id: `recent:${view.spaceId}:${pageId}`, summary: 'Notion Recents', publishedAt: new Date(visitedAt).toISOString() }] : []
  })
  return { savedItems, viewedItems }
}

const readLibrary: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Notion Library requires a browser session')
  const userId = await activeUser(page)
  const map = accountMaps(await request(sessionFetch, ORIGIN, ACTOR_PATH, {})).get(userId)
  if (!map) throw new FeedAuthRequiredError()
  const root = mapRecord(map, 'user_root', userId) ?? (await records(sessionFetch, userId, undefined, 'user_root', [userId]))[0]
  if (!root) throw new FeedAuthRequiredError()
  const views = viewPointers(map, root)
  const rows = await Promise.all(views.map(view => libraryEntries(sessionFetch, map, userId, view)))
  if (await activeUser(page) !== userId || !accountMaps(await request(sessionFetch, ORIGIN, ACTOR_PATH, {})).has(userId)) {
    throw new FeedAuthRequiredError()
  }
  return [
    ...rows.flatMap(row => row.savedItems).slice(0, RETAINED_PER_KIND),
    ...rows.flatMap(row => row.viewedItems)
      .sort((left, right) => right.publishedAt.localeCompare(left.publishedAt)).slice(0, RETAINED_PER_KIND),
  ]
}

/** Notion Library uses the app's saved account independently of the database integration grant. */
export const notionLibraryFeeds = [defineFeedSource('Notion数据库更新', ORIGIN, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {},
    // An inert same-origin document avoids adding a workspace page to Recents during collection.
    origin: `${ORIGIN}/robots.txt`,
    authCookies: { url: ORIGIN, names: ['token_v2', 'notion_user_id'], verifyActor: verifyNotionActor, actorPostPath: ACTOR_PATH },
    maxRequests: 3 + WORKSPACE_LIMIT * 3,
    read: readLibrary,
  },
}, { loginUrl: `${ORIGIN}/login` })]
