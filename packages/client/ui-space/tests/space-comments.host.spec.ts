/** Comment composers retain their selected revision across saves and navigation. */
import { afterEach, expect, it } from 'vitest'
import { taskComposerFixture } from './space-api.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => {
  for (const resource of resources.splice(0)) await resource.host.dispose()
})

async function fixture() {
  const resource = await taskComposerFixture()
  resources.push(resource)
  return resource
}

it('pins acknowledged text and submits to that page after navigation', async () => {
  const { host, store, sourceId, spaceId } = await fixture()
  const initial = host.space.getPage(sourceId)!.headRevisionId
  expect(await store.saveDocument(sourceId, 'Selected words', [
    { id: 'selected-paragraph', type: 'paragraph', text: 'Selected words' },
  ], initial)).toBe(true)
  const prepared = await store.prepareComment(sourceId, initial)
  expect(prepared?.revisionId).toBe(host.space.getPage(sourceId)!.headRevisionId)
  expect(prepared?.revisionId).not.toBe(initial)
  if (prepared === null) throw new Error('the saved selection was not available')
  await store.createPage('content', 'Another document')
  const destination = store.getSnapshot().pageId
  expect(await store.comment('Discuss this wording', 'selected-paragraph', 'block', {
    ...prepared,
    selection: { quote: 'Selected words', ranges: [{ blockId: 'selected-paragraph', start: 0, end: 14 }] },
  })).toBe(true)
  const comment = host.space.snapshot(spaceId).comments.find(item => item.body === 'Discuss this wording')!
  expect(comment.pageId).toBe(sourceId)
  expect(comment.revisionId).toBe(prepared.revisionId)
  expect(store.getSnapshot().pageId).toBe(destination)
})

it('keeps an external edit from silently relocating a retained selection', async () => {
  const { host, store, sourceId } = await fixture()
  const selectedRevision = host.space.getPage(sourceId)!.headRevisionId
  await host.space.appendRevision(sourceId, selectedRevision, { text: 'Changed by another author' })
  await store.refresh()
  expect(await store.prepareComment(sourceId, selectedRevision)).toEqual({
    pageId: sourceId, revisionId: selectedRevision,
  })
})

it('blocks a selection comment while its document draft has an unresolved conflict', async () => {
  const { host, store, sourceId, spaceId } = await fixture()
  const loaded = host.space.getPage(sourceId)!.headRevisionId
  await host.space.appendRevision(sourceId, loaded, { text: 'Concurrent content' })
  expect(await store.saveDocument(sourceId, 'Unsaved selected words', [
    { id: 'pending-paragraph', type: 'paragraph', text: 'Unsaved selected words' },
  ], loaded)).toBe(false)
  expect(await store.prepareComment(sourceId, loaded)).toBeNull()
  expect(store.getSnapshot().documentDrafts[sourceId]?.text).toBe('Unsaved selected words')
  expect(host.space.snapshot(spaceId).comments).toHaveLength(0)
})

it('uploads a comment attachment without navigation and reads its original revision', async () => {
  const { host, store, sourceId, spaceId } = await fixture()
  const sourceRevision = host.space.getPage(sourceId)!.headRevisionId
  const attachment = await store.uploadCommentAttachment(new File(['Original attachment'], 'note.txt', { type: 'text/plain' }), sourceId)
  if (attachment === null) throw new Error('the attachment upload failed')
  expect(store.getSnapshot().pageId).toBe(sourceId)
  expect(await store.comment('', 'page', 'page', {
    pageId: sourceId, revisionId: sourceRevision, attachments: [attachment],
  })).toBe(true)
  await host.space.appendRevision(attachment.pageId, attachment.revisionId, { text: 'Later attachment contents' })
  expect(await store.readCommentAttachment(attachment.pageId, attachment.revisionId)).toMatchObject({
    kind: 'text', text: 'Original attachment',
  })
  expect(host.space.snapshot(spaceId).comments[0]?.attachments).toEqual([
    { pageId: attachment.pageId, revisionId: attachment.revisionId },
  ])
})
