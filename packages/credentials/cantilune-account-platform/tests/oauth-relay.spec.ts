import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import AuthorizationService from '@moonweaveai/cantilune-authorization'
import type { AccountClientMetadata } from '@moonweaveai/cantilune-cantilune-account'
import { LocalCredentialProvider } from '@moonweaveai/cantilune-credentials-local'
import WebServer from '@moonweaveai/cantilune-host-webserver'
import { Config, PlatformAccount, type Config as PlatformConfig } from '../src/index.ts'
import { pollRelayOAuth, prepareRelayOAuth } from '../src/oauth-relay.ts'

const RELAY_ORIGIN = 'https://auth.moonweaveai.org'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  while (cleanups.length) await cleanups.pop()!()
})

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function bodyText(init?: RequestInit): string {
  return typeof init?.body === 'string' ? init.body : ''
}

const client: AccountClientMetadata = {
  version: '1.0.0',
  locale: 'en',
  timezoneOffsetSeconds: 0,
}

async function createRelayFixture(config: PlatformConfig = { oauthRelayOrigin: RELAY_ORIGIN }) {
  const home = await mkdtemp(join(tmpdir(), 'cantilune-oauth-relay-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  const ctx = new Context()
  const web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await web
  const credentials = ctx.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
  await credentials
  const authorization = ctx.plugin(AuthorizationService)
  await authorization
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
  return {
    ctx,
    account,
    callbackOrigin: `http://127.0.0.1:${ctx.webServer.port}`,
    async waitPhase(phase: string) {
      for await (const state of account.watch(states.signal)) {
        if (state.attempt?.phase === phase) return state
      }
      throw new Error(`missing phase ${phase}`)
    },
  }
}

describe('oauth-relay helper', () => {
  it('prepares, polls (202 -> 200), retires, and resolves Google relay identity', async () => {
    let preparedState = ''
    let preparedProof = ''
    let statusCalls = 0
    let disconnectBody: Record<string, unknown> | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const headers = new Headers(init?.headers)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) {
        const body = JSON.parse(bodyText(init)) as { state: string; verifier: string }
        preparedState = body.state
        preparedProof = headers.get('authorization')?.replace(/^Bearer /, '') ?? ''
        expect(body.state.startsWith('google.')).toBe(true)
        expect(body.state.slice('google.'.length)).toHaveLength(43)
        expect(body.verifier).toHaveLength(43)
        expect(preparedProof).toHaveLength(43)
        return json({ ok: true, clientId: 'google-relay-client-id' })
      }
      const parsedUrl = new URL(url)
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status') {
        expect(init?.method).toBe('GET')
        expect(init?.body).toBeUndefined()
        expect(headers.get('authorization')).toBe(`Bearer ${preparedProof}`)
        expect(parsedUrl.searchParams.get('state')).toBe(preparedState)
        statusCalls += 1
        if (statusCalls === 1) return json({ account: null }, 202)
        return json({ account: '  Alice.Example@Gmail.com  ' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) {
        expect(headers.get('authorization')).toBe(`Bearer ${preparedProof}`)
        disconnectBody = JSON.parse(bodyText(init)) as Record<string, unknown>
        return json({ ok: true }, 200)
      }
      return json({}, 404)
    }))

    const prepared = await prepareRelayOAuth(RELAY_ORIGIN, 'google', AbortSignal.timeout(2_000))
    const authorize = new URL(prepared.authorizeUrl)
    expect(authorize.origin).toBe('https://accounts.google.com')
    expect(authorize.pathname).toBe('/o/oauth2/v2/auth')
    expect(authorize.searchParams.get('client_id')).toBe('google-relay-client-id')
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${RELAY_ORIGIN}/oauth/feeds/callback`)
    expect(authorize.searchParams.get('response_type')).toBe('code')
    expect(authorize.searchParams.get('scope')).toBe('openid email profile https://www.googleapis.com/auth/calendar.calendarlist.readonly')
    expect(authorize.searchParams.get('state')).toBe(prepared.state)
    expect(authorize.searchParams.get('prompt')).toBe('select_account')
    expect(authorize.searchParams.get('code_challenge')).toBeNull()

    const identity = await pollRelayOAuth(RELAY_ORIGIN, 'google', prepared.state, prepared.proof, AbortSignal.timeout(2_000), 10)
    expect(statusCalls).toBe(2)
    expect(disconnectBody).toEqual({ state: prepared.state, retireOnly: 'true' })
    expect(identity).toEqual({
      subject: 'google:alice.example@gmail.com',
      email: 'alice.example@gmail.com',
      name: 'alice.example',
    })
  })

  it('prepares with S256 PKCE, polls (202 -> 200), retires, and enriches GitHub relay identity', async () => {
    let preparedVerifier = ''
    let statusCalls = 0
    let disconnectCalled = false
    let githubUserAgent: string | null = null
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const headers = new Headers(init?.headers)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) {
        const body = JSON.parse(bodyText(init)) as { state: string; verifier: string }
        expect(body.state.startsWith('github.')).toBe(true)
        preparedVerifier = body.verifier
        return json({ ok: true, clientId: 'github-relay-client-id' })
      }
      const parsedUrl = new URL(url)
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status') {
        expect(init?.method).toBe('GET')
        expect(parsedUrl.searchParams.get('state')?.startsWith('github.')).toBe(true)
        statusCalls += 1
        if (statusCalls === 1) return json({ account: null }, 202)
        return json({ account: 'octocat' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) {
        disconnectCalled = true
        return json({ ok: true }, 200)
      }
      if (url === 'https://api.github.com/users/octocat') {
        githubUserAgent = headers.get('user-agent')
        return json({
          id: 583231,
          login: 'octocat',
          name: 'The Octocat',
          email: 'octocat@github.com',
          avatar_url: 'https://avatars.githubusercontent.com/u/583231',
        })
      }
      return json({}, 404)
    }))

    const prepared = await prepareRelayOAuth(RELAY_ORIGIN, 'github', AbortSignal.timeout(2_000))
    const authorize = new URL(prepared.authorizeUrl)
    expect(authorize.origin).toBe('https://github.com')
    expect(authorize.pathname).toBe('/login/oauth/authorize')
    expect(authorize.searchParams.get('client_id')).toBe('github-relay-client-id')
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${RELAY_ORIGIN}/oauth/feeds/callback`)
    expect(authorize.searchParams.get('scope')).toBe('read:user user:email')
    expect(authorize.searchParams.get('state')).toBe(prepared.state)
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    const expectedChallenge = createHash('sha256').update(preparedVerifier).digest('base64url')
    expect(authorize.searchParams.get('code_challenge')).toBe(expectedChallenge)

    const identity = await pollRelayOAuth(RELAY_ORIGIN, 'github', prepared.state, prepared.proof, AbortSignal.timeout(2_000), 10)
    expect(statusCalls).toBe(2)
    expect(disconnectCalled).toBe(true)
    expect(githubUserAgent).toBe('Cantilune')
    expect(identity).toEqual({
      subject: '583231',
      email: 'octocat@github.com',
      name: 'The Octocat',
      picture: 'https://avatars.githubusercontent.com/u/583231',
    })
  })

  it('falls back cleanly when GitHub public profile fails and maps 403/410 relay status errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const parsedUrl = new URL(url)
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status') {
        expect(init?.method).toBe('GET')
        expect(parsedUrl.searchParams.get('state')).toBe('github.state')
        return json({ account: 'OctoFallback' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) throw new Error('network down')
      if (url === 'https://api.github.com/users/OctoFallback') throw new Error('rate limited')
      return json({}, 404)
    }))

    await expect(
      pollRelayOAuth(RELAY_ORIGIN, 'github', 'github.state', 'proof', AbortSignal.timeout(2_000), 10),
    ).resolves.toEqual({
      subject: 'github:octofallback',
      email: 'octofallback@users.noreply.github.com',
      name: 'OctoFallback',
    })

    vi.stubGlobal('fetch', vi.fn(async () => json({}, 403)))
    await expect(
      pollRelayOAuth(RELAY_ORIGIN, 'google', 'google.state', 'proof', AbortSignal.timeout(2_000), 10),
    ).rejects.toThrow('denied')

    vi.stubGlobal('fetch', vi.fn(async () => json({}, 410)))
    await expect(
      pollRelayOAuth(RELAY_ORIGIN, 'google', 'google.state', 'proof', AbortSignal.timeout(2_000), 10),
    ).rejects.toThrow('expired')
  })
})

describe('PlatformAccount first-party OAuth relay integration', () => {
  it('defaults oauthRelayOrigin to empty and rejects non-HTTPS relay origins', () => {
    expect(Config({}).oauthRelayOrigin).toBe('')
    expect(() => new PlatformAccount(new Context(), { oauthRelayOrigin: 'http://auth.moonweaveai.org' }))
      .toThrow('account: oauthRelayOrigin')
  })

  it('advertises Google and GitHub as broker-configured and completes 1-click Google relay sign-in', async () => {
    let statusCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const parsedUrl = new URL(url)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) return json({ ok: true, clientId: 'google-cid' })
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status' && init?.method === 'GET') {
        statusCalls += 1
        if (statusCalls === 1) return json({ account: null }, 202)
        return json({ account: 'relay-user@gmail.com' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) return json({ ok: true }, 200)
      return json({}, 404)
    }))

    const f = await createRelayFixture()
    const initial = await f.account.getState()
    expect(initial.providers?.google).toEqual({ mode: 'broker', configured: true })
    expect(initial.providers?.github).toEqual({ mode: 'broker', configured: true, supportsDeviceFlow: true })

    const waitingPromise = f.waitPhase('waiting-browser')
    await f.account.startOAuth(client, f.callbackOrigin, 'desktop', 'google', 'login')
    const waiting = await waitingPromise
    expect(waiting.attempt?.provider).toBe('google')
    expect(waiting.attempt?.authorizeUrl).toContain('https://accounts.google.com/o/oauth2/v2/auth')

    const succeeded = await f.waitPhase('succeeded')
    expect(succeeded.status).toBe('credential-stored')
    const identity = await f.account.getActiveIdentity()
    expect(identity?.email).toBe('relay-user@gmail.com')
    expect(identity?.name).toBe('relay-user')
    expect(identity?.providers).toContain('google')
  })

  it('completes 1-click GitHub relay sign-in and maps 403 denial to cancelled', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const parsedUrl = new URL(url)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) return json({ ok: true, clientId: 'gh-cid' })
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status' && init?.method === 'GET') {
        return json({ account: 'monalisa' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) return json({ ok: true }, 200)
      if (url === 'https://api.github.com/users/monalisa') {
        return json({ id: 9001, login: 'monalisa', name: 'Mona Lisa', email: 'mona@github.test', avatar_url: 'https://avatars.githubusercontent.com/u/9001' })
      }
      return json({}, 404)
    }))

    const f = await createRelayFixture()
    await f.account.startOAuth(client, f.callbackOrigin, 'web', 'github', 'login')
    const succeeded = await f.waitPhase('succeeded')
    expect(succeeded.status).toBe('credential-stored')
    const identity = await f.account.getActiveIdentity()
    expect(identity?.email).toBe('mona@github.test')
    expect(identity?.name).toBe('Mona Lisa')
    expect(identity?.avatarUrl).toBe('https://avatars.githubusercontent.com/u/9001')

    await f.account.signOut(client)

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.href
      const parsedUrl = new URL(url)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) return json({ ok: true, clientId: 'gh-cid' })
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status' && init?.method === 'GET') {
        return json({}, 403)
      }
      return json({}, 404)
    }))
    await f.account.startOAuth(client, f.callbackOrigin, 'web', 'github', 'login')
    const cancelled = await f.waitPhase('cancelled')
    expect(cancelled.status).toBe('signed-out')
  })

  it('redirects standalone /auth/complete OAuth directly to Google and auto-completes via relay poll', async () => {
    const realFetch = globalThis.fetch
    let allowApprove = false
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) return json({ ok: true, clientId: 'standalone-google-cid' })
      const parsedUrl = new URL(url)
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status' && init?.method === 'GET') {
        if (!allowApprove) return json({ account: null }, 202)
        return json({ account: 'standalone@gmail.com' }, 200)
      }
      if (url === `${RELAY_ORIGIN}/oauth/feeds/disconnect`) return json({ ok: true }, 200)
      return json({}, 404)
    }))

    const f = await createRelayFixture()
    await f.account.startSignIn(client, f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authorizeUrl = new URL(waiting.attempt!.authorizeUrl!)
    const state = authorizeUrl.searchParams.get('state')!
    const nonce = authorizeUrl.searchParams.get('nonce')!

    const redirectResponse = await realFetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state,
        nonce,
        action: 'oauth',
        provider: 'google',
      }).toString(),
      redirect: 'manual',
    })
    expect(redirectResponse.status).toBe(302)
    const location = redirectResponse.headers.get('location')
    expect(location).toBeTruthy()
    const providerRedirect = new URL(location!)
    expect(providerRedirect.origin).toBe('https://accounts.google.com')
    expect(providerRedirect.searchParams.get('client_id')).toBe('standalone-google-cid')

    allowApprove = true
    const succeeded = await f.waitPhase('succeeded')
    expect(succeeded.status).toBe('credential-stored')
    const identity = await f.account.getActiveIdentity()
    expect(identity?.email).toBe('standalone@gmail.com')
  })

  it('propagates standalone relay expiry/protocol failures instead of hanging in waiting-browser', async () => {
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('http://127.0.0.1:')) return realFetch(input, init)
      if (url === `${RELAY_ORIGIN}/oauth/feeds/prepare`) return json({ ok: true, clientId: 'standalone-gh-cid' })
      const parsedUrl = new URL(url)
      if (parsedUrl.origin === RELAY_ORIGIN && parsedUrl.pathname === '/oauth/feeds/status' && init?.method === 'GET') {
        return json({ error: 'authorization-expired' }, 410)
      }
      return json({}, 404)
    }))

    const f = await createRelayFixture()
    await f.account.startSignIn(client, f.callbackOrigin, 'web')
    const waiting = await f.waitPhase('waiting-browser')
    const authorizeUrl = new URL(waiting.attempt!.authorizeUrl!)
    const state = authorizeUrl.searchParams.get('state')!
    const nonce = authorizeUrl.searchParams.get('nonce')!

    const redirectResponse = await realFetch(`${f.callbackOrigin}/auth/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        state,
        nonce,
        action: 'oauth',
        provider: 'github',
      }).toString(),
      redirect: 'manual',
    })
    expect(redirectResponse.status).toBe(302)
    const expired = await f.waitPhase('expired')
    expect(expired.attempt?.errorCode).toBe('expired')
  })
})
