/** Revision acknowledgements from real SQLite saves remain valid for an editor that is still catching up. */
import { expect, it } from 'vitest'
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
