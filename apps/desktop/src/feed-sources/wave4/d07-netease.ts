/** Read NetEase Music song metadata and the signed-in account's follows, likes, and recent plays. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, decimal, json, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://music.163.com'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const SONG_URL = 'https://music\\.163\\.com/(?:#/)?song(?:\\?id=|/)([1-9][0-9]{0,30})'

async function read(fetch: typeof globalThis.fetch, path: string): Promise<Record<string, unknown>> {
  const payload = await json(fetch, new URL(path, ORIGIN), 'NetEase Music', { headers: { accept: 'application/json' } })
  if (payload.code === 301) throw new FeedAuthRequiredError()
  if (payload.code !== 200) throw new Error('NetEase Music rejected the request')
  return payload
}

async function account(fetch: typeof globalThis.fetch): Promise<string> {
  const payload = await read(fetch, '/api/nuser/account/get')
  if (payload.account === null && payload.profile === null) throw new FeedAuthRequiredError()
  const id = decimal(record(payload.account).id)
  if (!id || decimal(record(payload.profile).userId) !== id) throw new Error('NetEase Music returned an invalid account')
  return id
}

const following: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const payload = await read(sessionFetch, '/api/artist/sublist?limit=20&offset=0')
  const artists = new Map<string, { id: string; title: string; url: string; summary: string }>()
  for (const raw of list(payload.data, 'NetEase followed artists').slice(0, 20)) {
    const row = record(raw)
    const id = decimal(row.id)
    const title = text(row.name)
    if (!id || !title) throw new Error('NetEase Music returned an invalid followed artist')
    if (!artists.has(id)) artists.set(id, { id, title, url: `${ORIGIN}/artist?id=${id}`, summary: '关注歌手' })
  }
  const albums = await Promise.all([...artists].slice(0, 3).map(async ([artist, entry]) => {
    const response = await read(sessionFetch, `/api/artist/albums/${artist}?offset=0&limit=1`)
    if (decimal(record(response.artist).id) !== artist) throw new Error('NetEase Music returned a different artist')
    return list(response.hotAlbums, 'NetEase artist albums').slice(0, 1).map((raw) => {
      const album = record(raw)
      const id = decimal(album.id)
      const title = text(album.name)
      const publishedAt = date(album.publishTime, 1)
      if (!id || !title || !publishedAt) throw new Error('NetEase Music returned an invalid release')
      return { id: `album:${id}`, title, url: `${ORIGIN}/album?id=${id}`, publishedAt, summary: `关注歌手 · ${entry.title}` }
    })
  }))
  const releases = new Map(albums.flat().map(row => [row.id, row]))
  return [...[...releases.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)), ...artists.values()]
}

async function likes(sessionFetch: typeof fetch) {
  const payload = await read(sessionFetch, '/api/song/like/get')
  const liked = new Set(list(payload.ids, 'NetEase liked songs').slice(0, 20).map((value) => {
    const id = decimal(value)
    if (!id) throw new Error('NetEase Music returned an invalid liked track ID')
    return id
  }))
  if (!liked.size) return []
  const ids = encodeURIComponent(`[${[...liked].join(',')}]`)
  const details = await read(sessionFetch, `/api/song/detail?ids=${ids}`)
  const songs = new Map(list(details.songs, 'NetEase liked song details').map((raw) => {
    const song = record(raw)
    const id = decimal(song.id)
    const title = text(song.name)
    const publishedAt = date(song.publishTime, 1)
    if (!liked.has(id) || !title) throw new Error('NetEase Music returned a track outside the requested likes')
    return [id, { id, title, url: `${ORIGIN}/song?id=${id}`, summary: '我喜欢', ...(publishedAt && { publishedAt }) }]
  }))
  return [...liked].flatMap((id) => {
    const song = songs.get(id)
    return song ? [song] : []
  })
}

async function recentPlays(sessionFetch: typeof fetch) {
  const result = await read(sessionFetch, '/api/play-record/song/list?limit=10')
  const rows = list(record(result.data).list, 'NetEase recent plays')
  const items = new Map<string, { id: string; title: string; url: string; publishedAt: string; summary: string; content?: string }>()
  for (const raw of rows.slice(0, 10)) {
    const play = record(raw)
    const song = record(play.data)
    const songId = decimal(play.resourceId)
    const playedAt = date(play.playTime, 1)
    if (play.resourceType !== 'SONG' || !songId || !playedAt) throw new Error('NetEase Music returned an invalid recent play')
    if (play.banned === true && play.data === null) continue
    const title = text(song.name)
    if (decimal(song.id) !== songId || !title) throw new Error('NetEase Music returned a different played track')
    const metadata = songCredits(song.ar, song.al)
    const playTime = play.playTime
    if (typeof playTime !== 'string' && typeof playTime !== 'number') throw new Error('NetEase Music returned an invalid recent play')
    const id = `play:${songId}:${playTime}`
    items.set(id, { id, title, url: `${ORIGIN}/song?id=${songId}`, publishedAt: playedAt, summary: '最近播放',
      ...(metadata && { content: `${title}\n${metadata}` }) })
  }
  return [...items.values()]
}

const library: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await account(sessionFetch)
  const saved = await likes(sessionFetch)
  const history = await recentPlays(sessionFetch)
  if (await account(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...saved, ...history]
}

function songCredits(artists: unknown, album: unknown): string {
  const artist = Array.isArray(artists) ? artists.map(value => text(record(value).name)).filter(Boolean).join('、') : ''
  return [artist, text(record(album).name)].filter(Boolean).join(' · ')
}

function songItem(raw: unknown) {
  const song = record(raw)
  const id = decimal(song.id)
  const title = text(song.name)
  if (!id || !title) throw new Error('NetEase Music returned an invalid track')
  const album = record(song.album)
  const publishedAt = date(song.publishTime, 1) ?? date(album.publishTime, 1)
  const summary = songCredits(song.artists, album)
  return { id, title, url: `${ORIGIN}/song?id=${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }
}

const searchSongs: LocalFeedReader = async ({ fetch, args }) => {
  const query = text(args.input)
  if (!new RegExp(`^${QUERY}$`).test(query)) throw new Error('Invalid NetEase Music search query')
  const params = new URLSearchParams({ s: query, type: '1', offset: '0', limit: '20' })
  const result = record((await read(fetch, `/api/search/get/web?${params}`)).result)
  if (result.songCount === 0 && result.songs === undefined) return []
  return list(result.songs, 'NetEase song search results').slice(0, 20).map(songItem)
}

const detailSong: LocalFeedReader = async ({ fetch, args }) => {
  const id = new RegExp(`^${SONG_URL}$`).exec(text(args.input))?.[1]
  if (!id) throw new Error('Invalid NetEase Music track URL')
  const params = new URLSearchParams({ ids: `[${id}]` })
  const songs = list((await read(fetch, `/api/song/detail?${params}`)).songs, 'NetEase track detail')
  const song = songItem(songs[0])
  if (songs.length !== 1 || song.id !== id) throw new Error('NetEase Music returned a different track')
  return [{ ...song, content: [song.title, song.summary].filter(Boolean).join('\n') }]
}

const publicSongCommand = {
  driver: 'local', browser: false, args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
  fields: { publishedAt: 'publishedAt', summary: 'summary', content: 'content', contentFormat: 'text' },
  parameters: [{ name: 'input', required: true }],
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

const session = {
  driver: 'local', browser: true, authentication: 'required', origin: ORIGIN, networkOrigins: [ORIGIN],
  authCookies: { url: ORIGIN, names: ['MUSIC_U'], verifyActor: account },
  args: {}, fields: { publishedAt: 'publishedAt', summary: 'summary' },
} as const

/** Followed artists and their releases, up to twenty liked tracks and ten recent plays, and public song metadata. */
export const neteaseAccountFeed = defineFeedSource('网易云音乐', ORIGIN, {
  F2: { ...session, read: following, maxRequests: 4 },
  F6: { ...session, read: library, maxRequests: 5 },
}, {
  loginUrl: `${ORIGIN}/`,
  search: { flow: 'F4', command: { ...publicSongCommand, input: { kind: 'query', argument: 'input', pattern: QUERY }, read: searchSongs } },
  detail: { input: 'url', command: { ...publicSongCommand, input: { kind: 'url', argument: 'input', pattern: SONG_URL }, read: detailSong } },
})
