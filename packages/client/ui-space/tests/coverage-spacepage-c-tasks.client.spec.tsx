// @vitest-environment jsdom
/** SpacePage assigned tasks: status transitions, agreement fields, plan progress, run history and acceptance through Store actions. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage, TaskStatusField } from '../src/client/SpacePage.tsx'
import type { SpaceScreen } from '../src/client/store-types.ts'
import { disposeFixtures, fixture, patched, t } from './coverage-spacepage-c-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

type Snapshot = NonNullable<SpaceScreen['snapshot']>
const withSnapshot = (props: Parameters<typeof patched>[0], patch: (snapshot: Snapshot) => Partial<Snapshot>) =>
  patched(props, screen => screen.snapshot === null ? screen : ({ ...screen, snapshot: { ...screen.snapshot, ...patch(screen.snapshot) } }))

const base = { id: 'task', locked: false }
const statusActions = () => ({
  prepareRecordRun: vi.fn(async () => true), submitTask: vi.fn(async () => undefined), transition: vi.fn(async () => undefined),
  accept: vi.fn(async () => false), cancel: vi.fn(async () => true),
})
const choose = async (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: t('property.type.status') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(label, 'u') }))
}

it('moves a task through statuses, refusing an unsaved record run and asking for review decisions', async () => {
  const actions = statusActions()
  actions.prepareRecordRun.mockResolvedValueOnce(false)
  render(<TaskStatusField page={{ ...base, status: 'queued' } as never} hasRun={false} actions={actions as never} t={t} />)
  await choose(t('status.running'))
  expect((await screen.findByRole('status')).textContent).toBe(t('record.unsaved'))
  await choose(t('status.running'))
  await waitFor(() => { expect(actions.prepareRecordRun).toHaveBeenCalledTimes(2) })
  await choose(t('status.queued'))
  expect(actions.transition).not.toHaveBeenCalled()
  await choose(t('status.cancelled'))
  const dialog = within(await screen.findByRole('dialog'))
  const button = dialog.getByRole('button', { name: t('task.cancelAction') })
  expect((button as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(dialog.getByRole('textbox', { name: t('task.cancel') }), { target: { value: 'no longer needed' } })
  fireEvent.click(button)
  await waitFor(() => { expect(actions.cancel).toHaveBeenCalledWith('no longer needed', 'task') })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  cleanup()
  const review = statusActions()
  render(<TaskStatusField page={{ ...base, status: 'review' } as never} hasRun={false} actions={review as never} t={t} />)
  await choose(t('status.done'))
  const accept = within(await screen.findByRole('dialog'))
  fireEvent.change(accept.getByRole('textbox', { name: t('run.basis') }), { target: { value: 'checked' } })
  fireEvent.click(accept.getByRole('button', { name: t('run.accept') }))
  await waitFor(() => { expect(review.accept).toHaveBeenCalledWith('checked', 'task') })
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('confirm.cancel') }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  await choose(t('status.rework'))
  await waitFor(() => { expect(review.transition).toHaveBeenCalledWith('task', 'rework') })
  cleanup()
  const running = statusActions()
  render(<TaskStatusField page={{ ...base, status: 'running' } as never} hasRun actions={running as never} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: t('property.type.status') }))
  expect(screen.queryByRole('menuitem', { name: new RegExp(t('status.done'), 'u') })).toBeNull()
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(t('status.review'), 'u') }))
  await waitFor(() => { expect(running.submitTask).toHaveBeenCalledWith('task') })
  await choose(t('status.running'))
  await choose(t('status.paused'))
  await waitFor(() => { expect(running.transition).toHaveBeenCalledWith('task', 'paused') })
})

it('shows the draft status of a record without one', async () => {
  const actions = statusActions()
  render(<TaskStatusField page={{ ...base, status: null } as never} hasRun={false} actions={actions as never} t={t} />)
  expect(screen.getByRole('button', { name: t('property.type.status') }).textContent).toContain(t('status.draft'))
})

it('labels budget currencies the platform cannot name and the code when no display name exists', async () => {
  const f = await fixture()
  const created = await f.host.space.createPage({ spaceId: f.spaceId, kind: 'task', status: 'queued', bodyKind: 'prose', mediaType: 'text/plain', title: 'Budgeted' })
  await f.store.refresh()
  const props = withSnapshot(f.props, () => ({ taskMeta: [{ pageId: created.page.id, revision: 1, objective: '', acceptanceCriteria: '', planRevision: 1, priority: null,
    budget: { currency: 'ZZZ', amount: 3 }, collaboratorIds: [], outputPageId: null, cancelReason: null, reopenReason: null, failedChecks: [] }] as never }))
  vi.spyOn(Intl.DisplayNames.prototype, 'of').mockReturnValue(undefined)
  await act(async () => { f.store.navigate('tasks') })
  render(<SpacePage {...props} />)
  const detail = within(await screen.findByRole('region', { name: t('home.taskInstructions') }))
  fireEvent.click(detail.getByText(t('task.details'), { selector: 'summary' }))
  fireEvent.click(detail.getByRole('button', { name: t('task.currency') }))
  expect(await screen.findByRole('menuitem', { name: 'ZZZ' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: /^USD · USD$/u })).toBeTruthy()
})

it('lists assigned tasks, expands past five, and edits the agreement of the selected task', async () => {
  const f = await fixture()
  const created: Awaited<ReturnType<typeof f.host.space.createPage>>[] = []
  for (let index = 0; index < 7; index++) {
    created.push(await f.host.space.createPage({ spaceId: f.spaceId, kind: 'task', status: 'queued', bodyKind: 'prose', mediaType: 'text/plain', title: `Task ${index}` }))
  }
  await f.store.refresh()
  await f.store.saveAgent({ name: 'Helper', duty: 'Help', instructions: 'Help.', modelId: 'provider/model', avatar: { kind: 'monogram' } })
  const helperId = f.store.getSnapshot().snapshot!.agents[0]!.id
  const saveAgreement = vi.spyOn(f.actions, 'saveAgreement').mockResolvedValue(undefined)
  const props = withSnapshot(f.props, () => ({
    principals: [{ id: 'owner', kind: 'human', displayName: 'Owner' }, { id: helperId, kind: 'agent', displayName: 'Helper' }, { id: 'ghost', kind: 'agent', displayName: 'Ghost' },
      { id: 'auto', kind: 'automation', displayName: 'Auto' }, { id: 'member', kind: 'human', displayName: 'Member' }, { id: 'outsider', kind: 'human', displayName: 'Outsider' }] as never,
    members: [{ principalId: 'member', status: 'active' }] as never,
    taskMeta: [{ pageId: created[6]!.page.id, revision: 3, objective: 'Ship it', acceptanceCriteria: 'Reviewed',
      priority: 2, budget: { currency: 'USD', amount: 5 }, collaboratorIds: [], outputPageId: null, cancelReason: 'dropped', reopenReason: 'again',
      failedChecks: [{ code: 'c', message: 'Missing evidence' }], planRevision: 1 }] as never }))
  await act(async () => { f.store.navigate('tasks') })
  render(<SpacePage {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: t('task.showMore', { count: 2 }) }))
  fireEvent.click(screen.getByRole('button', { name: t('task.showLess') }))
  const detail = within(await screen.findByRole('region', { name: t('home.taskInstructions') }))
  fireEvent.click(detail.getByText(t('task.details'), { selector: 'summary' }))
  const priority = detail.getByRole<HTMLInputElement>('spinbutton', { name: t('task.priority') })
  fireEvent.focus(priority)
  fireEvent.change(priority, { target: { value: '' } })
  fireEvent.blur(priority)
  fireEvent.focus(priority)
  fireEvent.change(priority, { target: { value: '4' } })
  fireEvent.blur(priority)
  fireEvent.focus(priority)
  fireEvent.change(priority, { target: { value: '1.5' } })
  fireEvent.blur(priority)
  fireEvent.click(detail.getByRole('button', { name: t('task.increasePriority') }))
  fireEvent.click(detail.getByRole('button', { name: t('task.decreasePriority') }))
  fireEvent.click(detail.getByRole('button', { name: t('task.clearPriority') }))
  expect(saveAgreement.mock.calls.map(call => call[0])).toEqual([{ priority: null }, { priority: 4 }, { priority: 3 }, { priority: 1 },
    { priority: null }])
  const amount = detail.getByRole<HTMLInputElement>('spinbutton', { name: t('task.amount') })
  fireEvent.focus(amount)
  fireEvent.change(amount, { target: { value: '' } })
  fireEvent.blur(amount)
  fireEvent.focus(amount)
  fireEvent.change(amount, { target: { value: '9' } })
  fireEvent.blur(amount)
  fireEvent.focus(amount)
  fireEvent.change(amount, { target: { value: '-1' } })
  fireEvent.blur(amount)
  expect(saveAgreement).toHaveBeenCalledWith({ budget: null }, 3, expect.any(String))
  expect(saveAgreement).toHaveBeenCalledWith({ budget: { currency: 'USD', amount: 9 } }, 3, expect.any(String))
  fireEvent.click(detail.getByRole('button', { name: t('task.currency') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: t('db.none') }))
  fireEvent.click(detail.getByRole('button', { name: t('task.currency') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: /^EUR/u }))
  expect(saveAgreement).toHaveBeenCalledWith({ budget: { currency: 'EUR', amount: 5 } }, undefined, expect.any(String))
  fireEvent.click(detail.getByRole('button', { name: t('task.output') }))
  fireEvent.click((await screen.findAllByRole('menuitem', { name: 'Task 0' }))[0]!)
  fireEvent.click(detail.getByRole('button', { name: t('task.output') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: t('db.none') }))
  expect(saveAgreement).toHaveBeenCalledWith({ outputPageId: null }, undefined, expect.any(String))
  fireEvent.click(detail.getByRole('button', { name: t('task.collaborators') }))
  const names = (await screen.findAllByRole('checkbox')).map(box => box.closest('label')?.textContent)
  expect(names.slice(1)).toEqual(['Owner', 'Helper', 'Member'])
  fireEvent.click(screen.getAllByRole('checkbox')[1]!)
  expect(saveAgreement.mock.calls.some(call => 'collaboratorIds' in call[0])).toBe(true)
  expect(detail.getByText('dropped')).toBeTruthy()
  expect(detail.getByText('again')).toBeTruthy()
  expect(detail.getByText('Missing evidence')).toBeTruthy()
})
