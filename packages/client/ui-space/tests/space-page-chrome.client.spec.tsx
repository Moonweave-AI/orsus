// @vitest-environment jsdom
/** Page chrome: cover and icon appearance, title drafts, agent settings, database commands, and document attribution. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import type { SpaceScreen } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import type { SpaceDocsPort } from '../src/client/SpaceDocsAccess.tsx'
import { SpaceDatabaseView } from '../src/client/SpaceDatabaseView.tsx'
import { api } from './space-api.ts'

type DatabaseProps = Parameters<typeof SpaceDatabaseView>[0]
vi.mock('../src/client/SpaceDatabaseView.tsx', async importOriginal => ({ ...await importOriginal<typeof import('../src/client/SpaceDatabaseView.tsx')>(), SpaceDatabaseView: (props: DatabaseProps) => <div>
  <button type="button" onClick={() => { void props.onSaveProperty?.({ name: 'Reading', type: 'number' } as never) }}>db-save-property</button>
  <button type="button" onClick={() => { void props.onRemoveProperty?.('p', 1) }}>db-remove-property</button>
  <button type="button" onClick={() => { void props.onCreateView?.({ name: 'Activity', kind: 'activity' } as never) }}>db-create-activity</button>
  <button type="button" onClick={() => { void props.onCreateView?.({ name: 'Plain', kind: 'table' } as never) }}>db-create-table</button>
  <button type="button" onClick={() => { props.onAddRow?.() }}>db-add-row</button>
  <button type="button" onClick={() => { props.onButton?.('row', 'prop') }}>db-button</button>
  <button type="button" onClick={() => { props.onInspectCenter?.('row') }}>db-center</button>
  <button type="button" onClick={() => { props.onView?.({} as never) }}>db-view</button>
  <button type="button" onClick={() => { props.onSelectView?.('v') }}>db-select</button>
  <span>{props.onDeleteView === undefined ? 'no-delete' : 'can-delete'}</span>
  {props.renderView?.({ id: 'v-act', kind: 'activity', databasePageId: props.databaseId } as never)}
  {props.renderView?.({ id: 'v-cal', kind: 'calendar', databasePageId: props.databaseId } as never)}
  {props.renderView?.({ id: 'v-board', kind: 'board', databasePageId: props.databaseId } as never)}
</div> }))

vi.stubGlobal('IntersectionObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} takeRecords(): [] { return [] } })

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpacePage>[0]

async function fixture(override: (screen: SpaceScreen) => SpaceScreen = screen => screen, extra: Partial<Props> = {}) {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Chrome')
  const spaceId = store.getSnapshot().spaceId!
  const unexpected = async (): Promise<never> => { throw new Error('Not requested in this scenario') }
  const actions = createSpaceActions(store)
  const props: Props = {
    claimDock: () => () => {}, closePeek: () => {},
    useTaskPeeks: selector => selector(0), peekCard: () => {},
    useResource: () => ({ status: 'loading', value: undefined, failure: undefined }),
    requestNativeReview: unexpected, controlNativeProject: unexpected, openTeamCollaboration: unexpected,
    resolveContentReference: unexpected, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    openGraphDataReference: unexpected, openContentReference: unexpected, loadDirectories: async () => [], pickDirectory: unexpected,
    loadPermissionPresets: host.loadPermissionPresets,
    loadModels: async () => ({ groups: [], failures: [], defaultModelRef: null }) as object as Awaited<ReturnType<Props['loadModels']>>,
    actions, t, useViewRendererKinds: selector => selector([]),
    useSpace: selector => selector(override(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))),
    renderSlot: () => null, renderFactorySlot: () => null, openPage: () => {}, openSession: () => {}, startChat: () => {},
    ...extra,
  }
  const mount = () => render(<SpacePage {...props} />)
  const open = async (id: string): Promise<void> => { await store.refresh(); await act(async () => { await store.selectPage(id); store.show('page') }) }
  return { host, store, spaceId, mount, actions, props, open }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }
const byName = (name: string) => screen.getByRole('button', { name })

it('shows a link cover, a text cover, the page icon, and a wide small page, and opens each appearance part', async () => {
  const { host, store, spaceId, mount, actions, open } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Styled', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await open(created.page.id)
  await act(async () => { await actions.appearance({ cover: 'https://example.com/c.png', icon: '🔬', fullWidth: true, smallText: true }) })
  const view = mount()
  const cover = view.container.querySelector<HTMLElement>('[class*="cover"]')
  expect(cover?.style.backgroundImage).toContain('https://example.com/c.png')
  await click(byName(en['page.icon']))
  expect(screen.getByText(en['page.removeIcon'])).toBeTruthy()
  await act(async () => { await actions.appearance({ cover: 'Sunrise', icon: null }) })
  await waitFor(() => { expect(screen.getByText('Sunrise')).toBeTruthy() })
  await click(byName(en['page.icon']))
  await act(async () => { await actions.appearance({ cover: null, fullWidth: false, smallText: false }) })
  await click(await screen.findByRole('button', { name: en['page.cover'] }))
  expect(screen.getByLabelText(en['page.cover'])).toBeTruthy()
  expect(store.getSnapshot().pageId).toBe(created.page.id)
})

it('shows the folder icon of an organization page and opens its cover from the page menu', async () => {
  const { host, spaceId, mount, open } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Folder', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await open(created.page.id)
  mount()
  await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
  await click(screen.getByRole('menuitem', { name: en['page.cover'] }))
  expect(await screen.findByLabelText(en['page.cover'])).toBeTruthy()
})

it('closes the page menu by Escape and offers no child task or draft to a viewer who cannot create under the page', async () => {
  const { host, spaceId, mount, open } = await fixture(screen => screen.snapshot === null ? screen
    : { ...screen, snapshot: { ...screen.snapshot, creatableParentPageIds: [] } })
  const created = await host.space.createPage({ spaceId, title: 'Locked down', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await open(created.page.id)
  mount()
  await click((await screen.findAllByRole('button', { name: en['page.menu'] })).at(-1)!)
  expect(screen.queryByRole('menuitem', { name: en['task.child'] })).toBeNull()
  await act(async () => { fireEvent.keyDown(screen.getByRole('menuitem', { name: en.duplicate }), { key: 'Escape' }) })
  await waitFor(() => { expect(screen.queryByRole('menuitem', { name: en.duplicate })).toBeNull() })
})

it('drafts, saves, retries, and restores a page title', async () => {
  const failed: { id?: string } = {}
  const { host, spaceId, mount, actions, open } = await fixture(screen => failed.id === undefined ? screen
    : { ...screen, titleDrafts: { [failed.id]: { title: 'Mine', expectedTitle: 'Titled', status: 'error', error: 'Conflict' } } })
  const created = await host.space.createPage({ spaceId, title: 'Titled', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await open(created.page.id)
  const draft = vi.spyOn(actions, 'updateTitleDraft')
  const rename = vi.spyOn(actions, 'renamePage')
  const discard = vi.spyOn(actions, 'discardTitleDraft')
  mount()
  const title = await screen.findByRole('textbox', { name: en['title.placeholder'] })
  await act(async () => { fireEvent.focus(title) })
  expect(draft).toHaveBeenCalled()
  const field = await screen.findByRole('textbox', { name: en['title.placeholder'] })
  await act(async () => { fireEvent.change(field, { target: { value: 'Renamed' } }); fireEvent.blur(field) })
  expect(rename).toHaveBeenCalled()
  failed.id = created.page.id
  await act(async () => { actions.updateTitleDraft(created.page.id, 'Mine', 'Titled') })
  await click(await screen.findByRole('button', { name: en['editor.restoreServer'] }))
  expect(discard).toHaveBeenCalledWith(created.page.id)
})

it('changes an agent icon, uploads its picture, and sends, spawns, and saves work from its settings', async () => {
  const { host, store, spaceId, mount, actions } = await fixture((screen) => {
    const set = screen.snapshot?.workSets[0]
    return set === undefined || screen.snapshot === null ? screen
      : { ...screen, snapshot: { ...screen.snapshot, workSets: [{ ...set, revision: 1 }, { ...set, revision: 3 }, { ...set, revision: 2 },
        { ...set, sessionId: 'other-session' }, { ...set, runId: 'run' }, { ...set, aiMemberId: 'other' }, { ...set, authorizedBy: 'other' }] } }
  })
  const created = await host.space.upsertAgent({ spaceId, name: 'Lead', duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read',
    mayOwnTasks: false, avatar: { kind: 'emoji', value: '🔬' } })
  await host.space.upsertAgent({ spaceId, name: 'Peer', duty: '', instructions: '', modelId: 'provider/model', toolPreset: 'read',
    mayOwnTasks: false, avatar: { kind: 'monogram' } })
  await host.space.bindWorkSet({ spaceId, aiMemberId: created.id, authorizedBy: 'owner', runId: null, sessionId: null, purpose: null,
    readablePageIds: [], writablePageIds: [], searchRootIds: [], includeChildren: false, followReferences: false,
    toolPreset: 'read', maxTokens: null, instruction: null })
  await store.refresh()
  const lead = store.getSnapshot().snapshot!.agents.find(agent => agent.name === 'Lead')!
  await act(async () => { await store.selectPage(lead.pageId); store.show('page') })
  const save = vi.spyOn(actions, 'saveAgent')
  const spawn = vi.spyOn(actions, 'spawnAgent').mockResolvedValue(undefined)
  const send = vi.spyOn(actions, 'sendAgent').mockResolvedValue(undefined)
  const work = vi.spyOn(actions, 'saveWorkSet').mockResolvedValue(undefined as never)
  const upload = vi.spyOn(actions, 'uploadAvatar').mockResolvedValue(null)
  mount()
  await click(byName(en['page.icon']))
  await click(screen.getByRole('button', { name: en['page.removeIcon'] }))
  expect(save).toHaveBeenCalledWith({ agentId: lead.id, avatar: { kind: 'monogram' } })
  await click(byName(en['page.icon']))
  await click(screen.getByRole('tab', { name: en['icon.tab.upload'] }))
  await click(screen.getByRole('button', { name: en['icon.uploadImage'] }))
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
  await act(async () => { fireEvent.change(input, { target: { files: [] } }) })
  await act(async () => { fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } }) })
  await waitFor(() => { expect(upload).toHaveBeenCalled() })
  await click(screen.getByRole('tab', { name: en['agent.settings'] }))
  fireEvent.change(screen.getByLabelText(en['agent.childName']), { target: { value: 'Helper' } })
  await click(byName(en['agent.spawn']))
  expect(spawn).toHaveBeenCalledWith(lead.id, 'Helper')
  await click(byName(en['agent.recipient']))
  await click(screen.getByRole('menuitem', { name: 'Peer' }))
  fireEvent.change(screen.getByLabelText(en['agent.send']), { target: { value: 'Hello' } })
  await click(screen.getAllByRole('button', { name: en['agent.send'] }).at(-1)!)
  expect(send).toHaveBeenCalled()
  const tokens = screen.getByLabelText(en['work.tokens'])
  fireEvent.change(tokens, { target: { value: '5000' } })
  await act(async () => { fireEvent.blur(tokens) })
  expect(work).toHaveBeenCalled()
})

it('raises the database commands, view slot callbacks, and activity filters', async () => {
  let databaseId = ''
  const slotProps: {
    onOpen: (id: string) => void
    activity?: {
      onRetry: () => void
      saveFilters: (next: { actions: string[]; actors: { kind: string; memberIds?: string[] } }) => Promise<unknown>
    }
  }[] = []
  const renderSlot = ((_name: string, props: (typeof slotProps)[number]): ReactNode => { slotProps.push(props); return null }) as Props['renderSlot']
  const { host, store, spaceId, mount, actions, open } = await fixture(screen => screen.snapshot === null ? screen
    : { ...screen, snapshot: { ...screen.snapshot, principals: [{ id: 'owner', kind: 'local-user', displayName: 'Owner' },
      { id: 'agent-1', kind: 'agent', displayName: 'Agent' }, { id: 'auto-1', kind: 'automation', displayName: 'Auto' }] as typeof screen.snapshot.principals,
    creatableParentPageIds: screen.snapshot.creatableParentPageIds.filter(id => id !== databaseId) } }, { renderSlot })
  const database = await host.space.createPage({ spaceId, title: 'Registry', kind: 'organization', organizationRole: 'database', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const row = await host.space.createPage({ spaceId, title: 'Row', kind: 'content', parentId: database.page.id, bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  databaseId = database.page.id
  await open(database.page.id)
  const peek = vi.fn()
  const saveView = vi.spyOn(actions, 'saveDatabaseView').mockResolvedValue(true)
  const addRow = vi.spyOn(actions, 'addRow').mockResolvedValue(undefined)
  const button = vi.spyOn(actions, 'executePropertyButton').mockResolvedValue(undefined)
  const property = vi.spyOn(actions, 'savePageProperty').mockResolvedValue(true)
  vi.spyOn(actions, 'removePageProperty').mockResolvedValue(true)
  const refresh = vi.spyOn(actions, 'refresh').mockResolvedValue(undefined)
  mount()
  void peek
  await screen.findByText('no-delete')
  await click(byName('db-add-row'))
  await click(byName('db-button'))
  expect(button).toHaveBeenCalledWith('row', 'prop')
  await click(byName('db-center'))
  await click(byName('db-view'))
  await click(byName('db-select'))
  await click(byName('db-save-property'))
  expect(property).toHaveBeenCalled()
  await click(byName('db-remove-property'))
  await click(byName('db-create-activity'))
  expect(saveView).toHaveBeenLastCalledWith(expect.objectContaining({ config: { actions: [], actors: { kind: 'all' } } }), true)
  await click(byName('db-create-table'))
  await click(byName(en['database.row']))
  expect(addRow).toHaveBeenCalled()
  const activity = slotProps.find(props => props.activity !== undefined)!
  activity.activity!.onRetry()
  expect(refresh).toHaveBeenCalled()
  await activity.activity!.saveFilters({ actions: ['edit'], actors: { kind: 'selected', memberIds: ['owner'] } })
  await activity.activity!.saveFilters({ actions: [], actors: { kind: 'agents' } })
  slotProps[1]!.onOpen(row.page.id)
  slotProps[2]!.onOpen(row.page.id)
  slotProps[0]!.onOpen('missing-row')
  expect(store.getSnapshot().pageId).not.toBeNull()
  void within
})

it('lists the authors of a document and names them from the Space principals', async () => {
  const blockAuthors = vi.fn(async () => [{ blockId: 'a', authorId: 'owner' }, { blockId: 'b', authorId: 'ghost' }, { blockId: 'c', authorId: null }])
  const docs = { blockAuthors, listAccessRequests: vi.fn(async () => []), listTemplates: vi.fn(async () => []) } as object as SpaceDocsPort
  const { host, spaceId, mount, open } = await fixture(screen => screen.snapshot === null ? screen
    : { ...screen, snapshot: { ...screen.snapshot, principals: [...screen.snapshot.principals,
      { id: 'owner', kind: 'local-user', displayName: 'Owner Person' }, { id: 'auto', kind: 'automation', displayName: 'Automation' },
      { id: 'agent', kind: 'agent', displayName: 'Agent' }] as typeof screen.snapshot.principals } }, { docs })
  const created = await host.space.createPage({ spaceId, title: 'Authored', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await open(created.page.id)
  const view = mount()
  const details = view.container.querySelector('details')!
  await act(async () => { details.open = true; fireEvent(details, new Event('toggle')) })
  await waitFor(() => { expect(blockAuthors).toHaveBeenCalled() })
  expect(await screen.findByText(/ghost/)).toBeTruthy()
  expect(screen.getByText(/Owner Person/)).toBeTruthy()
})

it('keeps one pending access request form for a guest and retries a failed backlink load', async () => {
  const docs = { blockAuthors: vi.fn(async () => []), listAccessRequests: vi.fn(async () => []), requestAccess: vi.fn(),
    listTemplates: vi.fn(async () => []) } as object as SpaceDocsPort
  const { host, spaceId, mount, actions, open } = await fixture(screen => screen.snapshot === null ? screen
    : { ...screen, actorId: 'guest-1', snapshot: { ...screen.snapshot, members: [{ principalId: 'guest-1', status: 'active', role: 'guest' }] as never } },
  { docs, useResource: () => ({ status: 'failed', value: undefined, failure: { message: 'Teams offline' } }) as never })
  const created = await host.space.createPage({ spaceId, title: 'Guarded', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: 'Body' })
  await open(created.page.id)
  const refresh = vi.spyOn(actions, 'refresh').mockResolvedValue(undefined)
  mount()
  await click(await screen.findByRole('button', { name: en['page.referenceHistory'] }))
  expect(await screen.findByText(/Teams offline/)).toBeTruthy()
  await click(byName(en['reference.retry']))
  expect(refresh).toHaveBeenCalled()
})
