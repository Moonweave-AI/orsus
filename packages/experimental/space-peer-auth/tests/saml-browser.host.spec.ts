import { randomBytes } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'
import { Context } from '@moonweaveai/cordis'
import * as Connection from '@moonweaveai/cantilune-client-connection'
import WebServer from '@moonweaveai/cantilune-host-webserver'
import Space, { resolvePeerLogin } from '@moonweaveai/cantilune-space'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { expect, it, onTestFinished } from 'vitest'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import { spacePeerBindRoute } from '../src/protocol.ts'
import { launchSamlIdp } from './fixtures/saml-idp.ts'

const makeVerifier = () => randomBytes(32).toString('base64url')

it('leaves SAML unconfigured by default and validates an explicit deployment URL', () => {
  expect(SpacePeerAuth.resolveConfig().saml).toBeUndefined()
  expect(SpacePeerAuth.resolveConfig({ localOwner: { enabled: false } }).saml).toBeUndefined()
  expect(SpacePeerAuth.resolveConfig({ saml: { publicBaseUrl: 'http://[::1]:3080/' } }).saml?.publicBaseUrl).toBe('http://[::1]:3080/')
  expect(() => SpacePeerAuth.resolveConfig({ saml: { publicBaseUrl: 'http://cantilune.example.com/' } })).toThrow(/require HTTPS/)
  expect(SpacePeerAuth.resolveConfig({ saml: { publicBaseUrl: 'https://cantilune.example.com/deploy/' } }).saml).toEqual({
    publicBaseUrl: 'https://cantilune.example.com/deploy/',
    attemptLifetimeMs: 300_000,
    maxPendingAttempts: 128,
    metadataTimeoutMs: 5_000,
  })
})

async function boot(metadataUrl?: string, basePath = '/') {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(Connection)
  const origin = ctx.webServer.getOrigin()
  const base = new URL(basePath, origin)
  const plugin = ctx.plugin(SpacePeerAuth, {
    localOwner: { enabled: false }, ...(metadataUrl === undefined ? {} : { saml: { publicBaseUrl: base.href } }),
  })
  await plugin.await()
  ctx.webServer.register({ kind: 'exact', path: '/', handler(req, res) { if (ctx.connection.authorizeIndex(req, res)) res.end() } })
  const auth = await fetch(ctx.connection.authenticatedUrl(origin), { redirect: 'manual' })
  const browserAuth = auth.headers.get('set-cookie')?.split(';')[0]
  if (browserAuth === undefined) throw new Error('The test Web browser did not receive its Host session')
  const space = await ctx.spaceRegistry.createSpace('SSO Space')
  const other = await ctx.spaceRegistry.createSpace('Other Space')
  if (metadataUrl !== undefined) await ctx.spaceRegistry.updateSettings(space.id, space.settings.revision, { samlMetadataUrl: metadataUrl })
  const post = (path: string, data: Record<string, string>, cookie?: string, source = origin) => fetch(new URL(`/space-sso/${path}`, origin), {
    method: 'POST',
    headers: { origin: source, cookie: [path === 'acs' ? undefined : browserAuth, cookie].filter(value => value !== undefined).join('; ') },
    body: new URLSearchParams(data), redirect: 'manual',
  })
  const start = async (verifier: string) => {
    const response = await post('start', { spaceId: space.id, verifier })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('set-cookie')).toMatch(/^__Host-dsh-saml-.+; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=None$/)
    const { url } = await response.json() as { url?: unknown }
    expect(typeof url).toBe('string')
    const cookie = response.headers.get('set-cookie')?.split(';')[0]
    if (cookie === undefined || typeof url !== 'string') throw new Error('SAML start did not return the redirect and bound cookie')
    return { cookie, url }
  }
  const finish = (state: string, verifier: string, cookie?: string, spaceId = space.id) => post('finish', { state, verifier, spaceId }, cookie)
  return { ctx, origin, base, plugin, space, other, post, start, finish, browserAuth }
}

async function approve(url: string): Promise<{ form: Record<string, string>; callback: URL }> {
  const approved = await fetch(url, { method: 'POST' })
  const html = await approved.text()
  expect(approved.status, html).toBe(200)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const values = Array.from(doc.getElementsByTagName('input'))
    .map(node => [node.getAttribute('name') ?? '', node.getAttribute('value') ?? ''])
  return { callback: new URL(doc.getElementsByTagName('form').item(0)?.getAttribute('action') ?? ''), form: Object.fromEntries(values) as Record<string, string> }
}

it('reports SAML unavailable without opening enterprise sign-in routes on the default Web Host', async () => {
  const host = await boot()
  expect(await (await host.post('status', { spaceId: host.space.id })).json()).toEqual({ available: false })
  expect((await host.post('start', { spaceId: host.space.id, verifier: makeVerifier() })).status).toBe(404)
})

it('redeems one browser-bound SAML response into the active Directory Space member and existing peer exchange', async () => {
  const idp = await launchSamlIdp()
  onTestFinished(() => idp.close())
  const host = await boot(idp.metadataUrl, '/reverse-proxy/')
  expect(await (await host.post('status', { spaceId: host.space.id })).json()).toEqual({ available: true })
  expect(await (await host.post('status', { spaceId: host.other.id })).json()).toEqual({ available: false })
  expect((await host.post('start', { spaceId: host.space.id, verifier: makeVerifier() }, undefined, 'https://other.example')).status).toBe(403)
  const unauthorized = await fetch(new URL('/space-sso/start', host.origin), {
    method: 'POST', headers: { origin: host.origin }, body: new URLSearchParams({ spaceId: host.space.id, verifier: makeVerifier() }),
  })
  expect(unauthorized.status).toBe(401)
  const verifier = makeVerifier()
  const { cookie, url } = await host.start(verifier)
  const { callback, form } = await approve(url)
  expect(callback.href).toBe(`${host.base.href}space-sso/acs`)
  const state = form.RelayState
  if (state === undefined) throw new Error('Missing IdP RelayState')
  expect((await host.post('acs', form)).headers.get('refresh')).toBe(`0; url=${host.base.href}?spaceSaml=failed`)
  expect((await host.finish(state, verifier, cookie)).status).toBe(401)
  const forwarded = await host.post('acs', form, cookie, new URL(idp.metadataUrl).origin)
  expect(forwarded.status).toBe(200)
  expect(forwarded.headers.get('refresh')).toBe(`0; url=${host.base.href}?spaceSaml=${state}`)
  expect(host.ctx.spaceRegistry.listMembers(host.space.id)).toHaveLength(0)
  expect((await host.post('acs', form, cookie)).headers.get('refresh')).toBe(`0; url=${host.base.href}?spaceSaml=failed`)
  expect((await host.finish(state, makeVerifier(), cookie)).status).toBe(401)
  expect((await host.finish(state, verifier, cookie, host.other.id)).status).toBe(401)
  expect((await host.finish(state, verifier)).status).toBe(401)
  const results = await Promise.all([host.finish(state, verifier, cookie), host.finish(state, verifier, cookie)])
  expect(results.map(result => result.status).sort()).toEqual([200, 401])
  const authorized = results.find(result => result.ok)
  if (authorized === undefined) throw new Error('The initiating browser could not redeem SAML sign-in')
  const { principalId, token } = await authorized.json() as { principalId: string; token: string }
  expect(host.ctx.spaceRegistry.getPrincipal(principalId)?.accountId).toBe('saml-test-member')
  expect(host.ctx.spaceRegistry[resolvePeerLogin](token)).toMatchObject({ spaceId: host.space.id, principalId })
  const bind = await fetch(new URL(spacePeerBindRoute, host.origin), {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, cookie: host.browserAuth },
  })
  expect(bind.status).toBe(200)
  expect(await bind.json()).toMatchObject({
    proof: expect.stringMatching(/^[0-9a-f]{64}$/) as string, leaseMs: expect.any(Number) as number,
  })
  await host.plugin.dispose()
  expect((await host.post('status', { spaceId: host.space.id })).status).toBe(404)
})

it.each([
  { audience: 'https://wrong-sp.example/' },
  { recipient: 'https://wrong-sp.example/space-sso/acs' },
  { destination: 'https://wrong-sp.example/space-sso/acs' },
])('rejects a genuinely signed IdP response addressed to a different SP %o', async (invalidAddress) => {
  const idp = await launchSamlIdp(invalidAddress)
  onTestFinished(() => idp.close())
  const host = await boot(idp.metadataUrl)
  const verifier = makeVerifier()
  const { cookie, url } = await host.start(verifier)
  const { form } = await approve(url)
  const rejected = await host.post('acs', form, cookie)
  expect(rejected.headers.get('refresh')).toBe(`0; url=${host.base.href}?spaceSaml=failed`)
  expect(host.ctx.spaceRegistry.listMembers(host.space.id)).toHaveLength(0)
  expect((await host.finish(form.RelayState ?? '', verifier, cookie)).status).toBe(401)
})

it('withdraws a verified attempt when the administrator removes its configured IdP before redemption', async () => {
  const idp = await launchSamlIdp()
  onTestFinished(() => idp.close())
  const host = await boot(idp.metadataUrl)
  const verifier = makeVerifier()
  const { cookie, url } = await host.start(verifier)
  const { form } = await approve(url)
  expect((await host.post('acs', form, cookie)).headers.get('refresh')).toBe(`0; url=${host.base.href}?spaceSaml=${form.RelayState}`)
  const space = host.ctx.spaceRegistry.getSpace(host.space.id)
  if (space === undefined) throw new Error('Fixture Space was removed')
  await host.ctx.spaceRegistry.updateSettings(space.id, space.settings.revision, { samlMetadataUrl: '' })
  expect((await host.finish(form.RelayState ?? '', verifier, cookie)).status).toBe(401)
  expect(host.ctx.spaceRegistry.listMembers(host.space.id)).toHaveLength(0)
})
