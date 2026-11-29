// @vitest-environment jsdom
/** SpacePage task home: ordering, selection, run controls, plan progress, run history and manual acceptance. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage } from '../src/client/SpacePage.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { disposeFixtures, fixture, patched, t } from './coverage-spacepage-c-fixture.tsx'

vi.mock('../src/client/SpaceDatabaseView.tsx', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/client/SpaceDatabaseView.tsx')>()
  return { ...original, SpaceDatabaseView: (props: Parameters<typeof original.SpaceDatabaseView>[0]) => <>
    <button type="button" onClick={() => { props.onButton('row', 'property') }}>stub-button</button>
    <button type="button" onClick={() => { props.onAddRow?.() }}>stub-add</button>
    <button type="button" onClick={() => { props.onOpen('gone') }}>stub-open-gone</button>
    <button type="button" onClick={() => { props.onOpen(props.queryRows?.at(-1)?.id ?? '') }}>stub-open-last</button>
    <ol>{props.queryRows?.map(row => <li key={row.id}>{row.title}</li>)}</ol>
  </> }
})

afterEach(async () => { cleanup(); await disposeFixtures() })

type Snapshot = NonNullable<SpaceScreen['snapshot']>

async function tasks(patch: (snapshot: Snapshot, ids: string[]) => Partial<Snapshot>, actorExtra: object = {}) {
  const f = await fixture()
  const ids: string[] = []
  for (const title of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
    const created = await f.host.space.createPage({ spaceId: f.spaceId, kind: 'task', status: 'queued', bodyKind: 'prose', mediaType: 'text/plain', title })
    ids.push(created.page.id)
  }
  const note = await f.host.space.createPage({ spaceId: f.spaceId, kind: 'content', title: 'Assigned note', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  ids.push(note.page.id)
  await f.store.refresh()
  const props = patched(f.props, screen => screen.snapshot === null ? screen : ({ ...screen, ...actorExtra,
    snapshot: { ...screen.snapshot, ...patch(screen.snapshot, ids) } }))
  await act(async () => { f.store.navigate('tasks') })
  return { f, ids, props }
}

it('orders tasks by update, creation, then id, forwards row events, and shows a placeholder for non-task records', async () => {
  const { f, ids, props } = await tasks((snapshot, [alpha, beta, gamma, delta, note]) => ({
    pages: snapshot.pages.map((page) => {
      if (page.id === alpha || page.id === beta) return { ...page, updatedAt: '2026-11-01T00:00:00Z', createdAt: '2026-10-01T00:00:00Z' }
      if (page.id === gamma) return { ...page, updatedAt: '2026-11-01T00:00:00Z', createdAt: '2026-10-02T00:00:00Z' }
      if (page.id === delta) return { ...page, updatedAt: '2026-10-30T00:00:00Z' }
      if (page.id === note) return { ...page, assigneeAgentId: 'someone', updatedAt: '2026-10-01T00:00:00Z' }
      return page
    }),
    members: [{ principalId: 'ghost', status: 'active' }, { principalId: 'left', status: 'removed' }] as never,
  }))
  const execute = vi.spyOn(f.actions, 'executePropertyButton').mockResolvedValue(undefined)
  const { container } = render(<SpacePage {...props} />)
  await screen.findByRole('button', { name: 'stub-button' })
  const order = [...container.querySelectorAll('li')].map(item => item.textContent)
  const tied = [['Alpha', ids[0]!], ['Beta', ids[1]!]].sort((a, b) => a[1]!.localeCompare(b[1]!)).map(entry => entry[0])
  expect(order).toEqual(['Gamma', ...tied, 'Delta', 'Assigned note'])
  expect(ids.length).toBe(5)
  const add = vi.spyOn(f.actions, 'addCollectionRow').mockResolvedValue(undefined)
  fireEvent.click(screen.getByRole('button', { name: 'stub-add' }))
  expect(add).toHaveBeenCalledWith(null, t('database.untitled'), undefined, 'task')
  fireEvent.click(screen.getByRole('button', { name: 'stub-button' }))
  expect(execute).toHaveBeenCalledWith('row', 'property')
  fireEvent.click(screen.getByRole('button', { name: 'stub-open-last' }))
  expect(await screen.findByText(t('execution.placeholder'))).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'stub-open-gone' }))
})

it('starts runs, shows refusals, progress, history and manual acceptance for the selected task', async () => {
  const { f, props } = await tasks((snapshot, [alpha]) => ({
    pages: snapshot.pages.map(page => page.id === alpha ? { ...page, assigneeAgentId: 'dir-agent', updatedAt: '2030-01-01T00:00:00Z', dueAt: '2026-12-01T00:00:00Z' } : page),
    directoryAgents: [{ id: 'dir-agent', name: 'Dir', status: 'paused', runnable: false }] as never,
    taskMeta: [{ pageId: alpha, revision: 1, objective: '', acceptanceCriteria: '', planRevision: 2, priority: null, budget: null, collaboratorIds: [],
      outputPageId: null, cancelReason: null, reopenReason: null, failedChecks: [] }] as never,
    planItems: [
      { id: 'i1', taskPageId: alpha, planRevision: 2, countable: true, state: 'accepted', weight: 2, title: 'a' },
      { id: 'i2', taskPageId: alpha, planRevision: 2, countable: true, state: 'open', weight: 2, title: 'b' },
      { id: 'i3', taskPageId: alpha, planRevision: 2, countable: true, state: 'dropped', weight: 5, title: 'c' },
      { id: 'i4', taskPageId: alpha, planRevision: 1, countable: true, state: 'accepted', weight: 9, title: 'd' },
    ] as never,
    runs: [
      { id: 'run-old', taskPageId: alpha, startedAt: '2026-11-01T00:00:00Z', endedAt: '2026-11-01T01:00:00Z', phase: 'accepted', sessionId: null },
      { id: 'run-live', taskPageId: alpha, startedAt: '2026-11-02T00:00:00Z', endedAt: null, phase: 'submitted', sessionId: 's-live' },
      { id: 'other', taskPageId: 'elsewhere', startedAt: '2026-11-03T00:00:00Z', endedAt: null, phase: 'running', sessionId: null },
    ] as never,
  }))
  const prepare = vi.spyOn(f.actions, 'prepareRecordRun').mockResolvedValueOnce(false).mockResolvedValue(true)
  const due = vi.spyOn(f.actions, 'setDue').mockResolvedValue(undefined)
  const accept = vi.spyOn(f.actions, 'accept').mockResolvedValue(true)
  const sessions: string[] = []
  const pages: string[] = []
  render(<SpacePage {...props} openSession={id => sessions.push(id)} openPage={id => pages.push(id)} />)
  const detail = within(await screen.findByRole('region', { name: t('home.taskInstructions') }))
  expect(detail.getByText(t('run.directoryAgent.paused'))).toBeTruthy()
  expect((detail.getByRole<HTMLButtonElement>('button', { name: t('run.start') })).disabled).toBe(true)
  expect(detail.getByRole('progressbar', { name: t('plan.progress', { ratio: 50 }) })).toBeTruthy()
  expect(detail.getByText(t('plan.count', { done: 2, total: 4 }))).toBeTruthy()
  const history = within(detail.getByRole('region', { name: t('run.history') }))
  fireEvent.click(history.getByRole('button', { name: t('session.open') }))
  expect(sessions).toEqual(['s-live'])
  expect(history.getAllByRole('button', { name: t('session.open') })).toHaveLength(1)
  fireEvent.change(detail.getByLabelText(t('due')), { target: { value: '2026-12-05' } })
  fireEvent.change(detail.getByLabelText(t('due')), { target: { value: '' } })
  expect(due.mock.calls.map(call => call[0])).toEqual(['2026-12-05T00:00:00.000Z', null])
  fireEvent.click(detail.getByText(t('native.manualAcceptance')))
  const basis = detail.getByRole('textbox', { name: t('run.basis') })
  const button = detail.getByRole('button', { name: t('run.accept') }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  fireEvent.change(basis, { target: { value: 'verified' } })
  fireEvent.click(button)
  expect(accept).toHaveBeenCalledWith('verified', expect.any(String))
  expect(prepare).not.toHaveBeenCalled()
  fireEvent.click(detail.getByRole('button', { name: t('home.openRecord') }))
  await waitFor(() => { expect(f.store.getSnapshot().pageId).not.toBeNull() })
})

it('starts a run for a runnable task and reports an unsaved record', async () => {
  const { f, props } = await tasks(() => ({}))
  const prepare = vi.spyOn(f.actions, 'prepareRecordRun').mockResolvedValueOnce(false).mockResolvedValue(true)
  render(<SpacePage {...props} />)
  const detail = within(await screen.findByRole('region', { name: t('home.taskInstructions') }))
  fireEvent.click(detail.getByRole('button', { name: t('run.start') }))
  expect(await detail.findByText(t('record.unsaved'))).toBeTruthy()
  fireEvent.click(detail.getByRole('button', { name: t('run.start') }))
  await waitFor(() => { expect(detail.queryByText(t('record.unsaved'))).toBeNull() })
  expect(prepare).toHaveBeenCalledTimes(2)
})

it('shows no task details without tasks, no list without a snapshot, and the failure reason of an agreement draft', async () => {
  const none = await tasks(snapshot => ({ pages: snapshot.pages.filter(page => page.kind !== 'task' && page.assigneeAgentId === null) }))
  const view = render(<SpacePage {...none.props} />)
  await screen.findByRole('button', { name: 'stub-button' })
  expect(screen.queryByRole('region', { name: t('home.taskInstructions') })).toBeNull()
  view.unmount()
  const unloaded = await tasks(() => ({}))
  render(<SpacePage {...patched(unloaded.props, screen => ({ ...screen, snapshot: null }))} />)
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'stub-button' })).toBeNull() })
})

it.each([
  [{ issue: 'conflict' }, 'task.agreementConflict'],
  [{ issue: 'transport' }, 'task.agreementTransport'],
  [{ issue: 'other', error: 'Server said no' }, null],
  [{ issue: 'other', error: null }, 'task.agreementRetry'],
] as const)('explains an agreement draft failure %j', async (draft, key) => {
  const { f, props } = await tasks(() => ({}))
  const retry = vi.spyOn(f.actions, 'retryAgreement').mockResolvedValue(undefined as never)
  const discard = vi.spyOn(f.actions, 'discardAgreement').mockImplementation(() => {})
  const failing = patched(props, screen => ({ ...screen, agreementDrafts: Object.fromEntries(screen.snapshot!.pages.map(page => [page.id,
    { status: 'error', request: {}, ...draft }])) as never }))
  const { container } = render(<SpacePage {...failing} />)
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(key === null ? 'Server said no' : t(key))
  fireEvent.click(within(container).getByRole('button', { name: t('editor.retry') }))
  fireEvent.click(within(container).getByRole('button', { name: t('editor.restoreServer') }))
  expect(retry).toHaveBeenCalledOnce()
  expect(discard).toHaveBeenCalledOnce()
})
