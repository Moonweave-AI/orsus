import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AuthorizationService from '@moonweaveai/cantilune-authorization'
import type { AccountClientMetadata, ActiveAccountIdentity } from '@moonweaveai/cantilune-cantilune-account'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import { LocalCredentialProvider } from '@moonweaveai/cantilune-credentials-local'
import WebServer from '@moonweaveai/cantilune-host-webserver'
import { Config, PlatformAccount, type Config as PlatformConfig } from '../src/index.ts'
import { StandalonePkceFlow, verifyPkceS256 } from '../src/standalone-auth.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

const client = (locale = 'en'): AccountClientMetadata => ({
  version: '1.0.0',
  locale,
  timezoneOffsetSeconds: 0,
})

async function createStandaloneFixture(config: PlatformConfig = {}) {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-standalone-auth-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  const web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await web
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
  // Default config: platformOrigin === '' and inferenceOrigin === ''
  const provider = ctx.plugin(PlatformAccount, config)
  await provider
  cleanups.push(async () => {
    await provider.dispose()
    await authorization.dispose()
    await credentials.dispose()
    await web.dispose()
  })
  const account = ctx.cantiluneAccount as PlatformAccount
  const states = new AbortController()
  cleanups.push(async () => { states.abort() })
  const identityEvents: Array<ActiveAccountIdentity | null> = []
  ctx.on('cantilune-account/identity-changed', (identity) => { identityEvents.push(identity) })
  return {
    ctx,
    account,
    callbackOrigin: `http://127.0.0.1:${ctx.webServer.port}`,
    identityEvents,
    async waitPhase(phase: string) {
      for await (const state of account.watch(states.signal)) {
        if (state.attempt?.phase === phase) return state
      }
      throw new Error(`missing phase ${phase}`)
    },
  }
}

describe('standalone first-party Cantilune PKCE browser auth', () => {
  it('defaults platformOrigin and inferenceOrigin to empty strings with empty external links', async () => {
    const resolved = Config({})
    expect(resolved.platformOrigin).toBe('')
    expect(resolved.inferenceOrigin).toBe('')
    const f = await createStandaloneFixture()
    const state = await f.account.getState()
    expect(state.status).toBe('signed-out')
    expect(state.links).toEqual({ usageUrl: '', topUpUrl: '' })
    expect(await f.account.resolveToken('https://api.deepseek.com/v1/chat/completions')).toBeUndefined()
    expect(await f.account.getPlatformSession()).toBeNull()
  })

  it('registers with scrypt password hashing, rejects duplicate email with 409, and completes PKCE auth', async () => {
    const f = await createStandaloneFixture()
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authorizeUrl = waiting.attempt?.authorizeUrl
    expect(authorizeUrl).toBeDefined()
    const parsedAuthorize = new URL(authorizeUrl!)
    expect(parsedAuthorize.origin).toBe(f.callbackOrigin)
    expect(parsedAuthorize.pathname).toBe('/auth/authorize')
    expect(parsedAuthorize.href).not.toContain('deepseek')
    const stateParam = parsedAuthorize.searchParams.get('state')!
    const challengeParam = parsedAuthorize.searchParams.get('code_challenge')!
    const nonceParam = parsedAuthorize.searchParams.get('nonce')!
    expect(stateParam.length).toBeGreaterThan(16)
    expect(challengeParam.length).toBeGreaterThan(16)
    expect(parsedAuthorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(parsedAuthorize.searchParams.get('redirect_uri')).toBe(`${f.callbackOrigin}/oauth/callback`)

    // GET /auth/authorize renders artistic Cantilune UI with dark/light theme, language toggle, password inputs, and zero legacy branding
    parsedAuthorize.searchParams.set('theme', 'dark')
    const pageResponse = await fetch(parsedAuthorize.href)
    expect(pageResponse.status).toBe(200)
    const html = await pageResponse.text()
    expect(html).toContain('data-theme="dark"')
    expect(html).toContain('Cantilune')
    expect(html).toContain('Continue with Google')
    expect(html).toContain('Continue with GitHub')
    expect(html).toContain('type="password"')
    expect(html).toContain('PKCE S256 · scrypt verified · Local-first credentials')
    expect(html).toContain('lang=zh')
    expect(html).not.toContain('continue-local')
    expect(html.toLowerCase()).not.toContain('deepseek')
    expect(html).not.toContain('DSH')

    // Explicit ?lang=zh&theme=light switches language and theme cleanly
    const zhUrl = new URL(parsedAuthorize.href)
    zhUrl.searchParams.set('theme', 'light')
    zhUrl.searchParams.set('lang', 'zh')
    const zhHtml = await (await fetch(zhUrl.href)).text()
    expect(zhHtml).toContain('data-theme="light"')
    expect(zhHtml).toContain('登录 Cantilune')
    expect(zhHtml).toContain('PKCE S256 · scrypt 密码校验 · 本地优先凭证')

    // POST /auth/complete (action=register) hashes password with scrypt and redirects with PKCE code
    const registerPassword = 'Moonweave-Secret-2026'
    const completeResponse = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: stateParam,
        nonce: nonceParam,
        action: 'register',
        email: 'alice@cantilune.app',
        name: 'Alice Chen',
        password: registerPassword,
        confirm_password: registerPassword,
      }).toString(),
      redirect: 'manual',
    })
    expect(completeResponse.status).toBe(302)
    const location = completeResponse.headers.get('location')
    expect(location).toBeDefined()
    const callbackUrl = new URL(location!)
    expect(callbackUrl.origin).toBe(f.callbackOrigin)
    expect(callbackUrl.pathname).toBe('/oauth/callback')
    expect(callbackUrl.searchParams.get('state')).toBe(stateParam)
    expect(callbackUrl.searchParams.get('code')?.length).toBeGreaterThan(16)

    // Stored directory record contains salted scrypt hash and NEVER plaintext password
    const directoryRecord = await f.ctx.credentials.readRecord(credentialKey('cantilune-account-platform', 'identity'))
    expect(directoryRecord?.kind).toBe('grant')
    const serialized = JSON.stringify(directoryRecord)
    expect(serialized).not.toContain(registerPassword)
    expect(serialized).toContain('"salt"')
    expect(serialized).toContain('"hash"')

    // GET /oauth/callback verifies PKCE S256 verifier, activates user, stores cantilune_identity_ grant
    const callbackResponse = await fetch(callbackUrl.href)
    expect(callbackResponse.status).toBe(200)
    const doneHtml = await callbackResponse.text()
    expect(doneHtml).toContain('Cantilune')
    expect(doneHtml.toLowerCase()).not.toContain('deepseek')

    const succeeded = await f.waitPhase('succeeded')
    expect(succeeded.status).toBe('credential-stored')
    expect(succeeded.links).toEqual({ usageUrl: '', topUpUrl: '' })

    const active = await f.account.getActiveIdentity()
    expect(active).toMatchObject({
      email: 'alice@cantilune.app',
      name: 'Alice Chen',
      verified: true,
    })
    expect(f.identityEvents.at(-1)?.email).toBe('alice@cantilune.app')

    const profile = await f.account.getProfile(client('en'))
    expect(profile).toEqual({
      status: 'ready',
      value: {
        id: active!.userId,
        name: 'Alice Chen',
        contact: 'alice@cantilune.app',
        avatarUrl: null,
      },
    })

    // Routes are cleaned up after the attempt completes
    expect((await fetch(parsedAuthorize.href)).status).toBe(404)

    // Duplicate email registration returns 409 and does NOT issue a PKCE code
    await f.account.signOut(client('en'))
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const secondWaiting = await f.waitPhase('waiting-browser')
    const secondAuth = new URL(secondWaiting.attempt!.authorizeUrl!)
    const dupResponse = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: secondAuth.searchParams.get('state')!,
        nonce: secondAuth.searchParams.get('nonce')!,
        action: 'register',
        email: 'alice@cantilune.app',
        name: 'Alice Duplicate',
        password: 'Another-Password-2026',
        confirm_password: 'Another-Password-2026',
      }).toString(),
      redirect: 'manual',
    })
    expect(dupResponse.status).toBe(409)
    expect(dupResponse.headers.get('location')).toBeNull()
    expect(await dupResponse.text()).toContain('already exists')
    expect(await f.account.getActiveIdentity()).toBeNull()
  })

  it('verifies scrypt password on login, rejects wrong/unknown passwords with 401, throttles with 429, and rejects continue-local bypass', async () => {
    const f = await createStandaloneFixture({ passwordMaxFailures: 2, passwordWindowMs: 30_000 })
    await f.account.register(client('en'), f.callbackOrigin, 'web', 'bob@cantilune.app', 'correct-horse-battery')
    const registered = await f.account.getActiveIdentity()
    expect(registered?.email).toBe('bob@cantilune.app')
    await f.account.signOut(client('en'))
    expect(await f.account.getActiveIdentity()).toBeNull()

    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authUrl = new URL(waiting.attempt!.authorizeUrl!)
    const goodState = authUrl.searchParams.get('state')!
    const goodNonce = authUrl.searchParams.get('nonce')!

    // Legacy passwordless continue-local bypass is rejected with 400
    const bypassRes = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'continue-local',
        user_id: registered!.userId,
      }).toString(),
      redirect: 'manual',
    })
    expect(bypassRes.status).toBe(400)
    expect(bypassRes.headers.get('location')).toBeNull()

    // Unknown email returns 401 and issues NO PKCE code
    const unknownRes = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'login',
        email: 'nobody@cantilune.app',
        password: 'correct-horse-battery',
      }).toString(),
      redirect: 'manual',
    })
    expect(unknownRes.status).toBe(401)
    expect(unknownRes.headers.get('location')).toBeNull()

    // Wrong password returns 401 and issues NO PKCE code (1st failure)
    const wrongOne = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'login',
        email: 'bob@cantilune.app',
        password: 'wrong-password-1',
      }).toString(),
      redirect: 'manual',
    })
    expect(wrongOne.status).toBe(401)
    expect(wrongOne.headers.get('location')).toBeNull()

    // Correct password succeeds before throttle triggers and issues a valid PKCE code
    const okLogin = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'login',
        email: 'bob@cantilune.app',
        password: 'correct-horse-battery',
      }).toString(),
      redirect: 'manual',
    })
    expect(okLogin.status).toBe(302)
    const cbLocation = okLogin.headers.get('location')
    expect(cbLocation).toContain('/oauth/callback?')
    expect((await fetch(cbLocation!)).status).toBe(200)
    await f.waitPhase('succeeded')
    expect((await f.account.getActiveIdentity())?.email).toBe('bob@cantilune.app')

    // Trigger PasswordThrottle (2 failures -> 429 with retry-after)
    await f.account.signOut(client('en'))
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const waiting2 = await f.waitPhase('waiting-browser')
    const authUrl2 = new URL(waiting2.attempt!.authorizeUrl!)
    const state2 = authUrl2.searchParams.get('state')!
    const nonce2 = authUrl2.searchParams.get('nonce')!
    const failA = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state: state2, nonce: nonce2, action: 'login', email: 'bob@cantilune.app', password: 'wrong-password-a' }).toString(),
      redirect: 'manual',
    })
    expect(failA.status).toBe(401)
    const failB = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state: state2, nonce: nonce2, action: 'login', email: 'bob@cantilune.app', password: 'wrong-password-b' }).toString(),
      redirect: 'manual',
    })
    expect(failB.status).toBe(429)
    expect(Number(failB.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(failB.headers.get('location')).toBeNull()
  })

  it('redirects configured Google & GitHub OAuth on /auth/authorize with PKCE & state, exchanges code, and persists account', async () => {
    const f = await createStandaloneFixture({
      googleClientId: 'google-direct-id',
      githubClientId: 'github-direct-id',
      githubClientSecret: 'github-direct-secret',
    })
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (target === 'https://oauth2.googleapis.com/token') {
        return Response.json({ access_token: 'google-live-access-token' })
      }
      if (target === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return Response.json({
          sub: 'google-sub-99',
          email: 'ada@google.test',
          email_verified: true,
          name: 'Ada Google',
          picture: 'https://lh3.googleusercontent.com/ada.png',
        })
      }
      if (target === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'github-live-access-token' })
      }
      if (target === 'https://api.github.com/user') {
        return Response.json({
          id: 4242,
          email: 'octo@github.test',
          name: 'Octo GitHub',
          login: 'octo',
          avatar_url: 'https://avatars.githubusercontent.com/u/4242',
        })
      }
      return realFetch(input, init)
    }))

    // 1. Google OAuth redirect from /auth/authorize
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const w1 = await f.waitPhase('waiting-browser')
    const auth1 = new URL(w1.attempt!.authorizeUrl!)
    const googleRedirect = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: auth1.searchParams.get('state')!,
        nonce: auth1.searchParams.get('nonce')!,
        action: 'oauth',
        provider: 'google',
      }).toString(),
      redirect: 'manual',
    })
    expect(googleRedirect.status).toBe(302)
    const googleTarget = new URL(googleRedirect.headers.get('location')!)
    expect(googleTarget.origin).toBe('https://accounts.google.com')
    expect(googleTarget.pathname).toBe('/o/oauth2/v2/auth')
    expect(googleTarget.searchParams.get('client_id')).toBe('google-direct-id')
    expect(googleTarget.searchParams.get('response_type')).toBe('code')
    expect(googleTarget.searchParams.get('code_challenge_method')).toBe('S256')
    expect(googleTarget.searchParams.get('code_challenge')?.length).toBeGreaterThan(20)
    expect(googleTarget.searchParams.get('redirect_uri')).toBe(`${f.callbackOrigin}/api/auth/oauth/callback`)
    const googleState = googleTarget.searchParams.get('state')!
    expect(googleState.length).toBeGreaterThan(20)

    const googleCb = await fetch(`${f.callbackOrigin}/api/auth/oauth/callback?code=google-auth-code&state=${encodeURIComponent(googleState)}`)
    expect(googleCb.status).toBe(200)
    await f.waitPhase('succeeded')
    expect(await f.account.getActiveIdentity()).toMatchObject({
      email: 'ada@google.test',
      name: 'Ada Google',
      providers: ['google'],
      verified: true,
    })

    // 2. GitHub OAuth redirect from /auth/authorize
    await f.account.signOut(client('en'))
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const w2 = await f.waitPhase('waiting-browser')
    const auth2 = new URL(w2.attempt!.authorizeUrl!)
    const githubRedirect = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: auth2.searchParams.get('state')!,
        nonce: auth2.searchParams.get('nonce')!,
        action: 'oauth',
        provider: 'github',
      }).toString(),
      redirect: 'manual',
    })
    expect(githubRedirect.status).toBe(302)
    const githubTarget = new URL(githubRedirect.headers.get('location')!)
    expect(githubTarget.origin).toBe('https://github.com')
    expect(githubTarget.pathname).toBe('/login/oauth/authorize')
    expect(githubTarget.searchParams.get('client_id')).toBe('github-direct-id')
    expect(githubTarget.searchParams.get('code_challenge_method')).toBe('S256')
    expect(githubTarget.searchParams.get('code_challenge')?.length).toBeGreaterThan(20)
    const githubState = githubTarget.searchParams.get('state')!

    const githubCb = await fetch(`${f.callbackOrigin}/api/auth/oauth/callback?code=github-auth-code&state=${encodeURIComponent(githubState)}`)
    expect(githubCb.status).toBe(200)
    await f.waitPhase('succeeded')
    expect(await f.account.getActiveIdentity()).toMatchObject({
      email: 'octo@github.test',
      name: 'Octo GitHub',
      providers: ['github'],
      verified: true,
    })
  })

  it('never fakes unconfigured Google/GitHub OAuth and redirects immediately after saving inline OAuth credentials', async () => {
    const f = await createStandaloneFixture()
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authUrl = new URL(waiting.attempt!.authorizeUrl!)
    const goodState = authUrl.searchParams.get('state')!
    const goodNonce = authUrl.searchParams.get('nonce')!

    // Clicking unconfigured Google does NOT forge an account or redirect to local callback
    const unconfiguredRes = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'oauth',
        provider: 'google',
      }).toString(),
      redirect: 'manual',
    })
    expect(unconfiguredRes.status).toBe(400)
    expect(unconfiguredRes.headers.get('location')).toBeNull()
    const setupHtml = await unconfiguredRes.text()
    expect(setupHtml).toContain(`${f.callbackOrigin}/api/auth/oauth/callback`)
    expect(setupHtml).toContain('Configure Google OAuth 2.0')
    expect(await f.account.getActiveIdentity()).toBeNull()

    // Saving a Google Client ID inline immediately redirects to real accounts.google.com
    const configuredRedirect = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: goodState,
        nonce: goodNonce,
        action: 'configure-oauth',
        provider: 'google',
        client_id: 'saved-google-client-id',
      }).toString(),
      redirect: 'manual',
    })
    expect(configuredRedirect.status).toBe(302)
    const location = new URL(configuredRedirect.headers.get('location')!)
    expect(location.origin).toBe('https://accounts.google.com')
    expect(location.pathname).toBe('/o/oauth2/v2/auth')
    expect(location.searchParams.get('client_id')).toBe('saved-google-client-id')
    expect(location.searchParams.get('code_challenge_method')).toBe('S256')
  })

  it('supports verified token sign-in and user cancellation from the authorize form', async () => {
    const f = await createStandaloneFixture()
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (target === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return Response.json({ sub: 'google-sub-1', email: 'carol@cantilune.app', email_verified: true, name: 'Carol' })
      }
      return realFetch(input, init)
    }))

    // 1. Cancel action redirects with access_denied and marks attempt cancelled
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const firstWaiting = await f.waitPhase('waiting-browser')
    const firstAuth = new URL(firstWaiting.attempt!.authorizeUrl!)
    const cancelRes = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: firstAuth.searchParams.get('state')!,
        nonce: firstAuth.searchParams.get('nonce')!,
        action: 'cancel',
      }).toString(),
      redirect: 'manual',
    })
    expect(cancelRes.status).toBe(302)
    expect(cancelRes.headers.get('location')).toContain('error=access_denied')
    await fetch(cancelRes.headers.get('location')!)
    await f.waitPhase('cancelled')
    expect(await f.account.getActiveIdentity()).toBeNull()

    // 2. Verified token sign-in flow
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const secondWaiting = await f.waitPhase('waiting-browser')
    const secondAuth = new URL(secondWaiting.attempt!.authorizeUrl!)
    const tokenRes = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state: secondAuth.searchParams.get('state')!,
        nonce: secondAuth.searchParams.get('nonce')!,
        action: 'token',
        provider: 'google',
        token: 'verified-google-token',
      }).toString(),
      redirect: 'manual',
    })
    expect(tokenRes.status).toBe(302)
    await fetch(tokenRes.headers.get('location')!)
    await f.waitPhase('succeeded')
    expect((await f.account.getActiveIdentity())?.email).toBe('carol@cantilune.app')
  })

  it('rejects bad state, bad nonce, invalid email, and forged authorization codes', async () => {
    const f = await createStandaloneFixture()
    await f.account.startSignIn(client('en'), f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authUrl = new URL(waiting.attempt!.authorizeUrl!)
    const goodState = authUrl.searchParams.get('state')!
    const goodNonce = authUrl.searchParams.get('nonce')!

    // Bad state on GET /auth/authorize
    const badStateAuth = new URL(authUrl.href)
    badStateAuth.searchParams.set('state', 'wrong-state')
    expect((await fetch(badStateAuth.href)).status).toBe(400)

    // Bad method on GET /auth/authorize and POST /auth/complete
    expect((await fetch(authUrl.href, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${f.callbackOrigin}/auth/complete`, { method: 'GET' })).status).toBe(405)

    // Bad state on POST /auth/complete
    const badStateComplete = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state: 'wrong-state', nonce: goodNonce, action: 'login', email: 'a@b.com', password: 'password123' }).toString(),
    })
    expect(badStateComplete.status).toBe(400)

    // Bad nonce on POST /auth/complete
    const badNonceComplete = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state: goodState, nonce: 'wrong-nonce', action: 'login', email: 'a@b.com', password: 'password123' }).toString(),
    })
    expect(badNonceComplete.status).toBe(400)

    // Invalid email re-renders form with 400
    const badEmailComplete = await fetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ state: goodState, nonce: goodNonce, action: 'login', email: 'not-an-email', password: 'password123' }).toString(),
    })
    expect(badEmailComplete.status).toBe(400)
    expect(await badEmailComplete.text()).toContain('Enter a valid email address.')

    // Bad state on GET /oauth/callback
    const badStateCallback = await fetch(`${f.callbackOrigin}/oauth/callback?code=fake&state=wrong-state`)
    expect(badStateCallback.status).toBe(400)

    // Forged code with valid state fails PKCE code redemption and does NOT sign in
    const forgedCallback = await fetch(`${f.callbackOrigin}/oauth/callback?code=forged-code&state=${encodeURIComponent(goodState)}`)
    expect(forgedCallback.status).toBe(200)
    const failed = await f.waitPhase('failed')
    expect(failed.attempt?.errorCode).toBe('protocol')
    expect(await f.account.getActiveIdentity()).toBeNull()
  })

  it('rejects bad PKCE S256 verifier, replayed single-use code, and expired standalone flow', () => {
    const verifier = 'correct-pkce-verifier-with-sufficient-entropy-0123456789'
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    expect(verifyPkceS256(verifier, challenge)).toBe(true)
    expect(verifyPkceS256('wrong-pkce-verifier', challenge)).toBe(false)
    expect(verifyPkceS256('', challenge)).toBe(false)

    const flow = new StandalonePkceFlow({
      state: 'state-1',
      codeChallenge: challenge,
      redirectUri: 'http://127.0.0.1:4000/oauth/callback',
      nonce: 'nonce-1',
      expiresAt: 10_000,
    })
    const code = flow.issueCode('user-123')

    // Wrong verifier is rejected without burning the code
    expect(flow.redeemCode(code, 'wrong-verifier', 5_000)).toEqual({ ok: false, reason: 'invalid-verifier' })
    // Wrong code is rejected
    expect(flow.redeemCode('wrong-code', verifier, 5_000)).toEqual({ ok: false, reason: 'invalid-code' })
    // Expired attempt is rejected
    expect(flow.redeemCode(code, verifier, 10_000)).toEqual({ ok: false, reason: 'expired' })
    // Valid code + valid verifier succeeds once
    expect(flow.redeemCode(code, verifier, 5_000)).toEqual({ ok: true, userId: 'user-123' })
    // Replaying the single-use code fails
    expect(flow.redeemCode(code, verifier, 5_001)).toEqual({ ok: false, reason: 'code-used' })
  })
})
