import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { installConnection, type ClientTransportHooks, type ConnectionHandle, type RpcFetch } from '@moonweaveai/dsh-client-connection/client'
import { bindSpacePeer } from '../src/client/index.ts'
import { spacePeerBindRoute, spacePeerProofHeader, spacePeerUnbindRoute } from '../src/protocol.ts'

const profileEndpoint = 'residentProfile/getProfile'
const clientConnectionKey: string = 'connection'
const roots: Context[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

function client(transport: ClientTransportHooks): ConnectionHandle {
  const ctx = new Context()
  roots.push(ctx)
  installConnection(ctx, { transport })
  const handle: ConnectionHandle | undefined = ctx.get(clientConnectionKey)
  if (handle === undefined) throw new Error('fixture requires a Client Connection')
  return handle
}

const firstProof = 'a'.repeat(64)
const secondProof = 'b'.repeat(64)
const firstToken = 'fixture-first-login'
const secondToken = 'fixture-second-login'

function fixture() {
  const released: string[] = []
  const transport = vi.fn<RpcFetch>(async (path, init) => {
    const headers = new Headers(init.headers)
    if (path === spacePeerBindRoute.slice(1)) {
      const proof = headers.get('authorization') === `Bearer ${firstToken}` ? firstProof : secondProof
      return Response.json({ proof })
    }
    const proof = headers.get(spacePeerProofHeader)
    if (proof === null) return new Response(null, { status: 401 })
    if (path === spacePeerUnbindRoute.slice(1)) {
      released.push(proof)
      return new Response(null, { status: 204 })
    }
    const { rpcId } = JSON.parse(String(init.body)) as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: null } })
  })
  return { transport, released }
}

describe('Space peer Client authentication', () => {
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
    const { transport, released } = fixture()
    const app = client({ fetch: transport })
    const close = await bindSpacePeer(app, firstToken, new AbortController().signal)
    await expect(bindSpacePeer(app, secondToken, new AbortController().signal)).rejects.toThrow('already has authorization')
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
