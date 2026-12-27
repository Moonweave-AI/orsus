/**
 * The store holds a view without page bodies, reads the open page's body, asks only for differences afterwards, and
 * joins reads requested while one is in flight. Runs against the real controller.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceScreenStore } from '../src/client/store.ts'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

it('reads bodies on demand, asks for differences, and joins concurrent reads', async () => {
  const host = await api()
  cleanups.push(host.dispose)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Delta')
  const write = async (title: string, text: string) => {
    await store.createPage('content', title)
    const id = store.getSnapshot().pageId ?? ''
    await store.saveDocument(id, text, [{ id: `${title}-1`, type: 'paragraph', text }])
    return id
  }
  const first = await write('First', `first body ${'word '.repeat(2_000)}`)
  const second = await write('Second', `second body ${'word '.repeat(2_000)}`)
  await store.refresh()
  const headOf = (pageId: string) => {
    const snapshot = store.getSnapshot().snapshot
    const head = snapshot?.pages.find(page => page.id === pageId)?.headRevisionId
    return snapshot?.revisions.find(revision => revision.id === head)
  }
  const whole = vi.spyOn(host.api, 'snapshot')
  const changes = vi.spyOn(host.api, 'snapshotChanges' as const)

  await Promise.all([store.refresh(), store.refresh(), store.refresh(), store.refresh(), store.refresh()])
  expect(changes).toHaveBeenCalledTimes(2)
  expect(whole).not.toHaveBeenCalled()
  const answered: unknown = await changes.mock.results.at(-1)?.value
  expect(answered).toMatchObject({ ok: true, value: { snapshot: null } })
  expect(JSON.stringify(answered).length).toBeLessThan(1_000)

  expect(headOf(second)?.text).toContain('second body')
  await store.selectPage(first)
  expect(headOf(first)?.blocks).toMatchObject([{ id: 'First-1' }])
  expect(headOf(first)?.bodyOmitted).toBeUndefined()
  expect(store.getSnapshot().error).toBeNull()
  expect(whole).not.toHaveBeenCalled()
})
