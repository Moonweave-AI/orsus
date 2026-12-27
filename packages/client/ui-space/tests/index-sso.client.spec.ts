// @vitest-environment jsdom
/** Browser single sign-on start and return handled by the Space plugin. */
import { expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/orsus-client-resources/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, type ClientTestFixtures, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import { api } from './space-api.ts'
import { getHookSnapshot, injectedActions, injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

const ok = <T>(value: T) => ({ ok: true as const, value })

async function fixture(mock: ClientTestFixtures['mock']) {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Sign-in')
  const other = await host.space.createSpace('Other')
  const member = await host.space.inviteMember(space.id, 'owner', 'Olive', 'owner', 'fixture-olive')
  mock.load({ unary: { 'space/listSpaces': host.api.listSpaces, 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': host.api.snapshot,
    'space/snapshotChanges': host.api.snapshotChanges, 'space/pageRevision': host.api.pageRevision, 'space/readBody': host.api.readBody, 'space/login': host.api.login } })
  return { space, other, member }
}

function respond(handler: (action: string) => unknown): void {
  const original = window.fetch
  window.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const action = new URL(typeof input === 'string' || input instanceof URL ? input : input.url).pathname.split('/').at(-1) ?? ''
    const body = await handler(action)
    return body === undefined ? new Response('{}', { status: 500 }) : new Response(JSON.stringify(body), { status: 200 })
  })
  onTestFinished(() => { window.fetch = original })
}

function returning(spaceId: string): void {
  const previous = window.location.href
  window.sessionStorage.setItem('orsus.space.sso.pending', JSON.stringify({ spaceId, verifier: 'v'.repeat(43) }))
  window.history.replaceState(null, '', `/?spaceSaml=${'s'.repeat(43)}`)
  onTestFinished(() => { window.history.replaceState(null, '', previous); window.sessionStorage.clear() })
}

const binding = {
  bind: async (_token: string, signal: AbortSignal) => ({ signal, search: async () => new Set<string>() }),
}

test('starts single sign-on only for the selected Space with a member binding', async ({ mock, start }) => {
  const f = await fixture(mock)
  const gate = Promise.withResolvers<undefined>()
  respond(async (action) => {
    if (action !== 'start') return undefined
    await gate.promise
    return undefined
  })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const screen = getHookSnapshot((panel as { hooks: unknown }).hooks, 'space')
  await expect.poll(screen, { timeout: 5000 }).toMatchObject({ status: 'ready', spaceId: f.space.id })
  const startSso = injectedFunction<SpaceInjected, 'startSso'>(panel, 'startSso')
  await expect(startSso(f.space.id)).rejects.toThrow('Space member binding is unavailable')
  onTestFinished(client.ctx.provide('spaceMemberPeerBinding', binding))
  await expect(startSso(f.other.id)).rejects.toThrow('Space selection changed before sign-in')
  const pending = startSso(f.space.id)
  injectedFunction<SpaceInjected, 'navigate'>(panel, 'navigate')('home')
  await injectedActions(panel, 'selectSpace').selectSpace(f.other.id)
  gate.resolve(undefined)
  await expect(pending).rejects.toThrow()
}, 90_000)

test('reports a failed return to the log and stays quiet when its receiver was already disposed', async ({ mock, start }) => {
  const f = await fixture(mock)
  returning(f.space.id)
  respond(action => action === 'finish' ? { token: 't', principalId: f.member.principalId } : undefined)
  const client = await start()
  const error = vi.spyOn(client.ctx.logger, 'error').mockImplementation(() => {})
  vi.spyOn(client.ctx.layout, 'selectPanel').mockImplementation(() => { throw new Error('layout failed') })
  onTestFinished(client.ctx.provide('spaceMemberPeerBinding', binding))
  await expect.poll(() => error.mock.calls.length, { timeout: 5000 }).toBe(1)
}, 90_000)

test('opens Home after an accepted return and ignores a return whose Space changed', async ({ mock, start }) => {
  const f = await fixture(mock)
  returning(f.space.id)
  const ready = Promise.withResolvers<() => Promise<void>>()
  respond(async (action) => {
    if (action !== 'finish') return undefined
    await (await ready.promise)()
    return { token: 't', principalId: f.member.principalId }
  })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const select = vi.spyOn(client.ctx.layout, 'selectPanel')
  const unprovide = client.ctx.provide('spaceMemberPeerBinding', binding)
  ready.resolve(async () => { await injectedActions(panel, 'selectSpace').selectSpace(f.other.id) })
  await expect.poll(() => getHookSnapshot((panel as { hooks: unknown }).hooks, 'space')(), { timeout: 5000 }).toMatchObject({ spaceId: f.other.id })
  await client.flush()
  expect(select).not.toHaveBeenCalledWith('spaces')
  unprovide()
}, 90_000)

test('opens Home when the return is accepted for the selected Space', async ({ mock, start }) => {
  const f = await fixture(mock)
  returning(f.space.id)
  respond(action => action === 'finish' ? { token: 't', principalId: f.member.principalId } : undefined)
  const client = await start()
  onTestFinished(client.ctx.provide('spaceMemberPeerBinding', binding))
  await expect.poll(() => client.ctx.layout.panelInfo.getSnapshot().activePanelId, { timeout: 5000 }).toBe('spaces')
}, 90_000)

test('offers no browser sign-in when the document is not served over HTTP', async ({ mock, start }) => {
  await fixture(mock)
  const base = document.createElement('base')
  base.href = 'ftp://example.invalid/'
  document.head.append(base)
  onTestFinished(() => { base.remove() })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  expect((panel as { startSso?: unknown }).startSso).toBeUndefined()
}, 90_000)

test('does not log a failed return after its receiver was disposed', async ({ mock, start }) => {
  const f = await fixture(mock)
  returning(f.space.id)
  respond(action => action === 'finish' ? { token: 't', principalId: f.member.principalId } : undefined)
  const client = await start()
  const error = vi.spyOn(client.ctx.logger, 'error').mockImplementation(() => {})
  const unprovide = client.ctx.provide('spaceMemberPeerBinding', binding)
  const select = vi.spyOn(client.ctx.layout, 'selectPanel').mockImplementation(() => { unprovide(); throw new Error('layout failed') })
  await expect.poll(() => select.mock.calls.length, { timeout: 5000 }).toBe(1)
  await client.flush()
  expect(error).not.toHaveBeenCalled()
}, 90_000)
