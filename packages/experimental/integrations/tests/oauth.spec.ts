import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { defineApp, oauth2 } from '../src/define.ts'
import type { Vault, VaultRecord } from '../src/internal.ts'
import { createSignIn, oauthEndpoint, type SignInDeps } from '../src/oauth.ts'
import type { AppDefinition, AuthMethod, ConnectionId, ConnectionView } from '../src/types.ts'
import { connection, memoryVault } from './events-doubles.ts'

const help = { en: 'h', zh: 'h' }
const method = oauth2({ help, scopes: ['read', 'write'], clientSecret: true, endpoints: { authorize: 'login/authorize', token: 'login/token', revoke: 'login/revoke' } })
const deviceMethod = oauth2({ help, endpoints: { authorize: 'login/authorize', token: 'login/token', device: 'login/device' } })

function app(auth: AuthMethod, server: AppDefinition['server'] = { kind: 'self-hosted', placeholder: '' }): AppDefinition {
  return defineApp({
    id: 'demo', name: 'Demo', summary: help, family: 'code', cost: 'free', server, auth: [auth], operations: [], examples: [], tested: '1',
    check: async () => ({ account: 'ada' }),
  })
}

const input = { app: 'demo', method: 'oauth', access: 'member' as const, baseUrl: 'https://git.example/forge', values: { clientId: 'cid', clientSecret: 'shh' } }

interface Answer {
  status?: number
  body: unknown
}

function boot(answers: (url: string, form: URLSearchParams) => Answer | Promise<Answer>, extra: Partial<SignInDeps> = {}) {
  let now = 1_000_000
  const sent: { url: string; form: URLSearchParams }[] = []
  const vault = memoryVault()
  const reported: unknown[] = []
  const signIn = createSignIn({
    redirectUri: () => 'http://127.0.0.1:3000/api/integrations/oauth-callback',
    vault, now: () => now, flowTtlMs: 600_000, refreshBeforeMs: 60_000, timeoutMs: 1000, maxBytes: 10_000,
    report: (error) => { reported.push(error) },
    fetch: (async (url: string, init: RequestInit) => {
      const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '')
      sent.push({ url, form })
      const answer = await answers(url, form)
      return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
    }) as typeof fetch,
    sleep: async () => {},
    ...extra,
  })
  return { signIn, sent, vault, reported, wait: (ms: number) => { now += ms } }
}

const connected = { id: 'c1' } as ConnectionView
const granted = { body: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 } }

async function started(t: ReturnType<typeof boot>, finish = vi.fn(async () => connected)) {
  const start = await t.signIn.begin(app(method), method, input, finish)
  if (start.kind !== 'browser') throw new Error('expected a browser sign-in')
  const url = new URL(start.url)
  return { flow: start.flow, url, finish, state: url.searchParams.get('state') ?? '' }
}

const back = (query: Record<string, string>) => new URL(`http://h/api/integrations/oauth-callback?${new URLSearchParams(query).toString()}`)

describe('sign-in on the server page', () => {
  it('sends a PKCE challenge and exchanges the code with its verifier, once', async () => {
    const t = boot(() => granted)
    const s = await started(t)
    expect(s.url.origin + s.url.pathname).toBe('https://git.example/forge/login/authorize')
    expect(Object.fromEntries(s.url.searchParams)).toMatchObject({ client_id: 'cid', scope: 'read write', code_challenge_method: 'S256', response_type: 'code' })
    expect(s.url.searchParams.has('client_secret')).toBe(false)
    const page = await t.signIn.callback(back({ code: 'C', state: s.state }), 'zh-CN,zh;q=0.9')
    expect(page.status).toBe(200)
    expect(page.html).toContain('请关闭此页面')
    expect(page.html).not.toContain('<script')
    const firstSent = t.sent[0]
    expect(firstSent).toBeDefined()
    expect(createHash('sha256').update(firstSent?.form.get('code_verifier') ?? '').digest('base64url')).toBe(s.url.searchParams.get('code_challenge'))
    expect(s.finish).toHaveBeenCalledWith({ accessToken: 'AT', refreshToken: 'RT', expiresAt: 4_600_000 })
    expect(t.signIn.state(s.flow)).toEqual({ status: 'connected', connection: connected })
    expect((await t.signIn.callback(back({ code: 'C', state: s.state }))).status).toBe(400)
    expect(t.sent).toHaveLength(1)
  })

  it('refuses a forged state, another issuer, and a late answer without asking for a token', async () => {
    const t = boot(() => granted)
    const first = await started(t)
    expect((await t.signIn.callback(back({ code: 'C', state: 'forged' }))).status).toBe(400)
    expect((await t.signIn.callback(back({ code: 'C', state: first.state, iss: 'https://evil.example' }))).status).toBe(400)
    expect(t.signIn.state(first.flow)).toMatchObject({ status: 'failed', problem: 'rejected' })
    const late = await started(t)
    t.wait(600_001)
    expect((await t.signIn.callback(back({ code: 'C', state: late.state }))).status).toBe(400)
    expect(t.signIn.state(late.flow)).toMatchObject({ status: 'failed', problem: 'expired' })
    expect(t.sent).toEqual([])
  })

  it('verifies callback iss URL origin and base path per RFC 9207', async () => {
    const t = boot(() => granted)
    for (const badIssuer of [
      'https://',
      'https://127.0.0.1:18443',
      'https://127.0.0.1:18443/other',
      'https://user:pw@127.0.0.1:18443/forge',
      'https://127.0.0.1:18443/forge?extra=1',
    ]) {
      const finish = vi.fn(async () => connected)
      const start = await t.signIn.begin(
        app(method),
        method,
        { ...input, baseUrl: 'https://127.0.0.1:18443/forge' },
        finish,
      )
      if (start.kind !== 'browser') throw new Error('expected browser flow')
      const state = new URL(start.url).searchParams.get('state') ?? ''
      const res = await t.signIn.callback(back({ code: 'CODE1', state, iss: badIssuer }))
      expect(res.status).toBe(400)
      expect(finish).not.toHaveBeenCalled()
    }

    const okFinish = vi.fn(async () => connected)
    const okStart = await t.signIn.begin(
      app(method),
      method,
      { ...input, baseUrl: 'https://127.0.0.1:18443/forge' },
      okFinish,
    )
    if (okStart.kind !== 'browser') throw new Error('expected browser flow')
    const okState = new URL(okStart.url).searchParams.get('state') ?? ''
    const okRes = await t.signIn.callback(back({ code: 'CODE1', state: okState, iss: 'https://127.0.0.1:18443/forge' }))
    expect(okRes.status).toBe(200)
    expect(okFinish).toHaveBeenCalledTimes(1)
    t.signIn.close()
  })

  it('keeps token endpoints on the connected server or the fixed address of the app', () => {
    const fixed = app(method, { kind: 'fixed', url: 'https://api.vendor.example', editable: true })
    expect(oauthEndpoint(fixed, 'https://api.vendor.example', 'https://vendor.example/token')).toBe('https://vendor.example/token')
    expect(() => oauthEndpoint(fixed, 'https://own.example', 'https://vendor.example/token')).toThrow(/access token/)
    expect(() => oauthEndpoint(app(method), 'https://git.example', 'https://vendor.example/token')).toThrow(/access token/)
    expect(oauthEndpoint(app(method), 'https://git.example/forge', '/login/token')).toBe('https://git.example/forge/login/token')
  })

  it('never puts a token or secret into a failure', async () => {
    const t = boot(() => ({ status: 400, body: { error: 'invalid_grant', error_description: 'secret shh code C' } }))
    const s = await started(t)
    const page = await t.signIn.callback(back({ code: 'C', state: s.state }))
    expect(JSON.stringify([page, t.signIn.state(s.flow)])).not.toMatch(/shh|secret shh/)
  })
})

describe('device sign-in', () => {
  it('waits longer when told to slow down and connects when the member approves', async () => {
    const answers = [{ body: { error: 'authorization_pending' } }, { body: { error: 'slow_down' } }, granted]
    const sleeps: number[] = []
    const t = boot(url => url.endsWith('/device')
      ? { body: { device_code: 'D', user_code: 'ABCD', verification_uri: 'https://git.example/activate', interval: 5, expires_in: 900 } }
      : (answers.shift() ?? granted), { sleep: async (ms) => { sleeps.push(ms) } })
    const finish = vi.fn(async () => connected)
    const start = await t.signIn.begin(app(deviceMethod), deviceMethod, input, finish)
    expect(start).toMatchObject({ kind: 'device', code: 'ABCD', url: 'https://git.example/activate' })
    await vi.waitFor(() => { expect(t.signIn.state(start.flow)).toMatchObject({ status: 'connected' }) })
    expect(sleeps).toEqual([5000, 5000, 10_000])
  })
})

describe('renewal and removal', () => {
  const row = connection()
  const expiring = { values: { clientId: 'cid' }, tokens: { accessToken: 'old', refreshToken: 'R1', expiresAt: 1_000_010 } }

  it('renews once for two callers and keeps the rotated refresh token', async () => {
    const t = boot(() => ({ body: { access_token: 'new', refresh_token: 'R2', expires_in: 3600 } }))
    t.vault.records.set('c1', expiring)
    const [a, b] = await Promise.all([t.signIn.fresh(row, app(method), method), t.signIn.fresh(row, app(method), method)])
    expect([a['accessToken'], b['accessToken']]).toEqual(['new', 'new'])
    expect(t.sent).toHaveLength(1)
    expect(t.vault.records.get('c1')?.tokens).toMatchObject({ accessToken: 'new', refreshToken: 'R2' })
  })

  it('keeps the refresh token when the server sends none, and reports a withdrawn grant as signed out', async () => {
    const t = boot(() => ({ body: { access_token: 'new', expires_in: 3600 } }))
    t.vault.records.set('c1', expiring)
    await t.signIn.fresh(row, app(method), method)
    expect(t.vault.records.get('c1')?.tokens?.refreshToken).toBe('R1')
    const gone = boot(() => ({ status: 400, body: { error: 'invalid_grant' } }))
    gone.vault.records.set('c1', expiring)
    await expect(gone.signIn.fresh(row, app(method), method)).rejects.toMatchObject({ problem: 'signed-out' })
    expect(gone.vault.records.get('c1')).toEqual(expiring)
  })

  it('withdraws both tokens and only reports a refusal', async () => {
    const t = boot(() => ({ body: {} }))
    await t.signIn.revoke(row, app(method), method, expiring)
    expect(t.sent.map(call => call.form.get('token'))).toEqual(['R1', 'old'])
    const bad = boot(() => ({ status: 503, body: {} }))
    await expect(bad.signIn.revoke(row, app(method), method, expiring)).resolves.toBeUndefined()
    expect(bad.reported).toHaveLength(1)
  })

  it('isolates renewals by principal scope and aborts writes when the active scope changes mid-refresh', async () => {
    let activeScope: string | null = 'account-alice'
    const byScope = new Map<string, Map<string, VaultRecord>>([
      ['account-alice', new Map([['c1', expiring]])],
      ['account-bob', new Map()],
    ])
    const scopedVault: Vault = {
      scope: () => activeScope,
      read: async id => byScope.get(activeScope ?? '')?.get(id),
      modify: async (id: ConnectionId, change, expectedScope) => {
        if (expectedScope !== undefined && activeScope !== expectedScope) {
          throw new Error('scope changed')
        }
        const bucket = byScope.get(activeScope ?? '')
        if (bucket === undefined) throw new Error('missing scope')
        const next = await change(bucket.get(id))
        if (expectedScope !== undefined && activeScope !== expectedScope) {
          throw new Error('scope changed')
        }
        bucket.set(id, next)
        return next
      },
      remove: async (id) => { byScope.get(activeScope ?? '')?.delete(id) },
    }

    let releaseRefresh!: () => void
    const gate = new Promise<void>((resolve) => { releaseRefresh = resolve })
    let enteredRefresh!: () => void
    const entered = new Promise<void>((resolve) => { enteredRefresh = resolve })

    const t = boot(async () => {
      enteredRefresh()
      await gate
      return { body: { access_token: 'alice-refreshed-at', refresh_token: 'alice-R2', expires_in: 3600 } }
    }, { vault: scopedVault })

    const aliceRow = connection({ principalScope: 'account-alice' })
    const renewal = t.signIn.fresh(aliceRow, app(method), method)
    await entered
    activeScope = 'account-bob'
    releaseRefresh()

    await expect(renewal).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(byScope.get('account-bob')?.size).toBe(0)
    expect(byScope.get('account-alice')?.get('c1')).toEqual(expiring)
    t.signIn.close()
  })
})
