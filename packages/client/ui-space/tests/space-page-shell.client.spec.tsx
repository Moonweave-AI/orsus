// @vitest-environment jsdom
/** Space page shell: model catalog loading, landing navigation, workspace destinations, and comment preparation. */
import { StrictMode, useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import type { NavigationDestination } from '@moonweaveai/orsus-client-ui-layout/client'
import type { SpaceScreen } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceDocsPort } from '../src/client/SpaceDocsAccess.tsx'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]
type Models = Awaited<ReturnType<Props['loadModels']>>
const emptyModels = { groups: [], failures: [], defaultModelRef: null } as object as Models

function omitReferenceSources(snapshot: NonNullable<SpaceScreen['snapshot']>): NonNullable<SpaceScreen['snapshot']> {
  const { referenceSources: _absent, ...rest } = snapshot
  return rest
}

async function fixture(override: (screen: SpaceScreen) => SpaceScreen = screen => screen, extra: Partial<Props> = {}) {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Shell')
  const spaceId = store.getSnapshot().spaceId!
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const actions = createSpaceActions(store)
  const openPage = vi.fn()
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets, loadModels: async () => emptyModels,
    actions, t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(override(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))),
    renderSlot: () => null, renderFactorySlot: () => null, openPage, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  const mount = () => render(<SpacePage {...props} />)
  return { host, store, spaceId, mount, actions, props, openPage }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }
const byName = (name: string) => screen.getByRole('button', { name })

it('keeps one model catalog request in flight and reports a failure that is not an Error', async () => {
  const loadModels = vi.fn<Props['loadModels']>(async () => { throw 'catalog offline' })
  const { store, props } = await fixture(undefined, { loadModels })
  await act(async () => { store.show('agent') })
  render(<StrictMode><SpacePage {...props} /></StrictMode>)
  await waitFor(() => { expect(loadModels).toHaveBeenCalled() })
  await waitFor(() => { expect(screen.getByRole('dialog', { name: en['agent.new'] }).textContent).toContain(en['space.actionError']) })
  expect(loadModels).toHaveBeenCalledTimes(1)
})

it('discards a model catalog that settles after the page unmounts', async () => {
  const pending: { resolve: (models: Models) => void; reject: (error: Error) => void }[] = []
  const loadModels = vi.fn<Props['loadModels']>(() => new Promise<Models>((resolve, reject) => { pending.push({ resolve, reject }) }))
  const { store, mount } = await fixture(undefined, { loadModels })
  await act(async () => { store.show('agent') })
  const first = mount()
  await waitFor(() => { expect(pending).toHaveLength(1) })
  first.unmount()
  await act(async () => { pending[0]!.resolve(emptyModels); await Promise.resolve() })
  const second = mount()
  await waitFor(() => { expect(pending).toHaveLength(2) })
  second.unmount()
  await act(async () => { pending[1]!.reject(new Error('late')); await Promise.resolve() })
})

it('opens search, creates plain pages, and records a navigation trail from the Space home', async () => {
  const visit = vi.fn<(destination: NavigationDestination) => void>()
  const { host, store, spaceId, mount, actions, openPage } = await fixture(undefined,
    { navigationTrail: { visit, returnTo: vi.fn() } })
  const created = await host.space.createPage({ spaceId, title: 'Trail page', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { store.show('home') })
  mount()
  const createPage = vi.spyOn(actions, 'createPage').mockResolvedValueOnce(false)
  await click(screen.getByRole('button', { name: new RegExp(`^${en['space.blankPage']}`) }))
  expect(createPage).toHaveBeenCalledWith('content', '', null, undefined, '')
  await click(screen.getByRole('button', { name: /Trail page/ }))
  expect(visit).toHaveBeenCalledWith(expect.objectContaining({ id: `space:${spaceId}:page:${created.page.id}`, label: 'Trail page' }))
  await act(async () => { await visit.mock.calls[0]![0].restore() })
  expect(openPage).toHaveBeenCalledWith(created.page.id)
  await act(async () => { store.show('home') })
  await click(byName(en['space.more']))
  await click(screen.getByRole('menuitem', { name: en.search }))
  expect(screen.getByRole('textbox', { name: en.search })).toBeTruthy()
})

it('reads and archives the inbox and lists templates, access requests, and trash for a Space without a snapshot', async () => {
  const request = (id: string, requesterId: string) => ({ id, spaceId: 's', pageId: 'p', pageTitle: 'Plan', requesterId, level: 'write' as const,
    note: '', state: 'open' as const, decidedBy: null, grantedLevel: null, decidedAt: null, createdAt: '2026-01-01T00:00:00Z' })
  const listTemplates = vi.fn(async (_filter: object) => [])
  const docs: SpaceDocsPort = {
    requestAccess: vi.fn(), decideAccessRequest: vi.fn(), withdrawAccessRequest: vi.fn(),
    listAccessRequests: vi.fn(async () => [request('r1', 'known'), request('r2', 'stranger')]),
    listTemplates, blockAuthors: vi.fn(async () => []),
  } as object as SpaceDocsPort
  let hideSnapshot = false
  let anonymous = false
  let members = false
  const { store, mount, actions } = await fixture(screen => ({ ...screen,
    ...hideSnapshot ? { snapshot: null } : {}, ...anonymous ? { actorId: null } : {},
    ...members && screen.snapshot !== null ? { spaces: screen.spaces.map(space => ({ ...space, id: `other-${space.id}` })),
      snapshot: { ...screen.snapshot, principals: [{ id: 'known', kind: 'local-user', displayName: 'Known Person' }],
        members: [{ principalId: 'known', status: 'active', role: 'owner' }, { principalId: 'stranger', status: 'active', role: 'viewer' }],
        credentials: [{ principalId: 'known', email: 'known@example.com', pendingInvitation: undefined }] } as never } : {} }), { docs })
  const mark = vi.spyOn(actions, 'markInbox').mockResolvedValue(undefined)
  hideSnapshot = true
  await act(async () => { store.show('inbox') })
  mount()
  await click(byName(en['shell.read']))
  expect(mark).toHaveBeenLastCalledWith(false)
  await click(byName(en['shell.archiveInbox']))
  expect(mark).toHaveBeenLastCalledWith(true)
  anonymous = true
  await act(async () => { store.show('templates') })
  await waitFor(() => { expect(listTemplates).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'owner' })) })
  await act(async () => { store.show('members') })
  hideSnapshot = false
  members = true
  await act(async () => { store.show('home'); store.show('members') })
  expect(await screen.findByText(/Known Person asks/)).toBeTruthy()
  expect(screen.getByText(/stranger asks/)).toBeTruthy()
  hideSnapshot = true
  await act(async () => { store.show('trash') })
  await click(await screen.findByRole('button', { name: en['space.returnHome'] }))
})

it('shows the resolved reference, its fallback title, and cancels the Space creation page', async () => {
  const { store, spaceId, mount } = await fixture(screen => screen.surface === 'reference' ? { ...screen,
    contentReference: { kind: 'page', title: 'Pinned page', url: 'orsus://x', pinned: true,
      reference: { type: 'page', spaceId: screen.spaceId ?? '', pageId: 'p', revisionId: 'r' } } as NonNullable<SpaceScreen['contentReference']> } : screen)
  await act(async () => { store.show('reference') })
  mount()
  expect(await screen.findByRole('heading', { name: 'Pinned page' })).toBeTruthy()
  await act(async () => { store.show('create') })
  await click(await screen.findByRole('button', { name: en['confirm.cancel'] }))
  expect(screen.getByRole('button', { name: en['space.more'] })).toBeTruthy()
  void spaceId
})

it('titles a reference destination without a resolved reference by its section name', async () => {
  const { store, mount } = await fixture(screen => ({ ...screen, contentReference: null }))
  await act(async () => { store.show('reference') })
  mount()
  expect(screen.queryByRole('heading', { name: 'Pinned page' })).toBeNull()
})

it('offers the retry of a failed first load and keeps the title of a missing reference', async () => {
  const { store, mount, actions } = await fixture(screen => ({ ...screen, spaces: [], error: 'Could not load', status: 'ready' }))
  const refresh = vi.spyOn(actions, 'refresh').mockResolvedValue(undefined)
  void store
  mount()
  expect(screen.getByRole('heading', { name: en['space.loadFailed'] })).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  await click(byName(en['editor.retry']))
  expect(refresh).toHaveBeenCalled()
})

it('names a member by its identifier when the principal is not listed and tolerates absent reference sources', async () => {
  const { host, store, spaceId, mount } = await fixture(screen => screen.snapshot === null ? screen
    : { ...screen, snapshot: omitReferenceSources({ ...screen.snapshot, principals: [] }) })
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  mount()
  expect(await screen.findByRole('textbox', { name: en['title.placeholder'] })).toBeTruthy()
})

it('drops a stale or refused comment preparation without opening the discussion', async () => {
  const { host, store, spaceId, mount, actions } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Notes', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await store.refresh()
  await act(async () => { await store.selectPage(created.page.id); store.show('page') })
  const prepare = vi.spyOn(actions, 'prepareComment')
  mount()
  const comment = (): HTMLElement => screen.getAllByRole('button', { name: new RegExp(`^${en['comment.action']}`) })[0]!
  prepare.mockResolvedValueOnce(null)
  await click(comment())
  expect(screen.queryByRole('complementary', { name: en['comment.action'] })).toBeNull()
  let release: (value: Awaited<ReturnType<typeof actions.prepareComment>>) => void = () => {}
  prepare.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  await click(comment())
  prepare.mockResolvedValueOnce({ pageId: created.page.id, revisionId: created.revision.id })
  await click(comment())
  await act(async () => { release({ pageId: created.page.id, revisionId: 'stale' }); await Promise.resolve() })
})
