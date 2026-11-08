/** Real SQLite regressions for reference revisions and competing workspace navigation. */
import { afterEach, expect, it } from 'vitest'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

it('keeps a resolved whole-page revision pinned when the source advances before navigation', async () => {
  const host = await api(); hosts.push(host)
  const controller = host.ctx.spaceController, store = new SpaceScreenStore(host.api)
  await store.createSpace('Pinned navigation')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Source')
  const pageId = store.getSnapshot().pageId!
  expect(await store.saveDocument(pageId, 'Original revision', [])).toBe(true)
  const revisionId = host.space.getPage(pageId)!.headRevisionId
  const resolved = await controller.resolveContentReference({ actorId: 'owner',
    reference: { type: 'page', spaceId, pageId, revisionId } })
  expect(await store.saveDocument(pageId, 'Newer revision', [])).toBe(true)
  await store.createPage('content', 'Destination')
  await store.navigateReference(resolved)
  expect(store.getSnapshot().contentNavigation?.destination).toBe('reference')
  expect(store.getSnapshot().contentReference?.body).toMatchObject({ kind: 'text', text: 'Original revision' })
})

it('does not reopen an earlier cross-space reference after the user selects another space', async () => {
  const host = await api(); hosts.push(host)
  const controller = host.ctx.spaceController, store = new SpaceScreenStore(host.api)
  await store.createSpace('Reference source')
  const sourceSpaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Pinned text')
  const pageId = store.getSnapshot().pageId!
  expect(await store.saveDocument(pageId, 'Pinned text', [])).toBe(true)
  const resolved = await controller.resolveContentReference({ actorId: 'owner', reference: {
    type: 'page', spaceId: sourceSpaceId, pageId, revisionId: host.space.getPage(pageId)!.headRevisionId,
    anchor: { unit: 'char', start: 0, end: 6 },
  } })
  await store.createSpace('Current workspace')
  await store.createSpace('User destination')
  const destinationSpaceId = store.getSnapshot().spaceId!
  await store.createSpace('Starting workspace')
  const opening = store.navigateReference(resolved)
  await store.selectSpace(destinationSpaceId)
  await opening
  expect(store.getSnapshot().spaceId).toBe(destinationSpaceId)
  expect(store.getSnapshot().contentReference ?? null).toBeNull()
  expect(store.getSnapshot().contentNavigation ?? null).toBeNull()
})

it('withholds reference revisions between a real save acknowledgment and its refreshed snapshot', async () => {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Reference acknowledgment')
  await store.createPage('content', 'Editable source')
  const pageId = store.getSnapshot().pageId!
  const initialRevision = host.space.getPage(pageId)!.headRevisionId
  expect(store.referenceRevision(pageId)).toBe(initialRevision)
  const windows: { published: string; persisted: string; reference: string | null }[] = []
  const unsubscribe = store.subscribe(() => {
    const state = store.getSnapshot()
    const published = state.snapshot?.pages.find(page => page.id === pageId)?.headRevisionId
    const persisted = host.space.getPage(pageId)!.headRevisionId
    if (published !== undefined && published !== persisted && state.documentDrafts[pageId] === undefined) {
      windows.push({ published, persisted, reference: store.referenceRevision(pageId) })
    }
  })
  try {
    const saving = store.saveDocument(pageId, 'New source content', [], initialRevision)
    expect(store.referenceRevision(pageId)).toBeNull()
    expect(await saving).toBe(true)
  } finally { unsubscribe() }
  expect(windows.length).toBeGreaterThan(0)
  expect(windows.every(window => window.reference === null)).toBe(true)
  const committed = host.space.getPage(pageId)!.headRevisionId
  expect(committed).not.toBe(initialRevision)
  expect(store.referenceRevision(pageId)).toBe(committed)
  expect(store.getSnapshot().documentDrafts[pageId]).toBeUndefined()
})

it('ignores a resolved reference when ordinary navigation supersedes its click token', async () => {
  const host = await api(); hosts.push(host)
  const controller = host.ctx.spaceController, store = new SpaceScreenStore(host.api)
  await store.createSpace('Reference click ordering')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Referenced page')
  const pageId = store.getSnapshot().pageId!
  await store.createPage('content', 'User destination')
  const destinationId = store.getSnapshot().pageId!
  const token = store.beginReferenceNavigation()
  const resolving = controller.resolveContentReference({ actorId: 'owner', reference: {
    type: 'page', spaceId, pageId, revisionId: host.space.getPage(pageId)!.headRevisionId,
  } })
  await store.selectPage(destinationId)
  await store.navigateReference(await resolving, token)
  expect(store.getSnapshot().pageId).toBe(destinationId)
  expect(store.getSnapshot().contentReference ?? null).toBeNull()
  expect(store.getSnapshot().contentNavigation ?? null).toBeNull()
})
