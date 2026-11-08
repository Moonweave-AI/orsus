/** Read new active listings from a selected store owned by the authorized AliExpress seller. */
import { invalidWorkspaceResponse, readWorkspaceJson, workspaceItem } from './workspace-request.mjs'

const GATEWAY = 'https://api-sg.aliexpress.com'
const PROFILE = 'aliexpress.solution.merchant.profile.get'
const PRODUCTS = 'aliexpress.solution.product.list.get'
const STORE = /^(?:https:\/\/www\.aliexpress\.com\/store\/)?([1-9]\d{0,19})\/?$/
const PAGE_SIZE = 20
const MAX_PAGES = 3
const DAY = 86_400_000

function reject(status) {
  throw new Response(null, { status })
}

function identifier(value) {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof id === 'string' && /^[1-9]\d{0,19}$/.test(id) ? id : undefined
}

function credential(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,16384}$/.test(value)
}

function settings(env) {
  const key = env.FEED_ALIEXPRESS_CLIENT_ID
  const secret = env.FEED_ALIEXPRESS_CLIENT_SECRET
  if (env.FEED_ALIEXPRESS_SELLER_READ_ENABLED !== 'true'
    || typeof key !== 'string' || !/^[A-Za-z0-9_-]{3,80}$/.test(key) || !credential(secret)) reject(503)
  return { key, secret }
}

async function sign(fields, secret, prefix = '') {
  const data = Object.keys(fields).sort().map(name => name + fields[name]).join('')
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signed = await crypto.subtle.sign('HMAC', key, encoder.encode(prefix + data))
  return Array.from(new Uint8Array(signed), value => value.toString(16).padStart(2, '0')).join('').toUpperCase()
}

async function request(url, params, secret, fetcher, signal, prefix = '') {
  const signature = await sign(params, secret, prefix)
  const response = await fetcher(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ ...params, sign: signature }),
  })
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retry = status === 429 && response.headers.get('retry-after')
    await response.body?.cancel().catch(error => {
      void error // The provider status determines the recovery action.
    })
    throw new Response(null, { status, ...(retry && { headers: { 'retry-after': retry } }) })
  }
  const data = await readWorkspaceJson(response)
  const code = data?.error_response?.code ?? data?.code
  if (code === 'InvalidAccessToken' || code === 'IllegalAccessToken' || code === 'AccessTokenExpired'
    || code === 'InvalidSession' || code === 'InvalidRefreshToken') reject(401)
  if (code === 'InsufficientPermission') reject(403)
  if (code === 'ApiCallLimit' || code === 'AppCallLimited') reject(429)
  if (String(code) !== '0' || data.error_response) throw invalidWorkspaceResponse()
  return data
}

function sellerApi(env, token, fetcher, signal) {
  const { key, secret } = settings(env)
  if (!credential(token)) reject(401)
  return async (method, extra = {}) => {
    const url = new URL(`${GATEWAY}/sync`)
    url.searchParams.set('method', method)
    const response = await request(url, {
      ...extra, method, app_key: key, session: token, timestamp: String(Date.now()),
      sign_method: 'sha256', format: 'json', v: '2.0', simplify: 'true',
    }, secret, fetcher, signal)
    return response[method.replaceAll('.', '_') + '_response'] ?? response
  }
}

async function profile(call) {
  const value = await call(PROFILE)
  const storeId = identifier(value?.shop_id)
  const owner = value?.merchant_login_id
  if (!storeId || typeof owner !== 'string' || !/^[A-Za-z0-9_.@-]{1,128}$/.test(owner)) {
    throw invalidWorkspaceResponse()
  }
  return { storeId, owner }
}

async function tokenRequest(path, fields, env, fetcher) {
  const { key, secret } = settings(env)
  const signal = AbortSignal.timeout(10_000)
  const data = await request(`${GATEWAY}/rest${path}`, {
    ...fields, app_key: key, timestamp: String(Date.now()), sign_method: 'sha256',
  }, secret, fetcher, signal, path)
  const duration = value => typeof value === 'number' || (typeof value === 'string' && /^\d{1,10}$/.test(value))
    ? Number(value) : NaN
  const expiresIn = duration(data.expires_in)
  const refreshIn = duration(data.refresh_expires_in)
  if (!credential(data.access_token) || !Number.isSafeInteger(expiresIn) || expiresIn <= 0
    || !Number.isSafeInteger(refreshIn) || refreshIn < 0 || (refreshIn > 0 && !credential(data.refresh_token))) {
    throw invalidWorkspaceResponse()
  }
  return {
    token: data.access_token, ...(refreshIn > 0 && { refresh: data.refresh_token }), expiresAt: Date.now() + expiresIn * 1000,
  }
}

/**
 * Begin seller consent with an approved publisher application.
 * @param {string} state - Single-use state owned by the broker.
 * @param {string} callback - Publisher callback registered with AliExpress.
 * @param {object} env - Publisher approval and credential bindings.
 * @returns {{url: string, record: {kind: string}}} Consent URL and broker pending-record fields.
 */
export function startAliExpressSellerConsent(state, callback, env) {
  const { key } = settings(env)
  const url = new URL(`${GATEWAY}/oauth/authorize`)
  url.search = new URLSearchParams({
    client_id: key, response_type: 'code', redirect_uri: callback, force_auth: 'true', state,
  }).toString()
  return { url: url.href, record: { kind: 'pending' } }
}

/**
 * Exchange the approved seller's code and bind the grant to its verified store.
 * @param {string} code - One-time authorization code supplied by the platform callback.
 * @param {object} env - Publisher approval and credential bindings.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<object>} Broker session identified by the verified store ID.
 */
export async function exchangeAliExpressSellerConsent(code, env, fetcher) {
  if (!credential(code) || code.length > 1024) reject(400)
  const grant = await tokenRequest('/auth/token/create', { code }, env, fetcher)
  const seller = await profile(sellerApi(env, grant.token, fetcher, AbortSignal.timeout(10_000)))
  return { kind: 'session', ...grant, account: seller.storeId }
}

/**
 * Rotate a seller grant after verifying that the replacement still belongs to the same store.
 * @param {{token: string, refresh?: string, account: string}} session - Broker-owned seller session.
 * @param {object} env - Publisher approval and credential bindings.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<object>} Replacement session with rotated credentials.
 */
export async function refreshAliExpressSellerGrant(session, env, fetcher) {
  if (!credential(session.refresh)) reject(401)
  const grant = await tokenRequest('/auth/token/refresh', { refresh_token: session.refresh }, env, fetcher)
  const seller = await profile(sellerApi(env, grant.token, fetcher, AbortSignal.timeout(10_000)))
  if (seller.storeId !== session.account) reject(403)
  const replacement = { ...session, ...grant }
  if (!grant.refresh) delete replacement.refresh
  return replacement
}

/**
 * Parse a seller's AliExpress store selection.
 * @param {string | undefined} value - Numeric store ID or its canonical buyer storefront URL.
 * @returns {string | undefined} Store ID to match against the grant.
 */
export function aliExpressSellerSelector(value) {
  return STORE.exec(value ?? '')?.[1]
}

function datestring(value) {
  return new Date(value).toISOString().slice(0, 19).replace('T', ' ')
}

function createdAt(value) {
  if (typeof value !== 'string') return undefined
  if (/^\d{13}$/.test(value)) return datestring(Number(value))
  if (!/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return undefined
  const candidate = Date.parse(value.replace(' ', 'T') + 'Z')
  return Number.isFinite(candidate) && datestring(candidate) === value ? value : undefined
}

/**
 * Read recently created active products after matching both the authorized store and the listing owner.
 * @param {string} storeId - Selected provider store ID.
 * @param {{token: string, account: string}} session - Broker-owned verified seller session.
 * @param {object} env - Publisher approval and credential bindings.
 * @param {typeof fetch} fetcher - Guarded broker transport.
 * @returns {Promise<object[]>} Bounded active products in creation-time order.
 */
export async function readAliExpressSellerFeed(storeId, session, env, fetcher) {
  if (!identifier(storeId)) reject(400)
  if (storeId !== session.account) reject(403)
  const call = sellerApi(env, session.token, fetcher, AbortSignal.timeout(10_000))
  const seller = await profile(call)
  if (seller.storeId !== storeId) reject(403)
  const today = Math.floor(Date.now() / DAY) * DAY
  const from = datestring(today - 7 * DAY)
  const through = datestring(today + 2 * DAY)
  const items = new Map()
  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await call(PRODUCTS, { aeop_a_e_product_list_query: JSON.stringify({
      product_status_type: 'onSelling', owner_member_id: seller.owner,
      current_page: page, page_size: PAGE_SIZE, gmt_create_start: from, gmt_create_end: through,
    }) })
    const result = response?.result
    const total = Number(result?.total_page)
    const count = Number(result?.product_count)
    const rows = result?.aeop_a_e_product_display_d_t_o_list
    if (String(result?.success) !== 'true' || Number(result.current_page) !== page
      || !Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(count) || count < 0
      || (result.error_code && String(result.error_code) !== '0')) throw invalidWorkspaceResponse()
    if (page === 1 && count === 0 && total <= 1 && (rows === undefined || (Array.isArray(rows) && rows.length === 0))) break
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > PAGE_SIZE || page > total) throw invalidWorkspaceResponse()
    for (const product of rows) {
      const id = identifier(product?.product_id)
      const created = createdAt(product?.gmt_create)
      if (!id || !created || product.owner_member_id !== seller.owner || created < from || created > through) {
        throw invalidWorkspaceResponse()
      }
      const item = workspaceItem(id, product.subject, `https://www.aliexpress.com/item/${id}.html`)
      items.set(id, { created, item: { ...item, summary: `AliExpress · Active listing · Created ${created}` } })
    }
    if (page === total) break
  }
  return [...items.values()].sort((left, right) => right.created.localeCompare(left.created)).map(row => row.item)
}
