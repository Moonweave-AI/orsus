import { generateKeyPairSync } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AuthorizationService from '@moonweaveai/dsh-authorization'
import type { AccountClientMetadata } from '@moonweaveai/dsh-cantilune-account'
import { LocalCredentialProvider } from '@moonweaveai/dsh-credentials-local'
import WebServer from '@moonweaveai/dsh-host-webserver'
import { handleAuthRequest, type AuthBrokerDatabase, type AuthBrokerEnv } from '../src/auth-broker.ts'
import { AccountDirectory, DirectoryError } from '../src/directory.ts'
import { PlatformAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const client = (): AccountClientMetadata => ({ version: '1.2.3', locale: 'en', timezoneOffsetSeconds: 0 })

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

async function fixture(config: {
  googleClientId?: string
  githubClientId?: string
  appleClientId?: string
  appleTeamId?: string
  appleKeyId?: string
  applePrivateKey?: string
  authBrokerOrigin?: string
  passwordMaxFailures?: number
  passwordWindowMs?: number
} = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-identity-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  let initBody: Record<string, string> = {}
  const server = createServer((req, res) => { void handle(req, res) })
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'GET') {
      const value = req.url === '/auth-api/v0/users/current'
        ? { id: 'platform-user', email: 'masked@example.invalid', id_profile: { name: 'Platform', picture: null } }
        : { normal_wallets: [{ currency: 'CNY', balance: '1.00' }], bonus_wallets: [] }
      res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: value } }))
      return
    }
    const chunks: Buffer[] = []
    for await (const value of req) {
      const chunk: unknown = value
      if (Buffer.isBuffer(chunk)) chunks.push(chunk)
      else if (typeof chunk === 'string') chunks.push(Buffer.from(chunk))
      else throw new Error('Invalid account fixture request chunk')
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string>
    const value = req.url?.endsWith('auth_init')
      ? (initBody = body, { authorize_url: `${origin}/dsh/authorize?authorize_id=test`, expires_in: 600, authorize_id: 'test' })
      : { user: null, token: 'dsh_mock_test', authorized_url: `${origin}/dsh/authorized` }
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: value } }))
  }
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listener')
  const origin = `http://127.0.0.1:${address.port}`
  cleanups.push(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
  const ctx = new Context()
  const web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await web
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  const provider = ctx.plugin(PlatformAccount, { platformOrigin: origin, allowLoopbackHttp: true, ...config })
  await provider
  cleanups.push(async () => { await provider.dispose(); await authorization.dispose(); await credentials.dispose(); await web.dispose() })
  const account = ctx.cantiluneAccount as PlatformAccount
  const states = new AbortController()
  cleanups.push(async () => { states.abort() })
  return {
    account, origin, callbackOrigin: `http://127.0.0.1:${ctx.webServer.port}`, init: () => initBody,
    async wait(phase: string) {
      for await (const state of account.watch(states.signal)) if (state.attempt?.phase === phase) return state
      throw new Error(`missing ${phase}`)
    },
    async untilAuthorize(part: string) {
      for await (const state of account.watch(states.signal)) {
        if (state.attempt?.authorizeUrl?.includes(part)) return state
      }
      throw new Error(`missing ${part}`)
    },
  }
}

it('rejects provider sign-in that cannot reach a callback or a token endpoint', async () => {
  const f = await fixture({ googleClientId: 'google-client' })
  await expect(f.account.startOAuth(client(), 'https://example.com', 'web', 'google', 'login')).rejects.toThrow('account: protocol')
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input).startsWith('https://oauth2.googleapis.com/')) return new Response('no', { status: 500 })
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'web', 'google', 'register')
  const page = await f.untilAuthorize('accounts.google.com')
  const state = new URL(page.attempt?.authorizeUrl ?? '').searchParams.get('state')
  const rejected = await fetch(`${f.callbackOrigin}/oauth/callback`, { method: 'HEAD' })
  expect(rejected.status).toBe(400)
  const truncated = await fetch(`${f.callbackOrigin}/oauth/callback`, { method: 'POST', body: 'x'.repeat(9_000) })
  expect(truncated.status).toBe(400)
  const missing = await fetch(`${f.callbackOrigin}/oauth/callback`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'code=only' })
  expect(missing.status).toBe(400)
  const duplicated = await fetch(`${f.callbackOrigin}/oauth/callback`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'code=a&code=b&state=one',
  })
  expect(duplicated.status).toBe(400)
  const failed = await fetch(`${f.callbackOrigin}/oauth/callback?code=x&state=${state}`)
  expect(failed.status).toBe(204)
  await f.wait('failed')
})

it('maps directory failures onto account errors', async () => {
  const f = await fixture()
  vi.spyOn(AccountDirectory.prototype, 'register').mockRejectedValueOnce(new Error('disk'))
  await expect(f.account.register(client(), f.callbackOrigin, 'web', 'a@b.co', 'correct-horse')).rejects.toThrow('account: protocol')
  vi.spyOn(AccountDirectory.prototype, 'login').mockRejectedValueOnce(new DirectoryError('storage'))
  await expect(f.account.signInWithPassword(client(), f.callbackOrigin, 'web', 'a@b.co', 'correct-horse')).rejects.toThrow('account: storage')
})

it('signs in with a password after registration without a platform grant', async () => {
  const f = await fixture()
  expect((await f.account.register(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')).status).toBe('credential-stored')
  expect(await f.account.getBalance(client())).toEqual({ status: 'not-provided' })
  await f.account.signOut(client())
  expect((await f.account.getState()).status).toBe('signed-out')
  expect((await f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')).status).toBe('credential-stored')
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'person@example.com' } })
})

it('enforces a local password retry window across repeated checks and then accepts the correct password', async () => {
  const f = await fixture({ passwordMaxFailures: 2, passwordWindowMs: 2_000 })
  const email = 'limited@example.invalid'
  const correct = 'Correct-password1'
  await f.account.register(client(), f.callbackOrigin, 'desktop', email, correct)
  await f.account.signOut(client())
  const signIn = (address: string, password: string) => f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', address, password)
  await expect(signIn(email, 'Wrong-password1')).rejects.toThrow()
  expect(await signIn(email.toUpperCase(), 'Wrong-password2')).toMatchObject({ status: 'signed-out', passwordRetryAfterSeconds: expect.any(Number) as number })
  expect(await signIn(email, correct)).toMatchObject({ status: 'signed-out', passwordRetryAfterSeconds: expect.any(Number) as number })
  await expect.poll(async () => (await signIn(email, correct)).status, { timeout: 4000 }).toBe('credential-stored')
})

it('renders a browser denial only for the matching waiting account attempt', async () => {
  const f = await fixture()
  await f.account.startSignIn(client(), f.callbackOrigin, 'desktop')
  await f.wait('waiting-browser')
  const callback = new URL(f.init().redirect_uri!)
  callback.searchParams.set('error', 'access_denied')
  callback.searchParams.set('state', 'different-state')
  expect((await fetch(callback)).status).toBe(400)
  callback.searchParams.set('state', f.init().state!)
  const result = await fetch(callback)
  expect(result.status).toBe(200)
  expect(await result.text()).toContain('Sign-in was cancelled')
  expect(await f.account.getState()).toMatchObject({ status: 'signed-out', attempt: { phase: 'cancelled' } })
})

it('refreshes account watchers after saving the registered person’s local display profile', async () => {
  const f = await fixture()
  await f.account.register(client(), f.callbackOrigin, 'desktop', 'profile@example.invalid', 'Profile-password1')
  const scope = new AbortController()
  const accountStates = f.account.watch(scope.signal)[Symbol.asyncIterator]()
  try {
    await accountStates.next()
    const refreshing = accountStates.next()
    await f.account.updateLocalProfile('Registered profile', 'data:image/png;base64,aaaa')
    expect((await refreshing).value).toMatchObject({ status: 'credential-stored' })
    expect(await f.account.getProfile(client())).toMatchObject({
      status: 'ready', value: { name: 'Registered profile', avatarUrl: 'data:image/png;base64,aaaa' },
    })
  } finally {
    scope.abort()
    await accountStates.return?.()
  }
})

it('trades a code delivered to the isolated mailbox for a new password', async () => {
  const f = await fixture()
  const email = 'qa-reset@example.invalid'
  const original = 'First-password1'
  const replacement = 'Second-password2'
  vi.stubEnv('CANTILUNE_RESET_EMAIL_API_KEY', 'isolated-fixture')
  vi.stubEnv('CANTILUNE_RESET_EMAIL_FROM', 'sender@example.invalid')
  let code: string | undefined
  const deliveries = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(requestUrl(input)).toBe('https://api.resend.com/emails')
    expect(init?.method).toBe('POST')
    const message = JSON.parse(init?.body as string) as { to: string[]; text: string }
    expect(message.to).toEqual([email])
    code = message.text.trim().split('\n').at(-1)
    return Response.json({ id: 'isolated' })
  })
  vi.stubGlobal('fetch', deliveries)
  await f.account.register(client(), f.callbackOrigin, 'desktop', email, original)
  await f.account.signOut(client())
  expect(await f.account.requestPasswordReset(email)).toEqual({ sent: true, cooldownSeconds: 60 })
  expect(deliveries).toHaveBeenCalledOnce()
  expect(code).toMatch(/^[0-9a-f]{32}$/u)
  expect(await f.account.resetPassword(code!, replacement)).toEqual({ reset: true })
  await expect(f.account.resetPassword(code!, original)).rejects.toThrow()
  await expect(f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', email, original)).rejects.toThrow()
  expect((await f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', email, replacement)).status).toBe('credential-stored')
})

it('signs in from the loopback page when a provider client is not configured', async () => {
  const f = await fixture({ githubClientId: 'github-client' })
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'github', 'login')
  const page = await f.untilAuthorize('/oauth/local')
  const authorize = new URL(page.attempt?.authorizeUrl ?? '')
  expect((await fetch(`${f.callbackOrigin}/oauth/local`)).status).toBe(400)
  const form = await fetch(authorize)
  expect(form.status).toBe(200)
  expect(await form.text()).toContain('GitHub')
  const rejected = await fetch(`${f.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'not-an-email', password: 'correct-horse', state: authorize.searchParams.get('state') ?? '', provider: 'github' }),
  })
  expect(rejected.status).toBe(400)
  const created = await fetch(`${f.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: authorize.searchParams.get('state') ?? '', provider: 'github' }),
  })
  expect(created.status).toBe(200)
  await f.wait('succeeded')
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'ada@example.com', name: 'ada' } })
  expect(await f.account.resolveToken('https://api.deepseek.com')).toBeUndefined()
  await f.account.signOut(client())
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'github', 'login')
  const again = new URL((await f.untilAuthorize('/oauth/local')).attempt?.authorizeUrl ?? '')
  const wrong = await fetch(`${f.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'wrong-password', state: again.searchParams.get('state') ?? '', provider: 'github' }),
  })
  expect(wrong.status).toBe(400)
  expect((await fetch(again, { method: 'HEAD' })).status).toBe(400)
  const returned = await fetch(`${f.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: again.searchParams.get('state') ?? '', provider: 'github' }),
  })
  expect(returned.status).toBe(200)
  await f.wait('succeeded')
})

it('keeps a platform grant when an email account signs in afterwards', async () => {
  const f = await fixture()
  await f.account.startSignIn(client(), f.callbackOrigin, 'desktop')
  await f.wait('waiting-browser')
  expect((await fetch(`${f.callbackOrigin}/oauth/callback?code=test&state=${f.init().state}`, { redirect: 'manual' })).status).toBe(302)
  await f.wait('succeeded')
  await f.account.register(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')
  expect(await f.account.getBalance(client())).toMatchObject({ status: 'ready', value: [{ balance: '1.00' }] })
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'person@example.com' } })
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'github', 'login')
  const local = new URL((await f.untilAuthorize('/oauth/local')).attempt?.authorizeUrl ?? '')
  expect((await fetch(`${f.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'person@example.com', password: 'correct-horse', state: local.searchParams.get('state') ?? '', provider: 'github' }),
  })).status).toBe(200)
  await f.wait('succeeded')
  expect(await f.account.getBalance(client())).toMatchObject({ status: 'ready', value: [{ balance: '1.00' }] })
})

it('explains a refused local sign-in in the page language', async () => {
  const zh = (): AccountClientMetadata => ({ version: '1.2.3', locale: 'zh', timezoneOffsetSeconds: 0 })
  const google = await fixture()
  await google.account.startOAuth(zh(), google.callbackOrigin, 'web', 'google', 'login')
  const g = new URL((await google.untilAuthorize('/oauth/local')).attempt?.authorizeUrl ?? '')
  expect(await (await fetch(g)).text()).toContain('使用 Google 继续')
  const zhState = g.searchParams.get('state') ?? ''
  const zhRejected = await fetch(`${google.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ state: zhState, provider: 'google' }),
  })
  expect(await zhRejected.text()).toContain('请填写有效的邮箱')
  vi.spyOn(AccountDirectory.prototype, 'admitPassword').mockRejectedValueOnce(new DirectoryError('conflict'))
  expect(await (await fetch(`${google.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: zhState, provider: 'google' }),
  })).text()).toContain('已经绑定')
  vi.spyOn(AccountDirectory.prototype, 'admitPassword').mockRejectedValueOnce(new Error('disk'))
  expect(await (await fetch(`${google.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: zhState, provider: 'google' }),
  })).text()).toContain('暂时无法保存')
  expect(await (await fetch(`${google.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: zhState, provider: 'google' }),
  })).text()).toContain('登录完成')
  await google.account.signOut(zh())
  await google.account.startOAuth(zh(), google.callbackOrigin, 'web', 'google', 'login')
  const again = new URL((await google.untilAuthorize('/oauth/local')).attempt?.authorizeUrl ?? '')
  expect(await (await fetch(`${google.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'wrong-password', state: again.searchParams.get('state') ?? '', provider: 'google' }),
  })).text()).toContain('邮箱或密码不正确')
  const apple = await fixture({ appleClientId: 'apple-client' })
  await apple.account.startOAuth(client(), apple.callbackOrigin, 'web', 'apple', 'login')
  const applePage = await apple.untilAuthorize('/oauth/local')
  const a = new URL(applePage.attempt?.authorizeUrl ?? '')
  const applePageResponse = await fetch(a)
  const applePageHtml = await applePageResponse.text()
  expect(applePageHtml).toContain('Continue with Apple')
  const styleNonce = /<style nonce="([^"]+)"/.exec(applePageHtml)![1]
  expect(applePageResponse.headers.get('content-security-policy'))
    .toBe(`default-src 'none'; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'`)
  expect(applePageHtml).toContain('prefers-color-scheme: dark')
  vi.spyOn(AccountDirectory.prototype, 'admitPassword').mockRejectedValueOnce(new DirectoryError('conflict'))
  const conflict = await fetch(`${apple.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: a.searchParams.get('state') ?? '', provider: 'apple' }),
  })
  expect(await conflict.text()).toContain('already linked')
  vi.spyOn(AccountDirectory.prototype, 'admitPassword').mockRejectedValueOnce(new Error('disk'))
  expect(await (await fetch(`${apple.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: a.searchParams.get('state') ?? '', provider: 'apple' }),
  })).text()).toContain('Could not save')
  const { LocalPasswordLimit } = await import('../src/password-throttle.ts')
  vi.spyOn(AccountDirectory.prototype, 'admitPassword').mockRejectedValueOnce(new LocalPasswordLimit(12))
  const limitedRes = await fetch(`${apple.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: a.searchParams.get('state') ?? '', provider: 'apple' }),
  })
  expect(limitedRes.status).toBe(429)
  expect(limitedRes.headers.get('retry-after')).toBe('12')
  expect((await fetch(`${apple.callbackOrigin}/oauth/local`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: 'ada@example.com', password: 'correct-horse', state: 'nope', provider: 'apple' }),
  })).status).toBe(400)
  expect((await fetch(`${apple.callbackOrigin}/oauth/local`, {
    method: 'POST', body: 'x'.repeat(9_000),
  })).status).toBe(400)
  await apple.account.cancelSignIn(applePage.attempt!.id)
  expect((await apple.account.getState()).attempt?.phase).not.toBe('waiting-browser')
}, 20_000)

it('rejects an unknown password before asking the platform to authorize', async () => {
  const f = await fixture()
  await expect(f.account.signInWithPassword(client(), f.callbackOrigin, 'web', 'missing@example.com', 'correct-horse')).rejects.toThrow('account: protocol')
  expect(f.init()).toEqual({})
})

it('registers an email account and signs that person in', async () => {
  const f = await fixture()
  expect((await f.account.register(client(), f.callbackOrigin, 'desktop', 'Person@Example.com', 'correct-horse')).status).toBe('credential-stored')
  expect(f.init()).toEqual({})
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'person@example.com', name: 'person' } })
  expect(await f.account.getBalance(client())).toEqual({ status: 'not-provided' })
  expect(await f.account.resolveToken('https://api.deepseek.com')).toBeUndefined()
  await f.account.signOut(client())
  expect(await f.account.getProfile(client())).toBeNull()
  expect((await f.account.getState()).status).toBe('signed-out')
})

it('proves Google and signs that person in', async () => {
  const f = await fixture({ googleClientId: 'google-client' })
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'token' })
    if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({ sub: 'google-1', email: 'ada@example.com', email_verified: true, name: 'Ada' })
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'web', 'google', 'register')
  const providerPage = await f.untilAuthorize('accounts.google.com')
  const authorize = new URL(providerPage.attempt?.authorizeUrl ?? '')
  expect(authorize.origin).toBe('https://accounts.google.com')
  const providerCallback = await fetch(`${f.callbackOrigin}/oauth/callback?code=provider-code&state=${authorize.searchParams.get('state')}`)
  expect(providerCallback.status).toBe(204)
  await f.wait('succeeded')
  expect(f.init()).toEqual({})
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { name: 'Ada', contact: 'ada@example.com' } })
  expect((await f.account.getState()).status).toBe('credential-stored')
})

it('signs in a new provider account from the login action', async () => {
  const f = await fixture({ googleClientId: 'google-client' })
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'token' })
    if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json({ sub: 'google-1', email: 'ada@example.com', email_verified: true, name: 'Ada' })
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'web', 'google', 'login')
  const page = await f.untilAuthorize('accounts.google.com')
  const state = new URL(page.attempt?.authorizeUrl ?? '').searchParams.get('state')
  expect((await fetch(`${f.callbackOrigin}/oauth/callback?code=provider-code&state=${state}`)).status).toBe(204)
  await f.wait('succeeded')
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'ada@example.com' } })
})

it('accepts an Apple form callback and signs that person in', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const f = await fixture({ appleClientId: 'apple-client', appleTeamId: 'team', appleKeyId: 'key', applePrivateKey: pem })
  const payload = Buffer.from(JSON.stringify({ sub: 'apple-1', email: 'relay@privaterelay.appleid.com' })).toString('base64url')
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (url.startsWith('https://appleid.apple.com/auth/token')) return Response.json({ id_token: `h.${payload}.s` })
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'apple', 'register')
  expect((await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'github', 'login')).attempt?.authorizeUrl).toContain('appleid.apple.com')
  const providerPage = await f.untilAuthorize('appleid.apple.com')
  const authorize = new URL(providerPage.attempt?.authorizeUrl ?? '')
  const posted = await fetch(`${f.callbackOrigin}/oauth/callback`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: 'apple-code', state: authorize.searchParams.get('state') ?? '' }),
  })
  expect(posted.status).toBe(204)
  await f.wait('succeeded')
  expect(f.init()).toEqual({})
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'relay@privaterelay.appleid.com' } })
})

function memoryEmailDatabase(): AuthBrokerDatabase {
  const rows = new Map<string, { id: string; email: string; name: string; salt: string; hash: string }>()
  return {
    prepare(query: string) {
      const statement = {
        values: [] as string[],
        bind(...values: string[]) { statement.values = values; return statement },
        first<T>(): Promise<T | null> { return Promise.resolve((rows.get(statement.values[0] ?? '') ?? null) as T | null) },
        run(): Promise<unknown> {
          if (!query.startsWith('INSERT')) return Promise.resolve({})
          const [id, email, name, salt, hash] = statement.values
          if (email === undefined || rows.has(email)) return Promise.reject(new Error('UNIQUE constraint failed: users.email'))
          if (id !== undefined && name !== undefined && salt !== undefined && hash !== undefined) {
            rows.set(email, { id, email, name, salt, hash })
          }
          return Promise.resolve({})
        },
      }
      return statement
    },
  }
}

it('stores email registration and password sign-in on the auth broker', async () => {
  const f = await fixture({ authBrokerOrigin: 'https://auth.example' })
  const brokerEnv: AuthBrokerEnv = {
    PUBLIC_ORIGIN: 'https://auth.example', GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret',
    GITHUB_CLIENT_ID: 'github-id', GITHUB_CLIENT_SECRET: 'github-secret', TICKET_KEY: 'ticket-key', DB: memoryEmailDatabase(),
  }
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    if (url.startsWith('https://auth.example/email/')) return handleAuthRequest(new Request(url, init), brokerEnv)
    return realFetch(input, init)
  }))
  expect((await f.account.register(client(), f.callbackOrigin, 'desktop', 'Person@Example.com', 'correct-horse')).status).toBe('credential-stored')
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { contact: 'person@example.com', name: 'person' } })
  await f.account.signOut(client())
  expect((await f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')).status).toBe('credential-stored')
  await expect(f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'wrong-password')).rejects.toThrow('account: protocol')
  await expect(f.account.register(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')).rejects.toThrow('account: protocol')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('Storage', { status: 500 })))
  await expect(f.account.register(client(), f.callbackOrigin, 'desktop', 'other@example.com', 'correct-horse')).rejects.toThrow('account: storage')
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
  await expect(f.account.signInWithPassword(client(), f.callbackOrigin, 'desktop', 'person@example.com', 'correct-horse')).rejects.toThrow('account: protocol')
})

it('signs Google in through the auth broker', async () => {
  const f = await fixture({ authBrokerOrigin: 'https://auth.example' })
  let state = ''
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input) === 'https://auth.example/oauth/redeem') {
      return Response.json({ provider: 'google', subject: 'google-1', email: 'ada@example.com', name: 'Ada', state })
    }
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'google', 'login')
  const page = await f.untilAuthorize('https://auth.example/oauth/start')
  const authorize = new URL(page.attempt?.authorizeUrl ?? '')
  state = authorize.searchParams.get('state') ?? ''
  expect(authorize.searchParams.get('provider')).toBe('google')
  expect(authorize.searchParams.get('return_origin')).toBe(f.callbackOrigin)
  const callback = await fetch(`${f.callbackOrigin}/oauth/callback?code=ticket-1&state=${state}`)
  expect(callback.status).toBe(200)
  expect(await callback.text()).toContain('Sign-in is complete')
  await f.wait('succeeded')
  expect(await f.account.getProfile(client())).toMatchObject({ status: 'ready', value: { name: 'Ada', contact: 'ada@example.com' } })
})

it('rejects a broker ticket for a different provider and keeps Apple on the loopback page', async () => {
  const f = await fixture({ authBrokerOrigin: 'https://auth.example' })
  let state = ''
  let rejectTicket = false
  const realFetch = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (requestUrl(input) === 'https://auth.example/oauth/redeem') {
      if (rejectTicket) return new Response('no', { status: 400 })
      return Response.json({ provider: 'github', subject: '9', email: 'ada@example.com', name: 'Ada', state })
    }
    return realFetch(input, init)
  }))
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'google', 'login')
  const page = await f.untilAuthorize('https://auth.example/oauth/start')
  state = new URL(page.attempt?.authorizeUrl ?? '').searchParams.get('state') ?? ''
  expect((await fetch(`${f.callbackOrigin}/oauth/callback?code=ticket-1&state=${state}`)).status).toBe(200)
  expect((await f.wait('failed')).attempt?.errorCode).toBe('protocol')
  rejectTicket = true
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'google', 'login')
  const again = new URL((await f.untilAuthorize('https://auth.example/oauth/start')).attempt?.authorizeUrl ?? '')
  state = again.searchParams.get('state') ?? ''
  expect((await fetch(`${f.callbackOrigin}/oauth/callback?code=ticket-1&state=${state}`)).status).toBe(200)
  expect((await f.wait('failed')).attempt?.errorCode).toBe('protocol')
  await f.account.startOAuth(client(), f.callbackOrigin, 'desktop', 'apple', 'login')
  expect((await f.untilAuthorize('/oauth/local')).attempt?.authorizeUrl).toContain('/oauth/local')
})
