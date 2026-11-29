// @vitest-environment jsdom
/** Space page dialogs keep working when a stylesheet module defines none of the page's class names. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

vi.mock('../src/client/SpacePage.module.css', () => ({ default: {} }))
vi.mock('../src/client/SpaceLanding.module.css', () => ({ default: {} }))

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => {
  cleanup()
  for (const host of hosts.splice(0)) await host.dispose()
})
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

it('opens the member, external, permissions, history, project and card dialogs without stylesheet classes', async () => {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Unstyled')
  await store.createPage('content', 'Plain')
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {}, useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions: createSpaceActions(store), t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
  }
  render(<SpacePage {...props} />)
  await act(async () => { store.show('agent') })
  expect(await screen.findByRole('dialog', { name: en['agent.new'] })).toBeTruthy()
  await act(async () => { store.show('external') })
  expect(await screen.findByRole('dialog', { name: en['external.new'] })).toBeTruthy()
  await act(async () => { store.show('page') })
  const open = async (label: SpaceKey): Promise<void> => {
    await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
    await click(screen.getByRole('menuitem', { name: en[label] }))
  }
  await open('page.permissions')
  await click(within(screen.getByRole('dialog', { name: en['page.permissions'] })).getByRole('button', { name: en['confirm.cancel'] }))
  await open('revisions')
  await click(within(screen.getByRole('dialog', { name: en.revisions })).getByRole('button', { name: en['confirm.cancel'] }))
  await click((await screen.findAllByRole('button', { name: new RegExp(en['page.share']) })).at(-1)!)
  expect(await screen.findByRole('dialog', { name: en['page.share'] })).toBeTruthy()
  const space = store.getSnapshot().spaceId!
  const image = await host.space.upload({ spaceId: space, parentId: null, fileName: 'dot.svg', mediaType: 'image/svg+xml',
    data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'), authorId: 'owner' })
  await store.refresh()
  await act(async () => { await store.selectPage(image.page.id) })
  expect(await screen.findByRole('button', { name: en['editor.imageExpand'] })).toBeTruthy()
})
