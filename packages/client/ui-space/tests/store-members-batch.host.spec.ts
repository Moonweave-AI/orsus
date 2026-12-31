/** Store member, directory, batch and form actions run through the production SQLite controller. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  for (const host of hosts.splice(0)) await host.dispose()
})

async function fixture() {
  const host = await api()
  hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.refresh()
  return { host, store }
}

async function serve(body: string, status = 200): Promise<string> {
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(body)
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
}

it('publishes confirmed task removal and restoration while the next snapshot is pending', async () => {
  const { host, store } = await fixture()
  const space = await host.space.createSpace('Lifecycle')
  const { page } = await host.space.createPage({ spaceId: space.id, title: 'Check results', kind: 'task', bodyKind: 'prose', mediaType: 'text/plain' })
  await store.refresh()
  const refresh = vi.spyOn(store, 'refresh').mockResolvedValue(undefined)
  const target = () => store.getSnapshot().snapshot?.pages.find(row => row.id === page.id)
  await store.updateTaskLifecycle(page.id, async () => {
    const changed = await host.space.trashPage(page.id)
    store.invalidateReferenceAccess('page-trashed')
    return changed
  })
  expect(target()?.lifecycle).toBe('trashed')
  await expect(store.updateTaskLifecycle(page.id, () => Promise.reject(new Error('Permission changed')))).rejects.toThrow('Permission changed')
  expect(target()?.lifecycle).toBe('trashed')
  await store.updateTaskLifecycle(page.id, () => host.space.untrashPage(page.id))
  expect(target()?.lifecycle).toBe('active')
  await host.space.trashPage(page.id)
  await store.updateTaskLifecycle(page.id, async () => { await host.space.deletePage(page.id); return null })
  expect(target()).toBeUndefined()
  expect(refresh).toHaveBeenCalledTimes(3)
})

it('ignores space-scoped actions before a space is selected', async () => {
  const { host, store } = await fixture()
  const calls = { batch: 0, directory: 0 }
  const original = { batch: host.api.batch, syncDirectory: host.api.syncDirectory }
  const issue = vi.fn(async () => ({ token: 'unused', principalId: 'unused' }))
  const counted = new SpaceScreenStore({ ...host.api,
    batch: (request) => { calls.batch += 1; return original.batch(request) },
    syncDirectory: (request) => { calls.directory += 1; return original.syncDirectory(request) } })
  await counted.refresh()
  await counted.batchTrash(['page-1'])
  await expect(counted.completeSso('missing', issue, 'Sign in again', new AbortController().signal)).resolves.toBe(false)
  await counted.syncDirectory()
  await counted.submitRow('Row', [])
  expect(calls).toEqual({ batch: 0, directory: 0 })
  expect(issue).not.toHaveBeenCalled()
  expect(counted.getSnapshot().error).toBeNull()
  expect(store.getSnapshot().spaceId).toBeNull()
})

it('trashes selected pages together and reports each refused page', async () => {
  const { store } = await fixture()
  expect(await store.createSpace('Batch space')).toBe(true)
  await store.createPage('content', 'First page')
  const first = store.getSnapshot().pageId!
  await store.createPage('content', 'Second page')
  const second = store.getSnapshot().pageId!
  await store.batchTrash([first, second])
  const pages = store.getSnapshot().snapshot!.pages
  expect(pages.find(page => page.id === first)?.trashedAt).not.toBeNull()
  expect(pages.find(page => page.id === second)?.trashedAt).not.toBeNull()
  expect(store.getSnapshot().error).toBeNull()

  await store.createPage('content', 'Third page')
  const third = store.getSnapshot().pageId!
  await store.batchTrash([third, 'missing-page'])
  const error = store.getSnapshot().error
  expect(error).toMatch(/failed/)
  expect(store.getSnapshot().snapshot!.pages.find(page => page.id === third)?.trashedAt).not.toBeNull()
})

it('submits a database row and keeps the form when the title is blank or the property is unknown', async () => {
  const { host, store } = await fixture()
  await store.createSpace('Form space')
  await store.createPage('organization', 'Readings')
  const databaseId = store.getSnapshot().pageId!
  const defined = await host.api.defineDatabase({ actorId: 'owner', pageId: databaseId, properties: [{ name: 'Reading', type: 'number' }] })
  if (!defined.ok) throw new Error(defined.error.message)
  const propertyId = defined.value.database.properties[0]!.id
  await store.refresh()
  const rows = () => store.getSnapshot().snapshot!.pages.filter(page => page.parentId === databaseId)

  await store.submitRow('   ', [{ propertyId, text: '1' }])
  expect(rows()).toHaveLength(0)
  await store.submitRow('Recorded', [{ propertyId, text: '12' }])
  expect(rows().map(page => page.title)).toEqual(['Recorded'])
  expect(store.getSnapshot().snapshot!.propertyValues).toContainEqual(expect.objectContaining({ propertyId, text: '12' }))

  await store.submitRow('Rejected', [{ propertyId: 'unknown-property', text: '3' }])
  expect(store.getSnapshot().error).not.toBeNull()
  expect(rows().map(page => page.title)).toEqual(['Recorded'])
})

it('creates a subordinate agent and refuses messages from members without an authorized conversation', async () => {
  const { host, store } = await fixture()
  await store.createSpace('Agent space')
  const spaceId = store.getSnapshot().spaceId!
  const parent = await host.space.upsertAgent({ spaceId, name: 'Lead analyst', duty: 'Review', instructions: '',
    modelId: 'fixture/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  await store.refresh()
  await store.spawnAgent(parent.id, 'Assistant analyst')
  expect(store.getSnapshot().error).toBeNull()
  const child = host.space.snapshot(spaceId).agents.find(agent => agent.name === 'Assistant analyst')
  expect(child).toBeDefined()

  await store.sendAgent(parent.id, child!.id, 'Check the second reading')
  expect(store.getSnapshot().error).toBe('the sending AI member has no authorized conversation')
  await store.spawnAgent('missing-agent', 'Orphan')
  expect(store.getSnapshot().error).not.toBeNull()
  expect(host.space.snapshot(spaceId).agents.map(agent => agent.name)).not.toContain('Orphan')
})

it('applies a configured directory and rejects unreadable directories', async () => {
  const { host, store } = await fixture()
  await store.createSpace('Directory space')
  const spaceId = store.getSnapshot().spaceId!
  await store.syncDirectory()
  expect(store.getSnapshot().error).toBe('directory URL is empty')
  const revision = () => host.space.getSpace(spaceId)!.settings.revision
  const set = async (directoryUrl: string): Promise<void> => {
    await host.space.updateSettings(spaceId, revision(), { directoryUrl })
  }
  await set(await serve(JSON.stringify({ users: [] })))
  await store.syncDirectory()
  expect(store.getSnapshot().error).toBe('directory payload is not a list')

  await set(await serve('[]', 500))
  await store.syncDirectory()
  expect(store.getSnapshot().error).toBe('directory could not be read')

  await set(await serve(JSON.stringify([{ externalId: 'ada@example.test', displayName: 'Ada' }, { displayName: 'No identity' }])))
  await store.syncDirectory()
  expect(host.space.snapshot(spaceId).principals.map(principal => principal.displayName)).toContain('Ada')
  expect(host.space.snapshot(spaceId).principals.map(principal => principal.displayName)).not.toContain('No identity')

})

it('binds password and provider returns using the current Host-issued Space identity', async () => {
  const { host } = await fixture()
  const space = await host.space.createSpace('Bound sign-in')
  const next = await host.space.createSpace('Next Space')
  const member = await host.space.inviteMember(space.id, 'owner', 'Local member', 'member', 'fixture-password')
  const providerMember = await host.space.inviteMember(space.id, 'owner', 'Provider member', 'member', 'fixture-password')
  const scopes: AbortSignal[] = []
  const identities: string[] = []
  const binding = {
    bind: vi.fn(async (token: string, signal: AbortSignal) => {
      const identity = host.space.whoami(token)
      expect(identity?.spaceId).toBe(space.id)
      if (identity === undefined) throw new Error('expected a current Host login')
      identities.push(identity.principalId)
      scopes.push(signal)
      return { signal, search: async () => new Set<string>() }
    }),
  }
  const listSpaces = vi.fn(host.api.listSpaces)
  const bindings = vi.fn(host.api.bindings)
  const snapshot = vi.fn(host.api.snapshot)
  const store = new SpaceScreenStore({ ...host.api, listSpaces, bindings, snapshot }, {
    binding: () => binding, bindingFailureMessage: () => 'Sign in again',
  })
  await store.selectSpace(space.id)
  await store.login('Local member', 'fixture-password')
  expect(store.getSnapshot()).toMatchObject({ actorId: member.principalId, memberName: 'Local member' })
  expect(identities).toEqual([member.principalId])
  expect(scopes[0]?.aborted).toBe(false)

  const issue = vi.fn(() => host.space.login(space.id, 'Provider member', 'fixture-password'))
  await expect(store.completeSso(space.id, issue, 'Try again', new AbortController().signal)).resolves.toBe(true)
  expect(issue).toHaveBeenCalledOnce()
  expect(scopes[0]?.aborted).toBe(true)
  expect(scopes[1]?.aborted).toBe(false)
  expect(identities).toEqual([member.principalId, providerMember.principalId])
  expect(store.getSnapshot()).toMatchObject({ actorId: providerMember.principalId, memberName: 'Provider member' })
  listSpaces.mockClear()
  bindings.mockClear()
  snapshot.mockClear()
  const switching = store.selectSpace(next.id)
  expect(scopes[1]?.aborted).toBe(true)
  expect(store.getSnapshot()).toMatchObject({ actorId: null, memberName: null, snapshot: null })
  await switching
  expect(listSpaces).toHaveBeenCalledExactlyOnceWith({ actorId: null, includeArchived: true })
  expect(bindings).toHaveBeenCalledExactlyOnceWith({ actorId: 'owner' })
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: next.id, actorId: null, track: true })
  await store.selectSpace(space.id)
  await store.login('Local member', 'fixture-password')
  store.signOut()
  expect(scopes[2]?.aborted).toBe(true)
  expect(store.getSnapshot().actorId).toBeNull()
  await store.refresh()
})

it('withdraws a provider return when its browser binding lifetime ends during redemption', async () => {
  const { host } = await fixture()
  const space = await host.space.createSpace('Provider return')
  await host.space.inviteMember(space.id, 'owner', 'Provider member', 'member', 'fixture-password')
  const token = await host.space.login(space.id, 'Provider member', 'fixture-password')
  const bind = vi.fn((_: string, signal: AbortSignal) => Promise.resolve({ signal, search: async () => new Set<string>() }))
  const store = new SpaceScreenStore(host.api, {
    binding: () => ({ bind }),
    bindingFailureMessage: () => 'Sign in again',
  })
  await store.selectSpace(space.id)
  const lifetime = new AbortController()
  const exchange = Promise.withResolvers<typeof token>()
  const completing = store.completeSso(space.id, () => exchange.promise, 'Sign in again', lifetime.signal)
  lifetime.abort()
  exchange.resolve(token)
  await expect(completing).resolves.toBe(false)
  expect(bind).not.toHaveBeenCalled()
  expect(store.getSnapshot().actorId).toBeNull()
})

it.each(['resolves', 'rejects'] as const)('ignores a binding that %s after sign-out and reports a current bind failure', async (outcome) => {
  const { host } = await fixture()
  const space = await host.space.createSpace('Sign-in races')
  await host.space.inviteMember(space.id, 'owner', 'Local member', 'member', 'fixture-password')
  const arrived = Promise.withResolvers<AbortSignal>()
  const settlement = Promise.withResolvers<undefined>()
  const binding = {
    bind: vi.fn(async (_token: string, signal: AbortSignal) => {
      arrived.resolve(signal)
      await settlement.promise
      return { signal, search: async () => new Set<string>() }
    }),
  }
  const store = new SpaceScreenStore(host.api, { binding: () => binding, bindingFailureMessage: () => 'Sign in again' })
  await store.selectSpace(space.id)
  const pending = store.login('Local member', 'fixture-password')
  const signal = await arrived.promise
  store.signOut()
  expect(signal.aborted).toBe(true)
  if (outcome === 'resolves') settlement.resolve(undefined)
  else settlement.reject(new Error('obsolete exchange'))
  await pending
  expect(store.getSnapshot().actorId).toBeNull()
  binding.bind.mockRejectedValueOnce(new Error('private details of failed exchange'))
  await store.login('Local member', 'fixture-password')
  expect(store.getSnapshot()).toMatchObject({ actorId: null, error: 'Sign in again' })
})


it('withdraws the prior member and proof before an already signed-in member tries to replace the login', async () => {
  const { host } = await fixture()
  const space = await host.space.createSpace('Member replacement')
  const member = await host.space.inviteMember(space.id, 'owner', 'Local member', 'member', 'fixture-password')
  const listSpaces = vi.fn(host.api.listSpaces)
  const snapshot = vi.fn(host.api.snapshot)
  const bind = vi.fn(async (_token: string, signal: AbortSignal) => ({ signal, search: async () => new Set<string>() }))
  const store = new SpaceScreenStore({ ...host.api, listSpaces, snapshot }, {
    binding: () => ({ bind }), bindingFailureMessage: () => 'Sign in again',
  })
  await store.selectSpace(space.id)
  await store.login('Local member', 'fixture-password')
  const initialProof = bind.mock.calls[0]?.[1]
  expect(initialProof?.aborted).toBe(false)
  expect(store.getSnapshot()).toMatchObject({ actorId: member.principalId, memberName: 'Local member' })
  const observed = vi.fn<(state: { actorId: string | null; proofRevoked: boolean | undefined }) => void>()
  const unsubscribe = store.subscribe(() => {
    observed({ actorId: store.getSnapshot().actorId, proofRevoked: initialProof?.aborted })
  })
  try {
    listSpaces.mockClear()
    snapshot.mockClear()
    const replacement = store.login('Local member', 'bad-password')
    expect(store.getSnapshot()).toMatchObject({ actorId: null, memberName: null, snapshot: null })
    await replacement
    expect(store.getSnapshot()).toMatchObject({ actorId: null, memberName: null, status: 'error' })
    expect(observed.mock.calls.length).toBeGreaterThan(0)
    expect(observed.mock.calls.every(([state]) => state.actorId === null && state.proofRevoked === true)).toBe(true)
    expect(listSpaces).toHaveBeenCalledExactlyOnceWith({ actorId: null, includeArchived: true })
    expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null, track: true })
  } finally {
    unsubscribe()
  }
  expect(bind).toHaveBeenCalledOnce()
  await store.login('Local member', 'fixture-password')
  const replacement = bind.mock.calls.at(-1)?.[1]
  bind.mockRejectedValueOnce(new Error('private exchange error'))
  listSpaces.mockClear()
  snapshot.mockClear()
  await store.login('Local member', 'fixture-password')
  expect(replacement?.aborted).toBe(true)
  expect(store.getSnapshot()).toMatchObject({ actorId: null, memberName: null, error: 'Sign in again' })
  expect(listSpaces).toHaveBeenCalledExactlyOnceWith({ actorId: null, includeArchived: true })
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, actorId: null, track: true })
})

it('orders a quick Space round trip before loading settings against the Host lease', async () => {
  const { host } = await fixture()
  const first = await host.space.createSpace('First')
  const next = await host.space.createSpace('Next')
  let leased = first.id
  const pending = Promise.withResolvers<undefined>()
  const selections: string[] = []
  const store = new SpaceScreenStore(host.api, {
    binding: () => undefined, bindingFailureMessage: () => 'Sign in again',
    onSelectSpace: async (id) => {
      if (leased === id) return
      selections.push(id)
      if (id === next.id) await pending.promise
      leased = id === first.id ? first.id : next.id
    },
  })
  await store.selectSpace(first.id)
  const snapshot = vi.spyOn(host.api, 'snapshot')
  const away = store.selectSpace(next.id)
  const back = store.selectSpace(first.id)
  store.navigate('settings')
  await store.refresh()
  expect(store.getSnapshot()).toMatchObject({ status: 'loading', surface: 'settings', snapshot: null })
  expect(snapshot).not.toHaveBeenCalled()
  pending.resolve(undefined)
  await Promise.all([away, back])
  expect(selections).toEqual([next.id, first.id])
  expect(leased).toBe(first.id)
  expect(snapshot).toHaveBeenCalledExactlyOnceWith({ spaceId: first.id, actorId: null, track: true })
  expect(store.getSnapshot()).toMatchObject({ status: 'ready', surface: 'settings', snapshot: { space: { id: first.id } } })
})

it.each(['archived', 'deleted'] as const)('switches the Host to the next Space when the open one is %s', async (kind) => {
  const { host } = await fixture()
  const next = (await host.space.createSpace('Kept')).id
  const open = await host.space.createSpace('Open')
  let leased = open.id
  const store = new SpaceScreenStore({
    ...host.api,
    snapshot: request => request.spaceId === leased ? host.api.snapshot(request)
      : Promise.resolve({ ok: false, error: new RemoteError('space/forbidden', 'client api: space/snapshot failed: HTTP 401', {}) }),
  }, {
    binding: () => undefined, bindingFailureMessage: () => 'Sign in again',
    onSelectSpace: (id) => { leased = id; return Promise.resolve() },
  })
  await store.selectSpace(open.id)
  expect(await (kind === 'archived' ? store.setArchived(open.id, true) : store.deleteSpace(open.id))).toBe(true)
  expect(leased).toBe(next)
  expect(store.getSnapshot()).toMatchObject({ spaceId: next, status: 'ready', error: null, snapshot: { space: { id: next } } })
})
