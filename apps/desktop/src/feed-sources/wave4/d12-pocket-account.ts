/** Pocket Casts account reads through the saved Web Player session. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://pocketcasts.com'
const PLAYER = `${ORIGIN}/play`
const CAP = 15
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const READ_TIMEOUT_MS = 8_000

type Item = { id: string; title: string; url: string; summary: string; publishedAt?: string }
type Result = { kind: 'actor'; key: string } | { kind: 'items'; items: Item[] } | { kind: 'sign-in' }
type Flow = 'F2' | 'F5' | 'F6'
type Mode = 'actor' | Flow

async function webRead(page: Pick<IPage, 'evaluate'>, mode: Mode): Promise<Result> {
  return page.evaluate(async ({ mode, origin, limit, maxBytes, timeout }): Promise<Result> => {
    if (location.origin !== origin) return { kind: 'sign-in' }
    const api = 'https://api.pocketcasts.com'
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
    function obj(value: unknown): Record<string, unknown> | undefined {
      if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value))
    }
    function token(): string | undefined {
      const cookie = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith('auth='))?.slice(5)
      if (!cookie || cookie.length > 32_768) return
      try {
        const info = obj(JSON.parse(decodeURIComponent(cookie)))
        const value = info?.accessToken
        if (typeof value === 'string' && /^[A-Za-z0-9._~+/=-]{1,8192}$/.test(value)
          && (info?.tokenType === undefined || typeof info.tokenType === 'string' && info.tokenType.toLowerCase() === 'bearer')) return value
      } catch (error) {
        void error
      }
    }
    const access = token()
    if (!access) return { kind: 'sign-in' }
    const signal = AbortSignal.timeout(timeout)
    type Route = '/subscription/status' | '/user/podcast/list' | '/user/new_releases' | '/user/starred' | '/user/history'
    type Collection = 'followed' | 'new' | 'starred' | 'history'
    const signedOut = new Error('Pocket Casts session signed out')
    async function get(route: Route): Promise<Record<string, unknown>> {
      const status = route === '/subscription/status'
      const body = route === '/user/podcast/list' ? '{"v":1}' : undefined
      const response = await fetch(api + route, {
        method: status ? 'GET' : 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
        headers: { authorization: `Bearer ${access}`, accept: 'application/json', ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw signedOut
        throw new Error('Pocket Casts request rejected')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Pocket Casts response')
      const decoder = new TextDecoder()
      let bytes = 0
      let text = ''
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          bytes += part.value.byteLength
          if (bytes > maxBytes) throw new Error('Pocket Casts response exceeded the read limit')
          text += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const data = obj(JSON.parse(text + decoder.decode()))
      if (!data) throw new Error('Invalid Pocket Casts response')
      return data
    }
    async function verify(): Promise<void> {
      const { paid } = await get('/subscription/status')
      if (paid !== 0 && paid !== 1 && typeof paid !== 'boolean') throw new Error('Invalid Pocket Casts account')
      if (token() !== access) throw signedOut
    }
    function rows(value: unknown, kind: Collection): Item[] {
      if (!Array.isArray(value)) throw new Error('Invalid Pocket Casts collection')
      const items = new Map<string, Item>()
      for (const raw of value.slice(0, 100)) {
        const row = obj(raw)
        const rowId = row?.uuid
        const title = typeof row?.title === 'string' ? row.title.trim().slice(0, 512) : ''
        const podcastId = kind === 'followed' ? rowId : row?.podcastUuid ?? row?.podcast_uuid
        if (typeof rowId !== 'string' || !uuid.test(rowId) || !title || typeof podcastId !== 'string' || !uuid.test(podcastId)) continue
        if (row?.isDeleted === true || row?.is_deleted === true) continue
        const key = `${kind}:${rowId.toLowerCase()}`
        if (items.has(key)) continue
        const podcast = `${origin}/podcasts/${podcastId.toLowerCase()}`
        const link = kind === 'followed' ? podcast : `${podcast}/${rowId.toLowerCase()}`
        const labels = { followed: 'Followed podcast', new: 'New release', starred: 'Starred episode', history: 'Listening history' }
        const creator = kind === 'followed' ? row?.author : row?.podcastTitle ?? row?.podcast_title
        const summary = typeof creator === 'string' && creator.trim() ? `${labels[kind]} · ${creator.trim().slice(0, 256)}` : labels[kind]
        const date = row?.published ?? row?.published_at
        const publishedAt = typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : undefined
        items.set(key, { id: key, title, url: link, summary, ...(publishedAt && { publishedAt }) })
        if (items.size >= limit) break
      }
      return [...items.values()]
    }
    try {
      await verify()
      if (mode === 'actor') {
        // The account endpoint validates the bearer before the document computes this grant fingerprint.
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(access))
        if (token() !== access) return { kind: 'sign-in' }
        return { kind: 'actor', key: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') }
      }
      const collections = {
        F2: [['/user/podcast/list', 'podcasts', 'followed'], ['/user/new_releases', 'episodes', 'new']],
        F5: [['/user/new_releases', 'episodes', 'new']],
        F6: [['/user/starred', 'episodes', 'starred'], ['/user/history', 'episodes', 'history']],
      } as const satisfies Record<Flow, readonly [Route, 'podcasts' | 'episodes', Collection][]>
      const items = (await Promise.all(collections[mode].map(async ([route, field, kind]) => rows((await get(route))[field], kind)))).flat()
      if (token() !== access) return { kind: 'sign-in' }
      await verify()
      return { kind: 'items', items }
    } catch (error) {
      if (error === signedOut) return { kind: 'sign-in' }
      throw error
    }
  }, { mode, origin: ORIGIN, limit: CAP, maxBytes: MAX_RESPONSE_BYTES, timeout: READ_TIMEOUT_MS })
}

const actor = {
  url: PLAYER,
  async verifyActor(page: Pick<IPage, 'evaluate'>): Promise<string | null> {
    const result = await webRead(page, 'actor')
    if (result.kind === 'sign-in') return null
    if (result.kind !== 'actor' || !/^[a-f0-9]{64}$/.test(result.key)) throw new Error('Invalid Pocket Casts actor')
    return result.key
  },
}

function collection(flow: Flow) {
  return {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: PLAYER, authPage: actor,
    async read({ page }: { page: IPage | null }) {
      if (!page) throw new Error('Pocket Casts requires the Web Player session')
      const result = await webRead(page, flow)
      if (result.kind === 'sign-in') throw new FeedAuthRequiredError()
      if (result.kind !== 'items') throw new Error('Invalid Pocket Casts account collection')
      return result.items
    },
  } as const
}

/** Account collections that require a verified Pocket Casts Web Player session. */
export const pocketCastsAccountFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Pocket Casts', ORIGIN, {
  F2: collection('F2'), F5: collection('F5'), F6: collection('F6'),
}, { loginUrl: PLAYER })]
