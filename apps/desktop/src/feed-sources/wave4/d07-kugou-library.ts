/** Read the signed-in Kugou website's legacy cloud favorites. */
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.kugou.com'
const PROFILE = `${ORIGIN}/uc/view/ikugou.html`
const COOKIE = 'KuGoo'
const MAX_FOLDERS = 30
const TRACK_PREVIEW = 100

interface Folder {
  id: string
  title: string
  url: string
  summary: string
  content?: string | { text: string; format: 'text'; truncated: true }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function opaqueId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) value = String(value)
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value === value.trim()
    && !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined
}

function account(cookies: readonly { name: string; value: string }[]): string {
  const matching = cookies.filter(cookie => cookie.name === COOKIE)
  const values = new URLSearchParams(matching[0]?.value)
  const [user] = values.getAll('KugooID')
  const [token] = values.getAll('t')
  if (matching.length !== 1 || !user || !/^[1-9]\d{0,19}$/.test(user) || !token || token === 'null'
    || values.getAll('KugooID').length !== 1 || values.getAll('t').length !== 1) throw new FeedAuthRequiredError()
  return user
}

async function request(fetch: typeof globalThis.fetch, type: '16' | '17', id?: string): Promise<unknown> {
  const url = new URL('/uc/getdata.php', ORIGIN)
  url.search = new URLSearchParams({ type, ...(id !== undefined && { listid: id }) }).toString()
  const response = await fetch(url, {
    method: 'POST', headers: { accept: 'application/json, text/plain, text/html' },
    body: new URLSearchParams({ n: String(Math.random()) }),
  })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Kugou returned HTTP ${response.status}`)
  return response.json()
}

const readLibrary: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new FeedAuthRequiredError()
  const user = account(await page.getCookies({ url: ORIGIN }))
  await page.goto(PROFILE)
  const directory = record(await request(sessionFetch, '16'))
  const size = directory?.totalSize
  if (!Array.isArray(directory?.list) || directory.list.length > 4096
    || (typeof size !== 'number' && typeof size !== 'string') || !/^(?:0|[1-9]\d*)$/.test(String(size))
    || ['status', 'errno', 'error_code', 'error'].some(field => field in directory)) {
    throw new Error('Kugou returned an invalid cloud favorites directory')
  }
  const folders = new Map<string, Folder>()
  for (const raw of directory.list) {
    const entry = record(raw)
    const id = opaqueId(entry?.listID)
    const title = typeof entry?.listName === 'string' ? entry.listName.trim() : ''
    if (!id || !title || folders.has(id)) throw new Error('Kugou returned an invalid cloud favorites folder')
    folders.set(id, { id: `cloud:${Buffer.from(id).toString('base64url')}`, title, url: PROFILE, summary: '我的酷狗 · 云收藏' })
  }
  const retained = [...folders].slice(0, MAX_FOLDERS)
  for (let start = 0; start < retained.length; start += 5) {
    await Promise.all(retained.slice(start, start + 5).map(async ([id, folder]) => {
      const tracks = await request(sessionFetch, '17', id)
      if (!Array.isArray(tracks) || tracks.length > 16_384) throw new Error('Kugou returned an invalid cloud favorites track list')
      const titles = tracks.slice(0, TRACK_PREVIEW).map((raw) => {
        const track = record(raw)
        const name = typeof track?.fileName === 'string' ? track.fileName.trim() : ''
        if (!name || name.length > 4096 || !opaqueId(track?.fileHash)) throw new Error('Kugou returned an invalid saved track')
        return name
      })
      folder.summary = `我的酷狗 · 云收藏 · ${tracks.length} 首`
      const content = titles.join('\n')
      if (tracks.length > titles.length || content.length > 60_000) folder.content = { text: content.slice(0, 60_000), format: 'text', truncated: true }
      else if (content) folder.content = content
    }))
  }
  if (account(await page.getCookies({ url: ORIGIN })) !== user) throw new FeedAuthRequiredError()
  return retained.map(([, folder]) => folder)
}

/** Cloud favorites directory with track lists for every retained folder, including a truncation marker for long lists. */
export const kugouLibraryCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: ORIGIN,
  authCookies: { url: ORIGIN, names: [COOKIE] },
  networkOrigins: [ORIGIN], maxRequests: 1 + MAX_FOLDERS, args: {},
  fields: { summary: 'summary', content: 'content', contentFormat: 'text' }, read: readLibrary,
} as const satisfies FeedCommand
