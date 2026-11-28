// @vitest-environment jsdom
/** The Automations page edits a scheduled task in a sheet: pause switches, unsaved-input refusal, Run now and trashing. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { allowAllAccess, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SessionListState } from '@moonweaveai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@moonweaveai/dsh-api-workspace-controller/client'
import type { ScheduleCatalogEntry, ScheduleId } from '@moonweaveai/dsh-schedule/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import { AutomationRuleRegistry, type AutomationRuleFeed, type AutomationRuleRow, type AutomationRuleSource } from '../src/client/automation-rules.ts'
import type { CatalogSnapshot } from '../src/client/catalog-source.ts'
import { TaskManagerPage, type TaskManagerPageProps } from '../src/client/TaskManagerPage.tsx'
import { en } from '../src/client/task-manager-locales.ts'

const task = {
  id: 'task-at' as ScheduleId, sessionId: 'session-alpha' as SessionId, kind: 'at', status: 'active',
  title: 'Review release', prompt: 'Review release', scheduledAt: '2099-10-01T09:00:00.000Z',
} satisfies ScheduleCatalogEntry
const ended: ScheduleCatalogEntry = { ...task, id: 'task-ended' as ScheduleId, title: 'Ended review', status: 'inactive' }
const sessions: SessionListState = {
  ids: [task.sessionId],
  byId: { [task.sessionId]: { id: task.sessionId, displayTitle: 'Alpha', running: false, blank: false, updatedAt: 0, retainedBy: {} } },
  phase: 'ready', projectionsBySession: {},
}
const workspaces: WorkspaceSnapshot = { items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null }

beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-09-01T00:00:00.000Z')) })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function mount(overrides: Partial<TaskManagerPageProps> = {}, records: readonly ScheduleCatalogEntry[] = [task]) {
  const snapshot: CatalogSnapshot<ScheduleCatalogEntry> = {
    records, status: 'ready', deleting: [], settled: true, readRequest: 0, readSettled: 0,
  }
  const props: TaskManagerPageProps = {
    useCatalog: select => select(snapshot),
    useSessions: select => select(sessions),
    useWorkspaces: select => select(workspaces),
    usePanelInfo: select => select({ activePanelId: null }),
    useSessionStatus: select => select(new Map()),
    useSessionRetainInfo: () => undefined,
    useResource: () => { throw new Error('The task manager does not load document resources') },
    ...allowAllAccess,
    onDelete: vi.fn<TaskManagerPageProps['onDelete']>(async () => 'deleted'),
    onRetry: vi.fn(async () => {}),
    onNewTask: vi.fn(),
    onUpdateTiming: vi.fn<TaskManagerPageProps['onUpdateTiming']>(async ({ expected }) => ({
      ok: true, value: { id: expected.id, updated: false, record: expected },
    })),
    onOpenSession: vi.fn(),
    loadHistory: vi.fn<TaskManagerPageProps['loadHistory']>(async ({ id }) => ({ ok: true, value: {
      id, records: [], earlierRecordsUnavailable: true, earlierRecordsPruned: false, retention: { days: 30, records: 200 },
    } })),
    t: makeTranslate(en),
    ...overrides,
  }
  render(<TaskManagerPage {...props} />)
  return props
}

const rowSwitch = (title: string) => screen.getByRole('switch', { name: en['catalog.scheduleToggle'].replace('{title}', title) })

it('pauses a scheduled task from its row switch, keeps the switch busy meanwhile, and reports a refused or failed write', async () => {
  const pending = Promise.withResolvers<string | null>()
  const onSetSchedulePaused = vi.fn<NonNullable<TaskManagerPageProps['onSetSchedulePaused']>>(() => pending.promise)
  mount({ onSetSchedulePaused })
  fireEvent.click(rowSwitch('Review release'))
  expect(onSetSchedulePaused).toHaveBeenCalledExactlyOnceWith(task, true)
  await waitFor(() => { expect(rowSwitch('Review release').hasAttribute('disabled')).toBe(true) })
  pending.resolve('The schedule is read-only.')
  expect((await screen.findByRole('alert')).textContent).toBe('The schedule is read-only.')
  await waitFor(() => { expect(rowSwitch('Review release').hasAttribute('disabled')).toBe(false) })
  onSetSchedulePaused.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(rowSwitch('Review release'))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['catalog.scheduleUpdateFailed']) })
  onSetSchedulePaused.mockResolvedValueOnce(null)
  fireEvent.click(rowSwitch('Review release'))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

it('offers no pause switch for an ended task or without a pause handler', () => {
  mount({ onSetSchedulePaused: vi.fn(async () => null) }, [task, ended])
  expect(screen.queryByRole('switch', { name: en['catalog.scheduleToggle'].replace('{title}', 'Ended review') })).toBeNull()
  cleanup()
  mount()
  expect(screen.queryByRole('switch')).toBeNull()
})

it('edits a task in a sheet, refuses to close it over unsaved input, and discards the input through Cancel', async () => {
  const onSetSchedulePaused = vi.fn<NonNullable<TaskManagerPageProps['onSetSchedulePaused']>>(async () => null)
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onSetSchedulePaused })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.click(within(sheet).getByRole('switch', { name: en['editor.enabled'] }))
  expect(onSetSchedulePaused).toHaveBeenCalledExactlyOnceWith(task, true)
  fireEvent.change(within(sheet).getByRole('textbox', { name: en['detail.name'] }), { target: { value: 'Review the release' } })
  fireEvent.click(within(sheet).getByRole('button', { name: en['detail.close'] }))
  expect(within(sheet).getByRole('status').textContent).toBe(en['drawer.unsaved'])
  fireEvent.click(within(sheet).getByRole('button', { name: en['rule.cancel'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('reports a failed pause write inside the open sheet', async () => {
  mount({
    onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })),
    onSetSchedulePaused: vi.fn(async () => 'The schedule is read-only.'),
  })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.click(within(sheet).getByRole('switch', { name: en['editor.enabled'] }))
  expect((await within(sheet).findByRole('alert')).textContent).toBe('The schedule is read-only.')
})

it('tells the open sheet about the task through the breadcrumb callback and closes it from there', async () => {
  const onShowDetail = vi.fn<NonNullable<TaskManagerPageProps['onShowDetail']>>(() => () => {})
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onShowDetail })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  await screen.findByRole('dialog')
  const crumb = onShowDetail.mock.calls.at(-1)![0]
  expect(crumb).toMatchObject({ id: 'task-at', label: 'Review release' })
  crumb.close()
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it('runs a task now and states whether the original conversation received it', async () => {
  const onRunNow = vi.fn<NonNullable<TaskManagerPageProps['onRunNow']>>()
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onRunNow })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  const sheet = await screen.findByRole('dialog')
  const run = () => within(sheet).getByRole<HTMLButtonElement>('button', { name: en['catalog.runNow'] })
  onRunNow.mockResolvedValueOnce('refused')
  fireEvent.click(run())
  expect((await within(sheet).findByRole('alert')).textContent).toBe(en['catalog.runRefused'])
  onRunNow.mockResolvedValueOnce('delivered')
  fireEvent.click(run())
  expect((await within(sheet).findByRole('status', { name: '' })).textContent).toBe(en['catalog.runDelivered'])
  onRunNow.mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(run())
  expect((await within(sheet).findByRole('alert')).textContent).toBe(en['catalog.runUnconfirmed'])
  expect(run().disabled).toBe(true)
  expect(onRunNow).toHaveBeenCalledTimes(3)
})

it('offers Run now only for an active task', async () => {
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onRunNow: vi.fn() }, [ended])
  fireEvent.click(screen.getByRole('button', { name: 'Ended review' }))
  const sheet = await screen.findByRole('dialog')
  expect(within(sheet).queryByRole('button', { name: en['catalog.runNow'] })).toBeNull()
})

it('places the new automation entry in the New menu and leads a clean editor to a rule', async () => {
  const registry = new AutomationRuleRegistry()
  const rule: AutomationRuleRow = { id: 'rule-1', title: 'Tag records', summary: () => 'Record created', inactive: false }
  const feed: AutomationRuleFeed = { status: 'ready', rows: [rule] }
  const Detail = () => <div data-testid="rule-detail" />
  const source: AutomationRuleSource = {
    label: () => 'Rules', newLabel: () => 'Rule', subscribe: () => () => {}, getSnapshot: () => feed, refresh: vi.fn(), Detail,
  }
  registry.register(source)
  mount({ rules: registry, onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })) })
  fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: en['new.task'] }))
  await screen.findByRole('dialog', { name: en['editor.new'] })
  fireEvent.click(screen.getByRole('button', { name: en['editor.rule'] }))
  expect(await screen.findByTestId('rule-detail')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['detail.close'] }))
  await waitFor(() => { expect(screen.queryByTestId('rule-detail')).toBeNull() })
})

it('trashes a task from its sheet with an Undo that restores it, and reports a refused trash', async () => {
  const onSetScheduleTrashed = vi.fn<NonNullable<TaskManagerPageProps['onSetScheduleTrashed']>>(async () => true)
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onSetScheduleTrashed })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  const sheet = await screen.findByRole('dialog')
  const trash = async () => {
    fireEvent.click(within(sheet).getByRole('button', { name: en['delete.title'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['delete.confirm'] }))
  }
  onSetScheduleTrashed.mockResolvedValueOnce(false)
  await trash()
  expect((await within(sheet).findByRole('alert')).textContent).toBe(en['toast.deleteFailed'])
  await trash()
  fireEvent.click(await screen.findByRole('button', { name: en['catalog.undo'] }))
  await waitFor(() => { expect(onSetScheduleTrashed).toHaveBeenLastCalledWith(task, false) })
  expect(onSetScheduleTrashed).toHaveBeenNthCalledWith(2, task, true)
})

it('shows a single Run now control on the Records tab of the task sheet', async () => {
  mount({ onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })), onRunNow: vi.fn() })
  fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
  const sheet = await screen.findByRole('dialog')
  expect(within(sheet).getAllByRole('button', { name: en['catalog.runNow'] })).toHaveLength(1)
  fireEvent.click(within(sheet).getByRole('tab', { name: en['detail.records'] }))
  expect(within(sheet).getAllByRole('button', { name: en['catalog.runNow'] })).toHaveLength(1)
})

function ruleRegistry(rows: readonly AutomationRuleRow[], Detail: AutomationRuleSource['Detail'] = () => null) {
  const registry = new AutomationRuleRegistry()
  const feed: AutomationRuleFeed = { status: 'ready', rows }
  registry.register({
    label: () => 'Rules', newLabel: () => 'Rule', subscribe: () => () => {}, getSnapshot: () => feed, refresh: vi.fn(), Detail,
  })
  return registry
}

it('lists a rule that can no longer run with its reason, counts its pending approval, and switches it off', async () => {
  const setEnabled = vi.fn<NonNullable<AutomationRuleRow['setEnabled']>>(async () => 'The rule is read-only.')
  const registry = ruleRegistry([{
    id: 'rule-1', title: 'Tag records', summary: () => 'Record created', inactive: false, unsupported: () => 'Retired trigger',
    setEnabled, latestRun: { at: Date.now(), outcome: 'pending-approval' },
  }, { id: 'rule-2', title: 'Paused rule', summary: () => 'Record created', inactive: true, setEnabled: async () => undefined }])
  mount({ rules: registry }, [])
  expect(screen.getByRole('switch', { name: en['catalog.ruleToggle'].replace('{title}', 'Paused rule') }).getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText('Retired trigger')).toBeTruthy()
  expect(screen.getByText(en['catalog.approvals']).closest('div')?.querySelector('dd')?.textContent).toBe('1')
  fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
  expect(screen.queryByRole('menuitem', { name: en['new.task'] })).toBeNull()
  fireEvent.keyDown(document, { key: 'Escape' })
  const toggle = screen.getByRole('switch', { name: en['catalog.ruleToggle'].replace('{title}', 'Tag records') })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  expect(setEnabled).toHaveBeenCalledExactlyOnceWith(false)
  expect((await screen.findByRole('alert')).textContent).toBe('The rule is read-only.')
})

it('keeps a rule editor with unsaved input open and says so when it is dismissed', async () => {
  const Detail: AutomationRuleSource['Detail'] = ({ onDirtyChange }) => <button type="button" onClick={() => { onDirtyChange(true) }}>edit rule</button>
  const registry = ruleRegistry([{ id: 'rule-1', title: 'Tag records', summary: () => 'Record created', inactive: false }], Detail)
  mount({ rules: registry }, [])
  fireEvent.click(screen.getByRole('button', { name: 'Tag records' }))
  const sheet = await screen.findByRole('dialog')
  fireEvent.click(within(sheet).getByRole('button', { name: 'edit rule' }))
  fireEvent.click(within(sheet).getByRole('button', { name: en['detail.close'] }))
  expect(within(sheet).getByRole('status').textContent).toBe(en['drawer.unsaved'])
  expect(screen.getByRole('dialog')).toBe(sheet)
})
