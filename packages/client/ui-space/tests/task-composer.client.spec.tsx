// @vitest-environment jsdom
/** Task composition keeps explicit instructions separate from persisted page content. */
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { taskComposerFixture } from './space-api.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceTaskComposer } from '../src/client/SpaceTaskComposer.tsx'
import { en, type SpaceKey } from '../src/client/locales.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => {
  cleanup()
  for (const host of resources.splice(0)) await host.host.dispose()
})
function translate(key: SpaceKey, params?: Readonly<Record<string, unknown>>): string {
  return en[key].replace(/\{(\w+)\}/gu, (match, name: string) => params === undefined ? match : String(params[name]))
}
async function setup() {
  const resource = await taskComposerFixture()
  resources.push(resource)
  return resource
}
it('requires explicit instructions and leaves the record body unselected until the user chooses it', async () => {
  const { host, store, sourceId, spaceId, agent } = await setup()
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId)
  const actions = createSpaceActions(store)
  function Composer() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    return <SpaceTaskComposer screen={state} actions={actions} t={translate} />
  }
  render(<Composer />)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['execution.instruction'] }).value).toBe('')
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Private source' }).checked).toBe(false)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }).disabled).toBe(true)
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Explain the supplied title.' } })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['execution.newSession'] }))
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }).disabled).toBe(false)
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Private source' }).checked).toBe(false)
  expect(host.space.snapshot(spaceId).runs).toHaveLength(0)
  expect(host.space.snapshot(spaceId).previews).toHaveLength(0)
  expect(host.space.getPage(sourceId)?.kind).toBe('content')
})

it('shows a real preparation failure inside the composer without dropping instructions', async () => {
  const { store, sourceId, agent } = await setup()
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId)
  const actions = createSpaceActions(store)
  function Composer() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    return <SpaceTaskComposer screen={state} actions={actions} t={translate} />
  }
  render(<Composer />)
  const instruction = screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['execution.instruction'] })
  fireEvent.change(instruction, { target: { value: 'Retain this explicit instruction.' } })
  fireEvent.click(screen.getByRole('button', { name: en['execution.session'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['execution.newSession'] }))
  fireEvent.click(screen.getByRole('button', { name: en['execution.review'] }))
  await within(screen.getByRole('dialog')).findByText('record execution requires an assigned AI member and permission presets', { exact: false })
  expect(instruction.value).toBe('Retain this explicit instruction.')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['execution.review'] }).disabled).toBe(false)
})

it('opens existing submitted work in the same dialog and retains instructions while requesting changes', async () => {
  const { host, store, spaceId, agent } = await setup()
  const reviewer = await host.space.upsertAgent({ spaceId, name: 'Independent work reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const created = await host.space.createPage({ spaceId, title: 'Existing work', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id })
  const taskId = created.page.id
  await host.space.transitionTask(taskId, 'queued', 'owner')
  const { run } = await host.space.startRun({ taskPageId: taskId, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await host.space.submitRun(run.id, null)
  await store.selectPage(taskId)
  await store.prepareRecordRun(taskId)
  const requestNativeReview = vi.fn(async (_request: Parameters<Parameters<typeof SpacePage>[0]['requestNativeReview']>[0]) => {})
  const useResource = (() => ({ status: 'live', value: { kind: 'review', value: {
    taskId, submitted: true, automatic: null, reviewerIds: [reviewer.id], items: [],
  } }, failure: undefined })) as Parameters<typeof SpacePage>[0]['useResource']
  render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
    useResource={useResource} requestNativeReview={requestNativeReview}
    controlNativeProject={async () => { throw new Error('No project execution requested') }}
    openTeamCollaboration={async () => { throw new Error('No Teams conversation requested') }}
    resolveContentReference={reference => host.ctx.spaceController.resolveContentReference({ actorId: store.getSnapshot().actorId ?? 'owner', reference })}
    loadContentReferences={async () => { throw new Error('No content references requested') }}
    openGraphDataReference={async () => { throw new Error('No graph reference navigation requested') }}
    openContentReference={async () => { throw new Error('No content reference navigation requested') }} actions={createSpaceActions(store)} t={translate}
    useViewRendererKinds={selector => selector([])}
    useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
    loadDirectories={async () => { throw new Error('No directory requested') }}
    pickDirectory={async () => { throw new Error('No directory picker requested') }}
    loadPermissionPresets={host.loadPermissionPresets}
    loadModels={async () => { throw new Error('No models requested') }}
    renderSlot={() => { throw new Error('No conversation requested') }}
    renderFactorySlot={() => { throw new Error('No document factory requested') }}
    openPage={(id) => { void store.selectPage(id) }}
    openSession={() => { throw new Error('No session navigation requested') }}
    startChat={() => { throw new Error('No chat requested') }} />)
  fireEvent.change(screen.getByRole('textbox', { name: en['execution.instruction'] }), { target: { value: 'Follow-up requirements stay here.' } })
  expect(screen.getByText(en['execution.awaitingAcceptance'])).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['execution.manageRun'] }))
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  const manual = screen.getByText(en['native.manualAcceptance']).closest('details')
  expect(manual?.hasAttribute('open')).toBe(false)
  expect(screen.getByRole('button', { name: en['native.requestReview'] }).closest('details')?.hasAttribute('open')).toBe(false)
  fireEvent.click(screen.getByText(en['native.adjustReview']))
  fireEvent.click(screen.getByRole('button', { name: en['native.requestReview'] }))
  expect(requestNativeReview.mock.calls[0]?.[0]).toMatchObject({ taskId, reviewerAgentId: reviewer.id })
  expect(screen.getByRole('textbox', { name: en['run.basis'] })).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['property.type.status'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['status.rework'] }))
  await waitFor(() => { expect(host.space.getPage(taskId)?.status).toBe('rework') })
  expect(host.space.getRun(run.id).endedAt).not.toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['execution.backToCompose'] })) })
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['execution.instruction'] }).value).toBe('Follow-up requirements stay here.')
  expect(screen.queryByText(en['execution.awaitingAcceptance'])).toBeNull()
  expect(host.space.snapshot(spaceId).runs).toHaveLength(1)
})

it('lists a directory agent assignee beside the Space agents and starts it in a new Session', async () => {
  const { store, sourceId, agent } = await setup()
  await store.assign(sourceId, agent.id)
  await store.prepareRecordRun(sourceId)
  const actions = createSpaceActions(store)
  function Composer() {
    const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const snapshot = state.snapshot!
    const shown: typeof state = { ...state, snapshot: { ...snapshot, directoryAgents: [{ id: 'directory-runner', name: 'Directory runner', pageId: sourceId, status: 'active', runnable: true }],
      pages: snapshot.pages.map(page => page.id === sourceId ? { ...page, assigneeAgentId: 'directory-runner' } : page) } }
    return <SpaceTaskComposer screen={shown} actions={actions} t={translate} />
  }
  render(<Composer />)
  const assignee = screen.getByRole('button', { name: new RegExp(`^${en['task.assignee']}`) })
  expect(assignee.textContent).toContain('Directory runner')
  fireEvent.click(assignee)
  expect(screen.getByRole('menuitem', { name: new RegExp('Directory runner') })).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['execution.session'] })).toBeNull()
})
