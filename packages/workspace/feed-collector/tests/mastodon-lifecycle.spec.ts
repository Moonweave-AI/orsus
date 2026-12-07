import { createHash } from 'node:crypto'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials/types'
import { describe, expect, it, vi } from 'vitest'
import { MastodonAccount } from '../src/mastodon.ts'
import { MASTODON_SCOPES } from '../src/routes/mastodon-account.ts'

function fixture(scopes = MASTODON_SCOPES, advertised = MASTODON_SCOPES) {
  let record: CredentialRecord | undefined
  const store = {
    async readRecord() { return record },
    async modifyRecord(_key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) {
      record = await update(record) ?? record
      return record
    },
  }
  const fetchPinned = vi.fn(async (request: { url: string; method: string; body?: string; authorization?: string }) => {
    const url = new URL(request.url)
    expect(url.origin).toBe('https://social.example')
    const replies: Record<string, unknown> = {
      '/.well-known/oauth-authorization-server': {
        issuer: 'https://social.example/', scopes_supported: advertised.split(' '),
        code_challenge_methods_supported: ['S256'], app_registration_endpoint: 'https://social.example/api/v1/apps',
      },
      '/api/v1/apps': { client_id: 'client', client_secret: 'application-secret' },
      '/oauth/token': { token_type: 'Bearer', access_token: 'account-token', scope: scopes },
      '/api/v1/accounts/verify_credentials': { id: 'account-1' },
      '/api/v1/timelines/home': [{ visibility: 'private', url: 'https://social.example/@test/42', content: '<p>Shared post</p>' }],
      '/api/v1/bookmarks': [{ visibility: 'public', url: 'https://social.example/@test/43', content: '<p>Bookmark</p>' }],
      '/api/v2/search': { statuses: [
        { visibility: 'public', url: 'https://social.example/@test/43', content: '<p>One public match</p>' },
        { visibility: 'private', url: 'https://social.example/@test/44', content: '<p>Hidden match</p>' },
      ] },
    }
    return {
      statusCode: 200, url: request.url, truncated: false,
      body: { kind: 'text' as const, content: JSON.stringify(replies[url.pathname] ?? null) },
    }
  })
  const lifetime = new AbortController()
  const createAccount = (fetchImpl?: typeof fetch) => new MastodonAccount(store, { fetchPinned }, lifetime.signal, 60000,
    fetchImpl && { broker: 'https://broker.example', fetchImpl, timeoutMs: 5000 })
  return { fetchPinned, createAccount, store }
}

describe('Mastodon authorization lifecycle', () => {
  it('binds the code to the attempt, restores the stored account, and revokes it', async () => {
    const { createAccount, fetchPinned, store } = fixture()
    const account = createAccount()
    expect(await account.read('F2')).toBeNull()
    const attempt = (await account.begin('https://social.example'))!
    const authorize = new URL(attempt.url)
    expect(authorize.origin).toBe('https://social.example')
    expect(authorize.searchParams.get('scope')).toBe(MASTODON_SCOPES)
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256')
    expect(attempt.url).not.toContain('application-secret')
    expect(await store.readRecord()).toBeUndefined()
    expect(await account.finish(attempt.id, 'user-code')).toEqual({ origin: 'https://social.example', accountId: 'account-1' })
    const exchange = fetchPinned.mock.calls.find(([request]) => request.url.endsWith('/oauth/token'))?.[0]
    const form = new URLSearchParams(exchange?.body)
    expect(form.get('code')).toBe('user-code')
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'))
    expect(await account.finish(attempt.id, 'user-code')).toBeNull()
    const restored = createAccount()
    expect(await restored.connection()).toEqual({ origin: 'https://social.example', accountId: 'account-1' })
    expect(await restored.read('F2')).toMatchObject([{ title: 'Shared post' }])
    expect(await restored.read('F6')).toMatchObject([{ title: 'Bookmark' }])
    const key = (await restored.accountKey())!
    const signal = new AbortController().signal
    expect(await restored.search('One & two', 'https://other.example', key, signal)).toBeNull()
    expect(await restored.search('One & two', 'https://social.example', key, signal)).toMatchObject([{ title: 'One public match' }])
    const search = fetchPinned.mock.calls.find(([request]) => new URL(request.url).pathname === '/api/v2/search')?.[0]
    expect(new URL(search!.url).searchParams.get('q')).toBe('One & two')
    expect(search?.authorization).toBe('Bearer account-token')
    expect(fetchPinned.mock.calls.find(([request]) => request.url.endsWith('/api/v1/bookmarks'))?.[0].authorization).toBe('Bearer account-token')
    expect(await restored.disconnect()).toBe(true)
    expect(await account.connection()).toBeNull()
    expect(await restored.search('One & two', 'https://social.example', key, signal)).toBeNull()
    expect(JSON.stringify(await store.readRecord())).not.toContain('account-token')
  })

  it('claims automatic consent without sending instance secrets or the PKCE verifier to the broker', async () => {
    const { createAccount, fetchPinned } = fixture()
    const broker = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ proofRequired: true }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ code: 'relayed-code' }))
    const account = createAccount(broker)
    const attempt = (await account.begin('https://social.example'))!
    expect(attempt.completion).toBe('automatic')
    const authorize = new URL(attempt.url)
    expect(authorize.searchParams.get('redirect_uri')).toBe('https://broker.example/oauth/feeds/callback')
    const state = authorize.searchParams.get('state')
    expect(state).toBe(`mastodon.${attempt.id}`)
    expect(await account.finish(attempt.id, 'unrelated-code')).toBeNull()
    expect(await account.finishResult(attempt.id)).toEqual({ ok: false, code: 'pending' })
    expect(await account.finishResult(attempt.id)).toEqual({ ok: true, value: { origin: 'https://social.example', accountId: 'account-1' } })
    const exchange = fetchPinned.mock.calls.find(([request]) => request.url.endsWith('/oauth/token'))?.[0]
    const form = new URLSearchParams(exchange?.body)
    expect(form.get('code')).toBe('relayed-code')
    expect(form.get('client_secret')).toBe('application-secret')
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'))
    expect(broker.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual(['/oauth/feeds/prepare', '/oauth/feeds/claim', '/oauth/feeds/claim'])
    const proofs = broker.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))
    expect(proofs[0]).toMatch(/^Bearer [A-Za-z0-9_-]{43}$/)
    expect(proofs).toEqual([proofs[0], proofs[0], proofs[0]])
    for (const [, init] of broker.mock.calls) expect(jsonBody(init?.body)).toEqual({ state })
    expect(await account.finishResult(attempt.id)).toEqual({ ok: false, code: 'expired' })
  })

  it('revokes an unexpectedly broad token without storing it', async () => {
    const { createAccount, fetchPinned, store } = fixture('read write')
    const account = createAccount()
    const attempt = (await account.begin('https://social.example'))!
    expect(await account.finish(attempt.id, 'user-code')).toBeNull()
    expect(await store.readRecord()).toBeUndefined()
    expect(fetchPinned.mock.calls.at(-1)?.[0].url).toBe('https://social.example/oauth/revoke')
  })

  it('keeps timeline and bookmarks available when the server does not advertise search permission', async () => {
    const collectionScopes = 'read:accounts read:statuses read:bookmarks'
    const { createAccount } = fixture(collectionScopes, collectionScopes)
    const account = createAccount()
    const attempt = (await account.begin('https://social.example'))!
    expect(new URL(attempt.url).searchParams.get('scope')).toBe(collectionScopes)
    expect(await account.finish(attempt.id, 'user-code')).toEqual({ origin: 'https://social.example', accountId: 'account-1' })
    expect(await account.read('F2')).toMatchObject([{ title: 'Shared post' }])
    expect(await account.read('F6')).toMatchObject([{ title: 'Bookmark' }])
  })
})

function requestUrl(value: Parameters<typeof fetch>[0] | undefined): string {
  if (value === undefined) throw new Error('Missing request URL')
  return typeof value === 'string' ? value : value instanceof URL ? value.href : value.url
}

function jsonBody(body: RequestInit['body']): unknown {
  if (typeof body !== 'string') throw new Error('Expected JSON request body')
  return JSON.parse(body)
}
