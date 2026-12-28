// @vitest-environment jsdom
/** Task detail and prepared review retain their actions across structured presentations. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { teamTasks } from '@moonweaveai/orsus-space/types'
import { taskComposerFixture } from './space-api.ts'
import { SpaceTaskExecution } from '../src/client/SpaceTaskExecution.tsx'
import { SpaceTaskPeek } from '../src/client/SpaceTaskPeek.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => { cleanup(); for (const resource of resources.splice(0)) await resource.host.dispose() })
function t(key: SpaceKey): string { return en[key] }
async function fixture() { const value = await taskComposerFixture(); resources.push(value); return value }

it('names the prepared owner and groups explicit instructions, execution settings, and attachments before confirmation', async () => {
  const { store, agent, sourceId } = await fixture()
  await store.refresh()
  const confirmOperation = vi.fn(async () => {})
  const dismissConfirmation = vi.fn(async () => {})
  render(<SpaceTaskExecution screen={{ ...store.getSnapshot(), confirmation: {
    kind: 'run', previewId: 'prepared-review', targetId: sourceId, level: 'interact', pinRevisionId: null, expiresAt: null,
    review: { title: 'Review measurements', agentId: agent.id, agentName: agent.name,
      instruction: 'Check the attached measurements.\nRetain the source.', sessionId: null, command: null,
      executionRoot: { pageId: sourceId, title: 'Measurement folder' },
      inputs: [{ pageId: sourceId, revisionId: 'pinned-input', title: 'readings.csv', mediaType: 'text/csv' }] },
  } }} actions={{ ...createSpaceActions(store), confirmOperation, dismissConfirmation }} t={t} />)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(agent.name)).toBeTruthy()
  expect(within(dialog).getByText('Measurement folder')).toBeTruthy()
  expect(within(dialog).getByText(en['execution.newSession'])).toBeTruthy()
  expect(within(dialog).getByRole('region', { name: en['execution.instruction'] }).textContent).toContain('Retain the source.')
  expect(within(dialog).getByRole('region', { name: en['execution.inputs'] }).textContent).toContain('readings.csv')
  fireEvent.click(within(dialog).getByRole('button', { name: en['confirm.apply'] }))
  expect(confirmOperation).toHaveBeenCalledOnce()
  fireEvent.click(within(dialog).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  expect(dismissConfirmation).toHaveBeenCalledOnce()
})

it('lists reviewed page access and a command, and holds confirmation while it works or after it is refused', async () => {
  const { store, agent, sourceId } = await fixture()
  await store.refresh()
  const actions = { ...createSpaceActions(store), confirmOperation: vi.fn(async () => {}), dismissConfirmation: vi.fn(async () => {}) }
  const state = store.getSnapshot()
  const page = state.snapshot!.pages.find(item => item.id === sourceId)!
  const review = { title: 'Publish measurements', agentId: 'departed-agent', agentName: 'Departed analyst', instruction: 'Publish.',
    sessionId: 'continued-session', command: { command: 'pnpm run report' }, executionRoot: null,
    pageAccess: { readable: [{ pageId: sourceId, title: 'Readable source' }], writable: [] },
    inputs: [{ pageId: 'external', revisionId: 'external-input', title: 'Reference site', mediaType: 'text/uri-list' },
      { pageId: sourceId, revisionId: 'none', title: 'Plain notes', mediaType: 'text/plain' }] }
  const confirmation = { kind: 'run', previewId: 'review', targetId: sourceId, level: 'interact', pinRevisionId: null,
    expiresAt: null, review }
  const screenWith = (extra: object) => ({ ...state, avatars: {},
    snapshot: { ...state.snapshot!, agents: [{ ...agent, id: 'departed-agent', avatar: { kind: 'image', blobId: 'portrait' } }],
      pages: [...state.snapshot!.pages, { ...page, id: 'external', bodyKind: 'external' }] },
    confirmation: { ...confirmation, ...extra } }) as object as Parameters<typeof SpaceTaskExecution>[0]['screen']
  const view = render(<SpaceTaskExecution screen={screenWith({ pending: true })} actions={actions} t={t} />)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(en['execution.continueSession'])).toBeTruthy()
  expect(within(dialog).queryByText(en['execution.root'])).toBeNull()
  expect(within(dialog).getByRole('region', { name: en['execution.agentReads'] }).textContent).toContain('Readable source')
  expect(within(dialog).getByRole('region', { name: en['execution.agentWrites'] }).textContent).toContain('0')
  expect(within(dialog).getByRole('region', { name: en['execution.command'] }).textContent).toContain('pnpm run report')
  expect(within(dialog).getByRole('status').textContent).toContain(en['confirm.working'])
  expect(within(dialog).getByRole('button', { name: en['confirm.working'] }).hasAttribute('disabled')).toBe(true)
  view.rerender(<SpaceTaskExecution screen={screenWith({ error: 'The Host refused this run', issue: 'unsaved' })} actions={actions} t={t} />)
  expect(within(dialog).getAllByRole('alert').map(item => item.textContent)).toEqual([expect.stringContaining(en['space.actionError']), en['record.unsaved']])
  expect(within(dialog).getAllByRole('alert').every(item => item.querySelector('button') === null)).toBe(true)
  expect(within(dialog).getByRole('button', { name: en['confirm.apply'] }).hasAttribute('disabled')).toBe(true)
  view.rerender(<SpaceTaskExecution screen={screenWith({ error: "run '11111111-1111-4111-8111-111111111111' failed" })} actions={actions} t={t} />)
  expect(within(dialog).getByRole('alert').textContent).toContain(en['space.actionError'])
  view.rerender(<SpaceTaskExecution screen={screenWith({ issue: 'record.unsaved', review: { ...review, pageAccess: undefined, inputs: [],
    agentId: 'unknown', command: null } })} actions={actions} t={t} />)
  expect(within(dialog).getByText(en['execution.rootTask'])).toBeTruthy()
  expect(within(dialog).getByRole('region', { name: en['execution.inputs'] }).textContent).toContain(en['teams.none'])
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(actions.dismissConfirmation).toHaveBeenCalled()
  view.rerender(<SpaceTaskExecution screen={{ ...state, confirmation: null }} actions={actions} t={t} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps accepted task history distinct from submitted work and supports keyboard tabs and page navigation', async () => {
  const { host, store, spaceId, agent } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Accepted measurement review', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
  await host.space.transitionTask(created.page.id, 'queued', 'owner')
  const { run } = await host.space.startRun({ taskPageId: created.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await host.space.registerRunArtifacts(run.id, 'owner', [{ kind: 'page', pageId: created.page.id,
    revisionId: created.revision.id, version: '1', evidence: 'Retained measurement report checked independently' }])
  await host.space.submitRun(run.id, null)
  await host.space.acceptRun(run.id, 'owner', 'Measurements checked')
  await store.refresh()
  const state = store.getSnapshot()
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  // This component only requests the team protocol; the ledger supplies the projected task.
  const useResource = (() => ({ status: 'live', value: { kind: 'task', value: task }, failure: undefined })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  const openPage = vi.fn()
  const onClose = vi.fn()
  render(<SpaceTaskPeek taskId={created.page.id} screen={state} actions={createSpaceActions(store)} t={t}
    useResource={useResource} openPage={openPage} openSession={vi.fn()} openContentReference={vi.fn()} onClose={onClose}
    requestNativeReview={async () => { throw new Error('accepted work does not request another review') }}
    humanTask={async () => { throw new Error('AI work does not use human actions') }} />)
  expect(screen.getByText(agent.name)).toBeTruthy()
  expect(within(screen.getByRole('tabpanel')).getByText(en['teams.acceptance.selectedAccepted'])).toBeTruthy()
  expect(screen.queryByText(en['agent.workspace.phase.submitted'])).toBeNull()
  const overview = screen.getByRole('tab', { name: en['teams.tab.overview'] })
  fireEvent.keyDown(overview, { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: en['teams.tab.execution'] }).getAttribute('aria-selected')).toBe('true')
  expect(within(screen.getByRole('tabpanel')).getByText(en['run.accepted'])).toBeTruthy()
  expect(screen.queryByText(en['agent.workspace.phase.submitted'])).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.openPage'] }))
  expect(openPage).toHaveBeenCalledWith(created.page.id)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
  await host.space.appendRevision(created.page.id, created.revision.id, { text: 'Revised measurements' })
  await store.refresh()
  const changed = store.getSnapshot()
  const staleTask = teamTasks(changed.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  const staleResource = (() => ({ status: 'live', value: { kind: 'task', value: staleTask }, failure: undefined })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  cleanup()
  render(<SpaceTaskPeek taskId={created.page.id} screen={changed} actions={createSpaceActions(store)} t={t}
    useResource={staleResource} openPage={openPage} openSession={vi.fn()} openContentReference={vi.fn()} onClose={onClose}
    requestNativeReview={async () => { throw new Error('a newer working copy does not re-review the selected accepted evidence') }}
    humanTask={async () => { throw new Error('AI work does not use human actions') }} />)
  expect(staleTask.status).toBe('done')
  expect(within(screen.getByRole('tabpanel')).getByText(en['teams.acceptance.workingChanged'])).toBeTruthy()
  expect(screen.queryByText(en['teams.acceptance.artifact_changed'])).toBeNull()
})

it('offers independent AI review first and keeps manual task acceptance collapsed', async () => {
  const { host, store, spaceId, agent } = await fixture()
  const reviewer = await host.space.upsertAgent({ spaceId, name: 'Independent reviewer', duty: '', instructions: '',
    modelId: 'fixture/model', toolPreset: 'workspace-write', mayOwnTasks: false, avatar: { kind: 'monogram' } })
  const created = await host.space.createPage({ spaceId, title: 'Submitted measurements', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
  await host.space.transitionTask(created.page.id, 'queued', 'owner')
  const started = await host.space.startRun({ taskPageId: created.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write' })
  await host.space.submitRun(started.run.id, null)
  await store.refresh()
  const state = store.getSnapshot()
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
  const useResource = ((address: string) => ({ status: 'live', value: address.includes('/review?')
    ? { kind: 'review', value: { taskId: task.id, submitted: true, automatic: null, reviewerIds: [reviewer.id], items: [] } }
    : { kind: 'task', value: task } })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
  const requestNativeReview = vi.fn(async (_request: Parameters<Parameters<typeof SpaceTaskPeek>[0]['requestNativeReview']>[0]) => {})
  const accept = vi.fn(async () => true)
  render(<SpaceTaskPeek taskId={task.id} screen={state} actions={{ ...createSpaceActions(store), accept }} t={t}
    useResource={useResource} openPage={vi.fn()} openSession={vi.fn()} openContentReference={vi.fn()} onClose={vi.fn()}
    requestNativeReview={requestNativeReview} humanTask={async () => { throw new Error('AI tasks do not use human status actions') }} />)
  expect(screen.getByRole('region', { name: en['native.review'] })).toBeTruthy()
  const manual = screen.getByText(en['native.manualAcceptance']).closest('details')
  expect(manual?.hasAttribute('open')).toBe(false)
  expect(screen.getByRole('button', { name: en['native.requestReview'] }).closest('details')?.hasAttribute('open')).toBe(false)
  fireEvent.click(screen.getByText(en['native.adjustReview']))
  fireEvent.click(screen.getByRole('button', { name: en['native.requestReview'] }))
  const requested: unknown = requestNativeReview.mock.calls[0]?.[0]
  expect(requested).toMatchObject({ taskId: task.id, reviewerAgentId: reviewer.id })
  expect(accept).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText(en['native.manualAcceptance']))
  fireEvent.change(screen.getByRole('textbox', { name: en['run.basis'] }), { target: { value: 'Manually checked the retained measurements.' } })
  fireEvent.click(screen.getByRole('button', { name: en['run.accept'] }))
  expect(accept).toHaveBeenCalledWith('Manually checked the retained measurements.', task.id, started.run.id)
})

it('keeps real run progress and submission next to the Work review actions', async () => {
  const { host, store, spaceId, agent } = await fixture()
  const created = await host.space.createPage({ spaceId, title: 'Work submission', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: 'Recalculate the result', assigneeAgentId: agent.id, actorId: 'owner' })
  await host.space.transitionTask(created.page.id, 'queued', 'owner')
  const { run } = await host.space.startRun({ taskPageId: created.page.id, ownerPrincipalId: agent.id,
    actorId: 'owner', readablePageIds: [], toolPreset: 'workspace-write', hold: true })
  await host.space.attachRunSession(run.id, 'work-run-metrics-fixture')
  await host.space.activateRun(run.id)
  await store.refresh()

  const accept = vi.fn(async () => true)
  const transition = vi.fn(async () => {})
  const renderPeek = (denyMetrics = false) => {
    const state = store.getSnapshot()
    const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === created.page.id)!
    const useResource = ((address: string) => ({ status: 'live', value: address.includes('/task-run-metrics?')
      ? { kind: 'task-run-metrics', value: denyMetrics ? null : { startedSteps: 1, completedSteps: 0, tokens: null, costUsd: null,
        latestStep: { turn: 1, step: 1, startedAt: Date.now(), elapsedMs: null } } }
      : { kind: 'task', value: task } })) as Parameters<typeof SpaceTaskPeek>[0]['useResource']
    return <SpaceTaskPeek taskId={task.id} screen={state} workLayout initialTab="execution"
      actions={{ ...createSpaceActions(store), accept, transition }} t={t}
      useResource={useResource} openPage={vi.fn()} openSession={vi.fn()} openContentReference={vi.fn()}
      onClose={vi.fn()} requestNativeReview={vi.fn()} humanTask={vi.fn()} />
  }
  const { rerender } = render(renderPeek())
  expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false)
  expect(screen.getByText(en['work.task.runSteps'])).toBeTruthy()
  const activity = screen.getByRole('list', { name: en['work.task.runActivity'] })
  expect(within(activity).getByText(en['teams.timeline.started'])).toBeTruthy()
  expect(within(activity).getByText(en['work.task.runStepStarted'])).toBeTruthy()
  expect(within(activity).queryByText(en['work.task.runStepFinished'])).toBeNull()
  rerender(renderPeek(true))
  expect(screen.queryByRole('list', { name: en['work.task.runActivity'] })).toBeNull()
  expect(screen.queryByText(en['work.task.runCost'])).toBeNull()
  expect(screen.queryByRole('button', { name: en['work.task.acceptAndComplete'] })).toBeNull()

  await host.space.submitRun(run.id, null)
  await store.refresh()
  rerender(renderPeek())
  expect(screen.getByRole('progressbar').getAttribute('value')).toBe('1')
  const panel = screen.getByRole('tabpanel', { name: en['work.page.taskPlanRun'] })
  const approve = within(panel).getByRole('button', { name: en['work.task.acceptAndComplete'] })
  expect((approve as HTMLButtonElement).disabled).toBe(true)
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: en['work.task.requestChanges'] })) })
  expect(transition).toHaveBeenCalledWith(created.page.id, 'rework')
})
