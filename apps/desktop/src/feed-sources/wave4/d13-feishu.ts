/** Feishu Drive's signed-in favorites and recently opened documents. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.feishu.cn'
const ACTOR = '/accounts/web/user?app_id=12'
const FAVORITES = '/space/api/explorer/v2/star/list/'
const RECENTS = '/space/api/explorer/recent/list/'
const PAGE_SIZE = 20
const LAST_OPENED = '6'
const TOKEN = /^[A-Za-z0-9_-]{1,160}$/u
const FEISHU_HOST = /^(?:[a-z0-9-]+\.)?feishu\.cn$/u
const DOCUMENT_PATHS = new Map([[2, 'docs'], [3, 'sheets'], [8, 'base'], [11, 'mindnotes'], [16, 'wiki'], [22, 'docx'], [30, 'slides']])

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Feishu response record')
  return Object.fromEntries(Object.entries(value))
}

async function readData(fetcher: typeof fetch, path: string, headers?: Readonly<Record<string, string>>): Promise<Record<string, unknown>> {
  const response = await fetcher(new URL(path, ORIGIN), { headers: { accept: 'application/json', ...headers } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Feishu returned HTTP ${response.status}`)
  const payload: unknown = await response.json()
  const envelope = record(payload)
  if (envelope.code === 5) throw new FeedAuthRequiredError()
  if (envelope.code !== 0) throw new Error('Feishu request failed')
  return record(envelope.data)
}

async function verifyActor(fetcher: typeof fetch, origin: string): Promise<string> {
  if (origin !== ORIGIN) throw new FeedAuthRequiredError()
  const profile = await readData(fetcher, ACTOR, {
    'x-app-id': '12',
    'x-api-version': '1.0.8',
    'x-device-info': 'platform=websdk',
    'x-lgw-os-type': '1',
    'x-lgw-terminal-type': '2',
  })
  const id = record(profile.user).id
  if (typeof id !== 'string' || !/^[1-9]\d{0,19}$/u.test(id)) throw new FeedAuthRequiredError()
  return id
}

function token(value: unknown): string {
  if (typeof value !== 'string' || !TOKEN.test(value)) throw new Error('Invalid Feishu document token')
  return value
}

function documentUrl(value: unknown, path: string, ids: readonly string[]): string {
  const url = typeof value === 'string' && value ? URL.parse(value, ORIGIN) : null
  if (!url || url.protocol !== 'https:' || !FEISHU_HOST.test(url.hostname) || url.username || url.password || url.port
    || !ids.some(id => url.pathname === `/${path}/${id}` || url.pathname === `/${path}/${id}/`)) {
    throw new Error('Invalid Feishu document URL')
  }
  return url.origin + url.pathname
}

function date(value: unknown): string | undefined {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,10}$/u.test(value) ? Number(value) : undefined
  if (!seconds || !Number.isSafeInteger(seconds) || seconds < 0 || seconds > 9_999_999_999) return undefined
  return new Date(seconds * 1000).toISOString()
}

function driveItems(data: Record<string, unknown>, kind: 'favorite' | 'recent') {
  const list: unknown = data.node_list
  if (!Array.isArray(list) || list.length > PAGE_SIZE) throw new Error('Invalid Feishu Drive list')
  const nodes = record(record(data.entities).nodes)
  return list.flatMap((value) => {
    const nodeId = token(value)
    if (!Object.hasOwn(nodes, nodeId)) throw new Error('Missing Feishu Drive node')
    const node = record(nodes[nodeId])
    if (typeof node.type !== 'number' || !Number.isSafeInteger(node.type)) throw new Error('Invalid Feishu Drive node type')
    const path = DOCUMENT_PATHS.get(node.type)
    if (!path || node.has_perm === false) return []
    const objectId = token(node.obj_token)
    if (typeof node.name !== 'string' || !node.name.trim()) throw new Error('Invalid Feishu document name')
    const publishedAt = date(kind === 'favorite' ? node.star_time : node.open_time)
    return [{
      id: `${kind}:${nodeId}`, title: node.name.trim(), url: documentUrl(node.url, path, [nodeId, objectId]),
      ...(publishedAt && { publishedAt }),
    }]
  })
}

const readLibrary: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await verifyActor(sessionFetch, ORIGIN)
  const favorites = driveItems(await readData(sessionFetch, `${FAVORITES}?length=${PAGE_SIZE}`), 'favorite')
  const recent = driveItems(await readData(sessionFetch, `${RECENTS}?length=${PAGE_SIZE}&rank=${LAST_OPENED}`), 'recent')
  if (await verifyActor(sessionFetch, ORIGIN) !== actor) throw new FeedAuthRequiredError()
  return [...favorites, ...recent]
}

/** Feishu F6 reads the account's Drive favorites and recently opened documents and Base files. */
export const feishuLibraryFeeds = [defineFeedSource('飞书文档与多维表格更新', ORIGIN, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {},
    // An inert provider page keeps collection out of the account's recent documents.
    origin: `${ORIGIN}/robots.txt`,
    authCookies: { url: ORIGIN, names: ['session'], verifyActor },
    networkOrigins: [ORIGIN],
    maxRequests: 4,
    read: readLibrary,
  },
}, { loginUrl: `${ORIGIN}/drive/home/` })]
