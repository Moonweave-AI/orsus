/** Revision acknowledgements from real SQLite saves remain valid for an editor that is still catching up. */
import { expect, it, vi } from 'vitest'
import { COVERAGE_TEST_TIMEOUT_ENV, coverageTestTimeoutOptions } from '../../../../scripts/coverage-partitions.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

// Leave time to release and drain pending operations after two 5s checkpoints.
const heldResponseTimeout = Math.max(20_000, coverageTestTimeoutOptions(process.env[COVERAGE_TEST_TIMEOUT_ENV]).testTimeout ?? 0)

it('continues from an intermediate local acknowledgement and rejects a separate writer', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Revision coordination')
    await store.createPage('content', 'Document')
    const pageId = store.getSnapshot().pageId!
    const initial = host.space.getPage(pageId)!.headRevisionId
    expect(await store.saveDocument(pageId, 'First edit', [], initial)).toBe(true)
    const first = host.space.getPage(pageId)!.headRevisionId
    expect(await store.saveDocument(pageId, 'Second edit', [], initial)).toBe(true)
    expect(await store.saveDocument(pageId, 'Third edit', [], first)).toBe(true)
    expect((await host.api.readBody({ pageId })).ok).toBe(true)
    const local = host.space.getPage(pageId)!.headRevisionId
    expect((await host.api.editBlocks({ pageId, expectedHeadId: local, authorId: 'owner',
      blocks: [{ id: 'external', type: 'paragraph', text: 'Separate writer' }] })).ok).toBe(true)
    expect(await store.saveDocument(pageId, 'Retained local input', [], first)).toBe(false)
    expect(store.getSnapshot().documentDrafts[pageId]?.text).toBe('Retained local input')
    expect(store.getSnapshot().documentDrafts[pageId]?.status).toBe('error')
    const body = await host.api.readBody({ pageId })
    expect(body.ok && body.value.kind === 'text' && body.value.text).toBe('Separate writer')
  } finally { await host.dispose() }
})

it('rebases a queued edit onto the first save and retains it when a separate writer wins', async () => {
  const host = await api()
  const firstWrite = Promise.withResolvers<undefined>()
  const queuedWrite = Promise.withResolvers<undefined>()
  const saveText = vi.fn(host.api.saveText)
    .mockImplementationOnce(async (request) => { await firstWrite.promise; return host.api.saveText(request) })
    .mockImplementationOnce(async (request) => { await queuedWrite.promise; return host.api.saveText(request) })
  const setDirty = vi.fn(host.api.setDirty)
  const pending: Promise<boolean>[] = []
  try {
    const store = new SpaceScreenStore({ ...host.api, saveText, setDirty })
    await store.createSpace('Queued document writes')
    await store.createPage('content', 'Measurements')
    const pageId = store.getSnapshot().pageId!
    const initial = host.space.getPage(pageId)!.headRevisionId
    const first = store.saveDocument(pageId, 'First local save', [], initial)
    pending.push(first)
    await expect.poll(() => saveText.mock.calls.length, { timeout: 5000 }).toBe(1)
    const queued = store.saveDocument(pageId, 'Latest local draft', [], initial)
    pending.push(queued)
    expect(saveText).toHaveBeenCalledOnce()
    expect(store.hasUnsavedChanges()).toBe(true)

    firstWrite.resolve(undefined)
    await expect.poll(() => saveText.mock.calls.length, { timeout: 5000 }).toBe(2)
    const acknowledged = host.space.getPage(pageId)!.headRevisionId
    expect(acknowledged).not.toBe(initial)
    expect(saveText).toHaveBeenLastCalledWith(expect.objectContaining({
      pageId, expectedHeadId: acknowledged, text: 'Latest local draft',
    }))
    expect(await host.api.readBody({ pageId, revisionId: acknowledged })).toMatchObject({
      ok: true, value: { kind: 'text', text: 'First local save' },
    })

    const external = await host.space.appendRevision(pageId, acknowledged, { text: 'Separate writer' })
    queuedWrite.resolve(undefined)
    await expect(Promise.all(pending)).resolves.toEqual([false, false])
    expect(store.getSnapshot().documentDrafts[pageId]).toMatchObject({
      text: 'Latest local draft', baseRevisionId: acknowledged, status: 'error',
    })
    expect(store.hasUnsavedChanges()).toBe(true)
    expect(await store.retryDocument(pageId)).toBe(false)
    expect(saveText).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedHeadId: acknowledged, text: 'Latest local draft',
    }))
    expect(host.space.getPage(pageId)?.headRevisionId).toBe(external.id)
    expect(setDirty.mock.calls).toEqual([[{ pageId, dirty: true }], [{ pageId, dirty: true }]])

    await store.discardDocumentDraft(pageId)
    expect(store.getSnapshot()).toMatchObject({ documentDrafts: {}, body: { kind: 'text', text: 'Separate writer' } })
    expect(store.hasUnsavedChanges()).toBe(false)
    expect(setDirty).toHaveBeenLastCalledWith({ pageId, dirty: false })
    expect(await store.saveDocument(pageId, 'Edit after restoring', [], external.id)).toBe(true)
    expect(await host.api.readBody({ pageId })).toMatchObject({ ok: true, value: { kind: 'text', text: 'Edit after restoring' } })
  } finally {
    firstWrite.resolve(undefined)
    queuedWrite.resolve(undefined)
    await Promise.allSettled(pending)
    await host.dispose()
  }
})

it('keeps a newer draft for its own confirmation while the previous edit is committing', { timeout: heldResponseTimeout }, async () => {
  const host = await api()
  const release = Promise.withResolvers<undefined>()
  const pending: Promise<unknown>[] = []
  const setDirty = vi.fn(host.api.setDirty).mockImplementationOnce(host.api.setDirty)
    .mockImplementationOnce(async (request) => { await release.promise; return host.api.setDirty(request) })
  const saveText = vi.fn(host.api.saveText)
  try {
    const store = new SpaceScreenStore({ ...host.api, setDirty, saveText })
    await store.createSpace('Confirmed document edits')
    await store.createPage('content', 'Measurements')
    const { spaceId, pageId } = store.getSnapshot()
    if (spaceId === null || pageId === null) throw new Error('The document was not opened')
    const settings = host.space.getSpace(spaceId)?.settings
    const initial = host.space.getPage(pageId)?.headRevisionId
    if (settings === undefined || initial === undefined) throw new Error('The document was not stored')
    await host.space.updateSettings(spaceId, settings.revision, { confirm: { ...settings.confirm, edit: 'confirm' } })
    expect(await store.saveDocument(pageId, 'First reviewed text', [], initial)).toBe(false)
    const firstPreviewId = store.getSnapshot().confirmation?.previewId
    expect(firstPreviewId).toEqual(expect.any(String))
    expect(await store.retryDocument(pageId)).toBe(false)
    const newer = store.saveDocument(pageId, 'Next text needs its own review', [], initial)
    pending.push(newer)
    await expect.poll(() => setDirty.mock.calls.length, { timeout: 5000 }).toBe(2)
    expect(store.getSnapshot().documentDrafts[pageId]).toMatchObject({ status: 'confirmation', text: 'Next text needs its own review' })
    const confirming = store.confirmOperation()
    pending.push(confirming)
    await Promise.resolve()
    expect(store.getSnapshot().confirmation).toMatchObject({ previewId: firstPreviewId, pending: true })
    expect(saveText).toHaveBeenCalledOnce()
    release.resolve(undefined)
    await expect(newer).resolves.toBe(false)
    await confirming

    const reviewedHead = host.space.getPage(pageId)?.headRevisionId
    expect(reviewedHead).not.toBe(initial)
    expect(await host.api.readBody({ pageId })).toMatchObject({ ok: true, value: { kind: 'text', text: 'First reviewed text' } })
    const secondPreviewId = store.getSnapshot().confirmation?.previewId
    expect(secondPreviewId).toEqual(expect.any(String))
    expect(secondPreviewId).not.toBe(firstPreviewId)
    expect(saveText).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedHeadId: reviewedHead, text: 'Next text needs its own review', previewId: null,
    }))
    expect(store.getSnapshot().documentDrafts[pageId]).toMatchObject({ baseRevisionId: reviewedHead, status: 'confirmation' })
    await store.confirmOperation()
    expect(store.getSnapshot()).toMatchObject({ documentDrafts: {}, confirmation: null })
    expect(store.hasUnsavedChanges()).toBe(false)
    expect(await store.retryDocument(pageId)).toBe(true)
    expect(await host.api.readBody({ pageId })).toMatchObject({ ok: true, value: { kind: 'text', text: 'Next text needs its own review' } })
    expect(setDirty).toHaveBeenLastCalledWith({ pageId, dirty: false })
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    await host.dispose()
  }
})

it('does not publish an old member save acknowledgement into the owner after sign-out', { timeout: heldResponseTimeout }, async () => {
  const host = await api()
  const release = Promise.withResolvers<undefined>()
  let committed = false
  const saveText = vi.fn(host.api.saveText).mockImplementationOnce(async (request) => {
    const saved = await host.api.saveText(request)
    committed = saved.ok
    await release.promise
    return saved
  })
  const pending: Promise<unknown>[] = []
  try {
    const store = new SpaceScreenStore({ ...host.api, saveText })
    await store.createSpace('Editor sign-out')
    await store.createPage('content', 'Observations')
    const { spaceId, pageId } = store.getSnapshot()
    if (spaceId === null || pageId === null) throw new Error('The document was not opened')
    const member = await host.space.inviteMember(spaceId, 'owner', 'Editor', 'admin', 'editor-fixture-password')
    await store.login('Editor', 'editor-fixture-password')
    expect(store.getSnapshot().actorId).toBe(member.principalId)
    await store.selectPage(pageId)
    const initial = host.space.getPage(pageId)?.headRevisionId
    const saving = store.saveDocument(pageId, 'Saved by the signed-in editor', [], initial)
    pending.push(saving)
    await expect.poll(() => committed, { timeout: 5000 }).toBe(true)
    const stored = host.space.getPage(pageId)?.headRevisionId
    expect(stored).not.toBe(initial)
    const refresh = vi.spyOn(store, 'refresh')
    store.signOut()
    const started = refresh.mock.results[0]
    if (started?.type !== 'return') throw new Error('Sign-out did not start a refresh')
    const refreshing = started.value
    pending.push(refreshing)
    expect(refresh).toHaveBeenCalledOnce()
    refresh.mockRestore()
    const settled = vi.fn()
    void refreshing.then(settled, settled)
    await expect.poll(() => settled, { timeout: 5000 }).toHaveBeenCalledOnce()
    await refreshing
    expect(store.getSnapshot()).toMatchObject({ actorId: null, documentDrafts: {}, confirmation: null })
    release.resolve(undefined)
    await expect(saving).resolves.toBe(false)
    expect(store.getSnapshot()).toMatchObject({ actorId: null, documentDrafts: {}, confirmation: null, error: null })
    expect(host.space.getPage(pageId)?.headRevisionId).toBe(stored)
    expect(saveText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ actorId: member.principalId }))
    expect(await host.api.readBody({ pageId })).toMatchObject({ ok: true, value: { kind: 'text', text: 'Saved by the signed-in editor' } })
  } finally {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    await host.dispose()
  }
})
