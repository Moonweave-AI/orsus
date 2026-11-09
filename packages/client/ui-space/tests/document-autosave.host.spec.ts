/** Revision acknowledgements from real SQLite saves remain valid for an editor that is still catching up. */
import { expect, it, vi } from 'vitest'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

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
