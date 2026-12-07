/** Latest updates displayed for subscribed DeepShare course columns. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const courses = 'https://ai.deepshare.net'
const tenant = 'appuaAoe86p4947'
const accountPath = '/auth/get_user_info'
const purchasesPath = '/api/xe.shop.purchased.get/1.0.0'
const pageSize = 30

/** The course portal sign-in page with the subscription area as its return target. */
export const deepShareCourseLogin = `${courses}/login?redirect_url=${encodeURIComponent(`${courses}/bought`)}`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function courseData(fetcher: typeof fetch, path: string, params: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const url = new URL(path, courses)
  url.search = new URLSearchParams({ ...params, app_id: tenant }).toString()
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`DeepShare course portal returned HTTP ${response.status}`)
  const body = record(await response.json())
  if (body?.code === 8504) throw new FeedAuthRequiredError()
  const data = record(body?.data)
  if (body?.code !== 0 || !data) throw new Error('Invalid DeepShare course portal response')
  return data
}

async function account(fetcher: typeof fetch): Promise<string> {
  const data = await courseData(fetcher, accountPath)
  const id = text(record(data.user_info)?.user_id)
  if (data.app_id !== tenant || !id || !/^[A-Za-z0-9_-]{3,120}$/.test(id)) throw new FeedAuthRequiredError()
  return id
}

function courseUpdate(value: unknown): ParsedFeedItem | undefined {
  const item = record(value)
  if (item?.resource_type !== 6 && item?.resource_type !== 8) return undefined
  if (item.app_id !== undefined && item.app_id !== tenant) throw new Error('Mismatched DeepShare course tenant')
  const latest = text(record(item.recent_info)?.title)
  if (!latest) return undefined
  const id = text(item.resource_id)
  const name = text(item.purchase_name)
  if (!id || !/^p_[A-Za-z0-9_]{6,80}$/.test(id) || !name) throw new Error('Invalid DeepShare course update')
  return { id: `course:${id}`, title: `${name} · ${latest}`, url: `${courses}/detail/${id}/${item.resource_type}` }
}

const readSubscriptions: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await account(sessionFetch)
  const items = new Map<string, ParsedFeedItem>()
  for (let page = 1; page <= 2; page++) {
    const data = await courseData(sessionFetch, purchasesPath, { page_index: String(page), page_size: String(pageSize) })
    if (!Array.isArray(data.list) || data.list.length > pageSize || typeof data.count !== 'number' || !Number.isSafeInteger(data.count)
      || data.count < (page - 1) * pageSize + data.list.length) throw new Error('Invalid DeepShare subscription list')
    for (const value of data.list) {
      const update = courseUpdate(value)
      if (update && !items.has(update.id)) items.set(update.id, update)
    }
    if (data.count <= page * pageSize) break
    if (data.list.length !== pageSize) throw new Error('Incomplete DeepShare subscription list')
  }
  if (await account(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

/** The latest visible release title per subscribed column, scoped to the connected course account. */
export const deepShareSubscriptions: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${courses}/`,
  authCookies: { url: `${courses}${accountPath}`, names: ['pc_user_key'], verifyActor: account },
  networkOrigins: [courses], maxRequests: 4, read: readSubscriptions,
}
