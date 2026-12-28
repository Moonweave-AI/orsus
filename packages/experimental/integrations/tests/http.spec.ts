import { installProxyFromEnvironment } from '@moonweaveai/orsus-http-proxy'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { noAuth, tokenAuth } from '../src/define.ts'
import { assertServerHost, createAppHttp, isUrlProxied, nextLink, normalizeServer, requestUrl, type AppHttpOptions } from '../src/http.ts'
import type { AuthMethod } from '../src/types.ts'
import { json, signal, TOKEN } from './harness.ts'

const http = (answers: (() => Response)[], extra: Partial<AppHttpOptions> = {}) => {
  const seen: string[] = []
  return {
    seen,
    client: createAppHttp({
      baseUrl: 'https://git.example/forge',
      method: noAuth(),
      values: async () => ({}),
      signal: new AbortController().signal,
      timeoutMs: 1000,
      maxBytes: 20,
      maxRetries: 1,
      maxWaitMs: 5000,
      sleep: async () => {},
      fetch: async (url) => {
        seen.push(new Request(url).url)
        return (answers.shift() ?? (() => new Response('ok')))()
      },
      ...extra,
    }),
  }
}

describe('app requests', () => {
  it('keeps explicit 403 throttling distinct from a denied read without retrying', async () => {
    for (const headers of [{ 'x-ratelimit-remaining': '0' }, { 'retry-after': '60' }, { 'x-ratelimit-remaining': '1' }]) {
      const { seen, client } = http([() => new Response(null, { status: 403, headers: new Headers(Object.entries(headers)) })])
      const problem = headers['x-ratelimit-remaining'] === '1' ? 'forbidden' : 'rate-limited'
      await expect(client.send({ path: 'search/issues' })).rejects.toMatchObject({ problem, status: 403 })
      expect(seen).toHaveLength(1)
    }
  })

  it('repeats a read whose connection broke, and a change never', async () => {
    const broken = (code: string) => (): Response => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code }) })
    }
    const ok = (): Response => new Response('[]')
    for (const request of [{ path: 'a' }, { path: 'graphql', method: 'POST', reads: true, json: {} }] as const) {
      const { seen, client } = http([broken('UND_ERR_SOCKET'), ok])
      expect((await client.send(request)).status).toBe(200)
      expect(seen).toHaveLength(2)
    }
    const change = http([broken('UND_ERR_SOCKET'), ok])
    await expect(change.client.send({ path: 'a', method: 'POST', json: {} })).rejects.toMatchObject({ problem: 'unreachable', uncertain: true })
    expect(change.seen).toHaveLength(1)
    // Trying again at once does not start a proxy app or find a host name.
    const refused = http([broken('ENOTFOUND'), ok])
    await expect(refused.client.send({ path: 'a' })).rejects.toMatchObject({ problem: 'unreachable' })
    expect(refused.seen).toHaveLength(1)
  })

  it('leaves the host name to a proxy followed from the system', async () => {
    const url = new URL('https://api.github.com/repos')
    vi.stubEnv('HTTPS_PROXY', undefined)
    vi.stubEnv('https_proxy', undefined)
    vi.stubEnv('ALL_PROXY', undefined)
    vi.stubEnv('all_proxy', undefined)
    const dispose = await installProxyFromEnvironment({ systemProxy: true, get: () => undefined }, () => {}, {
      platform: 'win32', query: async () => '    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    127.0.0.1:7890\r\n',
    })
    try {
      expect(isUrlProxied(url)).toBe(true)
      expect(isUrlProxied(new URL('http://127.0.0.1:3000/'))).toBe(false)
    } finally {
      await dispose()
      vi.unstubAllEnvs()
    }
    expect(isUrlProxied(url, {})).toBe(false)
  })

  it('stays below the address of the server', () => {
    for (const path of ['//evil.example/x', 'https://evil.example/x', '/../admin', '/a/%2e%2e/%2e%2e/admin']) {
      let url: string | undefined
      try {
        url = requestUrl('https://git.example/forge', { path })
      } catch {
        continue
      }
      expect(url.startsWith('https://git.example/forge/')).toBe(true)
    }
  })

  it('refuses a redirect, stops a large answer, and repeats a read the server asked to slow down', async () => {
    const redirect = http([() => new Response(null, { status: 302, headers: { location: 'https://evil.example' } })])
    await expect(redirect.client.send({ path: '/a' })).rejects.toMatchObject({ problem: 'rejected' })
    expect(redirect.seen).toHaveLength(1)
    const large = http([() => new Response('x'.repeat(100))])
    await expect(large.client.send({ path: '/a' })).rejects.toThrow()
    const slow = http([() => new Response(null, { status: 429, headers: { 'retry-after': '1' } })])
    await slow.client.send({ path: '/a' })
    expect(slow.seen).toHaveLength(2)
  })

  it('keeps Link pagination and signed URLs inside the base path without userinfo', async () => {
    const leaked: { url: string; auth: string }[] = []
    const client = createAppHttp({
      baseUrl: 'http://127.0.0.1:18080/forge',
      method: tokenAuth({ help: { en: 'h', zh: 'h' } }),
      values: async () => ({ token: TOKEN }),
      signal: signal(),
      timeoutMs: 1_000,
      maxBytes: 10_000,
      maxRetries: 0,
      maxWaitMs: 1_000,
      sleep: async () => {},
      fetch: async (url, init) => {
        const target = url instanceof Request ? url.url : url.toString()
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        if (!new URL(target).pathname.startsWith('/forge/')) {
          leaked.push({ url: target, auth })
          return json([{ id: 2 }])
        }
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'link': '<http://127.0.0.1:18080/other-app/capture>; rel="next"',
          },
        })
      },
    })

    const listed = await client.list(
      body => z.array(z.object({ id: z.number() })).parse(body),
      { path: '/repos' },
      { kind: 'link' },
      10,
    )
    expect(listed).toEqual({ items: [{ id: 1 }], more: false })
    expect(leaked).toEqual([])

    expect(nextLink('<http://127.0.0.1:18080/forge/p2>; rel="next-page"', 'http://127.0.0.1:18080/forge')).toBeUndefined()
    expect(nextLink('<http://user:pw@127.0.0.1:18080/forge/p2>; rel="next"', 'http://127.0.0.1:18080/forge')).toBeUndefined()
    expect(nextLink('<http://127.0.0.1:18080/forge/p2?page=2>; rel="next"', 'http://127.0.0.1:18080/forge'))
      .toBe('http://127.0.0.1:18080/forge/p2?page=2')

    // A server that names its public address: the list goes on at the connected address with the query of the link.
    expect(nextLink('<https://git.example.com/forge/items?page=2>; rel="next"', 'http://127.0.0.1:18080/forge', 'http://127.0.0.1:18080/forge/items?limit=1'))
      .toBe('http://127.0.0.1:18080/forge/items?page=2')
    expect(nextLink('<https://git.example.com/forge/items?page=2>; rel="next"', 'http://127.0.0.1:18080/forge', 'http://127.0.0.1:18080/forge/items?page=2'))
      .toBeUndefined()

    const escapingMethod: AuthMethod = {
      id: 'escape',
      label: { en: 'e', zh: 'e' },
      kind: 'none',
      fields: [],
      authorize: req => ({ ...req, url: 'http://127.0.0.1:18080/other/path' }),
    }
    const escaping = http([], { baseUrl: 'http://127.0.0.1:18080/forge', method: escapingMethod })
    await expect(escaping.client.send({ path: '/repos' })).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(escaping.seen).toEqual([])
  })

  it('blocks cloud metadata and link-local addresses directly and after DNS while allowing localhost and private LAN', async () => {
    for (const blockedUrl of [
      'http://[::ffff:169.254.169.254]/latest/meta-data/',
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://[fe80::1]/',
      'http://100.100.100.200/latest/meta-data/',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://metadata.google.internal/computeMetadata/v1/',
    ]) {
      expect(() => normalizeServer(blockedUrl)).toThrow()
    }

    for (const allowedUrl of [
      'http://localhost:3000',
      'http://127.0.0.1:8080',
      'http://[::1]:8080',
      'http://10.0.0.12:9000',
      'http://172.16.4.2:9000',
      'http://192.168.1.40:9000',
    ]) {
      expect(normalizeServer(allowedUrl)).toBe(allowedUrl)
    }

    for (const blockedIp of ['169.254.169.254', '::ffff:169.254.169.254', 'fe80::1', '100.100.100.200', 'fd00:ec2::254']) {
      await expect(assertServerHost('rebind.internal', async () => [blockedIp])).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    }
    await expect(assertServerHost('lan.internal', async () => [{ address: '192.168.1.40' }, '127.0.0.1'])).resolves.toBeUndefined()

    const rebinding = http([], {
      baseUrl: 'https://git.example/forge',
      resolveHost: async () => ['169.254.169.254'],
    })
    await expect(rebinding.client.send({ path: '/repos' })).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(rebinding.seen).toEqual([])
  })

  it('omits raw foreign error causes quoting query-token URLs or bodies', async () => {
    const querySecret = 'query-secret-token-998877'
    const queryAuth: AuthMethod = {
      id: 'query-token',
      label: { en: 't', zh: 't' },
      kind: 'fields',
      fields: [{ key: 'token', label: { en: 't', zh: 't' }, kind: 'secret' }],
      authorize(req, values) {
        const u = new URL(req.url)
        u.searchParams.set('token', values['token'] ?? '')
        return { ...req, url: u.toString() }
      },
    }
    const failing = createAppHttp({
      baseUrl: 'http://127.0.0.1:14118',
      method: queryAuth,
      values: async () => ({ token: querySecret }),
      signal: signal(),
      timeoutMs: 1_000,
      maxBytes: 10_000,
      maxRetries: 0,
      maxWaitMs: 1_000,
      sleep: async () => {},
      fetch: async (url) => {
        const target = url instanceof Request ? url.url : url.toString()
        throw new TypeError(`connect ECONNREFUSED ${target}`)
      },
    })
    const netErr = await failing.send({ path: '/folders' }).catch((e: unknown) => e)
    expect(netErr).toBeInstanceOf(Error)
    expect(`${String(netErr)} ${String((netErr as Error).cause)}`).not.toContain(querySecret)

    const badJson = http([() => new Response(`not-json-${querySecret}`, { status: 200 })], { maxBytes: 10_000 })
    const parseErr = await badJson.client.json(z.object({ ok: z.boolean() }), { path: '/a' }).catch((e: unknown) => e)
    expect(`${String(parseErr)} ${String((parseErr as Error).cause)}`).not.toContain(querySecret)
  })

  it('accumulates large list pages up to the limit without overflowing the call stack', async () => {
    const bigArrayBody = `[${Array.from({ length: 200_000 }, () => '1').join(',')}]`
    const client = createAppHttp({
      baseUrl: 'http://127.0.0.1:18080',
      method: noAuth(),
      values: async () => ({}),
      signal: signal(),
      timeoutMs: 2_000,
      maxBytes: 5_000_000,
      maxRetries: 0,
      maxWaitMs: 1_000,
      sleep: async () => {},
      fetch: async () => new Response(bigArrayBody, { status: 200, headers: { 'content-type': 'application/json' } }),
    })

    const result = await client.list(
      body => body as readonly number[],
      { path: '/items' },
      { kind: 'link' },
      10,
    )
    expect(result).toEqual({ items: Array.from({ length: 10 }, () => 1), more: true })
  })

  it('honours Windows mixed-case proxy and No_Proxy environment variables and bypasses loopback targets', () => {
    const winEnv: NodeJS.ProcessEnv = {
      Https_Proxy: 'http://127.0.0.1:7890',
      No_Proxy: 'internal.corp, 10.0.0.5:8443',
    }
    expect(isUrlProxied(new URL('https://api.github.com/repos'), winEnv, 'win32')).toBe(true)
    expect(isUrlProxied(new URL('https://internal.corp/api'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://10.0.0.5:8443/hook'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://localhost:8443/hook'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://127.0.0.1:8443/hook'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://[::1]:8443/hook'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://[::ffff:127.0.0.1]:8443/hook'), winEnv, 'win32')).toBe(false)
    expect(isUrlProxied(new URL('https://api.github.com/repos'), winEnv, 'linux')).toBe(false)
  })
})
