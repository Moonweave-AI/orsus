/** Read account data through the MusicKit instance initialized by Apple Music's web player. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://music.apple.com'
const HOME = ORIGIN + '/'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ID = '(?:library|recent-track|recent-resource|recommendation):[a-z-]{1,24}:[A-Za-z0-9][A-Za-z0-9._-]{0,127}'
type Action = 'actor' | 'recommendations' | 'library' | 'search' | 'detail'
type Item = { id: string; title: string; url?: string; summary?: string }
type Result = { kind: 'signed-out' } | { kind: 'actor'; identity: string } | { kind: 'items'; items: Item[] }
interface Player {
  readonly isAuthorized: boolean
  readonly musicUserToken: string
  readonly api?: { music(path: string, query?: Readonly<Record<string, string>>): Promise<{ status: number; data: unknown }> }
}
type MusicWindow = Window & { readonly MusicKit?: { getInstance(): Player; getInstances(): readonly Player[] } }

async function nativeMusic(origin: string, action: Action, input: string): Promise<Result> {
  const readyBy = Date.now() + 6000
  let music: Player | undefined
  do {
    if (location.origin !== origin) throw new Error('Unexpected Apple Music document')
    const kit = (window as MusicWindow).MusicKit
    if (kit?.getInstances().length === 1) {
      music = kit.getInstance()
      break
    }
    await new Promise(resolve => setTimeout(resolve, 120))
  } while (Date.now() < readyBy)
  if (!music || typeof music.api?.music !== 'function') throw new Error('Apple Music web player is unavailable')
  const player = music
  const authorized = () => player.isAuthorized
  if (!authorized()) return { kind: 'signed-out' }
  const session = music.musicUserToken
  if (typeof session !== 'string' || !session || session.length > 8192) return { kind: 'signed-out' }

  const trackTypes = ['library-songs', 'library-music-videos', 'songs', 'music-videos']
  const resourceTypes = ['artists', 'curators', 'albums', 'library-albums', 'playlists', 'library-playlists', 'stations']
  const catalogTypes = ['albums', 'artists', 'curators', 'music-videos', 'playlists', 'songs', 'stations']
  const byScope: Readonly<Record<string, readonly string[]>> = {
    library: ['library-songs'], 'recent-track': trackTypes, 'recent-resource': resourceTypes, recommendation: catalogTypes,
  }
  const ids = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
  const limit = '10'
  const { record, load, rows } = {
    record: (value: unknown): Record<string, unknown> | undefined => {
      return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    },
    load: async (player: Player, path: string, query?: Readonly<Record<string, string>>) => {
      let response: { status: number; data: unknown }
      try {
        if (!player.api) throw new Error('Apple Music web player is unavailable')
        response = await player.api.music(path, query)
      } catch (_error) {
        throw new Error('Apple Music web player could not complete the read')
      }
      if (response.status === 401 || !player.isAuthorized || player.musicUserToken !== session) return null
      if (response.status < 200 || response.status >= 300) throw new Error(`Apple Music rejected the read (${response.status})`)
      const data = record(response.data)
      if (!data || data.errors) throw new Error('Apple Music returned an invalid result')
      return data
    },
    rows: (value: unknown, scope: string): Item[] => {
      if (!Array.isArray(value)) throw new Error('Apple Music did not return an item list')
      const result = new Map<string, Item>()
      for (const entry of value.slice(0, Number(limit))) {
        const item = record(entry)
        const attributes = record(item?.attributes)
        const { id, type } = item ?? {}
        const name = attributes?.name
        if (typeof id !== 'string' || !ids.test(id) || typeof type !== 'string' || !byScope[scope]?.includes(type)
          || typeof name !== 'string' || !name.trim()) throw new Error('Apple Music returned an invalid item')
        const key = scope + ':' + type + ':' + id
        const raw = attributes?.url
        const url = typeof raw === 'string' && URL.parse(raw)
        const summary = typeof attributes?.artistName === 'string' && attributes.artistName.trim().slice(0, 512)
        result.set(key, { id: key, title: name.trim().slice(0, 512), ...(url && url.origin === origin && !url.username && !url.password
          && { url: url.origin + url.pathname }), ...(summary && { summary }) })
      }
      return [...result.values()]
    },
  }

  if (action === 'actor') {
    const account = await load(music, '/v1/me/account', { meta: 'subscription' })
    if (!account) return { kind: 'signed-out' }
    if (!record(record(account.meta)?.subscription)) throw new Error('Apple Music did not verify the current subscription session')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session))
    if (!authorized() || session !== music.musicUserToken) return { kind: 'signed-out' }
    return { kind: 'actor', identity: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') }
  }
  if (action === 'recommendations') {
    const result = await load(music, '/v1/me/recommendations', { include: 'contents', limit })
    if (!result) return { kind: 'signed-out' }
    if (!Array.isArray(result.data)) throw new Error('Apple Music did not return recommendations')
    const items = new Map<string, Item>()
    for (const entry of result.data.slice(0, Number(limit))) {
      const group = record(entry)
      if (group?.type !== 'personal-recommendation') throw new Error('Apple Music returned an invalid recommendation')
      for (const item of rows(record(record(group.relationships)?.contents)?.data, 'recommendation')) items.set(item.id, item)
    }
    return { kind: 'items', items: [...items.values()].slice(0, Number(limit)) }
  }
  if (action === 'library') {
    const [library, tracks, resources] = await Promise.all([
      load(music, '/v1/me/library/songs', { limit }),
      load(music, '/v1/me/recent/played/tracks', { limit, types: trackTypes.join(',') }),
      load(music, '/v1/me/recent/played', { limit, types: resourceTypes.join(',') }),
    ])
    if (!library || !tracks || !resources) return { kind: 'signed-out' }
    return { kind: 'items', items: [...rows(library.data, 'library'), ...rows(tracks.data, 'recent-track'), ...rows(resources.data, 'recent-resource')] }
  }
  if (action === 'search') {
    const response = await load(music, '/v1/me/library/search', { term: input, limit, types: 'library-songs' })
    if (!response) return { kind: 'signed-out' }
    const results = record(response.results)
    if (!results) throw new Error('Apple Music did not return library search results')
    return { kind: 'items', items: rows(record(results['library-songs'])?.data ?? [], 'library') }
  }

  const [scope, type, id, extra] = input.split(':')
  if (!scope || !type || !id || extra !== undefined || !Object.hasOwn(byScope, scope) || !byScope[scope]?.includes(type) || !ids.test(id)) {
    throw new Error('Invalid Apple Music item')
  }
  const library = type.startsWith('library-')
  let path = '/v1/me/library/' + type.slice(8)
  if (!library) {
    const response = await load(music, '/v1/me/storefront')
    if (!response) return { kind: 'signed-out' }
    const data = response.data
    const store = Array.isArray(data) && data.length === 1 && record(data[0])
    if (!store || store.type !== 'storefronts' || typeof store.id !== 'string' || !/^[a-z]{2}$/.test(store.id)) {
      throw new Error('Invalid Apple Music storefront')
    }
    path = '/v1/catalog/' + store.id + '/' + type
  }
  const result = await load(music, path + '/' + encodeURIComponent(id))
  if (!result) return { kind: 'signed-out' }
  const items = rows(result.data, scope)
  if (items.length !== 1 || items[0]?.id !== input) throw new Error('Apple Music returned a different item')
  return { kind: 'items', items }
}

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    const value = await page.evaluate(nativeMusic, ORIGIN, 'actor', '')
    if (value.kind === 'signed-out') return null
    if (value.kind !== 'actor' || !/^[a-f0-9]{64}$/.test(value.identity)) throw new Error('Invalid Apple Music session')
    return value.identity
  },
}

function read(action: Exclude<Action, 'actor'>): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new FeedAuthRequiredError()
    const input = typeof args.input === 'string' ? args.input.trim() : ''
    if (action === 'search' && !new RegExp('^' + QUERY + '$').test(input)) throw new Error('Invalid Apple Music search')
    const value = await page.evaluate(nativeMusic, ORIGIN, action, input)
    if (value.kind === 'signed-out') throw new FeedAuthRequiredError()
    if (value.kind !== 'items') throw new Error('Invalid Apple Music result')
    return value.items
  }
}

const command = { driver: 'local', browser: true, authentication: 'required', authPage: actor, origin: HOME,
  args: {}, fields: { summary: 'summary' } } as const

/** Apple Music recommendations, library and listening history from the provider's signed-in web player. */
export const appleMusicNativeFeed = defineFeedSource('Apple Music', ORIGIN, {
  F1: { ...command, read: read('recommendations') },
  F6: { ...command, read: read('library') },
}, {
  loginUrl: HOME,
  search: { flow: 'F6', command: { ...command, parameters: [{ name: 'input', required: true }],
    input: { kind: 'query', argument: 'input', pattern: QUERY }, read: read('search') } },
  detail: { input: 'id', command: { ...command, parameters: [{ name: 'input', required: true }],
    input: { kind: 'channel', argument: 'input', pattern: ID }, read: read('detail') } },
})
