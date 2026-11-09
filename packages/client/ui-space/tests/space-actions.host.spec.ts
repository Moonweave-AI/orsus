/** Bound actions drive the same reference navigation tokens and revisions as the store. */
import { afterEach, expect, it } from 'vitest'
import { api } from './space-api.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

it('issues, supersedes and cancels reference navigation tokens through the bound commands', async () => {
  const host = await api()
  hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  const actions = createSpaceActions(store)
  const space = await host.space.createSpace('Actions')
  const { page } = await host.space.createPage({ spaceId: space.id, title: 'Open page', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await actions.refresh()
  await actions.selectSpace(space.id)
  await actions.selectPage(page.id)
  const first = actions.beginReferenceNavigation()
  expect(actions.isReferenceNavigationCurrent(first)).toBe(true)
  const second = actions.beginReferenceNavigation()
  expect(actions.isReferenceNavigationCurrent(first)).toBe(false)
  expect(actions.isReferenceNavigationCurrent(second)).toBe(true)
  actions.cancelReferenceNavigation()
  expect(actions.isReferenceNavigationCurrent(second)).toBe(false)
  expect(actions.referenceRevision(page.id)).toBe(store.referenceRevision(page.id))
})
