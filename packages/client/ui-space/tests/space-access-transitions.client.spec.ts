// @vitest-environment jsdom
/** Main surface, card previews and retained input across actor and read-access changes, against the real ledger. */
import { expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { api } from './space-api.ts'
import { spaceCard } from '../src/client/card-peek.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'

async function fixture(patch: (base: SpaceApi) => Partial<SpaceApi> = () => ({})) {
  const host = await api()
  const store = new SpaceScreenStore({ ...host.api, ...patch(host.api) })
  await store.createSpace('Access transitions')
  const spaceId = store.getSnapshot().spaceId!
  const invite = (name: string, role: 'admin' | 'guest') => host.space.inviteMember(spaceId, null, name, role, 'fixture-password')
  return { host, store, spaceId, invite }
}

it('keeps a surface the next actor may open across sign-in and sign-out', async () => {
  const { host, store, invite } = await fixture()
  try {
    await invite('Editor', 'admin')
    await store.refresh()
    for (const surface of ['members', 'settings', 'tasks', 'trash', 'all'] as const) {
      store.show(surface)
      expect(await store.login('Editor', 'fixture-password')).toBe(true)
      expect(store.getSnapshot().surface).toBe(surface)
      store.signOut()
      expect(store.getSnapshot().surface).toBe(surface)
      await store.refresh()
      expect(store.getSnapshot().surface).toBe(surface)
    }
  } finally { await host.dispose() }
})

it('does not reopen an invitation form, and sends actor-bound surfaces to the landing', async () => {
  const { host, store, invite } = await fixture()
  try {
    await invite('Editor', 'admin')
    await store.refresh()
    store.show('members-invite')
    await store.login('Editor', 'fixture-password')
    expect(store.getSnapshot().surface).toBe('members')
    for (const surface of ['agent', 'external', 'reference'] as const) {
      store.show(surface)
      store.signOut()
      expect(store.getSnapshot().surface).toBe('home')
      await store.refresh()
      await store.login('Editor', 'fixture-password')
    }
  } finally { await host.dispose() }
})

it('keeps an open page the next actor can read and shows the landing for one they cannot', async () => {
  const { host, store, invite } = await fixture()
  try {
    await store.createPage('content', 'Shared')
    const shared = store.getSnapshot().pageId!
    await store.createPage('content', 'Private')
    const hidden = store.getSnapshot().pageId!
    await invite('Editor', 'admin')
    await invite('Visitor', 'guest')
    await store.refresh()
    await store.selectPage(shared)
    await store.login('Editor', 'fixture-password')
    expect(store.getSnapshot()).toMatchObject({ pageId: shared })
    expect(store.getSnapshot().surface ?? 'page').toBe('page')
    await store.selectPage(hidden)
    store.show('page')
    await store.login('Visitor', 'fixture-password')
    expect(store.getSnapshot().surface).toBe('home')
    expect(store.getSnapshot().snapshot?.pages.some(page => page.id === hidden)).toBe(false)
  } finally { await host.dispose() }
})

async function cardFixture(patch?: (base: SpaceApi) => Partial<SpaceApi>) {
  const context = await fixture(patch)
  await context.store.createDatabase('Samples')
  const databaseId = context.store.getSnapshot().pageId!
  await context.store.addRow()
  const row = context.store.getSnapshot().snapshot!.pages.find(page => page.parentId === databaseId)!
  const target = { spaceId: context.spaceId, actorId: context.store.getSnapshot().actorId, pageId: row.id }
  return { ...context, target, card: () => spaceCard(context.store.getSnapshot(), target) }
}

it('withholds a card from an access change until a refresh succeeds under the new access', async () => {
  const { host, store, card } = await cardFixture()
  try {
    expect(card()).toBeDefined()
    store.invalidateReferenceAccess('member')
    expect(card()).toBeUndefined()
    await store.refresh()
    expect(card()).toBeDefined()
    store.invalidateReferenceAccess(null)
    expect(card()).toBeUndefined()
    await store.refresh()
    expect(card()).toBeDefined()
    store.invalidateReferenceAccess('run-session')
    expect(card()).toBeDefined()
  } finally { await host.dispose() }
})

it.each(['listSpaces', 'snapshot'] as const)('keeps a card withheld when %s refuses access', async (command) => {
  let refuse = false
  const forbidden = async () => ({ ok: false as const, error: new RemoteError('space/forbidden', 'Access withdrawn', {}) })
  // A later snapshot read asks for differences, so a refused snapshot refuses both.
  const commands = command === 'snapshot' ? ['snapshot', 'snapshotChanges'] as const : [command]
  const { host, store, card } = await cardFixture(base => Object.fromEntries(commands.map(name => [name,
    (request: never) => refuse ? forbidden() : (base[name] as (value: never) => unknown)(request)])))
  try {
    refuse = true
    await store.refresh()
    expect(store.getSnapshot().error).toBe('Access withdrawn')
    expect(card()).toBeUndefined()
    refuse = false
    await store.refresh()
    expect(card()).toBeDefined()
  } finally { await host.dispose() }
})

it('keeps unsubmitted cell text for the same actor across an actor withdrawal', async () => {
  const { host, store, invite, target } = await cardFixture()
  try {
    await invite('Editor', 'admin')
    await store.refresh()
    store.updateCellDraft(target.pageId, 'property', 'half typed', null)
    expect(store.hasUnsavedChanges()).toBe(true)
    await store.login('Editor', 'fixture-password')
    expect(store.getSnapshot().cellDrafts).toEqual({})
    store.signOut()
    await store.refresh()
    expect(store.getSnapshot().cellDrafts[target.pageId]?.property).toEqual({ text: 'half typed', expectedText: null })
  } finally { await host.dispose() }
})

it('reports whether a page reached the trash', async () => {
  let refuse = false
  const { host, store, target } = await cardFixture(base => ({
    trashPage: request => refuse
      ? Promise.resolve({ ok: false, error: new RemoteError('space/forbidden', 'Cannot trash', {}) }) : base.trashPage(request),
  }))
  try {
    expect(await store.trash('missing')).toBe(false)
    refuse = true
    expect(await store.trash(target.pageId)).toBe(false)
    refuse = false
    await store.refresh()
    expect(await store.trash(target.pageId)).toBe(true)
  } finally { await host.dispose() }
})

it('reports a database icon whose write loses its connection', async () => {
  const { host, store } = await fixture(() => ({
    updatePage: async () => { throw new Error('Connection lost while saving the icon') },
  }))
  try {
    expect(await store.createDatabaseDraft('Iconic', [], 'Table', 'request-icon', '🧪')).toBe(true)
    await vi.waitFor(() => { expect(store.getSnapshot().error).toBe('Connection lost while saving the icon') })
  } finally { await host.dispose() }
})
