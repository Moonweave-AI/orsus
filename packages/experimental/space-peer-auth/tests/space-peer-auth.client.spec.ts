import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { installConnection, type ClientTransportHooks, type ConnectionHandle, type RpcFetch } from '@moonweaveai/cantilune-client-connection/client'
import { apply, bindSpacePeer, inject } from '../src/client/index.ts'
import { spacePeerBindRoute, spacePeerProofHeader, spacePeerUnbindRoute } from '../src/protocol.ts'

const contribution = vi.hoisted(() => ({ package: 'fixture-space-peer', descriptors: [] }))
vi.mock('@moonweaveai/cantilune-experimental-space-peer-auth/remote', () => ({ default: contribution }))

const profileEndpoint = 'residentProfile/getProfile'
const clientConnectionKey: string = 'connection'
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function clientRoot(transport: ClientTransportHooks): { ctx: Context; connection: ConnectionHandle } {
  const ctx = new Context()
  roots.push(ctx)
  installConnection(ctx, { transport })
  const handle = ctx.get(clientConnectionKey) as ConnectionHandle | undefined
  if (handle === undefined) throw new Error('fixture requires a Client Connection')
  return { ctx, connection: handle }
}

function client(transport: ClientTransportHooks): ConnectionHandle {
  return clientRoot(transport).connection
}

const firstProof = 'a'.repeat(64)
const secondProof = 'b'.repeat(64)
const firstToken = 'fixture-first-login'
const secondToken = 'fixture-second-login'

function fixture(leaseMs?: number) {
  const released: string[] = []
  const transport = vi.fn<RpcFetch>(async (path, init) => {
    const headers = new Headers(init.headers)
    if (path === spacePeerBindRoute.slice(1)) {
      const proof = headers.get('authorization') === `Bearer ${firstToken}` ? firstProof : secondProof
      return Response.json({ proof, leaseMs })
    }
    const proof = headers.get(spacePeerProofHeader)
    if (proof === null) return new Response(null, { status: 401 })
    if (path === spacePeerUnbindRoute.slice(1)) {
      released.push(proof)
      return new Response(null, { status: 204 })
    }
    const { rpcId } = JSON.parse(init.body as string) as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: null } })
  })
  return { transport, released }
}

describe('Space peer Client authentication', () => {
  it('provides the optional sign-in exchange and withdraws its exact route on Connection loss', async () => {
    const { transport, released } = fixture()
    const { ctx, connection } = clientRoot({ fetch: transport })
    type SearchResult = { ok: false; error: Error } | { ok: true; value: { pageIds: string[] } }
    const search = vi.fn<(request: { query: string }, signal: AbortSignal) => Promise<SearchResult>>(
      async () => ({ ok: false, error: new Error('member search refused') }),
    )
    const unmount = vi.fn(async () => {})
    ctx.provide('remote.spaceMemberSearch', { search })
    ctx.provide('remote', { $on: () => () => {},
      $mount: async (value: typeof contribution) => { expect(value).toBe(contribution); return unmount },
      spaceMemberSearch: { search },
    })
    const plugin = ctx.plugin({ inject, apply })
    await plugin.await()
    const binding = ctx.get('spaceMemberPeerBinding')
    if (binding === undefined) throw new Error('Space sign-in provider was not installed')
    const active = new AbortController()
    await expect(binding.bind(firstToken, active.signal)).rejects.toMatchObject({ code: 'connection-unavailable' })

    connection.registerGenerationSource((signal, ready) => new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
      ready({ home: '/space' })
    }))
    const connected = Promise.withResolvers<undefined>()
    const loop = connection.start({ onConnected: () => { connected.resolve(undefined) } })
    await connected.promise
    transport.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(binding.bind(firstToken, active.signal)).rejects.toMatchObject({ code: 'bind-refused' })
    const bound = await binding.bind(firstToken, active.signal)
    expect(bound.signal.aborted).toBe(false)
    await expect(connection.rpc.call('/api', profileEndpoint, { args: {} })).resolves.toMatchObject({ ok: true })
    const request = transport.mock.calls.find(([path]) => String(path).endsWith(profileEndpoint))
    expect(new Headers(request?.[1].headers).get('authorization')).toBeNull()
    expect(new Headers(request?.[1].headers).get(spacePeerProofHeader)).toBe(firstProof)
    expect(JSON.stringify(request?.[1].body)).not.toContain(firstToken)
    await expect(bound.search('body match', active.signal)).rejects.toThrow('member search refused')
    search.mockResolvedValueOnce({ ok: true, value: { pageIds: ['first', 'second'] } })
    await expect(bound.search('body match', active.signal)).resolves.toEqual(new Set(['space:first', 'space:second']))
    expect(search).toHaveBeenLastCalledWith({ query: 'body match' }, expect.any(AbortSignal))
    const cancelled = new AbortController()
    cancelled.abort(new Error('superseded search'))
    await expect(bound.search('late', cancelled.signal)).rejects.toThrow('superseded search')
    expect(search).toHaveBeenCalledTimes(2)
    loop.stop()
    expect(bound.signal.aborted).toBe(true)
    await expect(connection.rpc.call('/api', profileEndpoint, { args: {} })).rejects.toThrow('HTTP 401')
    await vi.waitFor(() => { expect(released).toContain(firstProof) })
    await plugin.dispose()
    expect(unmount).toHaveBeenCalledOnce()
  })

  it('withdraws an active member lease and ignores a late result when the Host lifetime ends', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { transport, released } = fixture(1000)
    const { ctx, connection } = clientRoot({ fetch: transport })
    const result = Promise.withResolvers<{ ok: true; value: { pageIds: string[] } }>()
    const search = { search: () => result.promise }
    ctx.provide('remote.spaceMemberSearch', search)
    ctx.provide('remote', { $on: () => () => {},
      $mount: async () => () => {},
      spaceMemberSearch: search,
    })
    await ctx.plugin({ inject, apply }).await()
    connection.registerGenerationSource((signal, ready) => new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
      ready({ home: '/space' })
    }))
    const connected = Promise.withResolvers<undefined>()
    connection.start({ onConnected: () => { connected.resolve(undefined) } })
    await connected.promise
    const binding = ctx.get('spaceMemberPeerBinding')
    if (binding === undefined) throw new Error('Space sign-in provider was not installed')
    const active = new AbortController()
    const lease = await binding.bind(firstToken, active.signal)
    const staleSearch = lease.search('before expiry', active.signal)
    const rejected = expect(staleSearch).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(999)
    expect(lease.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(lease.signal.aborted).toBe(true)
    expect(released).toEqual([firstProof])
    result.resolve({ ok: true, value: { pageIds: ['stale'] } })
    await rejected
    await expect(connection.rpc.call('/api', profileEndpoint, { args: {} })).rejects.toThrow('HTTP 401')
  })

  it('deducts elapsed exchange time before installing a local proof', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { transport, released } = fixture()
    const exchange = Promise.withResolvers<Response>()
    const app = client({ fetch: (path, options) => path === spacePeerBindRoute.slice(1) ? exchange.promise : transport(path, options) })
    const pending = bindSpacePeer(app, firstToken, new AbortController().signal)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(1000)
    exchange.resolve(Response.json({ proof: firstProof, leaseMs: 1000 }))
    await rejected
    expect(released).toEqual([firstProof])
  })

  it('releases an explicitly closed timed lease and clears its deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { transport, released } = fixture(1000)
    const app = client({ fetch: transport })
    const close = await bindSpacePeer(app, firstToken, new AbortController().signal)

    expect(vi.getTimerCount()).toBe(1)
    await close()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(released).toEqual([firstProof])
    await expect(app.rpc.call('/api', profileEndpoint, { args: {} })).rejects.toThrow('HTTP 401')
  })

  it('releases an obsolete login response without replacing the new Client identity', async () => {
    const { transport, released } = fixture()
    const obsolete = Promise.withResolvers<Response>()
    const app = client({ fetch: (path, init) => {
      if (new Headers(init.headers).get('authorization') === `Bearer ${firstToken}`) return obsolete.promise
      return transport(path, init)
    } })
    const oldScope = new AbortController()
    const pending = bindSpacePeer(app, firstToken, oldScope.signal)
    try {
      oldScope.abort()
      const close = await bindSpacePeer(app, secondToken, new AbortController().signal)
      const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      obsolete.resolve(Response.json({ proof: firstProof }))
      await rejected
      expect(released).toEqual([firstProof])
      await expect(app.rpc.call('/api', profileEndpoint, { args: {} })).resolves.toMatchObject({ ok: true })
      const bind = transport.mock.calls[0]!
      const rpc = transport.mock.calls.at(-1)!
      expect(bind[1].body).toBeUndefined()
      expect(new Headers(rpc[1].headers).get(spacePeerProofHeader)).toBe(secondProof)
      expect(rpc[1].body).not.toContain(secondToken)
      expect(rpc[1].body).not.toContain(secondProof)
      await close()
      await close()
      expect(released).toEqual([firstProof, secondProof])
      await expect(app.rpc.call('/api', profileEndpoint, { args: {} })).rejects.toThrow('HTTP 401')
    } finally {
      oldScope.abort()
      obsolete.resolve(Response.json({ proof: firstProof }))
      await pending.catch(() => {})
    }
  })

  it('releases the new Host peer if the Client already owns an active binding', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const { transport, released } = fixture()
    const timed = fixture(1000)
    const fetch: RpcFetch = (path, init) => new Headers(init.headers).get('authorization') === `Bearer ${secondToken}`
      ? timed.transport(path, init)
      : transport(path, init)
    const app = client({ fetch })
    const close = await bindSpacePeer(app, firstToken, new AbortController().signal)
    await expect(bindSpacePeer(app, secondToken, new AbortController().signal)).rejects.toThrow('already has authorization')
    expect(vi.getTimerCount()).toBe(0)
    expect(released).toEqual([secondProof])
    await expect(app.rpc.call('/api', profileEndpoint, { args: {} })).resolves.toMatchObject({ ok: true })
    expect(new Headers(transport.mock.calls.at(-1)![1].headers).get(spacePeerProofHeader)).toBe(firstProof)
    await close()
  })

  it('rejects a decoded-only Client carrier', async () => {
    const app = client({ rpc: { call: async () => ({ ok: true, value: undefined }) } })
    await expect(bindSpacePeer(app, 'fixture-login', new AbortController().signal))
      .rejects.toMatchObject({ code: 'unsupported-carrier' })
  })

  it.each([
    { code: 'bind-refused', fetch: async () => new Response('fixture-login', { status: 401 }) },
    { code: 'bind-refused', fetch: async () => { throw new Error('fixture-login') } },
    { code: 'invalid-proof', fetch: async () => new Response('fixture-login') },
    { code: 'invalid-proof', fetch: async () => Response.json(null) },
    { code: 'invalid-proof', fetch: async () => Response.json({ proof: 'fixture-login' }) },
    { code: 'invalid-proof', fetch: async () => Response.json({ proof: firstProof, leaseMs: -1 }) },
    { code: 'invalid-proof', fetch: async () => Response.json({ proof: firstProof, leaseMs: 0.5 }) },
    { code: 'invalid-proof', fetch: async () => Response.json({ proof: firstProof, leaseMs: 2_147_483_648 }) },
    { code: 'invalid-proof', fetch: async () => Response.json({ proof: firstProof, leaseMs: '1000' }) },
  ])('reports $code without exposing a malformed exchange', async ({ code, fetch }) => {
    const app = client({ fetch })
    await expect(bindSpacePeer(app, 'fixture-login', new AbortController().signal))
      .rejects.toMatchObject({ code, message: `Space peer: ${code}` })
  })

  it.each(['rejected', 'HTTP failure'])('clears local authorization after a %s release', async (failure) => {
    const proof = 'a'.repeat(64)
    const fetch = vi.fn<RpcFetch>(async (path) => {
      if (path === spacePeerBindRoute.slice(1)) return Response.json({ proof })
      if (path === spacePeerUnbindRoute.slice(1)) {
        if (failure === 'rejected') throw new Error(proof)
        return new Response(proof, { status: 500 })
      }
      return new Response(null, { status: 401 })
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const app = client({ fetch })
    const scope = new AbortController()
    const close = await bindSpacePeer(app, 'fixture-login', scope.signal)
    scope.abort()
    await expect(close()).rejects.toMatchObject({ code: 'unbind-failed', message: 'Space peer: unbind-failed' })
    expect(warning).toHaveBeenCalledOnce()
    expect(JSON.stringify(warning.mock.calls)).not.toContain(proof)
    await expect(app.rpc.call('/api', profileEndpoint, { args: {} })).rejects.toThrow('HTTP 401')
    expect(new Headers(fetch.mock.calls.at(-1)![1].headers).has(spacePeerProofHeader)).toBe(false)
  })
})
