import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHostUnaryClient } from '../src/index.ts'

afterEach(() => { vi.unstubAllGlobals() })

describe('standalone Host unary SDK', () => {
  it.each([
    'http://example.org', 'ftp://127.0.0.1', 'http://user@127.0.0.1',
    'http://:password@127.0.0.1', 'http://127.0.0.1/subpath',
    'http://127.0.0.1/?arg=1', 'http://127.0.0.1/#fragment',
  ])('rejects a nonlocal or qualified origin %s', (url) => {
    expect(() => createHostUnaryClient({ url, authorization: 'Bearer test', timeoutMs: 1000 }))
      .toThrow('loopback HTTP(S) origin')
  })

  it('sends only the dedicated Authorization header with the correlated unary envelope', async () => {
    const credential = 'Bearer fixture-credential'
    const fetch = vi.fn(async (url: URL, init: RequestInit) => {
      const message = JSON.parse(init.body as string) as { rpcId: string }
      expect(url.href).toBe('http://127.0.0.1:3080/api/watchdog/heartbeat')
      expect(new Headers(init.headers).get('authorization')).toBe(credential)
      expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' })
      expect(message).toMatchObject({ type: 'client-request', method: 'watchdog/heartbeat', payload: { args: {} } })
      expect(JSON.stringify(message)).not.toContain(credential)
      return Response.json({ type: 'server-response', rpcId: message.rpcId, result: { ok: true, value: { alive: true } } })
    })
    vi.stubGlobal('fetch', fetch)
    const client = createHostUnaryClient({ url: 'http://127.0.0.1:3080', authorization: credential, timeoutMs: 1000 })
    await expect(client.call('watchdog/heartbeat', {})).resolves.toEqual({ ok: true, value: { alive: true } })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('joins caller revocation with each request deadline', async () => {
    const caller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, init: RequestInit) => {
      caller.abort(new Error('credential withdrawn'))
      init.signal?.throwIfAborted()
      throw new Error('request signal did not abort')
    }))
    const client = createHostUnaryClient({
      url: 'https://[::1]:3080', authorization: 'Bearer fixture', timeoutMs: 1000, signal: caller.signal,
    })
    await expect(client.call('watchdog/heartbeat', {})).rejects.toThrow('credential withdrawn')
  })
})
