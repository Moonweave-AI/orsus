// @vitest-environment jsdom
/** Task locations and bounded history use the real SQLite workspace controller. */
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api, taskComposerFixture } from './space-api.ts'
import { SpaceSidebar } from '../src/client/SpaceSidebar.tsx'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceAgentWorkspace } from '../src/client/SpaceAgentWorkspace.tsx'
import { SpaceTaskComposer } from '../src/client/SpaceTaskComposer.tsx'
import { SpaceTaskLocation } from '../src/client/SpaceTaskLocation.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { spacePagePath } from '../src/client/page-location.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const resources: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); for (const host of resources.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  return Object.entries(values ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])
}
function Workspace({ host, store }: { host: Awaited<ReturnType<typeof api>>; store: SpaceScreenStore }) {
  const useSpace: Parameters<typeof SpacePage>[0]['useSpace'] = selector => selector(useSyncExternalStore(
    listener => store.subscribe(listener), () => store.getSnapshot()))
  const actions = createSpaceActions(store)
  return <><SpaceSidebar wide useSpace={useSpace} actions={actions} t={t} navigate={actions.navigate}
    openPage={(id) => { actions.navigate('page'); void actions.selectPage(id) }}
    useSpaceTree={selector => selector({ open: true, openBranches: [], closedBranches: [] })} setSpaceTreeOpen={() => {}} setSpaceBranchOpen={() => {}} /><SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
    useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
    requestNativeReview={async () => { throw new Error('No independent reviewer requested') }}
    controlNativeProject={async () => { throw new Error('No project execution requested') }}
    openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
    resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({ actorId: store.getSnapshot().actorId ?? 'owner', reference })}
    loadContentReferences={async () => { throw new Error('No content references requested') }}
    openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
    openContentReference={async () => { throw new Error('No content reference navigation requested') }} actions={createSpaceActions(store)} t={t}
    useViewRendererKinds={selector => selector([])}
    useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
    loadDirectories={async () => { throw new Error('No directory catalog requested') }}
    pickDirectory={async () => { throw new Error('No folder picker requested') }} loadPermissionPresets={host.loadPermissionPresets}
    loadModels={async () => { throw new Error('No models requested') }}
    renderSlot={() => { throw new Error('No conversation requested') }} renderFactorySlot={() => { throw new Error('No preview requested') }}
    openPage={(id) => { void store.selectPage(id) }} openSession={() => { throw new Error('No session navigation requested') }}
    startChat={() => { throw new Error('No chat requested') }} /></>
}

it('shows the latest five task records with relative paths and creates rows under the selected parent', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Hierarchy')
  await store.createPage('content', 'Research')
  const parentId = store.getSnapshot().pageId!
  await store.createPage('content', 'Measurements', parentId)
  const nestedId = store.getSnapshot().pageId!
  for (let index = 0; index < 7; index++) await store.addCollectionRow(nestedId, `Task ${index}`, undefined, 'task')
  const tasks = store.getSnapshot().snapshot!.pages.filter(page => page.kind === 'task')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  render(<Workspace host={host} store={store} />)
  act(() => { store.navigate('tasks') })
  const home = screen.getByRole('region', { name: en['home.assigned'] })
  const table = within(home).getByRole('table')
  expect(within(table).getAllByRole('button', { name: /^Task \d$/ })).toHaveLength(5)
  expect(within(table).queryByRole('button', { name: tasks[6]!.title })).toBeNull()
  expect(within(table).getByText(`Research / Measurements / ${tasks[0]!.title}`)).toBeTruthy()
  const search = within(home).getByRole('textbox', { name: en['db.search'] })
  fireEvent.change(search, { target: { value: tasks[6]!.title } })
  expect(within(table).getByRole('button', { name: tasks[6]!.title })).toBeTruthy()
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.click(within(home).getByRole('button', { name: 'Show more (2)' }))
  expect(within(table).getAllByRole('button', { name: /^Task \d$/ })).toHaveLength(7)
  fireEvent.click(within(home).getByRole('button', { name: en['task.showLess'] }))
  expect(within(table).getAllByRole('button', { name: /^Task \d$/ })).toHaveLength(5)
  fireEvent.click(within(home).getByRole('button', { name: en['task.location'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Research / Measurements' }))
  fireEvent.click(within(table).getByRole('button', { name: en['database.row'] }))
  await waitFor(() => {
    expect(store.getSnapshot().snapshot!.pages.some(page => page.kind === 'task' && page.title === en['database.untitled']
      && page.parentId === nestedId)).toBe(true)
  })
  expect(store.getSnapshot().pageId).toBe(nestedId)
})

it('creates a task from an arbitrary nested page menu with the current actor', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Nested creation')
  await store.createPage('content', 'Parent')
  await store.createPage('content', 'Nested parent', store.getSnapshot().pageId)
  const parentId = store.getSnapshot().pageId!
  render(<Workspace host={host} store={store} />)
  fireEvent.click(within(document.querySelector('[data-space-main]') as HTMLElement).getByRole('button', { name: en['page.menu'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['task.child'] }))
  await waitFor(() => {
    const current = store.getSnapshot()
    expect(current.snapshot!.pages.find(page => page.id === current.pageId)).toMatchObject({ kind: 'task', parentId, createdBy: 'owner' })
  })
  expect(spacePagePath(store.getSnapshot().snapshot!.pages, store.getSnapshot().pageId!)).toBe(`Parent / Nested parent / ${en['task.new']}`)
})

it('opens the page-write requirements from the document menu without creating a task', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Drafting')
  await store.createPage('content', 'Plan')
  const pageId = store.getSnapshot().pageId!
  render(<Workspace host={host} store={store} />)
  fireEvent.click(within(document.querySelector('[data-space-main]') as HTMLElement).getByRole('button', { name: en['page.menu'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['page.draftInto'] }))
  await waitFor(() => { expect(store.getSnapshot().executionPageId).toBe(pageId) })
  expect(store.getSnapshot().executionSelection).toMatchObject({ allowWrite: true, start: 0, end: 0 })
  expect(store.getSnapshot().snapshot!.pages.filter(page => page.kind === 'task')).toEqual([])
})

it('limits actual agent execution history to five entries and expands without losing their page paths', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Execution history')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Work folder')
  const parentId = store.getSnapshot().pageId!
  const agent = await host.space.upsertAgent({ spaceId, name: 'Reviewer', duty: '', instructions: '', modelId: 'provider/model',
    toolPreset: 'workspace-write', mayOwnTasks: true, avatar: { kind: 'monogram' } })
  for (let index = 0; index < 7; index++) {
    const task = await host.space.createPage({ spaceId, parentId, title: `Review ${index}`, kind: 'task', bodyKind: 'prose',
      mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
    await host.space.transitionTask(task.page.id, 'queued', 'owner')
    const { run } = await host.space.startRun({ taskPageId: task.page.id, ownerPrincipalId: agent.id, actorId: 'owner',
      readablePageIds: [], toolPreset: 'workspace-write' })
    await host.space.submitRun(run.id, null)
    await host.space.acceptRun(run.id, 'owner', 'Checked source')
  }
  await store.refresh()
  let opened: string | null = null
  render(<SpaceAgentWorkspace agent={agent} snapshot={store.getSnapshot().snapshot!} actions={createSpaceActions(store)} t={t}
    activity onOpenPage={(id) => { opened = id }} onOpenSession={() => { throw new Error('No session requested') }}
    renderSlot={() => { throw new Error('No conversation requested') }} />)
  expect(screen.getAllByRole('button', { name: /^Review \d$/ })).toHaveLength(5)
  expect(screen.getAllByText(en['run.accepted'])).toHaveLength(5)
  expect(screen.queryByText('待验收')).toBeNull()
  expect(screen.getAllByText(/^Work folder \/ Review \d$/)).toHaveLength(5)
  fireEvent.click(screen.getByRole('button', { name: 'Show more (2)' }))
  expect(screen.getAllByRole('button', { name: /^Review \d$/ })).toHaveLength(7)
  fireEvent.click(screen.getByRole('button', { name: 'Review 0' }))
  expect(opened).toBe(store.getSnapshot().snapshot!.pages.find(page => page.title === 'Review 0')?.id)
  fireEvent.click(screen.getByRole('button', { name: en['task.showLess'] }))
  expect(screen.getAllByRole('button', { name: /^Review \d$/ })).toHaveLength(5)
})

it('creates selected-text work at its chosen nested location and retains that location after preparation fails', async () => {
  const { host, store, sourceId, agent } = await taskComposerFixture(); resources.push(host)
  await store.createPage('content', 'Project')
  await store.createPage('content', 'Reviews', store.getSnapshot().pageId)
  const parentId = store.getSnapshot().pageId!
  await store.assign(sourceId, agent.id)
  store.requestRevision(sourceId, { text: 'Do not', start: 0, end: 6, unit: 'block', blockId: 'paragraph' })
  function Composer() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    return <SpaceTaskComposer screen={state} actions={createSpaceActions(store)} t={t} />
  }
  render(<Composer />)
  fireEvent.click(screen.getByRole('button', { name: en['task.location'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Project / Reviews' }))
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Review the selected wording' } })
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['execution.newSession'] }))
  fireEvent.click(screen.getByRole('button', { name: en['execution.review'] }))
  await waitFor(() => { expect(store.getSnapshot().executionCreatedPageId).not.toBeNull() })
  const taskId = store.getSnapshot().executionCreatedPageId!
  await waitFor(() => { expect(screen.queryByRole('button', { name: en['task.location'] })).toBeNull() })
  expect(host.space.getPage(taskId)).toMatchObject({ parentId, kind: 'task' })
  expect(host.space.getPage(sourceId)?.kind).toBe('content')
  await act(async () => { await store.refresh() })
  expect(screen.getByText('Project / Reviews')).toBeTruthy()
})

it('offers only authorized task locations and never creates as the owner after signing in', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Authorized hierarchy')
  const spaceId = store.getSnapshot().spaceId!
  await store.createPage('content', 'Readable')
  const readId = store.getSnapshot().pageId!
  await store.createPage('content', 'Writable')
  const writeId = store.getSnapshot().pageId!
  const member = await host.space.inviteMember(spaceId, 'owner', 'Guest', 'guest', 'task-location-password')
  for (const pageId of [readId, writeId]) {
    const request = { pageId, granteePrincipalId: member.principalId,
      actions: pageId === writeId ? ['read', 'write'] as const : ['read'] as const, expiresAt: null, actorId: 'owner' }
    const previewId = await host.space.share({ ...request, previewId: null })
    if (previewId !== null) await host.space.share({ ...request, previewId })
  }
  await store.login('Guest', 'task-location-password')
  const snapshot = store.getSnapshot().snapshot!
  expect(snapshot.pages.map(page => page.id)).toEqual(expect.arrayContaining([readId, writeId]))
  expect(snapshot.canCreateRoot).toBe(false)
  expect(snapshot.creatableParentPageIds).toContain(writeId)
  expect(snapshot.creatableParentPageIds).not.toContain(readId)
  let selected: string | null = null
  render(<SpaceTaskLocation snapshot={snapshot} value={null} t={t} onChange={(id) => { selected = id }} />)
  fireEvent.click(screen.getByRole('button', { name: en['task.location'] }))
  expect(screen.queryByRole('menuitem', { name: en['task.locationRoot'] })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Readable' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: 'Writable' }))
  expect(selected).toBe(writeId)
  expect(await store.createPage('task', 'Denied task', readId)).toBe(false)
  expect(await store.createPage('task', 'Denied root task')).toBe(false)
  expect(await store.createPage('task', 'Guest task', writeId)).toBe(true)
  const task = host.space.getPage(store.getSnapshot().pageId!)!
  expect(task).toMatchObject({ parentId: writeId, createdBy: member.principalId })
  expect(host.space.snapshot(spaceId).pages.some(page => page.title.startsWith('Denied'))).toBe(false)
})

it('toggles the favorite state from the document menu', async () => {
  const host = await api(); resources.push(host)
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Favorites')
  await store.createPage('content', 'Plan')
  render(<Workspace host={host} store={store} />)
  fireEvent.click(within(document.querySelector('[data-space-main]') as HTMLElement).getByRole('button', { name: en['page.menu'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en.favorite }))
  await waitFor(() => {
    const current = store.getSnapshot()
    expect(current.snapshot!.pages.find(page => page.id === current.pageId)?.favorite).toBe(true)
  })
})
