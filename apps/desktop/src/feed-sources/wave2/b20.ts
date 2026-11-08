/** Desktop session feeds for wave 2 group b20. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

interface FeedRow {
  id: string
  title: string
  url?: string
  publishedAt?: string
}

const rowFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function plain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const collapsed = value.replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return collapsed || undefined
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function httpStatus(value: Record<string, unknown> | undefined): number {
  return typeof value?.status === 'number' ? value.status : 0
}

function pixelfedScript(): string {
  return `(async () => {
    const csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || ''
    const response = await fetch('/api/v1/timelines/home?limit=20&_pe=1', {
      credentials: 'include',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}) },
    })
    const text = await response.text()
    if (response.status === 401 || response.status === 403) return { error: 'session', status: response.status }
    if (!response.ok) return { error: 'http', status: response.status }
    try { return JSON.parse(text) } catch (error) { return { error: 'malformed' } }
  })()`
}

function pixelfedRows(value: unknown): FeedRow[] {
  if (!Array.isArray(value)) throw new Error('Invalid Pixelfed home')
  return value.flatMap((entry): FeedRow[] => {
    const status = record(entry)
    const id = status && typeof status.id === 'string' && /^[0-9]{1,24}$/.test(status.id) ? status.id : undefined
    if (!status || !id || status.sensitive === true) return []
    const title = plain(status.content_text) || plain(status.content)
    if (!title) return []
    const url = httpsUrl(status.url)
    const publishedAt = text(status.created_at)
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

async function pixelfedHome(page: IPage | null): Promise<FeedRow[]> {
  if (!page) throw new Error('Pixelfed following timeline requires a signed-in page')
  await page.goto('https://pixelfed.social/i/web', { waitUntil: 'load' })
  const value: unknown = await page.evaluate(pixelfedScript())
  const payload = record(value)
  if (payload?.error === 'session') throw new Error('Pixelfed session is missing')
  if (payload?.error === 'http') throw new Error(`Pixelfed returned HTTP ${httpStatus(payload)}`)
  if (payload?.error === 'malformed') throw new Error('Invalid Pixelfed home')
  return pixelfedRows(value)
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Pixelfed', 'https://pixelfed.social', {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: 'https://pixelfed.social/i/web',
      authCookies: {
        url: 'https://pixelfed.social', names: ['pxfs'],
        async verifyActor(fetcher, origin) {
          const response = await fetcher(new URL('/api/v1/accounts/verify_credentials', origin), {
            headers: { accept: 'application/json', 'x-requested-with': 'XMLHttpRequest' },
          })
          if (!response.ok) throw new Error('Pixelfed account identity unavailable')
          const id = text(record(await response.json())?.id)
          if (!id || !/^[0-9]{1,24}$/.test(id)) throw new Error('Invalid Pixelfed account identity')
          return id
        },
      },
      networkOrigins: ['https://pixelfed.social'], maxRequests: 1, fields: rowFields, read: ({ page }) => pixelfedHome(page),
    },
  }, { loginUrl: 'https://pixelfed.social/login' }),
]
