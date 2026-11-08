/** Public recommendations and selected creator uploads from Youku's page state. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const origin = 'https://www.youku.com'
const videoOrigin = 'https://v.youku.com'
const homeUrl = origin + '/ku/webhome'
const accountPattern = /^U[A-Za-z0-9]{7,80}={0,2}$/
const videoPattern = /^X[A-Za-z0-9]{7,80}={0,2}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function entries(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function state(body: string): Record<string, unknown> {
  const data = /<script>\s*window\.__INITIAL_DATA__\s*=\s*(\{[\s\S]*?\});\s*(?:window\.__ENV__\s*=[\s\S]*?)?<\/script>/.exec(body)?.[1]
  if (!data) throw new Error('Youku page state is unavailable')
  // Youku serializes missing values as bare undefined tokens inside the JavaScript literal.
  return record(JSON.parse(data.replace(/"(?:[^"\\]|\\.)*"|\bundefined\b/g, value => value === 'undefined' ? 'null' : value)))
}

function videoUrl(id: string): string {
  return videoOrigin + '/v_show/id_' + id + '.html'
}

function recommendations(body: string): readonly ParsedFeedItem[] {
  const data = state(body)
  if (record(data.pageMap).nodeKey !== 'WEBHOME') throw new Error('Youku home recommendations are unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const module of entries(data.moduleList)) {
    for (const component of entries(record(module).components)) {
      const block = record(component)
      if (block.typeName !== 'KU_FLIX_LUNBO_V2') continue
      for (const value of entries(block.itemList)) {
        const item = record(value)
        const action = record(item.action)
        const id = text(action.value)
        const title = text(item.title)
        if (!title || items.has(id)) continue
        if (action.type === 'JUMP_TO_SHOW' && /^[a-f0-9]{20}$/.test(id)) {
          items.set(id, { id, title, url: videoOrigin + '/video?s=' + id })
        } else if (action.type === 'JUMP_TO_VIDEO' && videoPattern.test(id)) {
          items.set(id, { id, title, url: videoUrl(id) })
        }
      }
    }
  }
  if (!items.size) throw new Error('Youku home returned no verified recommendations')
  return [...items.values()]
}

function creatorVideos(body: string, account: string): readonly ParsedFeedItem[] {
  const data = record(state(body).data)
  if (record(data.userIds).uid !== account) throw new Error('Youku creator page did not match the selected account')
  const component = entries(data.componentList).map(record).find(item => item.componentId === 'pc-profile-video')
  const items = new Map<string, ParsedFeedItem>()
  for (const module of entries(component?.moduleList)) {
    const item = record(record(module).data)
    const id = text(item.videoId)
    const title = text(item.title)
    const url = URL.parse(text(item.videoLink), origin)
    if (!title || !videoPattern.test(id) || items.has(id) || url?.origin !== videoOrigin
      || url.username || url.password || url.pathname !== '/v_show/id_' + id + '.html') continue
    const time = /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{2}:\d{2})$/.exec(text(item.subTitle))
    const publishedAt = time && time[2] && time[3]
      && `${time[1]}-${time[2].padStart(2, '0')}-${time[3].padStart(2, '0')}T${time[4]}:00+08:00`
    items.set(id, { id, title, url: videoUrl(id), ...(publishedAt && Number.isFinite(Date.parse(publishedAt)) && { publishedAt }) })
  }
  if (!items.size) throw new Error('Youku returned no verified uploads for the selected creator')
  return [...items.values()]
}

/** Read the platform's public homepage recommendation carousel. */
export const youkuHomeRoutes: readonly FeedRoute[] = [{
  sourceName: '优酷', flow: 'F1', url: homeUrl, parse: recommendations,
}]

/** Read uploads by the user-selected creator identified by their public Youku UID. */
export const youkuCreatorInputs: readonly (readonly [string, FeedInputAdapter])[] = [['优酷', {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: origin, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F5' || !accountPattern.test(input)) return undefined
    const url = new URL('/profile/index', origin)
    url.searchParams.set('uid', input)
    return url
  },
  async readFixed(url, fetcher) {
    const account = url.searchParams.get('uid')
    if (!account || !accountPattern.test(account)) throw new Error('Invalid Youku creator')
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Youku creator returned HTTP ${response.status}`)
    return creatorVideos(await response.text(), account)
  },
}]]
