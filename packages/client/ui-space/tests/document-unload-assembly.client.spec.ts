// @vitest-environment jsdom
/** Browser unload protection for an unsaved Space document in the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import { createClientTest, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { api } from './space-api.ts'
import { getHookSnapshot, injectedActions } from './space-injection.client.ts'

const SPACE_CLIENT = '@moonweaveai/orsus-client-ui-space'
const test = createClientTest({ roster: webApp.closure([SPACE_CLIENT]) })

function beforeUnload(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

test('protects a pending and refused document save until the Space plugin unloads', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Documents')
  const document = await host.space.createPage({ spaceId: space.id, title: 'Evidence', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Stored baseline' })
  const resume = Promise.withResolvers<undefined>()
  const saveText = vi.fn(async (request: Parameters<typeof host.api.saveText>[0]) => {
    await resume.promise
    return host.api.saveText(request)
  })
  mock.load({ unary: {
    'space/listSpaces': { ok: true, value: { spaces: [space] } }, 'space/watchMount': { ok: true, value: { changed: 0 } },
    'space/snapshot': host.api.snapshot,
    'space/snapshotChanges': host.api.snapshotChanges, 'space/pageRevision': host.api.pageRevision, 'space/readBody': host.api.readBody, 'space/setDirty': host.api.setDirty,
    'space/saveText': saveText,
  } })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const actions = injectedActions(panel, 'saveDocument')
  const state = getHookSnapshot(panel?.hooks, 'space')
  await expect.poll(state, { timeout: 5000 }).toMatchObject({ status: 'ready', pageId: document.page.id })
  expect(beforeUnload()).toBe(false)

  const saving = actions.saveDocument(document.page.id, 'Retained local edit', [], document.revision.id)
  try {
    await expect.poll(() => saveText.mock.calls.length, { timeout: 5000 }).toBe(1)
    expect(beforeUnload()).toBe(true)
    const latest = await host.space.appendRevision(document.page.id, document.revision.id, { text: 'Another saved edit' })
    resume.resolve(undefined)
    await expect(saving).resolves.toBe(false)
    expect(host.space.getPage(document.page.id)?.headRevisionId).toBe(latest.id)
    expect(state()).toMatchObject({
      documentDrafts: { [document.page.id]: { status: 'error', text: 'Retained local edit', baseRevisionId: document.revision.id } },
    })
    expect(beforeUnload()).toBe(true)

    await client.unload(SPACE_CLIENT)
    expect(beforeUnload()).toBe(false)
  } finally {
    resume.resolve(undefined)
    await saving
  }
}, 60_000)
