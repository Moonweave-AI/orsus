/** Host a MusicKit page whose user authorization and reads stay on the originating device. */
const ORIGIN = 'https://auth.moonweaveai.org'
const DEVICE_PATH = '/oauth/feeds/applemusic/device'
const SDK = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'
const TITLE = 'Cantilune Feeds'
const NO_STORE = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' }

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function developerToken(env) {
  const team = env.FEED_APPLEMUSIC_TEAM_ID
  const kid = env.FEED_APPLEMUSIC_KEY_ID
  const pem = env.FEED_APPLEMUSIC_PRIVATE_KEY
  if (env.FEED_APPLEMUSIC_APPROVED !== 'true' || !/^[A-Z0-9]{10}$/.test(team ?? '') || !/^[A-Z0-9]{10}$/.test(kid ?? '')
    || typeof pem !== 'string' || pem.length > 1024 || !/^-----BEGIN PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\s*$/.test(pem)) {
    throw new Response(null, { status: 503 })
  }
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), character => character.charCodeAt(0))
  const privateKey = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const now = Math.floor(Date.now() / 1000)
  const encode = value => base64url(new TextEncoder().encode(JSON.stringify(value)))
  const unsigned = `${encode({ alg: 'ES256', kid })}.${encode({ iss: team, iat: now, exp: now + 600, origin: [ORIGIN] })}`
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(unsigned))
  return unsigned + '.' + base64url(new Uint8Array(signature))
}

/**
 * Bind read-only Apple API methods to a MusicKit instance in this device's browser partition.
 * @param {object} music - Apple MusicKit Web instance.
 * @param {typeof fetch} fetcher - Device-local browser fetch.
 * @param {string} developer - Origin-bound short-lived developer JWT.
 * @returns {object} Safe same-page operations that emit grant fingerprints and normalized items.
 */
export function createAppleMusicDeviceBridge(music, fetcher, developer) {
  const api = 'https://api.music.apple.com'
  const catalogTypes = ['albums', 'artists', 'curators', 'music-videos', 'playlists', 'songs', 'stations']
  const libraryTypes = ['library-albums', 'library-music-videos', 'library-playlists', 'library-songs']
  const recentTrackTypes = ['library-music-videos', 'library-songs', 'music-videos', 'songs']
  const recentResourceTypes = ['artists', 'curators', 'albums', 'library-albums', 'playlists', 'library-playlists', 'stations']
  const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
  const maxBytes = 2 * 1024 * 1024
  const limit = 10

  function auth() {
    const token = music.musicUserToken
    return music.isAuthorized === true && typeof token === 'string' && token.length <= 8192 && /^[\x21-\x7e]+$/.test(token) ? token : null
  }

  async function get(path, token, query = {}) {
    const url = new URL(path, api)
    url.search = new URLSearchParams(query).toString()
    const response = await fetcher(url, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8_000),
      headers: { authorization: 'Bearer ' + developer, 'music-user-token': token, accept: 'application/json' },
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 401 || response.status === 403) return null
      if (response.status === 404) throw new Error('Apple Music item is unavailable')
      if (response.status === 429) throw new Error('Apple Music is rate limited')
      throw new Error('Apple Music is unavailable')
    }
    const stream = response.body?.getReader()
    if (!stream) throw new Error('Apple Music returned an empty response')
    let bytes = 0
    let text = ''
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const chunk = await stream.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > maxBytes) throw new Error('Apple Music returned an oversized response')
        text += decoder.decode(chunk.value, { stream: true })
      }
      const payload = JSON.parse(text + decoder.decode())
      if (!payload || typeof payload !== 'object' || payload.errors !== undefined) throw new Error('Apple Music returned an invalid response')
      return payload
    } catch {
      throw new Error('Apple Music returned an invalid response')
    } finally {
      await stream.cancel().catch(() => undefined)
      stream.releaseLock()
    }
  }

  function rows(payload, types, scope) {
    if (!Array.isArray(payload)) throw new Error('Apple Music returned an invalid item list')
    const result = new Map()
    for (const row of payload.slice(0, limit)) {
      const type = row?.type
      const id = row?.id
      const attributes = row?.attributes
      const name = attributes?.name
      if (!types.includes(type) || typeof id !== 'string' || !idPattern.test(id) || typeof name !== 'string' || !name.trim()) {
        throw new Error('Apple Music returned an invalid item')
      }
      const artist = typeof attributes.artistName === 'string' ? attributes.artistName.trim() : ''
      const address = typeof attributes.url === 'string' && URL.parse(attributes.url)
      const track = address && address.searchParams.get('i')
      const url = address && address.origin === 'https://music.apple.com' && !address.username && !address.password
        ? address.origin + address.pathname + (track && /^\d{1,20}$/.test(track) ? '?i=' + track : '') : undefined
      const scoped = scope + ':' + type + ':' + id
      if (!result.has(scoped)) {
        result.set(scoped, {
          id: scoped, title: name.trim().slice(0, 512), ...(url && { url }),
          ...(artist && { summary: artist.slice(0, 512) }),
        })
      }
    }
    return [...result.values()]
  }

  async function storefront(token) {
    const value = await get('/v1/me/storefront', token)
    if (value === null) return null
    const row = Array.isArray(value.data) ? value.data[0] : undefined
    if (!row || value.data.length !== 1 || row.type !== 'storefronts' || typeof row.id !== 'string' || !/^[a-z]{2}$/.test(row.id)) {
      throw new Error('Apple Music returned an invalid storefront')
    }
    return row.id
  }

  return Object.freeze({
    async actor() {
      const token = auth()
      if (!token || await storefront(token) === null || auth() !== token) return null
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
      return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
    },
    async read() {
      const token = auth()
      if (!token) return null
      const [library, tracks, resources] = await Promise.all([
        get('/v1/me/library/songs', token, { limit: String(limit) }),
        get('/v1/me/recent/played/tracks', token, { limit: String(limit), types: recentTrackTypes.join(',') }),
        get('/v1/me/recent/played', token, { limit: String(limit), types: recentResourceTypes.join(',') }),
      ])
      if (!library || !tracks || !resources || auth() !== token) return null
      return [
        ...rows(library.data, ['library-songs'], 'library'),
        ...rows(tracks.data, recentTrackTypes, 'recent-track'),
        ...rows(resources.data, recentResourceTypes, 'recent-resource'),
      ]
    },
    async recommendations() {
      const token = auth()
      if (!token) return null
      const result = await get('/v1/me/recommendations', token, { include: 'contents', limit: String(limit) })
      if (!result || auth() !== token) return null
      if (!Array.isArray(result.data)) throw new Error('Apple Music returned invalid recommendations')
      const items = new Map()
      for (const group of result.data.slice(0, limit)) {
        if (group?.type !== 'personal-recommendation') throw new Error('Apple Music returned an invalid recommendation group')
        for (const item of rows(group.relationships?.contents?.data, catalogTypes, 'recommendation')) {
          if (!items.has(item.id)) items.set(item.id, item)
        }
      }
      return [...items.values()].slice(0, limit)
    },
    async search(value) {
      const token = auth()
      if (!token) return null
      if (typeof value !== 'string' || !value.trim() || value.length > 120 || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Invalid Apple Music search')
      const result = await get('/v1/me/library/search', token, { term: value.trim(), types: 'library-songs', limit: String(limit) })
      if (!result || auth() !== token) return null
      if (!result.results || typeof result.results !== 'object' || Array.isArray(result.results)) {
        throw new Error('Apple Music returned invalid search results')
      }
      return rows(result.results['library-songs']?.data ?? [], ['library-songs'], 'library')
    },
    async detail(value) {
      const token = auth()
      if (!token) return null
      const [scope, type, id, extra] = typeof value === 'string' ? value.split(':') : []
      const types = scope === 'library' ? ['library-songs']
        : scope === 'recent-track' ? recentTrackTypes
          : scope === 'recent-resource' ? recentResourceTypes : scope === 'recommendation' ? catalogTypes : []
      if (!types.includes(type)
        || typeof id !== 'string' || !idPattern.test(id) || extra !== undefined) throw new Error('Invalid Apple Music item')
      const store = !libraryTypes.includes(type) && await storefront(token)
      if (store === null) return null
      const location = store ? '/v1/catalog/' + store : '/v1/me/library'
      const collection = store ? type : type.slice('library-'.length)
      const detail = await get(location + '/' + collection + '/' + encodeURIComponent(id), token)
      if (!detail || auth() !== token) return null
      const items = rows(detail.data, [type], scope)
      if (items.length !== 1 || items[0].id !== value) throw new Error('Apple Music returned a different item')
      return items
    },
  })
}

function initializeDevicePage(developer, title, createBridge) {
  const button = document.getElementById('connect')
  const disconnect = document.getElementById('disconnect')
  const status = document.getElementById('status')
  const chinese = navigator.language.startsWith('zh')
  const text = (english, chineseText) => chinese ? chineseText : english
  const available = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MusicKit unavailable')), 8_000)
    document.addEventListener('musickitloaded', () => {
      clearTimeout(timer)
      Promise.resolve().then(() => globalThis.MusicKit.configure({ developerToken: developer, app: { name: title } }))
        .then(() => globalThis.MusicKit.getInstance()).then(resolve, reject)
    }, { once: true })
  })
  // Every operation returns only the documented projected output from this device.
  const invoke = (operation, value) => available.then(music => createBridge(music, globalThis.fetch.bind(globalThis), developer)[operation](value))
  Object.defineProperty(globalThis, 'cantiluneAppleMusicDevice', {
    value: Object.freeze({
      actor: () => invoke('actor'), read: () => invoke('read'),
      recommendations: () => invoke('recommendations'),
      search: value => invoke('search', value), detail: value => invoke('detail', value),
    }),
  })
  button.textContent = text('Connect Apple Music', '连接 Apple Music')
  disconnect.textContent = text('Disconnect Apple Music', '断开 Apple Music')
  available.then(music => {
    const sync = () => {
      button.hidden = music.isAuthorized
      disconnect.hidden = !music.isAuthorized
      status.textContent = music.isAuthorized
        ? text('Apple Music connected on this device.', 'Apple Music 已在本设备上连接。')
        : text('Allow Cantilune to read your recommendations, library, and recent listening.',
          '允许 Cantilune 读取您的个性化推荐、音乐库和最近收听记录。')
    }
    sync()
    button.disabled = false
    button.addEventListener('click', () => {
      button.disabled = true
      music.authorize().then(sync).catch(() => {
        status.textContent = text('Authorization could not finish. Try again.', '授权未完成。请重试。')
      }).finally(() => { button.disabled = false })
    })
    disconnect.addEventListener('click', () => {
      disconnect.disabled = true
      music.unauthorize().then(sync).catch(() => {
        status.textContent = text('Disconnect could not finish. Try again.', '断开连接未完成。请重试。')
      }).finally(() => { disconnect.disabled = false })
    })
  }).catch(() => {
    status.textContent = text('Apple Music sign-in is unavailable.', 'Apple Music 登录暂不可用。')
  })
}

/**
 * Serve the fixed-origin MusicKit Web device page under a publisher-issued developer key.
 * @param {Request} request - Fixed-route request from the originating device.
 * @param {object} env - Publisher approval, Media Services private key, and identifiers.
 * @returns {Promise<Response>} No-store page or a closed gate.
 */
export async function appleMusicDevicePage(request, env) {
  const url = new URL(request.url)
  if (url.origin !== ORIGIN || url.pathname !== DEVICE_PATH || url.search || request.method !== 'GET') {
    return new Response(null, { status: 400, headers: NO_STORE })
  }
  let token
  try {
    token = await developerToken(env)
  } catch {
    return new Response(null, { status: 503, headers: NO_STORE })
  }
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(24)))
  const headers = {
    ...NO_STORE,
    'content-type': 'text/html; charset=utf-8',
    'cross-origin-opener-policy': 'same-origin-allow-popups',
    'content-security-policy': [
      "default-src 'none'",
      `script-src 'nonce-${nonce}' https://js-cdn.music.apple.com`,
      'connect-src https://api.music.apple.com https://authorize.music.apple.com https://play.itunes.apple.com https://buy.itunes.apple.com',
      'frame-src https://authorize.music.apple.com https://play.itunes.apple.com',
      'form-action https://authorize.music.apple.com',
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  }
  const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Apple Music · Cantilune</title></head>
<body>
<main>
<h1>Apple Music</h1>
<p id="status" role="status" aria-live="polite">Loading Apple Music…</p>
<button id="connect" type="button" disabled>Connect Apple Music</button>
<button id="disconnect" type="button" hidden>Disconnect Apple Music</button>
</main>
<script nonce="${nonce}">(${initializeDevicePage.toString()})(${JSON.stringify(token)}, ${JSON.stringify(TITLE)}, ${createAppleMusicDeviceBridge.toString()});</script>
<script src="${SDK}" defer></script>
</body>
</html>`
  return new Response(body, { status: 200, headers })
}
