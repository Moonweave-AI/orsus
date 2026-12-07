/** ModelScope's authenticated Follow tab from the mobile community client. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const modelscope = 'https://modelscope.cn'
const accountPath = '/api/v1/users/login/info'
const resourceName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const updateActions = new Set(['create', 'update', 'publish', 'online', 'comment'])

/** The first-party ModelScope login page. */
export const modelscopeLogin = `${modelscope}/login`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function readModelScope(fetcher: typeof fetch, url: URL): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`ModelScope returned HTTP ${response.status}`)
  const body = record(await response.json())
  const data = record(body?.Data)
  if (body?.Code !== 200 || body.Message !== 'success' || !data) throw new Error('Invalid ModelScope feed response')
  return data
}

async function account(fetcher: typeof fetch): Promise<string> {
  const name = text((await readModelScope(fetcher, new URL(accountPath, modelscope))).Name)
  if (!name || !resourceName.test(name)) throw new FeedAuthRequiredError()
  return name
}

function updateItem(value: unknown): ParsedFeedItem | undefined {
  const row = record(value)
  if (!row) return undefined
  const kind = row.OpObjType
  if (kind !== 'model' && kind !== 'dataset' && kind !== 'studio' && kind !== 'article') return undefined
  const actions = row.FeedActions
  if (!Array.isArray(actions) || !actions.some(action => updateActions.has(String(record(action)?.OpType)))) return undefined
  const info = record(row.ObjInfo)
  const timeId = typeof row.TimeId === 'number' && Number.isSafeInteger(row.TimeId) ? String(row.TimeId) : text(row.TimeId)
  if (!info || !timeId || !/^[A-Za-z0-9_-]{1,80}$/.test(timeId)) throw new Error('Invalid ModelScope update identity')
  const time = /^\d{13}$/.test(timeId) ? new Date(Number(timeId)).toISOString() : undefined
  if (kind === 'article') {
    const article = /^[A-Za-z0-9_-]{1,64}\/([1-9]\d{0,11})$/.exec(text(row.OpObjName) ?? '')?.[1]
    const title = text(info.Title)
    if (!article || !title) throw new Error('Invalid ModelScope article update')
    const summary = text(info.Desc)
    return { id: `article:${article}:${timeId}`, title, url: `${modelscope}/headlines/article/${article}`,
      ...(time && { publishedAt: time }), ...(summary && { summary }) }
  }
  const name = text(info.Name)
  const namespace = text(kind === 'dataset' ? info.Namespace : kind === 'studio' ? text(info.Path)?.split('/')[1] : info.Path)
  if (!name || !namespace || !resourceName.test(name) || !resourceName.test(namespace)) throw new Error('Invalid ModelScope resource update')
  const title = text(info.ChineseName) ?? name
  const summary = text(info.Description)
  return { id: `${kind}:${namespace}/${name}:${timeId}`, title, url: `${modelscope}/${kind}s/${namespace}/${name}`,
    ...(time && { publishedAt: time }), ...(summary && { summary }) }
}

const readFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await account(sessionFetch)
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 1; page <= 2; page++) {
    const url = new URL('/api/v1/feeds', modelscope)
    url.search = new URLSearchParams({ PageNumber: String(page), PageSize: '10', FeedType: 'follow' }).toString()
    const data = await readModelScope(sessionFetch, url)
    const rows = data.Feeds ?? (data.TotalCount === 0 ? [] : undefined)
    if (!Array.isArray(rows) || rows.length > 10) throw new Error('Invalid ModelScope followed update list')
    for (const row of rows) {
      const item = updateItem(row)
      if (item && !items.has(item.id)) items.set(item.id, item)
    }
    if (rows.length < 10) break
  }
  if (await account(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

/** Model, dataset, studio and article updates from ModelScope's native followed-content feed. */
export const modelscopeFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${modelscope}/`,
  authCookies: { url: `${modelscope}${accountPath}`, names: ['csrf_session'], verifyActor: account },
  networkOrigins: [modelscope], maxRequests: 4, read: readFollowing,
}
