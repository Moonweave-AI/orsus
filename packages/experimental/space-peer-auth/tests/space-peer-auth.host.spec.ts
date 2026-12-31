import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/orsus-api-gateway'
import RemoteAccess from '@moonweaveai/orsus-api-remote-access'
import * as Connection from '@moonweaveai/orsus-client-connection'
import { installFetchObserver, type FetchObserver } from '@moonweaveai/orsus-experimental-inspector/src/host/inspection/network.ts'
import { WorkerTunnel } from '@moonweaveai/orsus-experimental-webworker-runtime/src/client/client.ts'
import { TunnelServer } from '@moonweaveai/orsus-experimental-webworker-runtime/src/transport/tunnel.ts'
import WebServer, { type WebRoute } from '@moonweaveai/orsus-host-webserver'
import Space, { resolvePeerLogin, spaceDomainSpec, spacePublicDocuments } from '@moonweaveai/orsus-space'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { Remote, RemoteScope, TypertRemoteService, peerUnaryRestriction, restrictPeerToUnary, type PeerScope, type TypertContext } from '@moonweaveai/orsus-typert-protocol'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import { spaceMemberSearchEndpoint, spacePeerBindRoute, spacePeerProofHeader, spacePeerUnaryEndpoints, spacePeerUnbindRoute } from '../src/protocol.ts'

// Exercise the Worker's proof and hash primitives while native scrypt provisions the fixtures.
vi.mock('node:crypto', async (importOriginal) => {
  const native = await importOriginal<typeof import('node:crypto')>()
  const worker = await import('@moonweaveai/orsus-experimental-webworker-runtime/src/node/builtin_modules/implemented/crypto.ts')
  return { ...native, randomBytes: worker.randomBytes, createHash: worker.createHash }
})

type RpcFetch = (input: string | URL, init: RequestInit) => Promise<Response>

const nativeFetch = globalThis.fetch
const profileEndpoint = 'residentProfile/getProfile'
const holdEndpoint = 'residentProfile/listFacts'
const ownerStreamEndpoint = 'residentProfile/ownerStream'
const ownerEndpoint = 'residentProfile/ownerOnly'
const heldPreparationEndpoint = 'residentProfile/correctFact'
const roots: Context[] = []
const observations: FetchObserver[] = []

declare module '@moonweaveai/orsus-typert-protocol' {
  interface PrincipalMap {
    'space-peer-test-guest': { readonly kind: 'space-peer-test-guest' }
  }
  interface TypertContextMap {
    spacePeerFixtureScope: TypertContext<string>
  }
}

afterEach(async () => {
  await Promise.all(observations.splice(0).map(observer => observer.stop()))
  await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function observeHostNetwork() {
  const publish = vi.fn()
  observations.push(installFetchObserver({ publish }, {
    maxRequestBodyBytes: 1024, maxResponseBodyBytes: 1024, maxChunkBytes: 1024,
  }))
  await (await globalThis.fetch('data:text/plain,host-observer-control')).text()
  expect(publish).toHaveBeenCalled()
  publish.mockClear()
  return publish
}

function newRoot(): Context {
  const ctx = new Context()
  roots.push(ctx)
  return ctx
}

async function boot(web = false, media = new MemoryMediaPool()) {
  const ctx = newRoot()
  const entered = Promise.withResolvers<AbortSignal>()
  const releaseRead = Promise.withResolvers<undefined>()
  const reading = Promise.withResolvers<undefined>()
  const peers: PeerScope[] = []
  const corrected = vi.fn()
  class ResidentProfileFixture extends TypertRemoteService {
    constructor(owner: Context) { super(owner, 'residentProfile') }

    @Remote
    getProfile() {
      const invocation = this.ctx.invocation
      if (invocation === undefined) throw new Error('fixture requires an invocation')
      const principal = SpacePeerAuth.verifiedSpaceMember(invocation.peer)
      if (principal === undefined) throw new Error('profile requires a human Space peer')
      peers.push(invocation.peer)
      return {
        principal,
        peer: invocation.peer.id,
        interactions: invocation.peer.interactions,
        args: invocation.request.args,
      }
    }

    @Remote
    async listFacts(): Promise<void> {
      const signal = this.ctx.invocation?.signal
      if (signal === undefined) throw new Error('fixture requires an invocation')
      entered.resolve(signal)
      if (!signal.aborted) await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
    }

    @Remote
    ownerOnly() {
      return this.ctx.invocation?.peer.principal.kind
    }

    @Remote({ mode: 'stream' })
    async *ownerStream() { yield 'owner stream' }

    @Remote
    async updateAgent() {
      reading.resolve(undefined)
      await releaseRead.promise
      return 'private completed result'
    }

    @RemoteScope('spacePeerFixtureScope')
    correctFact(): void {
      corrected()
    }
  }

  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(media))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  if (web) await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
  class KnowledgeFixture extends TypertRemoteService {
    constructor(owner: Context) { super(owner, 'knowledgePage') }

    @Remote
    ask() { return 'asked' }

    @Remote
    saveAsPage() { return 'saved' }

    @Remote
    makeTask() { return 'task' }

    @Remote
    setClientAcl() { return 'acl' }

    @Remote
    updateEngineSettings() { return 'settings' }

    @Remote
    createBackup() { return 'backup' }

    @Remote
    restoreBackup() { return 'restore' }

    @Remote
    askAll() {
      const invocation = this.ctx.invocation
      return invocation === undefined ? null : SpacePeerAuth.verifiedSpaceMember(invocation.peer) ?? null
    }
  }
  await ctx.plugin(KnowledgeFixture)
  await ctx.plugin(ResidentProfileFixture)
  const plugin = ctx.plugin(SpacePeerAuth)
  await plugin.await()

  const { id } = await ctx.spaceRegistry.createSpace(`Peer test ${ctx.spaceRegistry.listSpaces().length}`)
  const member = await ctx.spaceRegistry.inviteMember(id, null, 'Member', 'member', 'fixture-password')
  const signIn = () => ctx.spaceRegistry.login(id, member.name, 'fixture-password')
  const login = await signIn()
  return { ctx, corrected, entered: entered.promise, releaseRead, reading: reading.promise, peers, plugin, member, login, signIn }
}

function webFetch(ctx: Context): Promise<RpcFetch> {
  ctx.webServer.register({
    path: '/', kind: 'exact',
    handler(req, res) {
      if (ctx.connection.authorizeIndex(req, res)) res.end()
    },
  })
  const origin = ctx.webServer.getOrigin()
  return nativeFetch(ctx.connection.authenticatedUrl(origin), { redirect: 'manual' }).then((response) => {
    const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
    if (cookie === undefined) throw new Error('fixture failed to obtain the browser cookie')
    return (path, init) => {
      const headers = new Headers(init.headers)
      headers.set('cookie', cookie)
      return nativeFetch(new URL(path, origin), { ...init, headers })
    }
  })
}

function workerFetch(ctx: Context, route?: WebRoute): RpcFetch {
  vi.stubGlobal('location', new URL('http://worker.test'))
  const events = new EventTarget()
  const worker: Worker = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    terminate() {},
    postMessage(frame: unknown) { server.handleMessage(frame) },
  }
  const server = new TunnelServer({
    port: { postMessage: (data) => { worker.dispatchEvent(new MessageEvent('message', { data })) } },
    requestListener: async () => {
      if (route === undefined) throw new Error('fixture uses Worker direct Fetch')
      return (req, res) => { void route.handler(req as IncomingMessage, res as ServerResponse) }
    },
    ...route === undefined ? { unaryApiLane: 'direct' } : {},
  })
  const shared = ctx.connection.createSharedFetchHandler('/api')
  server.serve({
    directFetch: request => shared.fetch(request, ctx.connection.browserPeer),
    bootPayload: () => ({}),
    openStream: async () => (async function* () {})(),
    streamFailure: () => ({ code: 'fixture', message: 'unreachable', details: {} }),
  })
  return new WorkerTunnel(worker).fetch
}

async function exchange(fetch: RpcFetch, token: string): Promise<string> {
  const response = await fetch(spacePeerBindRoute, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  })
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.status).toBe(200)
  const value = await response.json() as { proof: string }
  return value.proof
}

function rawCall(fetch: RpcFetch, endpoint: string, args: object, proof?: string): Promise<Response> {
  return fetch(`/api/${endpoint}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...proof === undefined ? {} : { [spacePeerProofHeader]: proof },
    },
    body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: endpoint, payload: { args } }),
  })
}

function rawProfile(fetch: RpcFetch, proof?: string, endpoint = profileEndpoint): Promise<Response> {
  return fetch(`/api/${endpoint}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...proof === undefined ? {} : { [spacePeerProofHeader]: proof },
    },
    body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: endpoint, payload: { args: {} } }),
  })
}

describe('Space peer authentication', () => {
  it('uses the header name the shared Connection handler refuses on unscoped endpoints', () => {
    expect(spacePeerProofHeader).toBe(Connection.PEER_PROOF_HEADER)
  })

  it('publishes only the confirmed text and revokes its bearer on privacy and trash changes', async () => {
    const { ctx, member, login } = await boot(true)
    const owner = await ctx.spaceRegistry.inviteMember(member.spaceId, null, 'Publishing owner', 'owner', 'owner-fixture-password')
    const parent = await ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, title: 'Folder', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain',
    })
    const { page, revision } = await ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, title: '<Shared>', parentId: parent.page.id,
      kind: 'content', bodyKind: 'prose', mediaType: 'text/markdown', text: '<script>document.body.remove()</script> published text',
    })
    const fetch = await webFetch(ctx)
    const memberProof = await exchange(fetch, login.token)
    const rpc = async (method: string, request: object, proof?: string): Promise<object> => {
      return await (await rawCall(fetch, `spacePublicLinks/${method}`, { request }, proof)).json() as object
    }
    const target = { pageId: page.id }
    expect(await rpc('getPublicLink', target, memberProof)).toMatchObject({
      result: { ok: false, error: { code: 'space-public-link/refused', details: { reason: 'forbidden' } } },
    })
    expect(await rpc('getPublicLink', target)).toMatchObject({
      result: { ok: true, value: { available: true, enabled: false, reachability: 'local-only' } },
    })
    expect(await rpc('publishPageLink', { ...target, expectedRevisionId: 'stale' })).toMatchObject({
      result: { ok: false, error: { details: { reason: 'stale-revision' } } },
    })
    expect(await rpc('publishPageLink', { ...target, expectedRevisionId: revision.id, expectedTitle: 'Old title' })).toMatchObject({
      result: { ok: false, error: { details: { reason: 'stale-revision' } } },
    })
    const publish = async (expectedRevisionId: string): Promise<string> => {
      const body = await rpc('publishPageLink', { ...target, expectedRevisionId }) as {
        result: { ok: boolean; value?: { url: string } }
      }
      expect(body).toMatchObject({ result: { ok: true, value: { revisionId: expectedRevisionId, reachability: 'local-only' } } })
      return body.result.value!.url
    }
    const issued = await publish(revision.id)
    const bearer = issued.split('/').at(-1)!
    const store = ctx.storageDomain.get(spaceDomainSpec.name)!
    expect([...store.table('public_document_links').entries()]).toMatchObject([
      [createHash('sha256').update(bearer).digest('hex'), { pageId: page.id, revisionId: revision.id }],
    ])
    expect(JSON.stringify(await rpc('getPublicLink', target))).not.toContain(bearer)
    expect(JSON.stringify([...store.table('public_document_links').entries()])).not.toContain(bearer)
    const response = await nativeFetch(issued)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('content-security-policy')).toContain('sandbox')
    expect(await response.text()).toContain('&lt;script&gt;document.body.remove()&lt;/script&gt; published text')
    expect((await nativeFetch(issued, { method: 'POST' })).status).toBe(405)
    const updated = await ctx.spaceRegistry.appendRevision(page.id, revision.id, { text: 'Unpublished edit' })
    expect(await (await nativeFetch(issued)).text()).not.toContain('Unpublished edit')
    const rotated = await publish(updated.id)
    expect(rotated).not.toBe(issued)
    const english = await nativeFetch(issued, { headers: { 'accept-language': 'zh-CN;q=0.4,en-US' } })
    expect(english.status).toBe(404)
    expect(english.headers.get('content-language')).toBe('en')
    expect(await english.text()).toBe('Document unavailable.')
    const chinese = await nativeFetch(issued, { headers: { 'accept-language': 'fr, zh-Hans-CN;q=0.8, en;q=0.5' } })
    expect(chinese.status).toBe(404)
    expect(chinese.headers.get('content-language')).toBe('zh-CN')
    expect(chinese.headers.get('vary')).toBe('Accept-Language')
    expect(chinese.headers.get('cache-control')).toContain('no-store')
    expect(await chinese.text()).toBe('此文档不可用。')
    const head = await nativeFetch(issued, { method: 'HEAD', headers: { 'accept-language': 'zh-CN' } })
    expect(head.status).toBe(404)
    expect(head.headers.get('content-language')).toBe('zh-CN')
    expect(await head.text()).toBe('')
    await ctx.spaceRegistry.setAudience(parent.page.id, 'private', owner.principalId)
    expect((await nativeFetch(rotated)).status).toBe(404)
    await ctx.spaceRegistry.setAudience(parent.page.id, 'space', owner.principalId)
    expect((await nativeFetch(rotated)).status).toBe(404)
    const trashed = await publish(updated.id)
    await ctx.spaceRegistry.trashPage(page.id)
    await ctx.spaceRegistry.untrashPage(page.id)
    expect((await nativeFetch(trashed)).status).toBe(404)
    const week = await rpc('publishPageLink', { ...target, expectedRevisionId: updated.id, validDays: 7 }) as {
      result: { value: { url: string; expiresAt: number } }
    }
    const { url: weekly, expiresAt } = week.result.value
    expect(Math.abs(expiresAt - Date.now() - 7 * 86_400_000)).toBeLessThan(60_000)
    expect(await rpc('getPublicLink', target)).toMatchObject({ result: { value: { enabled: true, expiresAt } } })
    expect((await nativeFetch(weekly)).status).toBe(200)
    const links = store.table('public_document_links')
    for (const [digest, link] of links.entries()) await links.put(digest, { ...link as object, expiresAt: Date.now() - 1 })
    expect((await nativeFetch(weekly)).status).toBe(404)
    expect(await rpc('getPublicLink', target)).toMatchObject({ result: { value: { available: true, enabled: false } } })
    const open = await publish(updated.id)
    expect(await rpc('setPageLinkComments', { ...target, comments: true }, memberProof)).toMatchObject({
      result: { ok: false, error: { details: { reason: 'forbidden' } } },
    })
    expect(await (await nativeFetch(open)).text()).not.toContain('<form')
    expect(await rpc('setPageLinkComments', { ...target, comments: true })).toMatchObject({
      result: { ok: true, value: { changed: true } },
    })
    expect(await (await nativeFetch(open)).text()).toContain('<form')
    expect(await rpc('setPageLinkComments', { pageId: 'no-such-page', comments: true })).toMatchObject({
      result: { ok: false, error: { code: 'space-public-link/refused' } },
    })
    const warn = vi.spyOn(ctx.logger, 'warn')
    const read = vi.spyOn(ctx.spaceRegistry, spacePublicDocuments).mockImplementationOnce(() => {
      throw new Error('ledger unreadable')
    })
    expect((await nativeFetch(open)).status).toBe(500)
    // A damaged comment time fails after the response head was written, so the status stays and the body is cut.
    read.mockImplementationOnce(() => ({
      read: () => ({ title: 'T', text: 'B', comments: [{ createdAt: 'never', text: 'x' }] }),
    }) as never)
    const cut = await nativeFetch(open)
    expect([cut.status, await cut.text()]).toEqual([200, ''])
    read.mockRestore()
    expect(warn).toHaveBeenCalledWith('a public document request failed: %o', expect.any(Error))
    warn.mockRestore()
    const revoked = await publish(updated.id)
    expect(await rpc('revokePageLink', target)).toMatchObject({ result: { ok: true, value: { revoked: true } } })
    expect((await nativeFetch(revoked)).status).toBe(404)
  })

  it('reports public document links unavailable on an owner carrier without HTTP', async () => {
    const { ctx, member } = await boot()
    const owner = await ctx.spaceRegistry.inviteMember(member.spaceId, null, 'Local owner', 'owner', 'owner-fixture-password')
    const ownerLogin = await ctx.spaceRegistry.login(member.spaceId, owner.name, 'owner-fixture-password')
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, ownerLogin.token)
    const { page, revision } = await ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, title: 'Native document', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'body',
    })
    const status = await rawCall(fetch, 'spacePublicLinks/getPublicLink', { request: { pageId: page.id } }, proof)
    expect(await status.json()).toMatchObject({ result: { ok: true, value: { available: false, reason: 'no-http-server' } } })
    const issue = await rawCall(fetch, 'spacePublicLinks/publishPageLink',
      { request: { pageId: page.id, expectedRevisionId: revision.id } }, proof)
    expect(await issue.json()).toMatchObject({
      result: { ok: false, error: { code: 'space-public-link/refused', details: { reason: 'no-http-server' } } },
    })
  })

  it('reads a saved publication after restart and keeps it revoked when its Space is restored', async () => {
    const media = new MemoryMediaPool()
    const { ctx, member } = await boot(true, media)
    await ctx.spaceRegistry.inviteMember(member.spaceId, null, 'Publishing owner', 'owner', 'owner-fixture-password')
    const { page, revision } = await ctx.spaceRegistry.createPage({
      spaceId: member.spaceId, title: 'Durable document', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Durable body',
    })
    const fetch = await webFetch(ctx)
    const result = await (await rawCall(fetch, 'spacePublicLinks/publishPageLink',
      { request: { pageId: page.id, expectedRevisionId: revision.id } })).json() as { result: { value?: { url: string } } }
    const path = new URL(result.result.value!.url).pathname
    await ctx.fiber.dispose()
    const restarted = (await boot(true, media)).ctx
    const link = new URL(path, restarted.webServer.getOrigin())
    expect(await (await nativeFetch(link)).text()).toContain('Durable body')
    await restarted.spaceRegistry.setArchived(member.spaceId, true)
    expect((await nativeFetch(link)).status).toBe(404)
    await restarted.spaceRegistry.setArchived(member.spaceId, false)
    expect((await nativeFetch(link)).status).toBe(404)
  })

  it('binds the local owner without a proof while a signed-in member keeps its own identity', async () => {
    const { ctx, signIn, member } = await boot(true)
    const fetch = await webFetch(ctx)
    expect((await rawProfile(fetch)).status).toBe(401)
    const owner = await ctx.spaceRegistry.inviteMember(member.spaceId, null, 'Local owner', 'owner', 'owner-fixture-password')
    expect(await (await rawProfile(fetch)).json()).toMatchObject({
      result: { ok: true, value: { principal: { spaceId: member.spaceId, principalId: owner.principalId } } },
    })
    expect((await rawProfile(fetch, 'not-a-proof')).status).toBe(401)
    expect((await rawProfile(fetch, 'f'.repeat(64))).status).toBe(401)
    const proof = await exchange(fetch, (await signIn()).token)
    expect(await (await rawProfile(fetch, proof)).json()).toMatchObject({
      result: { ok: true, value: { principal: { principalId: member.principalId } } },
    })
    await ctx.spaceRegistry.removeMember(member.spaceId, owner.principalId, member.principalId)
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    expect(await (await rawProfile(fetch)).json()).toMatchObject({ result: { ok: true } })
  })

  it('lists the Spaces to a browser before its member signs in, and refuses their content', async () => {
    const { ctx, signIn } = await boot(true)
    class SpaceFixture extends TypertRemoteService {
      constructor(owner: Context) { super(owner, 'space') }

      @Remote
      listSpaces() { return { spaces: [] } }

      @Remote
      snapshot() { return {} }
    }
    await ctx.plugin(SpaceFixture)
    const fetch = await webFetch(ctx)
    expect(await (await rawCall(fetch, 'space/listSpaces', {})).json()).toMatchObject({ result: { ok: true, value: { spaces: [] } } })
    expect((await rawCall(fetch, 'space/snapshot', {})).status).toBe(401)
    expect((await rawCall(fetch, 'space/listSpaces', {}, 'f'.repeat(64))).status).toBe(401)
    const proof = await exchange(fetch, (await signIn()).token)
    expect((await rawCall(fetch, 'space/listSpaces', {}, proof)).status).toBe(200)
    expect((await rawCall(fetch, 'space/snapshot', {}, proof)).status).toBe(200)
  })

  it('exchanges a real member login over native Web and serves only its native profile and page search', async () => {
    const { ctx, signIn, member } = await boot(true)
    const addPage = (spaceId: string, title: string, text: string) => ctx.spaceRegistry.createPage({
      spaceId, kind: 'content', title, text, bodyKind: 'prose', mediaType: 'text/plain',
    })
    const visible = await addPage(member.spaceId, 'Visible', 'indexed phrase')
    const privatePage = await addPage(member.spaceId, 'Private', 'indexed phrase')
    await ctx.spaceRegistry.setAudience(privatePage.page.id, 'private', 'owner')
    const foreign = await ctx.spaceRegistry.createSpace('Foreign Space')
    const foreignPage = await addPage(foreign.id, 'Foreign', 'indexed phrase')
    const otherMember = await ctx.spaceRegistry.inviteMember(foreign.id, 'owner', 'Other', 'member', 'other-fixture-password')
    for (let index = 0; index < 10; index++) await addPage(member.spaceId, `Result ${String(index)}`, 'large result set')
    const fetch = await webFetch(ctx)
    const search = async (proof: string | undefined, request: unknown): Promise<Response> =>
      rawCall(fetch, spaceMemberSearchEndpoint, { request }, proof)
    const pageKeys = async (proof: string, query: string): Promise<string[]> => {
      const body = await (await search(proof, { query })).json() as { result: { ok: true; value: { pageIds: string[] } } }
      return body.result.value.pageIds
    }
    expect((await search(undefined, { query: 'indexed phrase' })).status).toBe(401)
    expect(() => ctx.spaceMemberSearch.search({ query: 'indexed phrase' }, new AbortController().signal)).toThrow('An active Space member connection is required')
    const { token } = await signIn()
    const proof = await exchange(fetch, token)
    expect(await (await rawProfile(fetch, proof)).json()).toMatchObject({
      result: { ok: true, value: { principal: { spaceId: member.spaceId, principalId: member.principalId }, args: {} } },
    })
    await expect(pageKeys(proof, 'indexed phrase')).resolves.toEqual([visible.page.id])
    await expect(pageKeys(proof, 'large result set').then(ids => ids.length)).resolves.toBe(8)
    expect(await (await search(proof, { query: ' ' })).json()).toMatchObject({ result: { ok: false, error: { code: 'gateway/bad-request' } } })
    await ctx.spaceRegistry.rebuildIndex(member.spaceId)
    const derived = vi.spyOn(ctx.spaceRegistry, 'rebuildIndex').mockResolvedValue(undefined)
    await ctx.spaceRegistry.appendRevision(visible.page.id, visible.revision.id, { text: 'current revised body phrase' })
    const callsBeforeSearch = derived.mock.calls.length
    await expect(pageKeys(proof, 'current revised body phrase')).resolves.toEqual([visible.page.id])
    await expect(pageKeys(proof, 'indexed phrase')).resolves.toEqual([])
    expect(derived.mock.calls).toHaveLength(callsBeforeSearch)
    derived.mockRestore()
    for (const request of [
      { query: 'indexed phrase', actorId: 'owner' }, { query: 'indexed phrase', spaceId: foreign.id },
      { query: ' ' }, { query: 'x'.repeat(501) }, { query: 'x\0y' }, { query: 42 }, null,
    ]) {
      expect(await (await search(proof, request)).json()).toMatchObject({ result: { ok: false, error: { code: 'gateway/bad-request' } } })
    }
    const released = await fetch(spacePeerUnbindRoute, { method: 'POST', headers: { [spacePeerProofHeader]: proof } })
    expect(released.status).toBe(204)
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    expect((await search(proof, { query: 'indexed phrase' })).status).toBe(401)
    const other = await ctx.spaceRegistry.login(foreign.id, otherMember.name, 'other-fixture-password')
    const foreignProof = await exchange(fetch, other.token)
    await expect(pageKeys(foreignProof, 'indexed phrase')).resolves.toEqual([foreignPage.page.id])
  })

  it('requires the owner carrier and an independent proof for each native Web login', async () => {
    const { ctx, login, signIn, member, peers } = await boot(true)
    const fetch = await webFetch(ctx)
    const publish = await observeHostNetwork()
    const diagnostics = (['error', 'warn', 'debug', 'info'] as const).map(level =>
      vi.spyOn(console, level).mockImplementation(() => {}))
    const noCookie = await nativeFetch(new URL(spacePeerBindRoute, ctx.webServer.getOrigin()), {
      method: 'POST', headers: { authorization: `Bearer ${login.token}` },
    })
    expect(noCookie.status).toBe(401)
    const denied = await fetch(spacePeerBindRoute, {
      method: 'POST', headers: { authorization: 'Bearer 00000000-0000-4000-8000-000000000000' },
    })
    expect(denied.status).toBe(401)
    expect((await fetch(spacePeerBindRoute, { method: 'POST' })).status).toBe(401)
    const proof = await exchange(fetch, login.token)
    const second = await signIn()
    const secondProof = await exchange(fetch, second.token)
    expect(secondProof).not.toBe(proof)
    const first = await rawProfile(fetch, proof)
    const firstBody = await first.text()
    const next = await rawProfile(fetch, secondProof)
    const nextBody = await next.text()
    expect(first.status).toBe(200)
    expect(next.status).toBe(200)
    const principal = { kind: 'space-member', spaceId: member.spaceId, principalId: member.principalId }
    expect(JSON.parse(firstBody)).toMatchObject({ result: { ok: true, value: { principal, interactions: 'none', args: {} } } })
    expect(JSON.parse(nextBody)).toMatchObject({ result: { ok: true, value: { principal, interactions: 'none', args: {} } } })
    expect(peers[0]?.id).not.toBe(peers[1]?.id)
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const nonOwner = await rawProfile((path, init) =>
      shared.fetch(new Request(new URL(path, ctx.webServer.getOrigin()), init), peers[0]!), proof)
    expect(nonOwner.status).toBe(403)
    const guest = ctx.connection.createPeer({ principal: { kind: 'space-peer-test-guest' } })
    const proofAsGuest = await rawProfile((path, init) =>
      shared.fetch(new Request(new URL(path, ctx.webServer.getOrigin()), init), guest), proof)
    expect(proofAsGuest.status).toBe(401)
    const missing = await rawProfile(fetch)
    const forged = await rawProfile(fetch, 'a'.repeat(64))
    expect(missing.status).toBe(401)
    expect(forged.status).toBe(401)
    expect(await forged.text()).toBe('unauthorized')
    expect(await (await rawProfile(fetch, undefined, ownerEndpoint)).json()).toMatchObject({ result: { ok: true, value: 'owner' } })
    await expect(ctx.typertGateway.invoke({
      peer: peers[0]!,
      namespace: 'residentProfile', method: 'ownerOnly', args: {},
    })).rejects.toMatchObject({ code: 'remote-access/denied' })
    const unbound = await fetch(spacePeerUnbindRoute, { method: 'POST', headers: { [spacePeerProofHeader]: proof } })
    expect(unbound.status).toBe(204)
    expect((await fetch(spacePeerUnbindRoute, { method: 'POST' })).status).toBe(204)
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    expect((await rawProfile(fetch, secondProof)).status).toBe(200)
    const observed = JSON.stringify([firstBody, nextBody, publish.mock.calls, ...diagnostics.map(spy => spy.mock.calls)])
    for (const secret of [login.token, proof, second.token, secondProof]) expect(observed).not.toContain(secret)
    expect(observed).not.toContain('space-peer.bind')
    expect(observed).not.toContain('space-peer.unbind')
  })

  it('allows only the exact knowledge routes and revokes their proof on membership removal', async () => {
    const { ctx, login, member } = await boot()
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    expect(spacePeerUnaryEndpoints.filter(endpoint => endpoint.startsWith('knowledgePage/'))).toEqual([
      'knowledgePage/ask',
      'knowledgePage/saveAsPage',
      'knowledgePage/makeTask',
      'knowledgePage/listMemories',
      'knowledgePage/createMemory',
      'knowledgePage/updateMemory',
      'knowledgePage/verifyMemory',
      'knowledgePage/pinMemory',
      'knowledgePage/forgetMemory',
      'knowledgePage/restoreMemory',
      'knowledgePage/resolveContradiction',
      'knowledgePage/consolidateMemories',
      'knowledgePage/traceRecall',
      'knowledgePage/pauseMemory',
      'knowledgePage/resolveGovernance',
      'knowledgePage/reviewProcedure',
      'knowledgePage/flushSession',
      'knowledgePage/forgetSource',
      'knowledgePage/getFactHistory',
      'knowledgePage/queryGraph',
      'knowledgePage/batchMutateMemories',
      'knowledgePage/createEdge',
      'knowledgePage/invalidateEdge',
      'knowledgePage/updateEntityProfile',
      'knowledgePage/mergeEntities',
      'knowledgePage/triggerBackfill',
      'knowledgePage/exportMemories',
      'knowledgePage/listMentalModels',
      'knowledgePage/triggerReflect',
    ])
    expect(spacePeerUnaryEndpoints).not.toContain('knowledgePage/*')
    expect((await rawCall(fetch, 'knowledgePage/setClientAcl', {}, proof)).status).toBe(403)
    expect((await rawCall(fetch, 'knowledgePage/updateEngineSettings', {}, proof)).status).toBe(403)
    expect((await rawCall(fetch, 'knowledgePage/createBackup', {}, proof)).status).toBe(403)
    expect((await rawCall(fetch, 'knowledgePage/restoreBackup', {}, proof)).status).toBe(403)
    expect(await (await rawCall(fetch, 'knowledgePage/ask', {}, proof)).json()).toMatchObject({ result: { ok: true, value: 'asked' } })
    expect(await (await rawCall(fetch, 'knowledgePage/saveAsPage', {}, proof)).json()).toMatchObject({ result: { ok: true, value: 'saved' } })
    expect(await (await rawCall(fetch, 'knowledgePage/makeTask', {}, proof)).json()).toMatchObject({ result: { ok: true, value: 'task' } })
    expect((await rawCall(fetch, 'knowledgePage/askAll', {}, proof)).status).toBe(403)
    expect((await rawCall(fetch, 'knowledgePage/ask', {})).status).toBe(401)
    await ctx.spaceRegistry.removeMember(member.spaceId, 'owner', member.principalId)
    expect((await rawCall(fetch, 'knowledgePage/ask', {}, proof)).status).toBe(401)
  })

  it('keeps exact Host identity and denies non-unary or raw use of a bound Peer', async () => {
    const { ctx, login, peers } = await boot()
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    expect((await rawProfile(fetch, proof)).status).toBe(200)
    const peer = peers[0]!
    const owner = ctx.connection.browserPeer
    const signal = new AbortController().signal
    const uplinkReturn = vi.fn(async () => ({ done: true as const, value: undefined }))
    const uplink = { [Symbol.asyncIterator]: () => ({ next: uplinkReturn, return: uplinkReturn }) }

    expect(peer.principal).toEqual(owner.principal)
    expect(SpacePeerAuth.verifiedSpaceMember(peer)).toBeDefined()
    expect(Object.isFrozen(SpacePeerAuth.verifiedSpaceMember(peer))).toBe(true)
    expect(() => { restrictPeerToUnary(peer, [ownerEndpoint]) }).toThrow('authority is already fixed')
    expect(SpacePeerAuth.verifiedSpaceMember(owner)).toBeUndefined()
    const clone = { ...peer, dispose: () => Promise.resolve() }
    expect(SpacePeerAuth.verifiedSpaceMember(clone)).toBeUndefined()
    expect(peerUnaryRestriction(clone)).toBeUndefined()
    const property = Object.getOwnPropertySymbols(peer).find(symbol =>
      Object.getOwnPropertyDescriptor(peer, symbol)?.value === peerUnaryRestriction(peer))
    expect(property).toBeDefined()
    expect(Object.getOwnPropertyDescriptor(peer, property!)).toMatchObject({
      configurable: false, enumerable: false, writable: false,
    })
    await expect(ctx.typertGateway.invoke({ peer, namespace: 'residentProfile', method: 'getProfile', args: {} }))
      .rejects.toMatchObject({ code: 'remote-access/denied' })
    await expect(ctx.typertGateway.stream({ peer, namespace: 'residentProfile', method: 'ownerStream', args: {} }))
      .rejects.toMatchObject({ code: 'remote-access/denied' })
    await expect(ctx.typertGateway.wireStream.open(ownerStreamEndpoint, { args: {} }, uplink, peer, signal))
      .rejects.toMatchObject({ code: 'remote-access/denied' })
    expect(uplinkReturn).toHaveBeenCalledOnce()
    await expect(ctx.typertGateway.wireStream.open('$events', { args: {} }, uplink, peer, signal))
      .rejects.toMatchObject({ code: 'gateway/interactions-forbidden' })

    const shared = ctx.connection.createSharedFetchHandler('/api')
    const bindAsPeer = await shared.fetch(new Request(`http://worker.test${spacePeerBindRoute}`, {
      method: 'POST', headers: { authorization: `Bearer ${login.token}` },
    }), peer)
    expect(bindAsPeer.status).toBe(403)

    ctx.connection.rpc.scopeUnaryPeer([ownerEndpoint, '$events/result'], () => ({ peer, isCurrent: () => true }))
    expect(await (await rawProfile(fetch, undefined, ownerEndpoint)).json()).toMatchObject({
      result: { ok: false, error: { code: 'remote-access/denied' } },
    })
    expect(await (await rawProfile(fetch, undefined, '$events/result')).json()).toMatchObject({
      result: { ok: false, error: { code: 'gateway/interactions-forbidden' } },
    })
    const allowed = [ownerStreamEndpoint]
    const unaryPeer = ctx.connection.createPeer({ principal: { kind: 'owner' }, interactions: 'answer', restrictedUnary: allowed })
    allowed.length = 0
    expect(unaryPeer.interactions).toBe('none')
    ctx.connection.rpc.scopeUnaryPeer([ownerStreamEndpoint], () => ({ peer: unaryPeer, isCurrent: () => true }))
    expect(await (await rawProfile(fetch, undefined, ownerStreamEndpoint)).json()).toMatchObject({
      result: { ok: false, error: { code: 'remote-access/denied' } },
    })
    await peer.dispose()
    expect(SpacePeerAuth.verifiedSpaceMember(peer)).toBeUndefined()
  })

  it('carries only scoped unary proof metadata through the Worker and revokes active calls on removal', async () => {
    const register = vi.spyOn(WebServer.prototype, 'register')
    const { ctx, login, member, entered } = await boot(true)
    const route = register.mock.calls.find(([candidate]) => candidate.path === '/api')?.[0]
    if (route === undefined) throw new Error('fixture requires the production shared API route')
    const publish = await observeHostNetwork()
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const retry = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const fetch = workerFetch(ctx, route)
    const proof = await exchange(fetch, login.token)
    expect(proof).toMatch(/^[a-f0-9]{64}$/)
    const response = await rawProfile(fetch, proof)
    expect(await response.json()).toMatchObject({
      result: { ok: true, value: { principal: { kind: 'space-member', principalId: member.principalId }, args: {} } },
    })
    expect(await (await rawProfile(fetch, undefined, ownerEndpoint)).json()).toMatchObject({ result: { ok: true, value: 'owner' } })
    await ctx.parallel('space/member-removed', { spaceId: member.spaceId, principalId: member.principalId })
    expect((await rawProfile(fetch, proof)).status).toBe(200)
    const pending = rawProfile(fetch, proof, holdEndpoint)
    const signal = await entered
    await ctx.spaceRegistry.removeMember(member.spaceId, 'owner', member.principalId)
    await pending
    expect(signal.aborted).toBe(true)
    await ctx.spaceRegistry.setMember(member.spaceId, member.principalId, 'member')
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    expect((await fetch(spacePeerUnbindRoute, { method: 'POST', headers: { [spacePeerProofHeader]: proof } })).status).toBe(204)
    expect(retry).toHaveBeenCalledWith(expect.stringContaining('route lane refused space-peer.bind with 401'))
    const observed = JSON.stringify([publish.mock.calls, logs.mock.calls, retry.mock.calls])
    expect(observed).not.toContain(login.token)
    expect(observed).not.toContain(proof)
    expect(JSON.stringify(publish.mock.calls)).not.toContain('space-peer.bind')
    expect(JSON.stringify(publish.mock.calls)).not.toContain('space-peer.unbind')
  })

  it.each(['membership removal', 'original expiry', 'request cancellation'])('refuses to enter a unary method after %s during receiver preparation', async (reason) => {
    const { ctx, corrected, login, member } = await boot()
    const original = ctx.spaceRegistry[resolvePeerLogin](login.token)
    if (original === undefined) throw new Error('fixture has no valid Space login')
    const preparing = Promise.withResolvers<undefined>()
    const ready = Promise.withResolvers<Context>()
    ctx.typert.contexts.registerHost('spacePeerFixtureScope', {
      wire: 'scopeId',
      wireTypeSymbol: '@fixture/space-peer#ScopeId',
      resolve: () => {
        preparing.resolve(undefined)
        return ready.promise
      },
    })
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    const control = new AbortController()
    const shared = ctx.connection.createSharedFetchHandler('/api')
    const pending = shared.fetch(new Request(`http://worker.test/api/${heldPreparationEndpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [spacePeerProofHeader]: proof },
      signal: control.signal,
      body: JSON.stringify({
        type: 'client-request', rpcId: 'held', method: heldPreparationEndpoint, payload: { args: { scopeId: 'fixture' } },
      }),
    }), ctx.connection.browserPeer)
    try {
      await preparing.promise
      if (reason === 'membership removal') await ctx.spaceRegistry.removeMember(member.spaceId, 'owner', member.principalId)
      else if (reason === 'original expiry') vi.setSystemTime(original.expiresAt)
      else control.abort()
      ready.resolve(ctx)
      expect(await (await pending).json()).toMatchObject({ result: { ok: false, error: { code: 'gateway/cancelled' } } })
      expect(corrected).not.toHaveBeenCalled()
    } finally {
      ready.resolve(ctx)
      await pending
    }
  })

  it.each(['membership removal', 'original expiry', 'request cancellation'])(
    'withholds a completed protected result after %s during method execution',
    async (reason) => {
      const { ctx, login, member, releaseRead, reading } = await boot()
      const fetch = workerFetch(ctx)
      const proof = await exchange(fetch, login.token)
      const original = ctx.spaceRegistry[resolvePeerLogin](login.token)
      if (original === undefined) throw new Error('fixture has no valid Space login')
      const endpoint = 'residentProfile/updateAgent'
      const control = new AbortController()
      const req = new Request(`http://worker.test/api/${endpoint}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [spacePeerProofHeader]: proof },
        signal: control.signal,
        body: JSON.stringify({ type: 'client-request', rpcId: 'held-result', method: endpoint, payload: { args: {} } }),
      })
      const pending = ctx.connection.createSharedFetchHandler('/api').fetch(req, ctx.connection.browserPeer)
      try {
        await reading
        if (reason === 'membership removal') await ctx.spaceRegistry.removeMember(member.spaceId, 'owner', member.principalId)
        else if (reason === 'original expiry') vi.setSystemTime(original.expiresAt)
        else control.abort(new Error('cancelled by browser'))
        releaseRead.resolve(undefined)
        const body = await (await pending).text()
        expect(JSON.parse(body)).toMatchObject({ result: { ok: false, error: { code: 'gateway/cancelled' } } })
        expect(body).not.toContain('private completed result')
      } finally {
        releaseRead.resolve(undefined)
        await pending
      }
    },
  )

  it('rejects a source login at its exact original expiry and drops bindings on plugin unload', async () => {
    const { ctx, login, signIn, plugin, peers } = await boot()
    const original = ctx.spaceRegistry[resolvePeerLogin](login.token)
    if (original === undefined) throw new Error('fixture has no valid Space login')
    const fetch = workerFetch(ctx)
    vi.setSystemTime(original.expiresAt - 1)
    const proof = await exchange(fetch, login.token)
    expect((await rawProfile(fetch, proof)).status).toBe(200)
    vi.setSystemTime(original.expiresAt)
    expect(SpacePeerAuth.verifiedSpaceMember(peers[0]!)).toBeUndefined()
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    const second = await signIn()
    const newProof = await exchange(fetch, second.token)
    await plugin.dispose()
    expect((await fetch(spacePeerUnbindRoute, { method: 'POST' })).status).toBe(404)
    expect((await rawProfile(fetch, newProof)).status).toBe(403)
    await ctx.plugin(SpacePeerAuth)
    expect((await rawProfile(fetch, newProof)).status).toBe(401)
  })

  it('disposes an idle peer at source expiry without another request', async () => {
    const { ctx, login, peers } = await boot()
    const original = ctx.spaceRegistry[resolvePeerLogin](login.token)
    if (original === undefined) throw new Error('fixture has no valid Space login')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(original.expiresAt - 1000)
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    expect((await rawProfile(fetch, proof)).status).toBe(200)
    expect(peers[0]?.signal.aborted).toBe(false)
    vi.setSystemTime(original.expiresAt - 1500)
    await vi.advanceTimersByTimeAsync(1000)
    expect(peers[0]?.signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(peers[0]?.signal.aborted).toBe(true)
  })

  it('refuses a removed source login before dispatch and contains cleanup failures', async () => {
    const { ctx, login, peers } = await boot()
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    expect((await rawProfile(fetch, proof)).status).toBe(200)
    const peer = peers[0]!
    const logger = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    peer.ctx.effect(() => () => { throw new Error('fixture cleanup failure') })
    const logins = ctx.storageDomain.get(spaceDomainSpec.name)?.table('logins')
    if (logins === undefined) throw new Error('fixture requires stored Space logins')
    await logins.delete(createHash('sha256').update(login.token).digest('hex'))
    expect((await rawProfile(fetch, proof)).status).toBe(401)
    await vi.waitFor(() => { expect(peer.signal.aborted).toBe(true) })
    expect(logger).toHaveBeenCalledWith(expect.objectContaining({ message: 'fixture cleanup failure' }))
    expect(JSON.stringify(logger.mock.calls)).not.toContain(proof)
  })
})
