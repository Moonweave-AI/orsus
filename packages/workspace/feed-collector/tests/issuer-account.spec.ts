import { describe, expect, it, vi } from 'vitest'
import { IssuerAccounts } from '../src/issuer-account.ts'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a text request body')
  return value
}

const limits = { maxItems: 30, maxBytes: 2_097_152, maxInputReads: 4 }

function memoryStore() {
  const records = new Map<string, CredentialRecord>()
  return {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
  }
}

describe('issuer accounts', () => {
  it('retries pending consent and restores a proof-bound session on restart', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: null }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ account: 'octocat' }))
      .mockResolvedValueOnce(Response.json({ items: [{ id: '1', title: 'octocat', url: 'https://github.com/octocat' }] }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const store = memoryStore()
    const create = () => new IssuerAccounts(store, 'https://broker.example', new AbortController().signal, 60_000, fetchImpl, 60_000, limits)
    const accounts = create()
    const pending = await accounts.begin('github')
    expect(pending?.url).toContain('client_id=Ov23liQce4KnGc47bxjh')
    expect(pending?.url).toContain('redirect_uri=https%3A%2F%2Fbroker.example%2Foauth%2Ffeeds%2Fcallback')
    const proof = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')
    expect(proof).toMatch(/^Bearer [\w-]{43}$/)
    expect(JSON.stringify(pending)).not.toContain(proof!.slice(7))
    expect(await accounts.finish('codeberg.nope')).toBeNull()
    expect(await accounts.finishResult(pending!.state)).toEqual({ ok: false, code: 'pending' })
    expect(await accounts.finish(pending!.state)).toEqual({ provider: 'github', account: 'octocat' })
    const restarted = create()
    expect(await restarted.accountKey('github')).toEqual(await accounts.accountKey('github'))
    expect(await restarted.connections()).toEqual([{ provider: 'github', account: 'octocat' }])
    const items = await restarted.read('github', 'F2')
    expect(items).toEqual([{ id: '1', title: 'octocat', url: 'https://github.com/octocat' }])
    expect(new Headers(fetchImpl.mock.calls[3]?.[1]?.headers).get('authorization')).toEqual(proof)
    expect(await restarted.disconnect('github')).toBe(true)
    expect(await restarted.connections()).toEqual([])
    expect(await restarted.accountKey('github')).toBeNull()
  })

  it('rejects a status payload that includes a provider token', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: 'octocat', access_token: 'secret' }))
    const accounts = new IssuerAccounts(memoryStore(), 'https://broker.example', new AbortController().signal, 60_000, fetchImpl, 60_000, limits)
    const pending = await accounts.begin('codeberg')
    expect(await accounts.finishResult(pending!.state)).toEqual({ ok: false, code: 'protocol' })
    expect(await accounts.connections()).toEqual([])
  })

  it('retains the previous account on failed reconnect and blocks revoked reads', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: 'previous' }))
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    const accounts = new IssuerAccounts(memoryStore(), 'https://broker.example', new AbortController().signal, 60_000, fetchImpl, 60_000, limits)
    const first = await accounts.begin('github')
    await accounts.finish(first!.state)
    expect(await accounts.beginResult('github')).toEqual({ ok: false, code: 'already-connected' })
    const second = await accounts.beginResult('github', undefined, true)
    if (!second.ok) throw new Error('Expected a reconnect attempt')
    expect(await accounts.finishResult(second.value.state)).toEqual({ ok: false, code: 'denied' })
    expect(await accounts.connections()).toEqual([{ provider: 'github', account: 'previous' }])
    await expect(accounts.read('github', 'F2')).rejects.toMatchObject({ code: 'reconnect-required' })
    expect(await accounts.disconnect('github')).toBe(false)
    expect(await accounts.connections()).toEqual([{ provider: 'github', account: 'previous' }])
  })
  it('uses the same proof for native operations and refuses a substituted detail ID', async () => {
    const id = 'issue:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const item = { id, title: 'Native issue' }
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, proofRequired: true }))
      .mockResolvedValueOnce(Response.json({ account: 'Owner' }))
      .mockResolvedValueOnce(Response.json({ items: [item] }))
      .mockResolvedValueOnce(Response.json({ items: [{ ...item, content: { text: 'Issue body', format: 'text' } }] }))
      .mockResolvedValueOnce(Response.json({ items: [{ ...item, id: 'different', content: { text: 'Other issue', format: 'text' } }] }))
    const signal = new AbortController().signal
    const accounts = new IssuerAccounts(memoryStore(), 'https://broker.example', signal, 60_000, fetchImpl, 60_000, limits)
    const pending = await accounts.begin('linear')
    expect(await accounts.finish(pending!.state)).toEqual({ provider: 'linear', account: 'Owner' })
    expect(await accounts.search('linear', 'Linear项目动态', 'native query', signal)).toEqual([item])
    expect(await accounts.detail('linear', 'Linear项目动态', id, signal)).toEqual({ text: 'Issue body', format: 'text' })
    await expect(accounts.detail('linear', 'Linear项目动态', id, signal)).rejects.toMatchObject({ code: 'protocol' })
    const calls = fetchImpl.mock.calls.slice(2)
    expect(calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual(['/oauth/feeds/search', '/oauth/feeds/detail', '/oauth/feeds/detail'])
    const proof = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('authorization')
    for (const [, init] of calls) expect(new Headers(init?.headers).get('authorization')).toBe(proof)
  })

  it('accepts the Feishu code once on exact loopback, then forwards it with the broker proof', async () => {
    const abort = new AbortController()
    const store = memoryStore()
    let linked = false
    let firstProof = ''
    let callback: URL | undefined
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const endpoint = new URL(requestUrl(input))
      const proof = new Headers(init?.headers).get('authorization') ?? ''
      if (endpoint.pathname.endsWith('/start')) {
        firstProof = proof
        const body: unknown = JSON.parse(requestBody(init?.body))
        if (!body || typeof body !== 'object' || !('redirectPort' in body) || typeof body.redirectPort !== 'string'
          || !/^[1-9]\d{0,4}$/.test(body.redirectPort) || Number(body.redirectPort) > 65535) throw new Error('Missing redirect port')
        const { redirectPort } = body
        callback = new URL(`http://127.0.0.1:${redirectPort}/oauth/callback`)
        const authorize = new URL('https://accounts.feishu.cn/oauth/v2/mcp/authorize')
        authorize.searchParams.set('redirect_uri', callback.href)
        return Response.json({ url: authorize.href, proofRequired: true })
      }
      expect(proof).toBe(firstProof)
      if (endpoint.pathname.endsWith('/complete')) {
        expect(JSON.parse(requestBody(init?.body))).toMatchObject({ code: 'code' })
        linked = true
        return Response.json({ ok: true })
      }
      if (endpoint.pathname.endsWith('/status')) {
        return linked ? Response.json({ account: '飞书' }) : Response.json({ account: null }, { status: 202 })
      }
      throw new Error('Unexpected broker request')
    })
    const accounts = new IssuerAccounts(store, 'https://broker.example', abort.signal, 5000, fetchImpl, 5000, limits)
    try {
      const pending = await accounts.begin('feishu')
      if (!pending || !callback) throw new Error('Expected live loopback listener')
      const invalid = new URL(callback)
      invalid.search = new URLSearchParams({ state: 'wrong', code: 'code' }).toString()
      expect((await fetch(invalid)).status).toBe(400)
      expect(linked).toBe(false)
      expect(await accounts.finishResult(pending.state)).toEqual({ ok: false, code: 'pending' })
      callback.search = new URLSearchParams({ state: pending.state, code: 'code' }).toString()
      const completed = await fetch(callback)
      expect(completed.status).toBe(200)
      expect(completed.headers.get('cache-control')).toBe('no-store')
      await completed.text()
      expect(await accounts.finish(pending.state)).toEqual({ provider: 'feishu', account: '飞书' })
      expect(fetchImpl.mock.calls.filter(([url]) => requestUrl(url).endsWith('/complete'))).toHaveLength(1)
    } finally {
      abort.abort()
    }
  })

})

it('binds the Pleroma or Akkoma consent page to the owner-selected server', async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ proofRequired: true, url: 'https://akko.wtf/oauth/authorize?response_type=code' }))
    .mockResolvedValueOnce(Response.json({ account: 'owner@akko.wtf' }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: 'post', title: 'Following' }] }))
    .mockResolvedValueOnce(Response.json({ proofRequired: true, url: 'https://pleroma.soykaf.com/oauth/authorize' }))
  const store = memoryStore()
  const create = () => new IssuerAccounts(store, 'https://broker.example', new AbortController().signal, 60_000, fetchImpl, 60_000, limits)
  const accounts = create()
  expect(await accounts.beginResult('pleroma', 'https://akko.wtf.evil.test')).toEqual({ ok: false, code: 'invalid-input' })
  expect(fetchImpl).not.toHaveBeenCalled()
  const result = await accounts.beginResult('pleroma', 'https://akko.wtf')
  if (!result.ok) throw new Error('Expected an Akkoma consent attempt')
  expect(JSON.parse(requestBody(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({ state: result.value.state, site: 'https://akko.wtf' })
  expect(new URL(result.value.url).origin).toBe('https://akko.wtf')
  expect(await accounts.finishResult(result.value.state)).toEqual({ ok: true, value: { provider: 'pleroma', account: 'owner@akko.wtf' } })
  const restarted = create()
  expect(await restarted.read('pleroma', 'F2', undefined, undefined, 'Pleroma Akkoma')).toEqual([{ id: 'post', title: 'Following' }])
  expect(await restarted.beginResult('pleroma', 'https://akko.wtf', true)).toEqual({ ok: false, code: 'protocol' })
  expect(await restarted.connections()).toEqual([{ provider: 'pleroma', account: 'owner@akko.wtf' }])
})
