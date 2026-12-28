// @vitest-environment jsdom
/** The sidebar document tree, its saved folding, and the Space landing against the real registry. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceRootCrumb, SpaceSidebar, SpaceSwitcher } from '../src/client/SpaceSidebar.tsx'
import { SpaceLanding } from '../src/client/SpaceLanding.tsx'
import { SpaceSettings } from '../src/client/SpaceSettings.tsx'
import { createSpaceTreeStore } from '../src/client/tree-state.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import { api } from './space-api.ts'

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

/** Open the listbox select whose accessible name ends with `name` and pick `option`. */
function choose(name: string, option: string): void {
  fireEvent.click(screen.getByRole('button', { name: label => label.endsWith(name) }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

const t = makeTranslate(zh)
const resources: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => {
  cleanup()
  localStorage.clear()
  for (const host of resources.splice(0)) await host.dispose()
})

async function workspace() {
  const host = await api()
  resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Field notes')
  await store.createPage('content', 'Methods')
  const parentId = store.getSnapshot().pageId!
  await store.createPage('content', 'Calibration', parentId)
  const childId = store.getSnapshot().pageId!
  return { host, store, parentId, childId }
}

it('lists documents with recursive children, saves folding, and creates a child from its row', async () => {
  const { store, parentId, childId } = await workspace()
  const tree = createSpaceTreeStore()
  const opened: string[] = []
  const visited: string[] = []
  function Sidebar() {
    const state = useSyncExternalStore(store.subscribe.bind(store), store.getSnapshot.bind(store))
    const folding = useSyncExternalStore(listener => tree.source.subscribe(listener), () => tree.source.getSnapshot())
    return <SpaceSidebar wide t={t} actions={createSpaceActions(store)} useSpace={selector => selector(state)}
      useSpaceTree={selector => selector(folding)} setSpaceTreeOpen={tree.setOpen} setSpaceBranchOpen={tree.setBranchOpen}
      navigate={(destination) => { visited.push(destination) }} openPage={(id) => { opened.push(id) }} />
  }
  render(<Sidebar />)
  const nav = screen.getByRole('navigation', { name: zh['nav.label'] })
  // Calibration is the active page, so its ancestor Methods expands automatically.
  fireEvent.click(within(nav).getByRole('button', { name: 'Calibration' }))
  expect(opened).toEqual([childId])
  expect(within(nav).queryByRole('button', { name: zh['space.overview'] })).toBeNull()
  expect(within(nav).queryByRole('button', { name: new RegExp(zh['space.pageTrash']) })).toBeNull()

  const methods = nav.querySelector<HTMLElement>('[data-tree-name="Methods"]')!
  fireEvent.click(methods.querySelector('[data-tree-toggle]')!)
  expect(within(nav).queryByRole('button', { name: 'Calibration' })).toBeNull()
  expect(createSpaceTreeStore().source.getSnapshot().closedBranches).toEqual([parentId])

  fireEvent.click(within(nav).getByRole('button', { name: t('space.treeAddChild', { title: 'Methods' }) }))
  await waitFor(() => {
    expect(store.getSnapshot().snapshot!.pages.some(page => page.title === '' && page.parentId === parentId)).toBe(true)
  })
  await waitFor(() => { expect(visited).toEqual(['page']) })
  expect(tree.source.getSnapshot().closedBranches).toEqual([])
  expect(tree.source.getSnapshot().openBranches).toEqual([parentId])
  expect(within(nav).getByRole('button', { name: 'Calibration' })).toBeTruthy()

  fireEvent.click(within(nav).getAllByRole('button', { name: zh['page.new'] })[0]!)
  await waitFor(() => { expect(visited).toEqual(['page', 'page']) })
  expect(store.getSnapshot().snapshot!.pages.filter(page => page.title === '')
    .map(page => page.parentId).sort()).toEqual([parentId, null].sort())

  await store.selectPage(childId)
  await store.trash()
  const trash = await within(nav).findByRole('button', { name: new RegExp(zh['space.pageTrash']) })
  fireEvent.click(trash)
  expect(visited.at(-1)).toBe('trash')

  const title = t('space.treeTitle', { name: 'Field notes' })
  fireEvent.click(within(nav).getByRole('button', { name: title }))
  expect(within(nav).queryByRole('button', { name: 'Methods' })).toBeNull()
  expect(createSpaceTreeStore().source.getSnapshot().open).toBe(false)
})

it('reads a stored tree value of another shape as default collapsed branches', () => {
  for (const stored of ['null', '{"open":"yes","openBranches":[],"closedBranches":[]}', '{"open":true}']) {
    localStorage.setItem('orsus.ui-space.tree.v1', stored)
    expect(createSpaceTreeStore().source.getSnapshot()).toEqual({ open: true, openBranches: [], closedBranches: [] })
  }
})

it('shows nothing in the sidebar without a current Space or in the narrow rail', () => {
  const tree = createSpaceTreeStore()
  const props = {
    t, actions: undefined as never, useSpace: <T,>(selector: (value: never) => T): T => selector({ spaces: [], spaceId: null } as never),
    useSpaceTree: <T,>(selector: (value: ReturnType<typeof tree.source.getSnapshot>) => T): T => selector(tree.source.getSnapshot()),
    setSpaceTreeOpen: tree.setOpen, setSpaceBranchOpen: tree.setBranchOpen, navigate: () => {}, openPage: () => {},
  }
  const view = render(<><SpaceSidebar wide {...props} /><SpaceSidebar wide={false} {...props} /></>)
  expect(view.container.children).toHaveLength(0)
})

it('searches documents and databases, opens More destinations, and defines a database with its icon', async () => {
  const { host, store, parentId } = await workspace()
  const opened: string[] = []
  const destinations: string[] = []
  const created = vi.fn<(kind: string) => Promise<void>>(async () => {})
  function Landing() {
    const state = useSyncExternalStore(store.subscribe.bind(store), store.getSnapshot.bind(store))
    return <SpaceLanding snapshot={state.snapshot} t={t} onOpen={(id) => { opened.push(id) }}
      onNavigate={(destination) => { destinations.push(destination) }} onCreate={created}
      onCreateDatabase={store.createDatabaseDraft.bind(store)} />
  }
  render(<Landing />)
  fireEvent.click(screen.getByRole('button', { name: /^Methods/ }))
  expect(opened).toEqual([parentId])
  fireEvent.click(screen.getByRole('button', { name: zh['settings.heading'] }))
  fireEvent.click(screen.getByRole('button', { name: zh['space.more'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: zh.search }))
  fireEvent.click(screen.getByRole('button', { name: zh['space.more'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: zh['space.browseFiles'] }))
  expect(destinations).toEqual(['settings', 'search', 'mounts'])
  expect(screen.queryByRole('button', { name: zh['page.members'] })).toBeNull()

  const search = screen.getByRole('searchbox', { name: zh['space.searchAll'] })
  fireEvent.change(search, { target: { value: 'nothing like this' } })
  expect(screen.getByRole('heading', { name: zh['space.noMatches'] })).toBeTruthy()
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: new RegExp(zh['space.blankHint']) }))
  fireEvent.click(screen.getByRole('button', { name: zh['space.newPage'] }))
  expect(created.mock.calls).toEqual([['page'], ['page']])

  fireEvent.click(screen.getByRole('button', { name: zh['database.new'] }))
  const sheet = await screen.findByRole('dialog', { name: zh['space.defineDatabase'] })
  fireEvent.change(within(sheet).getByRole('textbox', { name: zh['space.databaseName'] }), { target: { value: 'Readings' } })
  choose(zh['space.databaseIcon'], '🧪')
  fireEvent.click(within(sheet).getByRole('button', { name: zh['property.add'] }))
  fireEvent.click(within(sheet).getAllByRole('button', { name: zh['space.removeProperty'] })[0]!)
  fireEvent.change(within(sheet).getByRole('textbox', { name: zh['property.name'] }), { target: { value: 'Unit' } })
  choose(zh['property.type'], zh['property.type.number'])
  fireEvent.click(within(sheet).getByRole('button', { name: zh['create.action'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const database = () => store.getSnapshot().snapshot!.pages.find(page => page.title === 'Readings')
  await waitFor(() => { expect(database()?.icon).toBe('🧪') })
  expect(host.space.snapshot(store.getSnapshot().spaceId!).databases.find(item => item.pageId === database()!.id)?.properties)
    .toEqual([expect.objectContaining({ name: 'Unit', type: 'number' })])
  expect(store.getSnapshot()).toMatchObject({ surface: 'page', pageId: database()!.id })
  fireEvent.click(await screen.findByRole('button', { name: new RegExp('^🧪.*Readings|^Readings') }))
  expect(opened.at(-1)).toBe(database()!.id)
  store.selectDatabaseView(null)
  await act(async () => {
    await store.saveDatabaseView({ filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
      name: 'Second view', kind: 'table' })
  })
  expect(screen.getByText(t('space.viewCount', { count: 2 }), { exact: false })).toBeTruthy()
})

it('keeps the definition sheet and one request identity after a refused or interrupted creation', async () => {
  const { store } = await workspace()
  const attempts = vi.fn<Parameters<typeof SpaceLanding>[0]['onCreateDatabase']>()
    .mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('connection lost')).mockResolvedValue(true)
  render(<SpaceLanding snapshot={store.getSnapshot().snapshot} t={t} onOpen={() => {}} onNavigate={() => {}}
    onCreate={async () => {}} onCreateDatabase={attempts} />)
  fireEvent.click(screen.getByRole('button', { name: new RegExp(zh['space.databaseHint']) }))
  const sheet = screen.getByRole('dialog', { name: zh['space.defineDatabase'] })
  const submit = within(sheet).getByRole('button', { name: zh['create.action'] })
  fireEvent.change(within(sheet).getByRole('textbox', { name: zh['space.databaseName'] }), { target: { value: 'Samples' } })
  for (let attempt = 1; attempt <= 2; attempt++) {
    fireEvent.click(submit)
    await waitFor(() => { expect(attempts).toHaveBeenCalledTimes(attempt); expect(submit).toHaveProperty('disabled', false) })
    expect(within(sheet).getByRole('alert').textContent).toBe(zh['space.actionError'])
  }
  fireEvent.click(submit)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(new Set(attempts.mock.calls.map(call => call[3])).size).toBe(1)
})

it('shows older edit dates, restricted audiences and the trash count, and offers the first page of an empty Space', async () => {
  const { store, childId } = await workspace()
  await store.selectPage(childId)
  await store.trash()
  const saved = store.getSnapshot().snapshot!
  const methods = saved.pages.find(page => page.title === 'Methods')!
  const created = vi.fn(async () => {})
  const destinations: string[] = []
  const landing = (snapshot: typeof saved) => <SpaceLanding snapshot={snapshot} t={t} onOpen={() => {}}
    onNavigate={(destination) => { destinations.push(destination) }} onCreate={created} onCreateDatabase={async () => true} />
  const view = render(landing({ ...saved,
    pages: saved.pages.map(page => page.id === methods.id ? { ...page, updatedAt: '2020-03-01T00:00:00.000Z' } : page),
    pageMeta: saved.pageMeta.map(meta => meta.pageId === methods.id ? { ...meta, audience: 'private' as const } : meta) }))
  const tile = screen.getByRole('button', { name: /^Methods/ })
  expect(tile.textContent).toContain('2020')
  expect(tile.textContent).toContain(zh['audience.private'])
  fireEvent.click(screen.getByRole('button', { name: t('space.homeTrash', { count: 1 }) }))
  expect(destinations).toEqual(['trash'])
  fireEvent.click(screen.getByRole('button', { name: zh['space.more'] }))
  expect(await screen.findByRole('menu')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  fireEvent.click(screen.getByRole('button', { name: zh['database.new'] }))
  const sheet = screen.getByRole('dialog', { name: zh['space.defineDatabase'] })
  const form = sheet.querySelector('form')!
  fireEvent.submit(form)
  fireEvent.click(within(sheet).getByRole('button', { name: zh['property.add'] }))
  const names = within(sheet).getAllByRole<HTMLInputElement>('textbox', { name: zh['property.name'] })
  fireEvent.change(names[1]!, { target: { value: 'Second' } })
  expect(names[0]!.value).toBe('')
  fireEvent.click(within(sheet).getAllByRole('button', { name: zh['confirm.cancel'] })[0]!)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })

  view.rerender(landing({ ...saved, pages: [] }))
  const empty = screen.getByRole('heading', { name: zh['space.noPages'] }).parentElement!.parentElement!
  fireEvent.click(within(empty).getByRole('button', { name: zh['space.newPage'] }))
  expect(created).toHaveBeenCalledWith('page')
})

it('stays on the current screen when a page cannot be created from the tree', async () => {
  const { store } = await workspace()
  const createPage = vi.fn(async () => false)
  const navigate = vi.fn()
  const state = store.getSnapshot()
  render(<SpaceSidebar wide t={t} actions={{ ...createSpaceActions(store), createPage }} useSpace={selector => selector(state)}
    useSpaceTree={selector => selector({ open: true, openBranches: [], closedBranches: [] })}
    setSpaceTreeOpen={() => {}} setSpaceBranchOpen={() => {}}
    navigate={navigate} openPage={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: zh['page.new'] }))
  await waitFor(() => { expect(createPage).toHaveBeenCalledTimes(1) })
  expect(navigate).not.toHaveBeenCalled()
})

it('shows a loading status until the authorized snapshot arrives', () => {
  render(<SpaceLanding snapshot={null} t={t} onOpen={() => {}} onNavigate={() => {}} onCreate={async () => {}}
    onCreateDatabase={async () => false} />)
  expect(screen.getByRole('status', { name: zh['space.loading'] }).getAttribute('aria-busy')).toBe('true')
})

it('opens member management from settings with and without loaded Space data', async () => {
  const { store } = await workspace()
  const openMembers = vi.fn()
  const browse = vi.fn()
  const settings = (space: NonNullable<ReturnType<SpaceScreenStore['getSnapshot']>['snapshot']>['space'] | undefined,
    count?: number) =>
    <SpaceSettings space={space} actions={createSpaceActions(store)} t={t} canManage={false} folders={null}
      {...count === undefined ? {} : { folderCount: count }}
      onExit={() => {}} onOpenMembers={openMembers} onBrowseFiles={browse} />
  const view = render(settings(store.getSnapshot().snapshot!.space, 1))
  fireEvent.click(screen.getByRole('button', { name: zh['space.membersEntryAction'] }))
  fireEvent.click(screen.getByRole('tab', { name: t('space.folderCount', { count: 1 }) }))
  fireEvent.click(screen.getByRole('button', { name: zh['space.browseFiles'] }))
  view.rerender(settings(undefined))
  expect(screen.getByRole('heading', { name: zh['space.unavailableTitle'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh['space.membersEntryAction'] }))
  expect(openMembers).toHaveBeenCalledTimes(2)
  expect(browse).toHaveBeenCalledTimes(1)
  // Without a folder count the folders tab offers no browse shortcut.
  view.rerender(settings(store.getSnapshot().snapshot!.space))
  fireEvent.click(screen.getByRole('tab', { name: zh['space.folders'] }))
  expect(screen.queryByRole('button', { name: zh['space.browseFiles'] })).toBeNull()
})

it('ages edit dates by hour, day and week, and shows an unreadable stamp as stored', async () => {
  const { store } = await workspace()
  const saved = store.getSnapshot().snapshot!
  const template = saved.pages.find(page => page.title === 'Methods')!
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
  const ages = [['Hours', ago(2), -2, 'hour'], ['Days', ago(72), -3, 'day'], ['Weeks', ago(336), -2, 'week']] as const
  const pages = [...ages.map(([title, updatedAt]) => ({ ...template, id: title, title, updatedAt })),
    { ...template, id: 'Stamp', title: 'Stamp', updatedAt: 'not a date' }]
  // New ids have no page metadata, so the tiles take the Space audience.
  const revisions = saved.revisions.map(item => item.id === template.headRevisionId ? { ...item, text: '\n[!note@scout]\n:::linked_db {"dbId":"d"}\n## **Sampling** notes by [Atlas](mention:atlas)\nbody' } : item)
  render(<SpaceLanding snapshot={{ ...saved, pages, revisions, navigationPageIds: pages.map(page => page.id) }} t={t}
    onOpen={() => {}} onNavigate={() => {}}
    onCreate={async () => {}} onCreateDatabase={async () => true} />)
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  for (const [title, , amount, unit] of ages) {
    expect(screen.getByRole('button', { name: new RegExp(`^${title}`) }).textContent).toContain(relative.format(amount, unit))
  }
  const stamp = screen.getByRole('button', { name: /^Stamp/ })
  expect(stamp.textContent).toContain('Sampling notes by Atlas')
  expect(stamp.textContent).not.toMatch(/linked_db|mention:|\[!note/)
  expect(stamp.textContent).toContain('not a date')
  expect(stamp.textContent).not.toContain(zh['audience.private'])
})

it('keeps the database sheet open when dismissal arrives during creation', async () => {
  const { store } = await workspace()
  let settle!: (created: boolean) => void
  const create = vi.fn(() => new Promise<boolean>((resolve) => { settle = resolve }))
  render(<SpaceLanding snapshot={store.getSnapshot().snapshot} t={t} onOpen={() => {}} onNavigate={() => {}}
    onCreate={async () => {}} onCreateDatabase={create} />)
  fireEvent.click(screen.getByRole('button', { name: zh['database.new'] }))
  const sheet = await screen.findByRole('dialog', { name: zh['space.defineDatabase'] })
  fireEvent.change(within(sheet).getByRole('textbox', { name: zh['space.databaseName'] }), { target: { value: 'Samples' } })
  fireEvent.click(within(sheet).getByRole('button', { name: zh['create.action'] }))
  fireEvent.keyDown(document.activeElement ?? sheet, { key: 'Escape' })
  fireEvent.keyDown(sheet, { key: 'Escape' })
  fireEvent.click(within(sheet).getAllByRole('button', { name: zh['confirm.cancel'] })[0]!)
  expect(screen.getByRole('dialog', { name: zh['space.defineDatabase'] })).toBeTruthy()
  settle(true)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('counts pages and members in the Space switcher and opens creation and invitations from it', async () => {
  const { store } = await workspace()
  const state = store.getSnapshot()
  const snapshot = state.snapshot!
  const english = makeTranslate(en)
  const navigate = vi.fn()
  const view = render(<SpaceSwitcher wide t={english} actions={createSpaceActions(store)} useSpace={selector => selector(state)}
    navigate={navigate} />)
  fireEvent.click(screen.getByRole('button', { name: 'Switch space · Field notes' }))
  expect(screen.getByRole('menuitemradio', { name: /Field notes/ }).textContent).toContain('2 pages · 0 members')
  fireEvent.click(screen.getByRole('menuitem', { name: en['create.title'] }))
  expect(navigate).toHaveBeenCalledExactlyOnceWith('create')
  fireEvent.click(screen.getByRole('button', { name: 'Switch space · Field notes' }))
  fireEvent.click(screen.getByRole('menuitem', { name: en['space.inviteMembers'] }))
  expect(navigate).toHaveBeenLastCalledWith('members-invite')
  expect(screen.queryByRole('menuitem', { name: en['space.inviteMembers'] })).toBeNull()
  view.unmount()

  const owner = {
    spaceId: snapshot.space.id, principalId: 'owner', role: 'owner' as const, status: 'active' as const, responsibility: '',
    roleDescription: '', collaboratorIds: [], addedAt: snapshot.space.createdAt, addedBy: null, removedAt: null,
  }
  const single = { ...state, snapshot: { ...snapshot, pages: snapshot.pages.slice(0, 1), members: [owner] } }
  render(<SpaceSwitcher wide t={english} actions={createSpaceActions(store)} useSpace={selector => selector(single)}
    navigate={() => {}} />)
  fireEvent.click(screen.getByRole('button', { name: 'Switch space · Field notes' }))
  expect(screen.getByRole('menuitemradio', { name: /Field notes/ }).textContent).toContain('1 page · 1 member')
})

it('names the current Space in the page header and stays empty without one', async () => {
  const { store } = await workspace()
  const state = store.getSnapshot()
  const named = render(<SpaceRootCrumb useSpace={select => select(state)} />)
  expect(named.container.textContent).toBe('Field notes')
  expect(named.container.querySelector('button')).toBeNull()
  named.unmount()
  const none = render(<SpaceRootCrumb useSpace={select => select({ ...state, spaceId: null })} />)
  expect(none.container.textContent).toBe('')
})

it('renders calm background-free 16px Space icons and preserves user-chosen pictures intact', async () => {
  const pageCss = readFileSync(resolve(import.meta.dirname, '../src/client/SpacePage.module.css'), 'utf8')
  const sidebarCss = readFileSync(resolve(import.meta.dirname, '../src/client/SpaceSidebar.module.css'), 'utf8')
  const landingCss = readFileSync(resolve(import.meta.dirname, '../src/client/SpaceLanding.module.css'), 'utf8')
  expect(pageCss).not.toContain(':has(')
  expect(landingCss).not.toContain(':has(')
  expect(sidebarCss).not.toMatch(/\.switcher > span:first-child\s*\{[^}]*--space-identity-fill/u)

  const { store } = await workspace()
  const base = store.getSnapshot()
  const english = makeTranslate(en)
  const first = base.spaces[0]!
  const folderSpace = { ...first, id: 's-folder', title: 'Folder Space', settings: { ...first.settings, icon: 'icon:lucide:folder:default', accent: 'teal' as const } }
  const customImgUrl = 'https://example.com/custom-space.png'
  const pictureSpace = { ...first, id: 's-pic', title: 'Picture Space', settings: { ...first.settings, icon: customImgUrl, accent: 'rose' as const } }
  const nullSpace = { ...first, id: 's-null', title: 'Null Icon Space', settings: { ...first.settings, icon: null } }

  const stateWithFolder = { ...base, spaceId: folderSpace.id, spaces: [folderSpace, pictureSpace, nullSpace] }
  const view = render(<SpaceSwitcher wide t={english} actions={createSpaceActions(store)}
    useSpace={selector => selector(stateWithFolder)} navigate={() => {}} />)
  const trigger = screen.getByRole('button', { name: 'Switch space · Folder Space' })
  expect(trigger.querySelector('[data-accent]')).toBeNull()
  expect(trigger.querySelector('svg')?.getAttribute('width')).toBe('16')
  fireEvent.click(trigger)
  const picCard = screen.getByRole('menuitemradio', { name: /Picture Space/ })
  const img = picCard.querySelector('img')
  expect(img?.getAttribute('src')).toBe(customImgUrl)
  expect(img?.getAttribute('width')).toBe('16')
  expect(img?.getAttribute('height')).toBe('16')
  expect(picCard.querySelector('[data-accent]')).toBeNull()
  const nullCard = screen.getByRole('menuitemradio', { name: /Null Icon Space/ })
  expect(nullCard.querySelector('svg')?.getAttribute('width')).toBe('16')
  view.unmount()
})
