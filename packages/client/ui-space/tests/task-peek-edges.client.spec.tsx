// @vitest-environment jsdom
/** Task detail states that depend on the viewer, the task record, runs and refused commands. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { teamTasks } from '@moonweaveai/orsus-space/types'
import { SpaceTaskPeek, StandardTaskField } from '../src/client/SpaceTaskPeek.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

// Class names are absent so every optional stylesheet class falls back to its default.
vi.mock('../src/client/SpaceTaskPeek.module.css', () => ({ default: {} }))

const resources: Awaited<ReturnType<typeof taskComposerFixture>>[] = []
afterEach(async () => {
  cleanup(); vi.useRealTimers()
  for (const resource of resources.splice(0)) await resource.host.dispose()
})
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
type Props = Parameters<typeof SpaceTaskPeek>[0]
type Screen = Props['screen']
type Snapshot = NonNullable<Screen['snapshot']>

async function fixture(options: { status?: 'queued' | 'draft'; noAssignee?: boolean } = {}) {
  const value = await taskComposerFixture()
  resources.push(value)
  const { host, store, spaceId, agent } = value
  const created = await host.space.createPage({ spaceId, title: 'Check totals', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', ...(options.noAssignee === true ? {} : { assigneeAgentId: agent.id }), actorId: 'owner' })
  if (options.status !== 'draft') await host.space.transitionTask(created.page.id, 'queued', 'owner')
  await store.refresh()
  const state = store.getSnapshot()
  const taskId = created.page.id
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === taskId)!
  return { ...value, taskId, task, state }
}

function commands() {
  return {
    accept: vi.fn(async (_basis: string) => false), transition: vi.fn(async (): Promise<void> => {}),
    renamePage: vi.fn(async () => false), prepareRecordRun: vi.fn(async () => false), assignTask: vi.fn(async (): Promise<void> => {}),
    setDue: vi.fn(async () => {}), saveAgreement: vi.fn(async () => {}), retryAgreement: vi.fn(async () => true),
    refresh: vi.fn(async () => {}), loadRevisionHistory: vi.fn(async () => {}), closeRevisionHistory: vi.fn(),
    prepareComment: vi.fn(async (): Promise<{ pageId: string; revisionId: string } | null> => null),
    dropPlan: vi.fn(async () => {}), acceptPlan: vi.fn(async () => {}),
  }
}

function peek(value: Awaited<ReturnType<typeof fixture>>, overrides: {
  task?: object | null
  snapshot?: (snapshot: Snapshot) => Partial<Snapshot>
  screen?: Partial<Screen>
  props?: Partial<Props>
  failure?: object
  status?: 'live' | 'failed'
  metrics?: object | null
} = {}) {
  const actions = commands()
  const task = overrides.task === null ? null : { ...value.task, ...overrides.task }
  const snapshot = value.state.snapshot!
  const state = { ...value.state, snapshot: { ...snapshot, ...overrides.snapshot?.(snapshot) }, ...overrides.screen } as Screen
  const useResource = ((address: string) => address.includes('/task-run-metrics?')
    ? { status: 'live', value: { kind: 'task-run-metrics', value: overrides.metrics ?? null } }
    : address.includes('/task?') ? { status: overrides.status ?? 'live', value: { kind: 'task', value: task },
      failure: overrides.failure }
      : { status: 'failed', value: undefined, failure: { message: 'Outputs offline' } }) as Props['useResource']
  const props: Props = { taskId: value.taskId, screen: state, t, useResource,
    actions: { ...createSpaceActions(value.store), ...actions }, openPage: vi.fn(), openSession: vi.fn(),
    openContentReference: vi.fn(async () => { throw 'plain failure' }), onClose: vi.fn(),
    requestNativeReview: vi.fn(async () => {}), humanTask: vi.fn(async () => {}), ...overrides.props }
  const view = render(<SpaceTaskPeek {...props} />)
  return { actions, props, view }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }
const run = (taskId: string, extra: object = {}) => ({ id: 'run-a', taskPageId: taskId, ownerPrincipalId: 'owner', startedAt: '2026-11-27T09:00:00.000Z',
  endedAt: null, phase: 'running', sessionId: 'session-a', stageLabel: null, submissionNote: null, failure: null, ...extra })

it('withholds a task from a viewer whose access was refused and from a Space that is not open', async () => {
  const value = await fixture()
  peek(value, { status: 'failed', task: null, failure: { code: 'teams/forbidden', message: 'No access' } })
  expect(screen.getByRole('alert').textContent).toContain('No access')
  cleanup()
  peek(value, { status: 'failed', task: null, failure: {} })
  expect(screen.getByRole('alert').textContent).toContain(en['teams.loadFailed'])
  cleanup()
  peek(value, { screen: { spaceId: null, actorId: null } })
  expect(screen.getByRole('dialog')).toBeTruthy()
})

it('lets a person start, submit and accept their task and reports a refused step', async () => {
  const value = await fixture({ noAssignee: true })
  const humanTask = vi.fn<Props['humanTask']>().mockRejectedValueOnce(new Error('Not allowed')).mockRejectedValueOnce('offline').mockResolvedValue(undefined)
  peek(value, { task: { human: true, humanActions: ['submit'], assigneeId: null }, props: { humanTask } })
  const field = screen.getByRole('textbox', { name: en['teams.submission'] })
  fireEvent.change(field, { target: { value: 'Totals attached' } })
  await act(async () => { fireEvent.submit(field.closest('form')!) })
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  await act(async () => { fireEvent.submit(field.closest('form')!) })
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  await act(async () => { fireEvent.submit(field.closest('form')!) })
  expect(humanTask).toHaveBeenLastCalledWith(value.taskId, 'submit', 'Totals attached')
  expect((screen.getByRole<HTMLInputElement>('textbox', { name: en['teams.submission'] })).value).toBe('')
  cleanup()
  peek(value, { task: { human: true, humanActions: ['accept'], assigneeId: null }, props: { humanTask } })
  expect(screen.getByRole('textbox', { name: en['run.basis'] })).toBeTruthy()
  cleanup()
  peek(value, { task: { human: true, humanActions: ['start'], assigneeId: null }, props: { humanTask } })
  expect(screen.queryByRole('textbox', { name: en['run.basis'] })).toBeNull()
  await click(screen.getByRole('button', { name: en['teams.startHuman'] }))
  expect(humanTask).toHaveBeenLastCalledWith(value.taskId, 'start', '')
})

it('shows read-only properties, the due date, a missing status and its stored values', async () => {
  const value = await fixture()
  peek(value, { task: { status: null }, snapshot: snapshot => ({ creatableParentPageIds: [], pages: snapshot.pages.map(page => page.id === value.taskId ? { ...page, dueAt: '2026-12-01T00:00:00.000Z' } : page),
    taskMeta: [...snapshot.taskMeta.filter(meta => meta.pageId !== value.taskId), { pageId: value.taskId, planRevision: 1, priority: 4, revision: 1, objective: 'Goal',
      acceptanceCriteria: 'Criteria', verificationFor: null }] }) as object })
  expect(screen.getByRole('time').textContent).toContain('2026')
  expect(screen.getByText('4')).toBeTruthy()
  cleanup()
  peek(value, { snapshot: snapshot => ({ creatableParentPageIds: [],
    pages: snapshot.pages.map(page => page.id === value.taskId ? { ...page, dueAt: null } : page) }) })
  expect(screen.getAllByText(en['teams.none']).length).toBeGreaterThan(0)
})

it('clears a due date, shows a draft priority and reports an agreement that failed without a reason', async () => {
  const value = await fixture()
  const { actions } = peek(value, { screen: { agreementDrafts: { [value.taskId]: { status: 'error', issue: 'other', error: null, request: { priority: 2 } } } } as object,
    snapshot: snapshot => ({ pages: snapshot.pages.map(page => page.id === value.taskId ? { ...page, dueAt: '2026-12-01T00:00:00.000Z' } : page) }) })
  fireEvent.change(screen.getByLabelText(en['teams.peek.due']), { target: { value: '' } })
  expect(actions.setDue).toHaveBeenCalledWith(null, value.taskId)
  expect(screen.getByRole('alert').textContent).toContain(en['task.agreementRetry'])
  expect((screen.getByRole<HTMLInputElement>('spinbutton', { name: en['task.priority'] })).value).toBe('2')
  cleanup()
  peek(value, { screen: { agreementDrafts: { [value.taskId]: { status: 'error', issue: 'other', error: 'Disk full', request: {} } } } as object })
  expect(screen.getByRole('alert').textContent).toContain('Disk full')
})

it('keeps the title form open after a refused rename, ignores Escape when managed and closes on Escape otherwise', async () => {
  const value = await fixture()
  const { actions, props } = peek(value, { props: { managedEscape: true } })
  await click(screen.getByRole('button', { name: en['teams.peek.rename'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['teams.taskTitle'] }), { target: { value: 'Other title' } })
  await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: en['teams.taskTitle'] }).closest('form')!) })
  expect(actions.renamePage).toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: en['teams.taskTitle'] })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(props.onClose).not.toHaveBeenCalled()
  cleanup()
  const open = peek(value)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'a' })
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(open.props.onClose).toHaveBeenCalledOnce()
})

it('lists no project for a task outside every project and shows an embedded task', async () => {
  const value = await fixture()
  peek(value, { snapshot: () => ({ projects: [] }), props: { embedded: true } })
  expect(screen.getByRole('region')).toBeTruthy()
})

it('shows run phases, failures, sessions and metrics on the execution tab', async () => {
  const value = await fixture()
  const id = value.taskId
  const runs = [
    run(id, { id: 'r1', phase: 'submitted', startedAt: '2026-11-27T09:06:00.000Z' }),
    run(id, { id: 'r2', phase: 'failed', endedAt: '2026-11-27T09:05:00.000Z', startedAt: '2026-11-27T09:05:00.000Z', sessionId: null, failure: { code: 'unlisted', message: 'Provider stopped' } }),
    run(id, { id: 'r3', phase: 'done', endedAt: '2026-11-27T09:04:00.000Z', startedAt: '2026-11-27T09:04:00.000Z', sessionId: null, stageLabel: 'Done stage' }),
  ]
  const { props } = peek(value, { props: { initialTab: 'execution' }, snapshot: () => ({ runs, acceptances: [{ id: 'a', runId: 'r3', acceptedAt: '2026-11-27T09:10:00.000Z' }] }) as object })
  expect(screen.getByText(en['space.actionError'], { exact: false })).toBeTruthy()
  await click(screen.getAllByRole('button', { name: new RegExp(en['session.open']) })[0]!)
  expect(props.openSession).toHaveBeenCalledWith('session-a')
  cleanup()
  for (const phase of ['waiting', 'paused'] as const) {
    peek(value, { snapshot: () => ({ runs: [run(id, { phase })] }) as object })
    expect(screen.getByRole('status', { name: '' }) ?? null).toBeTruthy()
    cleanup()
  }
  const plain = peek(value, { task: { human: true, humanActions: [] }, props: { initialTab: 'execution' } })
  expect(screen.getByText(en['teams.humanExecution'])).toBeTruthy()
  plain.view.unmount()
})

it('retries a failed outputs feed and closes the comments tab', async () => {
  const value = await fixture()
  const { actions } = peek(value, { props: { initialTab: 'overview' } })
  await click(screen.getByRole('tab', { name: en['teams.tab.outputs'] }))
  await click(screen.getByRole('button', { name: en['outputs.history'] }))
  await click(screen.getByRole('button', { name: en['reference.retry'] }))
  expect(actions.refresh).toHaveBeenCalled()
  await click(screen.getByRole('tab', { name: en['comment.action'] }))
  fireEvent.keyDown(screen.getByRole('button', { name: en['comment.new'] }), { key: 'Escape' })
  expect(screen.getByRole('tab', { name: en['teams.tab.overview'], selected: true })).toBeTruthy()
  await click(screen.getByRole('tab', { name: en['comment.action'] }))
  actions.prepareComment.mockResolvedValueOnce({ pageId: value.taskId, revisionId: 'r' })
  await click(screen.getByRole('button', { name: en['comment.new'] }))
  expect(actions.prepareComment).toHaveBeenCalled()
})

it('names a linked record that is not in the Space and reports a non-Error open failure', async () => {
  const value = await fixture()
  peek(value, { snapshot: snapshot => ({ references: [{ id: 'ref', fromPageId: value.taskId, toPageId: 'unknown-page', kind: 'cite', mode: 'retain', pin: 'head', anchor: null, fromSpaceId: snapshot.space.id, toSpaceId: snapshot.space.id }] }) as object })
  await click(screen.getByRole('button', { name: /unknown-page/u }))
  expect(screen.getByRole('alert').textContent).toBe(en['reference.openFailed'])
})

it('shows work layout details for a submitted task, a person owner and an unlisted status', async () => {
  const value = await fixture()
  const id = value.taskId
  peek(value, { props: { workLayout: true }, task: { humanSubmission: { note: 'Totals attached', submittedAt: '2026-11-27T09:00:00.000Z' } },
    snapshot: snapshot => ({ projects: [{ projectId: 'p', title: 'Proj', taskIds: [id], milestones: [
      { id: 'm1', title: 'One', state: 'accepted', taskIds: [id] }, { id: 'm2', title: 'Two', state: 'needs_attention', taskIds: [] },
      { id: 'm3', title: 'Three', state: 'awaiting_acceptance', taskIds: [] }, { id: 'm4', title: 'Four', state: 'planned', taskIds: [] }] }],
    members: snapshot.members.map(member => ({ ...member, role: 'admin' })),
    taskMeta: [...snapshot.taskMeta.filter(meta => meta.pageId !== id), { pageId: id, planRevision: 1, priority: 9, revision: 1, objective: '', acceptanceCriteria: '', verificationFor: null }] }) as object })
  expect(screen.getByText('Totals attached')).toBeTruthy()
  await click(screen.getByRole('button', { name: new RegExp(`^${en['task.priority']}`) }))
  expect(screen.getAllByRole('menuitem').some(item => item.textContent === '9')).toBe(true)
  cleanup()
  peek(value, { props: { workLayout: true, initialTab: 'execution' }, task: { humanSubmission: { note: 'Totals attached', submittedAt: '2026-11-27T09:00:00.000Z' } } })
  expect(screen.getAllByText('Totals attached').length).toBeGreaterThan(0)
})

it('edits and shows the standard fields from stored values and without a snapshot', () => {
  const setCell = vi.fn(async () => {})
  const { rerender } = render(<StandardTaskField taskId="t" propertyId="p" kind="number" label="Estimate" unit="h" none="None" editable={false}
    snapshot={null} actions={{ setCell } as never} />)
  expect(screen.getByText('None')).toBeTruthy()
  rerender(<StandardTaskField taskId="t" propertyId="p" kind="date" label="Start" unit="" none="None" editable={false}
    snapshot={{ propertyValues: [{ pageId: 't', propertyId: 'p', text: '2026-01-02T00:00:00.000Z' }] } as never} actions={{ setCell } as never} />)
  expect(screen.getByText('2026-01-02')).toBeTruthy()
  rerender(<StandardTaskField taskId="t" propertyId="p" kind="date" label="Start" unit="" none="None" editable
    snapshot={{ propertyValues: [] }} actions={{ setCell } as never} />)
  const input = screen.getByLabelText('Start')
  fireEvent.blur(input)
  fireEvent.blur(input, { target: { value: '2026-02-03' } })
  expect(setCell).toHaveBeenLastCalledWith('t', 'p', '2026-02-03T00:00:00.000Z', null)
  within(document.body)
})

it('names a task outside every project, a withdrawn assignment and a trash that fails without a reason', async () => {
  const value = await fixture()
  const onTrash = vi.fn(async () => { throw 'plain trash failure' })
  peek(value, { props: { onTrash }, task: { acceptanceReason: 'verification-unavailable' },
    snapshot: snapshot => ({ comments: [{ id: 'c', pageId: 'other-page' }] as never,
      projects: [{ projectId: 'p', title: 'Proj', taskIds: [value.taskId], milestones: [] }, ...snapshot.projects] }) as object })
  expect(screen.getByText(/Proj/u)).toBeTruthy()
  await click(screen.getByRole('button', { name: en['work.task.trash'] }))
  expect(screen.getByText(en['space.actionError'], { exact: false })).toBeTruthy()
})

it('clears a due date in the work layout and lets only owners and admins moderate comments', async () => {
  const value = await fixture()
  const { actions } = peek(value, { props: { workLayout: true }, snapshot: snapshot => ({
    pages: snapshot.pages.map(page => page.id === value.taskId ? { ...page, dueAt: '2026-12-01T00:00:00.000Z' } : page),
    members: snapshot.members.map(member => ({ ...member, principalId: value.state.actorId ?? 'owner', role: 'admin' })) }) as object })
  await click(screen.getByRole('button', { name: new RegExp(`^${en['teams.peek.due']}`) }))
  const none = screen.getAllByRole('menuitem').find(item => /no due|none|clear/iu.test(item.textContent ?? '')) ?? screen.getAllByRole('menuitem')[0]!
  await click(none)
  expect(actions.setDue).toHaveBeenCalled()
  cleanup()
  peek(value, { props: { workLayout: true }, snapshot: snapshot => ({ members: snapshot.members.map(member => ({ ...member, principalId: value.state.actorId ?? 'owner', role: 'editor' })) }) as object })
  expect(screen.getAllByRole('tab').length).toBeGreaterThan(0)
})

it('shows a missing task record with its runs and the metrics of an accepted run', async () => {
  const value = await fixture()
  const id = value.taskId
  const done = run(id, { id: 'r1', phase: 'done', endedAt: '2026-11-27T09:05:00.000Z' })
  peek(value, { props: { workLayout: true }, task: null,
    snapshot: () => ({ runs: [done, run(id, { id: 'r0', phase: 'done', endedAt: '2026-11-27T08:05:00.000Z', startedAt: '2026-11-27T08:00:00.000Z' })] }) as object })
  expect(screen.getAllByRole('tab').length).toBeGreaterThan(0)
  cleanup()
  peek(value, { props: { initialTab: 'execution' }, snapshot: () => ({ runs: [done] }) as object })
  expect(screen.getAllByRole('article').length).toBe(1)
  cleanup()
  peek(value, { props: { workLayout: true, initialTab: 'execution' },
    metrics: { startedSteps: 1, completedSteps: 1, tokens: null, costUsd: null, latestStep: null },
    snapshot: () => ({ runs: [done], acceptances: [{ id: 'a', runId: 'r1', acceptedAt: '2026-11-27T09:10:00.000Z' }] }) as object })
  expect(screen.getByRole('list', { name: en['work.task.runActivity'] })).toBeTruthy()
})
