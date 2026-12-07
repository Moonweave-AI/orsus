/** Account-scoped updates from Datawhale's contributor Arena. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const contributor = 'https://contributor.datawhale.cn'
const storageKey = 'access_token'

/** The contributor platform login page for the project activity feed. */
export const datawhaleContributorLogin = `${contributor}/login`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function id(value: unknown): string | undefined {
  const identity = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : text(value)
  return identity && /^[1-9]\d{0,11}$/.test(identity) ? identity : undefined
}

function projectActivities(value: unknown): readonly ParsedFeedItem[] {
  if (!Array.isArray(value)) throw new Error('Invalid Datawhale project activity feed')
  const items = new Map<string, ParsedFeedItem>()
  for (const raw of value) {
    const event = record(raw)
    const project = record(event?.project)
    if (!event || !project || typeof project.is_followed !== 'boolean' || typeof project.is_joined !== 'boolean') {
      throw new Error('Invalid Datawhale project activity membership')
    }
    if (!project.is_followed && !project.is_joined) continue
    const projectId = id(project.id)
    const eventId = id(event.id) ?? text(event.id)
    const title = text(event.title) ?? text(project.title)
    const createdAt = text(event.created_at)
    if (!projectId || !eventId || !/^[A-Za-z0-9:_-]{1,80}$/.test(eventId)
      || !title || !createdAt || !Number.isFinite(Date.parse(createdAt))) {
      throw new Error('Invalid Datawhale project activity entry')
    }
    const url = project.project_status === 'prepublished' && !project.is_joined
      ? `${contributor}/arena?project=${projectId}` : `${contributor}/arena/builds/${projectId}`
    const summary = text(event.detail)
    const itemId = `project:${projectId}:${eventId}`
    if (!items.has(itemId)) items.set(itemId, {
      id: itemId, title, url, publishedAt: new Date(createdAt).toISOString(), ...(summary && { summary }),
    })
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, 20)
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const token = await page.evaluate(({ origin, key }) =>
    location.origin === origin ? localStorage.getItem(key) : null, { origin: contributor, key: storageKey })
  if (!token || !/^[A-Za-z0-9._~+/-]{1,4096}={0,2}$/.test(token)) throw new FeedAuthRequiredError()
  const get = async (path: '/api/v1/users/me' | '/api/v1/arena/feed'): Promise<unknown> => {
    const response = await sessionFetch(new URL(path, contributor), {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    })
    if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Datawhale returned HTTP ${response.status}`)
    return response.json()
  }
  const account = id(record(await get('/api/v1/users/me'))?.id)
  if (!account) throw new FeedAuthRequiredError()
  const items = projectActivities(await get('/api/v1/arena/feed'))
  if (id(record(await get('/api/v1/users/me'))?.id) !== account) throw new FeedAuthRequiredError()
  return items
}

/** Native Arena updates for projects the current account follows or has joined. */
export const datawhaleFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${contributor}/arena`,
  authStorage: { origin: contributor, names: [storageKey] }, networkOrigins: [contributor], maxRequests: 3,
  read: readFollowing,
}
