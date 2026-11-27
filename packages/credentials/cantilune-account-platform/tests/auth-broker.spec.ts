import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import worker, { brokerEmailAccount, handleAuthRequest, openJson, redeemBrokerTicket, sealJson, type AuthBrokerDatabase, type AuthBrokerEnv } from '../src/auth-broker.ts'

const env: AuthBrokerEnv = {
  PUBLIC_ORIGIN: 'https://auth.example',
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GITHUB_CLIENT_ID: 'github-id',
  GITHUB_CLIENT_SECRET: 'github-secret',
  TICKET_KEY: 'ticket-key',
}
const desktopState = 'a'.repeat(43)

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function requestUrl(input: RequestInfo | URL): string {
  return input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
}

function startRequest(returnOrigin = 'http://127.0.0.1:53682', provider = 'google', state = desktopState, origin = 'https://auth.example'): Request {
  const url = new URL('/oauth/start', origin)
  url.searchParams.set('provider', provider)
  url.searchParams.set('state', state)
  url.searchParams.set('return_origin', returnOrigin)
  return new Request(url)
}

async function begin(provider = 'google', returnOrigin = 'http://127.0.0.1:53682') {
  const response = await handleAuthRequest(startRequest(returnOrigin, provider), env)
  const location = new URL(response.headers.get('location') ?? 'http://127.0.0.1')
  return { response, location, state: location.searchParams.get('state') ?? '' }
}

function callbackRequest(state: string, query = ''): Request {
  if (query !== '') return new Request(`https://auth.example/oauth/callback?${query}`)
  const url = new URL('https://auth.example/oauth/callback')
  url.searchParams.set('code', 'provider-code')
  url.searchParams.set('state', state)
  return new Request(url)
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

it('answers the public root through the worker entry', async () => {
  const response = await worker.fetch(new Request('https://auth.example/'), env)
  expect(response.status).toBe(200)
  expect(await response.text()).toBe('Cantilune')
  expect((await handleAuthRequest(new Request('https://auth.example/missing'), env)).status).toBe(404)
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/start', { method: 'POST' }), env)).status).toBe(404)
  expect((await handleAuthRequest(new Request('https://evil.example/oauth/start'), env)).status).toBe(400)
  expect((await handleAuthRequest(new Request('https://auth.example/'), { ...env, TICKET_KEY: '' })).status).toBe(500)
  expect((await handleAuthRequest(new Request('https://auth.example/'), { ...env, PUBLIC_ORIGIN: 'http://auth.example' })).status).toBe(500)
  expect((await handleAuthRequest(new Request('https://auth.example/'), { ...env, PUBLIC_ORIGIN: 'https://auth.example/path' })).status).toBe(500)
  expect((await handleAuthRequest(new Request('https://auth.example/'), { ...env, PUBLIC_ORIGIN: 'not a url' })).status).toBe(500)
})

it.each([
  ['http://127.0.0.1:53682', 302],
  ['http://127.0.0.1:53682/', 302],
  ['http://localhost:53682', 302],
  ['http://[::1]:53682', 302],
  ['http://127.0.0.1', 400],
  ['http://127.0.0.1:0', 400],
  ['https://127.0.0.1:53682', 400],
  ['http://user:pass@127.0.0.1:53682', 400],
  ['http://127.0.0.1:53682/callback', 400],
  ['http://127.0.0.1:53682/?a=1', 400],
  ['http://127.0.0.1:53682/#a', 400],
  ['http://evil.example:53682', 400],
  ['not a url', 400],
])('accepts only a loopback return origin (%s)', async (returnOrigin, status) => {
  expect((await handleAuthRequest(startRequest(returnOrigin), env)).status).toBe(status)
})

it('rejects a start request that is not one Google or GitHub login', async () => {
  expect((await handleAuthRequest(startRequest('http://127.0.0.1:9', 'apple'), env)).status).toBe(400)
  expect((await handleAuthRequest(startRequest('http://127.0.0.1:9', 'google', 'short'), env)).status).toBe(400)
  const duplicated = new URL('https://auth.example/oauth/start?provider=google&provider=github&state=' + desktopState + '&return_origin=http://127.0.0.1:9')
  expect((await handleAuthRequest(new Request(duplicated), env)).status).toBe(400)
  expect((await handleAuthRequest(startRequest('http://127.0.0.1:9', 'google', desktopState), { ...env, GOOGLE_CLIENT_ID: '' })).status).toBe(400)
  expect((await handleAuthRequest(startRequest('http://127.0.0.1:9', 'github'), { ...env, GITHUB_CLIENT_SECRET: '' })).status).toBe(400)
})

it('sends Google and GitHub to their authorization pages without the client secret', async () => {
  const google = await begin()
  expect(google.response.status).toBe(302)
  expect(google.state.length).toBeGreaterThan(43)
  expect(google.location.origin).toBe('https://accounts.google.com')
  expect(google.location.searchParams.get('client_id')).toBe('google-id')
  expect(google.location.searchParams.get('redirect_uri')).toBe('https://auth.example/oauth/callback')
  expect(google.location.searchParams.get('code_challenge_method')).toBe('S256')
  expect(google.location.searchParams.has('client_secret')).toBe(false)
  const github = await begin('github')
  expect(github.location.origin).toBe('https://github.com')
  expect(github.location.searchParams.get('scope')).toBe('read:user user:email')
})

it('returns a loopback ticket after Google proves the address', async () => {
  const seen: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    seen.push(url)
    const body = typeof init?.body === 'string' ? init.body : ''
    if (url.startsWith('https://oauth2.googleapis.com/')) {
      expect(init?.redirect).toBe('manual')
      expect(new Headers(init?.headers).get('content-type')).toBe('application/x-www-form-urlencoded')
      expect(body).toContain('client_secret=google-secret')
      expect(body).toContain('code=4%2F0Acode')
      expect(body).toContain('redirect_uri=https%3A%2F%2Fauth.example%2Foauth%2Fcallback')
      return json({ access_token: 'token' })
    }
    return json({ sub: 'google-1', email: 'Ada@Example.com', email_verified: true, name: 'Ada', picture: 'https://example.com/a.png' })
  }))
  const google = await begin()
  const callback = new URL('https://auth.example/oauth/callback')
  callback.searchParams.set('state', google.state)
  callback.searchParams.set('code', '4/0Acode')
  callback.searchParams.set('iss', 'https://accounts.google.com')
  callback.searchParams.set('scope', 'email profile openid')
  callback.searchParams.set('authuser', '0')
  callback.searchParams.set('prompt', 'consent')
  const done = await handleAuthRequest(new Request(callback), env)
  expect(done.status).toBe(302)
  expect(done.headers.get('referrer-policy')).toBe('no-referrer')
  const next = new URL(done.headers.get('location') ?? '')
  expect(next.origin).toBe('http://127.0.0.1:53682')
  expect(next.pathname).toBe('/oauth/callback')
  expect(next.searchParams.get('state')).toBe(desktopState)
  const ticket = next.searchParams.get('code') ?? ''
  const redeemed = await handleAuthRequest(new Request('https://auth.example/oauth/redeem', {
    method: 'POST', body: JSON.stringify({ ticket }),
  }), env)
  expect(await redeemed.json()).toMatchObject({ provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', state: desktopState, picture: 'https://example.com/a.png' })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handleAuthRequest(new Request(input, init), env)))
  await expect(redeemBrokerTicket('https://auth.example', ticket, desktopState, AbortSignal.timeout(1_000)))
    .resolves.toEqual({ provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', picture: 'https://example.com/a.png' })
  expect(seen).toEqual(['https://oauth2.googleapis.com/token', 'https://openidconnect.googleapis.com/v1/userinfo'])
})

it('uses a verified GitHub address when the profile address is private', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, name: null, login: 'ada' })
    return json([
      { email: 'not-an-email', verified: true, primary: false },
      { email: 'hidden@example.com', verified: false, primary: true },
      { email: 'first@example.com', verified: true, primary: false },
      { email: 'second@example.com', verified: true, primary: false },
      { email: 'primary@example.com', verified: true, primary: true },
    ])
  }))
  const github = await begin('github')
  const done = await handleAuthRequest(callbackRequest(github.state), env)
  const ticket = new URL(done.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const redeemed = await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket }) }), env)
  expect(await redeemed.json()).toMatchObject({ provider: 'github', subject: '9', email: 'primary@example.com', name: 'ada' })
})

it('keeps a non-primary GitHub address and a public profile address', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: 'Public@Example.com', name: 'Ada', login: 'ada' })
    throw new Error('emails should not be read')
  }))
  const github = await begin('github')
  const done = await handleAuthRequest(callbackRequest(github.state), env)
  const ticket = new URL(done.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const redeemed = await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket }) }), env)
  expect(await redeemed.json()).toMatchObject({ email: 'public@example.com', name: 'Ada' })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, name: 'Ada', login: 'ada' })
    return json([{ email: 'only@example.com', verified: true, primary: false }])
  }))
  const fallback = await begin('github')
  const fallbackDone = await handleAuthRequest(callbackRequest(fallback.state), env)
  const fallbackTicket = new URL(fallbackDone.headers.get('location') ?? '').searchParams.get('code') ?? ''
  const fallbackRedeemed = await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket: fallbackTicket }) }), env)
  expect(await fallbackRedeemed.json()).toMatchObject({ email: 'only@example.com', name: 'Ada' })
})

it('rejects provider failures, cancelled logins, and unusable addresses', async () => {
  const google = await begin()
  const state = google.state
  const denial = await handleAuthRequest(callbackRequest(state, `error=access_denied&state=${encodeURIComponent(state)}`), env)
  expect(denial.status).toBe(302)
  const returned = new URL(denial.headers.get('location')!)
  expect(returned.pathname).toBe('/oauth/callback')
  expect(returned.searchParams.get('error')).toBe('access_denied')
  expect(returned.searchParams.has('code')).toBe(false)
  expect((await handleAuthRequest(callbackRequest('invalid-state', 'error=access_denied&state=invalid-state'), env)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(state, 'code=only'), env)).status).toBe(400)
  expect((await handleAuthRequest(new Request(`https://auth.example/oauth/callback?code=a&code=b&state=${encodeURIComponent(state)}`), env)).status).toBe(400)
  const wrongState = `${state.slice(0, -1)}${state.endsWith('a') ? 'b' : 'a'}`
  expect((await handleAuthRequest(callbackRequest(wrongState), env)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(`${state.slice(0, -1)}*`), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async () => json({ access_token: 'token' })))
  const missing = await begin()
  expect((await handleAuthRequest(callbackRequest(missing.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('token')) return json({ access_token: 'token' })
    return json({ sub: 'google-1', email: 'ada@example.com', email_verified: false })
  }))
  const unverified = await begin()
  expect((await handleAuthRequest(callbackRequest(unverified.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('token')) return json({ access_token: 'token' })
    return json({ sub: 'g'.repeat(513), email: 'ada@example.com', email_verified: true })
  }))
  const longSubject = await begin()
  expect((await handleAuthRequest(callbackRequest(longSubject.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('token')) return json({ access_token: 'token' })
    return json({ sub: 'google-1', email: 'ada@example.com' })
  }))
  const unnamed = await begin()
  const unnamedDone = await handleAuthRequest(callbackRequest(unnamed.state), env)
  const unnamedTicket = new URL(unnamedDone.headers.get('location') ?? '').searchParams.get('code') ?? ''
  expect(await (await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket: unnamedTicket }) }), env)).json()).toMatchObject({ name: '' })
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })))
  const failed = await begin()
  expect((await handleAuthRequest(callbackRequest(failed.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => requestUrl(input).includes('token') ? json({}) : new Response('no', { status: 500 })))
  const emptyToken = await begin()
  expect((await handleAuthRequest(callbackRequest(emptyToken.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('token')) return json({ access_token: 'token' })
    return new Response('no', { status: 500 })
  }))
  const profileDown = await begin()
  expect((await handleAuthRequest(callbackRequest(profileDown.state), env)).status).toBe(400)
  const idPayload = Buffer.from(JSON.stringify({
    sub: 'google-1', email: 'ada@example.com', email_verified: true, name: 'Ada',
    aud: ['google-id'], iss: 'accounts.google.com',
  })).toString('base64url')
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('token')) return json({ id_token: `h.${idPayload}.s` })
    return new Response('no', { status: 500 })
  }))
  const fromToken = await begin()
  const fromTokenDone = await handleAuthRequest(callbackRequest(fromToken.state), env)
  expect(fromTokenDone.status).toBe(302)
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'invalid_grant' }, 400)))
  const rejected = await begin()
  expect(await (await handleAuthRequest(callbackRequest(rejected.state), env)).text()).toContain('invalid_grant')
  const httpsPayload = Buffer.from(JSON.stringify({
    sub: 'google-1', email: 'ada@example.com', email_verified: true, name: 'Ada',
    aud: 'google-id', iss: 'https://accounts.google.com',
  })).toString('base64url')
  const broken = Buffer.from('not-json').toString('base64url')
  const noEmail = Buffer.from(JSON.stringify({
    sub: 'google-1', aud: 'google-id', iss: 'https://accounts.google.com',
  })).toString('base64url')
  const wrongAudience = Buffer.from(JSON.stringify({
    sub: 'google-1', email: 'ada@example.com', email_verified: true,
    aud: 'other', iss: 'https://evil.example',
  })).toString('base64url')
  const otherAudience = Buffer.from(JSON.stringify({
    sub: 'google-1', email: 'ada@example.com', email_verified: true,
    aud: ['other'], iss: 'https://accounts.google.com',
  })).toString('base64url')
  const listPayload = Buffer.from('[]').toString('base64url')
  for (const idToken of [`h.${httpsPayload}.s`, 'not-a-jwt', 'h.***.s', `h.${broken}.s`, `h.${noEmail}.s`, `h.${wrongAudience}.s`, `h.${otherAudience}.s`, `h.${listPayload}.s`]) {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (requestUrl(input).includes('token')) return json({ access_token: 'token', id_token: idToken })
      return json({ sub: 'google-1', email: 'ada@example.com', email_verified: true, name: 'Ada' })
    }))
    const started = await begin()
    const callback = new Request(`https://auth.example/oauth/callback?code=provider-code&state=${encodeURIComponent(started.state)}&code&bad=%`)
    expect((await handleAuthRequest(callback, env)).status).toBe(302)
  }
  expect(await (await handleAuthRequest(new Request('https://auth.example/oauth/callback'), env)).text()).toContain('Sign-in failed: code')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
  const offline = await begin()
  expect(await (await handleAuthRequest(callbackRequest(offline.state), env)).text()).toContain('Sign-in failed: token')
  vi.stubGlobal('fetch', vi.fn(async () => { throw 'network down' }))
  const bare = await begin()
  expect(await (await handleAuthRequest(callbackRequest(bare.state), env)).text()).toContain('Sign-in failed: token')
  vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'Bad Request' }, 400)))
  const described = await begin()
  expect(await (await handleAuthRequest(callbackRequest(described.state), env)).text()).toContain('Sign-in failed: token')
})

it('rejects a GitHub profile that has no verified address', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: '9', login: 'ada' })
    return json([{ email: 'hidden@example.com', verified: false, primary: false }])
  }))
  const github = await begin('github')
  expect((await handleAuthRequest(callbackRequest(github.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json([])
    if (url === 'https://api.github.com/user') return json(null)
    return new Response('no', { status: 500 })
  }))
  const again = await begin('github')
  expect((await handleAuthRequest(callbackRequest(again.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, login: 'ada' })
    return json({ email: 'hidden@example.com' })
  }))
  const objectEmails = await begin('github')
  expect((await handleAuthRequest(callbackRequest(objectEmails.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, name: 'Ada', login: 'ada' })
    return new Response('no', { status: 500 })
  }))
  const emailsDown = await begin('github')
  expect((await handleAuthRequest(callbackRequest(emailsDown.state), env)).status).toBe(400)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (url.startsWith('https://github.com/login/oauth/access_token')) return json({ access_token: 'token' })
    if (url === 'https://api.github.com/user') return json({ id: 9, email: null, login: 'ada' })
    return json([{ email: 'hidden@example.com', verified: false, primary: false }])
  }))
  const unverified = await begin('github')
  expect((await handleAuthRequest(callbackRequest(unverified.state), env)).status).toBe(400)
})

it('rejects expired, forged, and oversized tickets', async () => {
  const flow = {
    kind: 'flow', provider: 'google', desktopState, returnOrigin: 'http://127.0.0.1:53682',
    verifier: 'b'.repeat(43), exp: 1_000,
  }
  const sealed = await sealJson(env.TICKET_KEY, flow)
  expect((await handleAuthRequest(callbackRequest(sealed), env, 1_000 + 600_001)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(sealed), { ...env, GOOGLE_CLIENT_ID: '' }, 1_000)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(await sealJson(env.TICKET_KEY, { kind: 'nope' })), env, 1_000)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(await sealJson(env.TICKET_KEY, {
    kind: 'flow', provider: 1, desktopState: 1, returnOrigin: 1, verifier: 1, exp: 'soon',
  })), env, 1_000)).status).toBe(400)
  expect((await handleAuthRequest(callbackRequest(await sealJson(env.TICKET_KEY, { ...flow, exp: 'soon' })), env, 1_000)).status).toBe(400)
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/redeem', {
    method: 'POST', body: JSON.stringify({ ticket: await sealJson(env.TICKET_KEY, { kind: 'flow' }) }),
  }), env)).status).toBe(400)
  const ticket = await sealJson(env.TICKET_KEY, {
    kind: 'ticket', provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', state: desktopState, exp: 1_000,
  })
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket }) }), env, 2_000)).status).toBe(400)
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: '{' }), env)).status).toBe(400)
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: JSON.stringify({ ticket: 1 }) }), env)).status).toBe(400)
  expect((await handleAuthRequest(new Request('https://auth.example/oauth/redeem', { method: 'POST', body: 'x'.repeat(4_001) }), env)).status).toBe(400)
  expect(await openJson(env.TICKET_KEY, 'A'.repeat(10))).toBeUndefined()
  expect(await openJson(env.TICKET_KEY, 'A'.repeat(28))).toBeUndefined()
  expect(await openJson(env.TICKET_KEY, 'A'.repeat(29))).toBeUndefined()
  expect(await openJson(env.TICKET_KEY, `${'A'.repeat(40)}*`)).toBeUndefined()
  expect(await openJson('other-key', sealed)).toBeUndefined()
  const round = await sealJson(env.TICKET_KEY, { ok: true })
  expect(await openJson(env.TICKET_KEY, round)).toEqual({ ok: true })
})

interface MemoryDatabaseRow {
  id: string
  email: string
  name: string
  salt: string
  hash: string
}

interface MemoryDatabase extends AuthBrokerDatabase {
  rows: Map<string, MemoryDatabaseRow>
  failCreate: boolean
  failInsert: unknown
  firstRow: unknown
}

function memoryDatabase(): MemoryDatabase {
  const rows = new Map<string, MemoryDatabaseRow>()
  const rejectInsert = vi.fn<() => Promise<unknown>>()
  const database: MemoryDatabase = {
    rows, failCreate: false, failInsert: undefined, firstRow: undefined,
    prepare(query: string) {
      const statement = {
        values: [] as string[],
        bind(...values: string[]) { statement.values = values; return statement },
        first<T>(): Promise<T | null> {
          if (database.firstRow !== undefined) return Promise.resolve(database.firstRow as T | null)
          return Promise.resolve((rows.get(statement.values[0] ?? '') ?? null) as T | null)
        },
        run(): Promise<unknown> {
          if (query.startsWith('CREATE')) return database.failCreate ? Promise.reject(new Error('schema')) : Promise.resolve({})
          if (query.startsWith('INSERT')) {
            if (database.failInsert !== undefined) return rejectInsert.mockRejectedValue(database.failInsert)()
            const [id, email, name, salt, hash] = statement.values
            if (email === undefined || rows.has(email)) return Promise.reject(new Error('UNIQUE constraint failed: users.email'))
            if (id !== undefined && name !== undefined && salt !== undefined && hash !== undefined) {
              rows.set(email, { id, email, name, salt, hash })
            }
          }
          return Promise.resolve({})
        },
      }
      return statement
    },
  }
  return database
}

function emailRequest(path: string, body: unknown): Request {
  return new Request(`https://auth.example${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
}

it('stores an email account and accepts the same password later', async () => {
  const database = memoryDatabase()
  const configured = { ...env, DB: database }
  const created = await handleAuthRequest(emailRequest('/email/register', { email: 'Person@Example.com', password: 'correct-horse' }), configured)
  const account = await created.json() as { id: string; email: string; name: string }
  expect(created.status).toBe(200)
  expect(account).toMatchObject({ email: 'person@example.com', name: 'person' })
  const signedIn = await handleAuthRequest(emailRequest('/email/login', { email: 'person@example.com', password: 'correct-horse' }), configured)
  expect(await signedIn.json()).toMatchObject({ id: account.id, email: 'person@example.com' })
  expect((await handleAuthRequest(emailRequest('/email/login', { email: 'person@example.com', password: 'wrong-password' }), configured)).status).toBe(401)
  expect((await handleAuthRequest(emailRequest('/email/login', { email: 'missing@example.com', password: 'correct-horse' }), configured)).status).toBe(401)
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'person@example.com', password: 'correct-horse' }), configured)).status).toBe(409)
  expect((await handleAuthRequest(new Request('https://auth.example/email/register'), env)).status).toBe(404)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => handleAuthRequest(new Request(input, init), configured)))
  await expect(brokerEmailAccount('https://auth.example', 'login', 'person@example.com', 'correct-horse', AbortSignal.timeout(1_000)))
    .resolves.toMatchObject({ id: account.id, name: 'person' })
})

it('rejects incomplete email requests and database failures', async () => {
  const database = memoryDatabase()
  const configured = { ...env, DB: database }
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'not-an-email', password: 'correct-horse' }), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'short' }), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'x'.repeat(129) }), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co' }), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/login', '{'), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/login', 'x'.repeat(4_001)), configured)).status).toBe(400)
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'correct-horse' }), env)).status).toBe(500)
  database.failCreate = true
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'correct-horse' }), configured)).status).toBe(500)
  database.failCreate = false
  database.failInsert = new Error('disk')
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'correct-horse' }), configured)).status).toBe(500)
  database.failInsert = 'disk'
  expect((await handleAuthRequest(emailRequest('/email/register', { email: 'a@b.co', password: 'correct-horse' }), configured)).status).toBe(500)
  database.failInsert = undefined
  database.firstRow = { id: 1 }
  expect((await handleAuthRequest(emailRequest('/email/login', { email: 'a@b.co', password: 'correct-horse' }), configured)).status).toBe(401)
  database.firstRow = { id: '1', email: 'a@b.co', name: 'a', salt: 'not salt', hash: 'hash' }
  expect((await handleAuthRequest(emailRequest('/email/login', { email: 'a@b.co', password: 'correct-horse' }), configured)).status).toBe(401)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 500 })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: storage')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 401 })))
  await expect(brokerEmailAccount('https://auth.example', 'login', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'nope', email: 'a@b.co', name: 'A' })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: '11111111-1111-4111-8111-111111111111', email: 'not-an-email', name: 'A' })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: '11111111-1111-4111-8111-111111111111', email: 'a@b.co' })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).rejects.toThrow('oauth: email')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: '11111111-1111-4111-8111-111111111111', email: 'A@B.co', name: 'n'.repeat(250) })))
  await expect(brokerEmailAccount('https://auth.example', 'register', 'a@b.co', 'correct-horse', AbortSignal.timeout(1_000))).resolves.toMatchObject({ email: 'a@b.co', name: 'n'.repeat(200) })
})

it('rejects a ticket the desktop cannot bind to its attempt', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', state: 'b'.repeat(43) })))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
  vi.stubGlobal('fetch', vi.fn(async () => json({ provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', state: 'b'.repeat(16) })))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 400 })))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
  vi.stubGlobal('fetch', vi.fn(async () => json({ provider: 'google', subject: 's'.repeat(513), email: 'ada@example.com', name: 'n'.repeat(250), state: desktopState })))
  await expect(redeemBrokerTicket('https://auth.example', 'ticket', desktopState, AbortSignal.timeout(1_000))).rejects.toThrow('oauth: ticket')
})

it('uses the saved one-time mail code to replace a password in the broker database', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const sqlite = new DatabaseSync(':memory:')
  onTestFinished(() => { sqlite.close() })
  const database: AuthBrokerDatabase = {
    prepare(query) {
      const prepared = sqlite.prepare(query)
      let parameters: (string | number)[] = []
      return {
        bind(...values) { parameters = values; return this },
        first<T>() { return Promise.resolve((prepared.get(...parameters) ?? null) as T | null) },
        run() { return Promise.resolve(prepared.run(...parameters)) },
      }
    },
  }
  const delivery: string[] = []
  const address = 'recipient@example.invalid'
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.resend.com/emails')
    const body = JSON.parse(init.body as string) as { to: string[]; text: string }
    expect(body.to).toEqual([address])
    delivery.push(body.text.trim().split(/\s+/).at(-1)!)
    return json({ id: 'local-receipt' })
  })
  const mailEnv = { ...env, DB: database, RESET_EMAIL_FROM: 'sender@example.invalid', RESET_EMAIL_API_KEY: 'test' }
  const time = Date.now()
  const post = (action: string, data: Record<string, string>, now = time) =>
    handleAuthRequest(new Request('https://auth.example/email/' + action, { method: 'POST', body: JSON.stringify(data) }), mailEnv, now)
  expect((await post('register', { email: address, password: 'first-password' })).status).toBe(200)
  expect((await post('request-reset', { email: address })).status).toBe(200)
  expect((await post('request-reset', { email: address }, time + 1)).status).toBe(200)
  expect(delivery).toHaveLength(1)
  const token = delivery[0]!
  expect(token).toMatch(/^[0-9a-f]{32}$/)
  expect((await post('reset', { token, password: 'new-password' }, time + 601_000)).ok).toBe(false)
  expect((await post('reset', { token, password: 'new-password' }, time + 1)).status).toBe(200)
  expect((await post('reset', { token, password: 'another-password' }, time + 2)).ok).toBe(false)
  expect((await post('login', { email: address, password: 'first-password' })).ok).toBe(false)
  expect((await post('login', { email: address, password: 'new-password' })).ok).toBe(true)
})
