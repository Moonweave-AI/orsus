/** Read-only Mubu document lists in the verified account browser session. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const MUBU = 'https://mubu.com'
const APP = `${MUBU}/app`
const API = 'https://api2.mubu.com/v3/api'
const ITEM_LIMIT = 30
const PAGE_LIMIT = 3

type MubuPage = Pick<NonNullable<Parameters<LocalFeedReader>[0]['page']>, 'evaluate'>
type MubuRead = '/user/profile' | '/list/get' | '/list/get_all_documents_page'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

async function readMubu(page: MubuPage, path: MubuRead, body: Record<string, string>) {
  const result = await page.evaluate(async ({ origin, url, path, body }) => {
    if (location.origin !== origin) throw new Error('Unexpected Mubu browser origin')
    const token = localStorage.getItem('Jwt-Token')
    if (!token) return { status: 401 }
    const headers = { 'content-type': 'application/json', 'Jwt-Token': token,
      ...(path === '/list/get_all_documents_page' ? { version: '3.0.0' } : {}) }
    const response = await fetch(url, {
      method: 'POST', headers,
      body: JSON.stringify(body), credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok || !response.body) return { status: response.status }
    const stream = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ''
    try {
      for (;;) {
        const chunk = await stream.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > 1024 * 1024) throw new Error('Mubu response too large')
        text += decoder.decode(chunk.value, { stream: true })
      }
    } finally {
      await stream.cancel()
      stream.releaseLock()
    }
    if (location.origin !== origin || localStorage.getItem('Jwt-Token') !== token) return { status: 401 }
    function fields(value: unknown): Record<string, unknown> {
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value)) : {}
    }
    const envelope = fields(JSON.parse(text + decoder.decode()))
    const data = fields(envelope.data)
    const selection = path === '/user/profile' ? { id: data.id } : {
      next_start: data.next_start,
      documents: Array.isArray(data.documents) ? data.documents.map((entry) => {
        const { id, name, updateTime } = fields(entry)
        return { id, name, updateTime }
      }) : undefined,
    }
    return { status: response.status, value: { code: envelope.code, data: selection } }
  }, { origin: MUBU, url: `${API}${path}`, path, body })
  const envelope = 'value' in result ? record(result.value) : undefined
  if (result.status === 401 || result.status === 403 || envelope?.code === 2) throw new FeedAuthRequiredError()
  const data = record(envelope?.data)
  if (envelope?.code !== 0 || !data) throw new Error(`Invalid Mubu response (HTTP ${result.status})`)
  return data
}

const account: FeedPageActor = {
  url: APP,
  async verifyActor(page) {
    try {
      const profile = await readMubu(page, '/user/profile', {})
      const id = typeof profile.id === 'number' || typeof profile.id === 'string' ? String(profile.id) : ''
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || id === '0') throw new Error('Invalid Mubu account identity')
      return id
    } catch (error) {
      if (error instanceof FeedAuthRequiredError) return null
      throw error
    }
  },
}

function readDocuments(kind: 'updates' | 'recent'): LocalFeedReader {
  return async ({ page }) => {
    if (!page) throw new Error('Mubu documents require a browser session')
    const docs = new Map<string, { id: string; title: string; url: string; publishedAt: string }>()
    let cursor = ''
    for (let index = 0; index < PAGE_LIMIT; index++) {
      const data = kind === 'recent' ? await readMubu(page, '/list/get', { folderId: 'recent' })
        : await readMubu(page, '/list/get_all_documents_page', { start: cursor })
      if (!Array.isArray(data.documents)) throw new Error('Invalid Mubu document list')
      for (const entry of data.documents) {
        const doc = record(entry)
        const id = typeof doc?.id === 'string' ? doc.id : ''
        const title = typeof doc?.name === 'string' ? doc.name.trim() : ''
        const time = doc?.updateTime
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !title || typeof time !== 'number' || !Number.isSafeInteger(time)
          || time < 1e12 || time >= 1e13) throw new Error('Invalid Mubu document')
        if (!docs.has(id)) docs.set(id, { id, title, url: `${APP}/edit/home/${id}`, publishedAt: new Date(time).toISOString() })
      }
      const next = data.next_start
      if (kind === 'recent' || next === '' || next === null || next === undefined) break
      if (typeof next !== 'string' || !next || next.length > 256 || next === cursor || !data.documents.length) {
        throw new Error('Invalid Mubu document cursor')
      }
      cursor = next
    }
    const items = [...docs.values()]
    if (kind === 'updates') items.sort((left, right) => right.publishedAt.localeCompare(left.publishedAt))
    return items.slice(0, ITEM_LIMIT)
  }
}

const required = {
  driver: 'local', browser: true, authentication: 'required', origin: APP, args: {}, authPage: account,
} as const

/** Collect recent and updated documents only from the current Mubu account. */
export const d11MubuFeed = defineFeedSource('幕布', MUBU, {
  F5: { ...required, read: readDocuments('updates') },
  F6: { ...required, read: readDocuments('recent') },
}, { loginUrl: `${MUBU}/login?next=/app` })
