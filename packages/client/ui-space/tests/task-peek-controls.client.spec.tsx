// @vitest-environment jsdom
/** Task detail controls send one command each and keep a failed command's reason beside the task. */
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { teamTasks } from '@moonweaveai/orsus-space/types'
import { SpaceTaskPeek } from '../src/client/SpaceTaskPeek.tsx'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, zh, type SpaceKey } from '../src/client/locales.ts'
import { taskComposerFixture } from './space-api.ts'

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

async function fixture(options: { status?: 'queued' | 'draft' } = {}) {
  const value = await taskComposerFixture()
  resources.push(value)
  const { host, store, spaceId, agent, sourceId } = value
  const created = await host.space.createPage({ spaceId, title: 'Check totals', kind: 'task', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', assigneeAgentId: agent.id, actorId: 'owner' })
  if (options.status !== 'draft') await host.space.transitionTask(created.page.id, 'queued', 'owner')
  await host.space.writeReferences({ fromPageId: created.page.id, fromSpaceId: spaceId, actorId: 'owner', kind: 'cite', mode: 'retain',
    references: [{ toPageId: sourceId, toSpaceId: spaceId,
      pin: host.space.snapshot(spaceId).pages.find(page => page.id === sourceId)!.headRevisionId, anchor: null }] })
  await store.refresh()
  const state = store.getSnapshot()
  const taskId = created.page.id
  const task = teamTasks(state.snapshot!, new Date().toISOString(), true).find(item => item.id === taskId)!
  return { ...value, taskId, task, state }
}

function commands() {
  const done = vi.fn(async () => {})
  return {
    accept: vi.fn(async (_basis: string) => false), transition: vi.fn(async (): Promise<void> => {}),
    renamePage: vi.fn(async () => true), prepareRecordRun: vi.fn(async () => false), assignTask: vi.fn(async (): Promise<void> => {}),
    setDue: vi.fn(async () => {}), saveAgreement: vi.fn(async () => {}), retryAgreement: vi.fn(async () => true),
    refresh: vi.fn(async () => {}), loadRevisionHistory: vi.fn(async () => {}), closeRevisionHistory: vi.fn(),
    prepareComment: vi.fn(async () => null), dropPlan: done, acceptPlan: vi.fn(async () => {}),
  }
}

function peek(value: Awaited<ReturnType<typeof fixture>>, overrides: {
  task?: object
  snapshot?: (snapshot: Snapshot) => Partial<Snapshot>
  screen?: Partial<Screen>
  props?: Partial<Props>
  status?: 'live' | 'failed'
  metrics?: object | null
} = {}) {
  const actions = commands()
  const task = { ...value.task, ...overrides.task }
  const snapshot = value.state.snapshot!
  const state = { ...value.state, snapshot: { ...snapshot, ...overrides.snapshot?.(snapshot) }, ...overrides.screen } as Screen
  const useResource = ((address: string) => address.includes('/task-run-metrics?')
    ? { status: 'live', value: { kind: 'task-run-metrics', value: overrides.metrics ?? null } }
    : address.includes('/task?') ? { status: overrides.status ?? 'live', value: { kind: 'task', value: task },
      failure: overrides.status === 'failed' ? { message: 'Task feed offline' } : undefined }
      : { status: 'loading', value: undefined }) as Props['useResource']
  const props: Props = { taskId: value.taskId, screen: state, t, useResource,
    actions: { ...createSpaceActions(value.store), ...actions }, openPage: vi.fn(), openSession: vi.fn(),
    openContentReference: vi.fn(async () => { throw new Error('The linked record moved') }), onClose: vi.fn(),
    requestNativeReview: vi.fn(async () => {}), humanTask: vi.fn(async () => {}), ...overrides.props }
  const view = render(<SpaceTaskPeek {...props} />)
  return { actions, props, view, rerender: (next: Partial<Props>) => { view.rerender(<SpaceTaskPeek {...props} {...next} />) } }
}
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }
const choose = async (label: string, option: string | RegExp): Promise<void> => {
  await click(screen.getByRole('button', { name: new RegExp(`^${label}`) }))
  await click(screen.getByRole('menuitem', { name: option }))
}

it('renames, schedules, prioritizes, and starts a queued task from the team preview', async () => {
  const value = await fixture()
  const onTrash = vi.fn(async () => { throw new Error('The task is still referenced') })
  const { actions, props } = peek(value, { props: { onTrash } })
  await click(screen.getByRole('button', { name: en['teams.peek.rename'] }))
  await click(screen.getByRole('button', { name: en['confirm.cancel'] }))
  await click(screen.getByRole('button', { name: en['teams.peek.rename'] }))
  fireEvent.change(screen.getByRole('textbox', { name: en['teams.taskTitle'] }), { target: { value: ' ' } })
  fireEvent.submit(screen.getByRole('textbox', { name: en['teams.taskTitle'] }).closest('form')!)
  expect(actions.renamePage).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: en['teams.taskTitle'] }), { target: { value: ' Audit totals ' } })
  await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: en['teams.taskTitle'] }).closest('form')!) })
  expect(actions.renamePage).toHaveBeenCalledWith(value.taskId, 'Audit totals', 'Check totals')
  expect(screen.queryByRole('textbox', { name: en['teams.taskTitle'] })).toBeNull()
  const due = screen.getByLabelText(en['teams.peek.due'])
  fireEvent.change(due, { target: { value: '2026-12-01' } })
  expect(actions.setDue).toHaveBeenLastCalledWith('2026-12-01T00:00:00.000Z', value.taskId)
  const priority = screen.getByRole('spinbutton', { name: en['task.priority'] })
  fireEvent.blur(priority, { target: { value: '3' } })
  expect(actions.saveAgreement).toHaveBeenLastCalledWith({ priority: 3 }, expect.any(Number), value.taskId, { priority: null })
  fireEvent.blur(priority, { target: { value: '1.5' } })
  fireEvent.blur(priority, { target: { value: '' } })
  expect(actions.saveAgreement).toHaveBeenCalledTimes(1)
  await click(screen.getByRole('button', { name: en['run.start'] }))
  expect(actions.prepareRecordRun).toHaveBeenCalledWith(value.taskId)
  expect(screen.getByText(en['record.unsaved'])).toBeTruthy()
  await click(screen.getByRole('button', { name: en['work.task.trash'] }))
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  await click(screen.getByRole('button', { name: new RegExp('Private source') }))
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  expect(props.onClose).not.toHaveBeenCalled()
  await click(screen.getByRole('tab', { name: en['comment.action'] }))
  await click(screen.getByRole('button', { name: en['comment.new'] }))
  expect(actions.prepareComment).toHaveBeenCalledWith(value.taskId, expect.any(String))
  await click(screen.getByRole('tab', { name: en['teams.tab.outputs'] }))
  await click(screen.getByRole('tab', { name: en['teams.peek.activity'] }))
  expect(screen.getByRole('heading', { name: en['teams.section.timeline'] })).toBeTruthy()
  expect(actions.loadRevisionHistory).not.toHaveBeenCalled()
})

it('retries a failed task feed and a conflicting agreement save', async () => {
  const value = await fixture()
  const { actions } = peek(value, { status: 'failed', screen: { agreementDrafts: {
    [value.taskId]: { status: 'error', issue: 'conflict', error: null, request: {} },
  } as object as Screen['agreementDrafts'] } })
  const alerts = screen.getAllByRole('alert')
  expect(alerts[0]?.textContent).toContain('Task feed offline')
  expect(alerts[1]?.textContent).toContain(en['task.agreementConflict'])
  for (const alert of alerts) await click(within(alert).getByRole('button', { name: en['editor.retry'] }))
  expect(actions.refresh).toHaveBeenCalledOnce()
  expect(actions.retryAgreement).toHaveBeenCalledWith(value.taskId)
})

it('edits Work assignment, schedule, priority, and description and reports a refused assignment', async () => {
  const value = await fixture()
  const { actions } = peek(value, { props: { workLayout: true } })
  actions.assignTask.mockRejectedValueOnce(new Error('The member left'))
  await choose(en['task.assignee'], en['work.page.unassigned'])
  expect(actions.assignTask).toHaveBeenCalledWith(value.taskId, null)
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  actions.assignTask.mockRejectedValueOnce('offline')
  await choose(en['task.assignee'], en['work.page.unassigned'])
  expect(screen.getByRole('alert').textContent).toBe(en['teams.saveFailed'])
  await choose(en['task.assignee'], 'Reviewer')
  expect(actions.assignTask).toHaveBeenCalledTimes(2)
  await click(screen.getByRole('button', { name: new RegExp(`^${en['teams.peek.due']}`) }))
  await click(screen.getAllByRole('menuitem')[1]!)
  expect(actions.setDue).toHaveBeenCalledWith(expect.anything(), value.taskId)
  await choose(en['task.priority'], en['work.page.priority.2'])
  expect(actions.saveAgreement).toHaveBeenLastCalledWith({ priority: 2 }, expect.any(Number), value.taskId, { priority: null })
  await choose(en['task.priority'], en['work.page.priority.0'])
  expect(actions.saveAgreement).toHaveBeenCalledTimes(1)
  const description = screen.getByRole('textbox', { name: en['work.page.taskDescription'] })
  fireEvent.blur(description)
  fireEvent.blur(description, { target: { value: ' Recalculate every total ' } })
  expect(actions.saveAgreement).toHaveBeenLastCalledWith({ objective: 'Recalculate every total' }, expect.any(Number), value.taskId,
    { objective: '' })
  await click(screen.getByRole('tab', { name: en['work.page.taskHistory'] }))
  expect(actions.loadRevisionHistory).toHaveBeenCalledWith(value.taskId)
  await click(screen.getByRole('tab', { name: en['work.page.taskHistory'] }))
  expect(actions.loadRevisionHistory).toHaveBeenCalledOnce()
})

it('closes loaded revision history when leaving it', async () => {
  const value = await fixture()
  const { actions } = peek(value, { props: { workLayout: true }, screen: { revisionHistory: {
    pageId: value.taskId, items: [], nextBeforeSequence: null, loading: false, error: null,
  } as object as NonNullable<Screen['revisionHistory']> } })
  await click(screen.getByRole('tab', { name: en['work.page.taskHistory'] }))
  await click(screen.getByRole('tab', { name: en['work.page.taskDetails'] }))
  expect(actions.closeRevisionHistory).toHaveBeenCalledOnce()
})

it('decides plan steps and pages older runs, each with its elapsed time and session', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2026-11-27T10:00:00.000Z'))
  const value = await fixture()
  const run = (index: number) => ({ id: `run-${index}`, taskPageId: value.taskId, ownerPrincipalId: value.agent.id,
    startedAt: `2026-11-27T09:0${6 - index}:00.000Z`, endedAt: index === 0 ? null : `2026-11-27T09:0${6 - index}:30.000Z`,
    phase: index === 0 ? 'running' : 'failed', sessionId: `session-${index}`, stageLabel: index === 0 ? 'Reading sources' : null,
    submissionNote: index === 1 ? 'Partial totals' : null,
    failure: index === 1 ? { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Too large' }
      : index === 2 ? { code: 'unlisted', message: 'Provider stopped' } : null })
  const item = (id: string, state: string) => ({ id, taskPageId: value.taskId, planRevision: 7, state, title: `Step ${id}`, orderKey: id })
  const { actions, props } = peek(value, { props: { workLayout: true, initialTab: 'execution' },
    snapshot: snapshot => ({
      runs: Array.from({ length: 6 }, (_, index) => run(index)),
      planItems: [item('b', 'accepted'), item('a', 'pending')],
      taskMeta: [...snapshot.taskMeta.filter(meta => meta.pageId !== value.taskId), { pageId: value.taskId, planRevision: 7, priority: null,
        revision: 1, objective: '', acceptanceCriteria: '', verificationFor: null }],
    }) as object,
    metrics: { startedSteps: 2, completedSteps: 1, tokens: 1, costUsd: 0.5,
      latestStep: { turn: 1, step: 2, startedAt: Date.parse('2026-11-27T09:59:00.000Z'), elapsedMs: 5_000 } } })
  const steps = screen.getByRole('region', { name: en['teams.milestones'] })
  expect(within(steps).getAllByRole('listitem').map(row => row.textContent?.startsWith('Step a'))).toEqual([true, false])
  await click(within(steps).getByRole('button', { name: en['plan.drop'] }))
  await click(within(steps).getByRole('button', { name: en['plan.accept'] }))
  expect(actions.dropPlan).toHaveBeenCalledWith('a')
  expect(actions.acceptPlan).toHaveBeenCalledWith('a')
  const elapsed = screen.getByText(t('work.task.runDuration', { duration: '54:00' }))
  await act(async () => { vi.advanceTimersByTime(1_000) })
  expect(elapsed.textContent).toBe(t('work.task.runDuration', { duration: '54:01' }))
  expect(screen.getByText(t('work.task.stepElapsed', { duration: '0:05' }))).toBeTruthy()
  expect(within(screen.getByRole('list', { name: en['work.task.runActivity'] }))
    .getByText(t('work.task.runStepFinished', { step: 2 }))).toBeTruthy()
  expect(screen.getByText(en['work.task.contextLimit'])).toBeTruthy()
  expect(screen.getByText('Partial totals')).toBeTruthy()
  expect(screen.getByText(en['space.actionError'], { exact: false })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: en['session.open'] })).toHaveLength(5)
  await click(screen.getByRole('button', { name: en['teams.more'] }))
  const opened = screen.getAllByRole('button', { name: en['session.open'] })
  expect(opened).toHaveLength(6)
  await click(opened[5]!)
  expect(props.openSession).toHaveBeenCalledWith('session-5')
  await click(screen.getByRole('tab', { name: en['work.page.taskDetails'] }))
  await click(screen.getByRole('button', { name: new RegExp(en['teams.peek.openRun']) }))
  expect(props.openSession).toHaveBeenLastCalledWith('session-0')
})

it('prepares a failed Work task for retry and reports a refused change', async () => {
  const value = await fixture()
  const failed = { id: 'failed-run', taskPageId: value.taskId, startedAt: '2026-11-27T09:00:00.000Z',
    endedAt: '2026-11-27T09:01:00.000Z', phase: 'failed', sessionId: null, stageLabel: null, submissionNote: null, failure: null }
  const { actions } = peek(value, { props: { workLayout: true, initialTab: 'execution' }, snapshot: snapshot => ({
    runs: [failed], pages: snapshot.pages.map(page => page.id === value.taskId ? { ...page, status: 'failed' } : page),
  }) as object })
  actions.transition.mockRejectedValueOnce(new Error('Another run started'))
  await click(screen.getByRole('button', { name: en['work.task.prepareRetry'] }))
  expect(actions.transition).toHaveBeenCalledWith(value.taskId, 'rework')
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  actions.transition.mockRejectedValueOnce('offline')
  await click(screen.getByRole('button', { name: en['work.task.prepareRetry'] }))
  expect(screen.getByRole('alert').textContent).toBe(en['teams.saveFailed'])
})

it('keeps the acceptance basis when manual acceptance is unavailable', async () => {
  const value = await fixture()
  const submitted = { id: 'submitted-run', taskPageId: value.taskId, startedAt: '2026-11-27T09:00:00.000Z',
    endedAt: null, phase: 'submitted', sessionId: null, stageLabel: null, submissionNote: null, failure: null }
  const { actions } = peek(value, { snapshot: () => ({ runs: [submitted] }) as object })
  await click(screen.getByText(en['native.manualAcceptance']))
  const basis = screen.getByRole('textbox', { name: en['run.basis'] })
  fireEvent.submit(basis.closest('form')!)
  expect(actions.accept).not.toHaveBeenCalled()
  fireEvent.change(basis, { target: { value: 'Totals match' } })
  await act(async () => { fireEvent.submit(basis.closest('form')!) })
  expect(screen.getByRole('alert').textContent).toBe(en['teams.peek.acceptanceUnavailable'])
  actions.accept.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { fireEvent.submit(basis.closest('form')!) })
  expect(screen.getByRole('alert').textContent).toBe(en['teams.peek.acceptanceUnavailable'])
  actions.accept.mockResolvedValueOnce(true)
  await act(async () => { fireEvent.submit(basis.closest('form')!) })
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: en['run.basis'] }).value).toBe('')
})

it('reports a refused human submission and clears the note once the Host accepts it', async () => {
  const value = await fixture()
  const humanTask = vi.fn<Props['humanTask']>(async () => { throw new Error('Submission window closed') })
  peek(value, { task: { human: true, humanActions: ['submit'] }, props: { humanTask } })
  const note = screen.getByRole('textbox', { name: en['teams.submission'] })
  fireEvent.change(note, { target: { value: 'Checked by hand' } })
  await act(async () => { fireEvent.submit(note.closest('form')!) })
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  humanTask.mockResolvedValueOnce(undefined)
  await act(async () => { fireEvent.submit(note.closest('form')!) })
  expect(humanTask).toHaveBeenLastCalledWith(value.taskId, 'submit', 'Checked by hand')
  expect((note as HTMLInputElement).value).toBe('')
})

it('offers member photos and an unlisted assignee, and reports store errors on every tab', async () => {
  const value = await fixture()
  const photo = 'data:image/png;base64,AAAA'
  peek(value, { props: { workLayout: true }, task: { assigneeId: 'departed-agent' }, screen: { error: 'Feed broke', avatars: { photo } },
    snapshot: snapshot => ({
      principals: [...snapshot.principals, { id: 'person-1', kind: 'human', displayName: 'Pat', avatar: { kind: 'image', blobId: 'photo' } }],
      members: [...snapshot.members, { principalId: 'person-1', status: 'active', role: 'editor', responsibility: '', roleDescription: '',
        collaboratorIds: [] }],
    }) as object })
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  await click(screen.getByRole('button', { name: new RegExp(`^${en['task.assignee']}`) }))
  expect(screen.getAllByRole('menuitem').some(item => item.textContent === en['teams.none'])).toBe(true)
  expect(document.querySelector(`[role="menuitem"] img[src="${photo}"]`)).not.toBeNull()
  cleanup()
  const finished = { id: 'run-1', taskPageId: value.taskId, ownerPrincipalId: value.agent.id, startedAt: '2026-11-27T09:00:00.000Z',
    endedAt: '2026-11-27T09:01:00.000Z', phase: 'failed', sessionId: 'session-1', stageLabel: null, submissionNote: null, failure: null }
  peek(value, { props: { workLayout: true, initialTab: 'execution' }, screen: { error: 'Feed broke' },
    snapshot: () => ({ runs: [finished] }) as object,
    metrics: { startedSteps: 1, completedSteps: 1, tokens: 2, costUsd: null, latestStep: null } })
  expect(screen.getByRole('alert').textContent).toContain(en['space.actionError'])
  expect(screen.getByText(t('work.task.runSteps.one', { started: 1, completed: 1 }))).toBeTruthy()
  expect(screen.getByText(t('work.task.runTokens', { count: '2' }))).toBeTruthy()
  cleanup()
  peek(value, { props: { workLayout: true, initialTab: 'execution' }, screen: { error: 'Feed broke' },
    snapshot: () => ({ runs: [finished] }) as object,
    metrics: { startedSteps: 0, completedSteps: 0, tokens: 2, costUsd: 0, latestStep: null } })
  expect(screen.getByText(t('work.task.runTokens', { count: '2' }))).toBeTruthy()
  expect(screen.queryByText(t('work.task.runSteps', { started: 0, completed: 0 }))).toBeNull()
  expect(screen.queryByText(/^Cost /)).toBeNull()
  cleanup()
  peek(value, { props: { workLayout: true, initialTab: 'execution' }, screen: { error: 'Feed broke' },
    snapshot: () => ({ runs: [finished] }) as object,
    metrics: { startedSteps: 1, completedSteps: 1, tokens: 2, costUsd: 0.5, latestStep: null } })
  expect(screen.getByText(t('work.task.runCost', { cost: '$0.5' }))).toBeTruthy()
  cleanup()
  peek(value, { props: { workLayout: true }, screen: { snapshot: null } })
  expect(screen.queryByRole('button', { name: new RegExp(`^${en['task.assignee']}`) })).toBeNull()
})

const directoryTask = { assigneeId: 'directory-runner' }
const withDirectoryAssignee = (taskId: string, status: string, runnable: boolean, pageStatus?: string) => (snapshot: Snapshot) => ({
  directoryAgents: [{ id: 'directory-runner', name: 'Directory runner', status, runnable }],
  pages: snapshot.pages.map(page => page.id === taskId
    ? { ...page, assigneeAgentId: 'directory-runner', ...(pageStatus === undefined ? {} : { status: pageStatus }) } : page),
}) as object

it('starts a task held by a runnable directory agent without any refusal notice', async () => {
  const value = await fixture()
  const { actions } = peek(value, { task: directoryTask, snapshot: withDirectoryAssignee(value.taskId, 'active', true) })
  await click(screen.getByRole('button', { name: en['run.start'] }))
  expect(actions.prepareRecordRun).toHaveBeenCalledWith(value.taskId)
  expect(screen.queryByText(en['run.directoryAgent.paused'])).toBeNull()
})

it.each([
  ['queued', 'paused', 'run.directoryAgent.paused'],
  ['failed', 'archived', 'run.directoryAgent.archived'],
  ['rework', 'retired', 'run.directoryAgent.unavailable'],
] as const)('explains why a %s task held by a %s directory agent cannot start', async (pageStatus, status, key) => {
  const value = await fixture()
  peek(value, { task: directoryTask, snapshot: withDirectoryAssignee(value.taskId, status, false, pageStatus) })
  expect(screen.getByText(en[key])).toBeTruthy()
  expect(screen.queryByRole('button', { name: en['run.start'] })).toBeNull()
})

it('keeps the refusal notice away from tasks that no run can restart', async () => {
  const value = await fixture()
  peek(value, { task: directoryTask, snapshot: withDirectoryAssignee(value.taskId, 'paused', false, 'done') })
  expect(screen.queryByText(en['run.directoryAgent.paused'])).toBeNull()
  cleanup()
  peek(value, { snapshot: withDirectoryAssignee(value.taskId, 'paused', false, 'queued'),
    task: { ...directoryTask, human: true, humanActions: [] } })
  expect(screen.queryByText(en['run.directoryAgent.paused'])).toBeNull()
  cleanup()
  const run = { id: 'run-open', taskPageId: value.taskId, ownerPrincipalId: 'directory-runner', startedAt: '2026-11-27T09:00:00.000Z',
    endedAt: null, phase: 'running', sessionId: null, stageLabel: null, submissionNote: null, failure: null }
  peek(value, { task: directoryTask, snapshot: snapshot => ({ ...withDirectoryAssignee(value.taskId, 'paused', false, 'queued')(snapshot), runs: [run] }) as object })
  expect(screen.queryByText(en['run.directoryAgent.paused'])).toBeNull()
})

it.each([['en', en], ['zh', zh]] as const)('shows the stage of an open run and explains a directory run that failed in %s', async (_name, table) => {
  const value = await fixture()
  const text = (key: SpaceKey, values?: Record<string, string | number>): string => {
    let copy: string = table[key]
    for (const [name, item] of Object.entries(values ?? {})) copy = copy.replaceAll(`{${name}}`, String(item))
    return copy
  }
  const base = { taskPageId: value.taskId, ownerPrincipalId: 'directory-runner', phase: 'failed', sessionId: null, submissionNote: null }
  const runs = [
    { ...base, id: 'run-interrupted', startedAt: '2026-11-27T09:03:00.000Z', endedAt: '2026-11-27T09:04:00.000Z', stageLabel: 'Drafting outline',
      assigneeSource: 'directory', failure: { code: 'directory-run-interrupted', message: 'raw interruption' } },
    { ...base, id: 'run-accepted', startedAt: '2026-11-27T09:02:00.000Z', endedAt: '2026-11-27T09:03:00.000Z', stageLabel: 'Accepted stage',
      assigneeSource: 'directory', failure: null },
    { ...base, id: 'run-plain', startedAt: '2026-11-27T09:01:00.000Z', endedAt: '2026-11-27T09:02:00.000Z', stageLabel: null,
      assigneeSource: 'directory', failure: { code: 'OTHER', message: 'raw plain failure' } },
  ]
  peek(value, { task: directoryTask, props: { workLayout: true, initialTab: 'execution', t: text },
    snapshot: () => ({ runs, acceptances: [{ runId: 'run-accepted', acceptedAt: '2026-11-27T09:03:30.000Z' }] }) as object })
  expect(screen.getByText('Drafting outline')).toBeTruthy()
  expect(screen.queryByText('Accepted stage')).toBeNull()
  expect(screen.getByText(table['run.failure.interrupted'])).toBeTruthy()
  expect(screen.getByText('raw interruption')).toBeTruthy()
  expect(screen.getByText(table['space.actionError'], { exact: false })).toBeTruthy()
})
