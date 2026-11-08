/** Modification timestamps for specific publicly readable collaborative documents. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const TENCENT = 'https://docs.qq.com'
const SHIMO = 'https://shimo.im'
const TENCENT_PATH = /^\/(?:doc|aio)\/[A-Za-z0-9]{8,128}\/?$/
const SHIMO_PATH = /^\/docs\/([A-Za-z0-9]{8,64})\/?$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function publicUrl(input: string, origin: string, path: RegExp): URL | undefined {
  const url = URL.parse(input)
  if (!url || url.origin !== origin || url.username || url.password || !path.test(url.pathname)) return undefined
  return new URL(url.pathname.replace(/\/$/, ''), origin)
}

async function readTencentDocument(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'text/html' } })
  if (!response.ok) throw new Error(`Tencent Docs returned HTTP ${response.status}`)
  const body = await response.text()
  const encoded = /window\.basicClientVars=JSON\.parse\(decodeURIComponent\(escape\(atob\('([A-Za-z0-9+/=]+)'\)\)\)\)/.exec(body)?.[1]
  if (!encoded) throw new Error('Missing Tencent document metadata')
  const state = record(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')))
  const access = record(record(state?.authInfo)?.attribute)
  const info = record(state?.docInfo)
  const pad = record(info?.padInfo)
  const id = pad?.padId
  const title = typeof pad?.padTitle === 'string' ? pad.padTitle.trim() : ''
  const link = typeof info?.shareLink === 'string' ? URL.parse(info.shareLink, TENCENT) : undefined
  const changed = info?.lastModifyTime
  if (access?.canRead !== true || info?.docStatus !== 0 || !link || link.origin !== TENCENT || link.username || link.password
    || link.pathname.replace(/\/$/, '') !== url.pathname || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)
    || !title || typeof changed !== 'number' || !Number.isSafeInteger(changed) || changed < 1e12 || changed >= 1e13) {
    throw new Error('Invalid or inaccessible Tencent document')
  }
  return [{ id, title, url: url.href, publishedAt: new Date(changed).toISOString() }]
}

async function readShimoDocument(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const id = url.pathname.split('/').at(-1)
  if (!id || !/^[A-Za-z0-9]{8,64}$/.test(id)) throw new Error('Invalid Shimo document ID')
  const documentUrl = new URL(`/docs/${id}`, SHIMO)
  const response = await fetcher(url, {
    headers: { 'user-agent': DEFAULT_USER_AGENT, accept: 'application/json', referer: documentUrl.href },
  })
  if (!response.ok) throw new Error(`Shimo returned HTTP ${response.status}`)
  const item = record(await response.json())
  const title = typeof item?.name === 'string' ? item.name.trim() : ''
  const changed = typeof item?.updatedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item.updatedAt)
    ? Date.parse(item.updatedAt)
    : NaN
  if (!item || item.guid !== id || item.url !== documentUrl.pathname || !title || !Number.isFinite(changed) || item.isDelete !== 0
    || item.isFolder !== false || item.passwordProtected !== false || record(item.permissions)?.readable !== true) {
    throw new Error('Invalid or inaccessible Shimo document')
  }
  return [{ id, title, url: documentUrl.href, publishedAt: new Date(changed).toISOString() }]
}

/** Resource readers for selected public document reads and subscriptions keyed by the publisher modification time. */
export const d03DocumentInputs: readonly (readonly [string, FeedInputAdapter])[] = [
  ['腾讯文档公开页', {
    input: 'url', flows: ['F2', 'F5'], format: 'xml', fixedOrigin: TENCENT,
    resolve: input => publicUrl(input, TENCENT, TENCENT_PATH), readFixed: readTencentDocument,
  }],
  ['石墨文档公开页', {
    input: 'url', flows: ['F2', 'F5'], format: 'json', fixedOrigin: SHIMO,
    resolve(input) {
      const url = publicUrl(input, SHIMO, SHIMO_PATH)
      const id = url && SHIMO_PATH.exec(url.pathname)?.[1]
      return id ? new URL(`/lizard-api/files/${id}`, SHIMO) : undefined
    },
    readFixed: readShimoDocument,
  }],
]
