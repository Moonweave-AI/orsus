// @vitest-environment jsdom
/** The Automations page lists a registered rule provider beside the scheduled tasks. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { allowAllAccess, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SessionListState } from '@moonweaveai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@moonweaveai/dsh-api-workspace-controller/client'
import type { ScheduleCatalogEntry, ScheduleId } from '@moonweaveai/dsh-schedule/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
import {
  AutomationRuleRegistry, type AutomationRuleDetailProps, type AutomationRuleFeed, type AutomationRuleRow,
  type AutomationRuleSource,
} from '../src/client/automation-rules.ts'
import type { CatalogSnapshot } from '../src/client/catalog-source.ts'
import { TaskManagerPage, type TaskManagerPageProps } from '../src/client/TaskManagerPage.tsx'
import { en, zh } from '../src/client/task-manager-locales.ts'

const task = {
  id: 'task-at' as ScheduleId, sessionId: 'session-alpha' as SessionId, kind: 'at', status: 'active',
  title: 'Review release', prompt: 'Review release', scheduledAt: '2099-10-01T09:00:00.000Z',
} satisfies ScheduleCatalogEntry
const sessions: SessionListState = { ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }
const workspaces: WorkspaceSnapshot = {
  items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
}

const row = (id: string, title: string, summary: string, inactive = false): AutomationRuleRow => ({
  id, title, summary: () => summary, inactive,
})
const active = row('rule-active', 'Tag new records', 'Record created · Alpha')
const dormant = row('rule-dormant', 'Archive old pages', 'Schedule · Beta', true)

/** A scripted provider whose feed the case replaces at will. */
function fakeSource(initial: AutomationRuleFeed) {
  let feed = initial
  const listeners = new Set<() => void>()
  const refresh = vi.fn()
  const shown: AutomationRuleDetailProps[] = []
  const Detail = (props: AutomationRuleDetailProps) => {
    shown.push(props)
    return <div data-testid="rule-detail" data-rule={props.ruleId ?? 'new'}>
      <button type="button" onClick={props.onChanged}>changed</button>
      <button type="button" onClick={props.onClose}>finished</button>
    </div>
  }
  const source: AutomationRuleSource = {
    label: () => 'Rules',
    newLabel: () => 'Rule',
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => feed,
    refresh,
    Detail,
  }
  return {
    source, refresh, shown, listeners,
    set(next: AutomationRuleFeed) {
      feed = next
      act(() => { for (const listener of [...listeners]) listener() })
    },
  }
}

function mount(options: {
  readonly records?: readonly ScheduleCatalogEntry[]
  readonly rules?: AutomationRuleRegistry
  readonly dictionary?: typeof en | typeof zh
  readonly sessionState?: SessionListState
  readonly workspaceState?: WorkspaceSnapshot
  readonly onShowDetail?: TaskManagerPageProps['onShowDetail']
} = {}) {
  const snapshot: CatalogSnapshot<ScheduleCatalogEntry> = {
    records: options.records ?? [task], status: 'ready', deleting: [], settled: true, readRequest: 0, readSettled: 0,
  }
  const props: TaskManagerPageProps = {
    useCatalog: select => select(snapshot),
    useSessions: select => select(options.sessionState ?? sessions),
    useWorkspaces: select => select(options.workspaceState ?? workspaces),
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
    t: makeTranslate(options.dictionary ?? en),
    ...options.rules === undefined ? {} : { rules: options.rules },
    ...(options.rules === undefined ? {} : { onCreateSchedule: vi.fn(async () => ({ code: 'unavailable' as const })) }),
    ...(options.onShowDetail === undefined ? {} : { onShowDetail: options.onShowDetail }),
  }
  const view = render(<TaskManagerPage {...props} />)
  return { props, view }
}

function withSource(feed: AutomationRuleFeed, records?: readonly ScheduleCatalogEntry[]) {
  const registry = new AutomationRuleRegistry()
  const provider = fakeSource(feed)
  const dispose = registry.register(provider.source)
  return { registry, provider, dispose, ...mount({ rules: registry, ...records === undefined ? {} : { records } }) }
}

const names = (): string[] => within(screen.getByRole('list', { name: en['list.label'] })).queryAllByRole('button')
  .map(button => button.getAttribute('aria-label')!)

function catalogWithSubjects() {
  const registry = new AutomationRuleRegistry()
  registry.register(fakeSource({ status: 'ready', rows: [{ ...active, executionSubject: () => 'Rule engine' }, dormant] }).source)
  return registry
}

function taskSession(visible: boolean, title?: string): SessionListState {
  return {
    ...sessions,
    ids: visible ? [task.sessionId] : [],
    byId: { [task.sessionId]: {
      id: task.sessionId, displayTitle: title ?? task.sessionId, running: false, blank: false, updatedAt: 0,
      retainedBy: {}, ...(title === undefined ? {} : { title }),
    } },
  }
}

beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-09-01T00:00:00.000Z')) })
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Automation execution subjects', () => {
  it('shows the Host-bound conversation and the provider execution subject', () => {
    mount({ rules: catalogWithSubjects(), sessionState: taskSession(true, 'Release planning') })
    expect(screen.getByRole('button', { name: task.title, description: /Runs as · Release planning/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: active.title, description: 'Runs as · Rule engine' })).toBeTruthy()
    expect(screen.getByRole('button', { name: dormant.title, description: 'Runs as · Unassigned' })).toBeTruthy()
  })

  it('keeps the schedule visible without showing a deleted conversation’s cached title', () => {
    mount({ rules: catalogWithSubjects(), sessionState: taskSession(false, 'Stale title'), dictionary: zh })
    expect(screen.getByRole('button', { name: task.title, description: /执行主体 · 原会话不可用/ })).toBeTruthy()
    expect(screen.queryByText('Stale title')).toBeNull()
  })

  it('reports an archived conversation without offering navigation', () => {
    const { props } = mount({
      rules: catalogWithSubjects(), sessionState: taskSession(true, 'Old planning'),
      workspaceState: { ...workspaces, archivedSessionIds: [task.sessionId] },
    })
    expect(screen.getByRole('button', { name: task.title, description: /Runs as · Conversation archived/ })).toBeTruthy()
    expect(screen.queryByText('Old planning')).toBeNull()
    expect(props.onOpenSession).not.toHaveBeenCalled()
  })

  it('labels an available conversation with no title', () => {
    mount({ rules: catalogWithSubjects(), sessionState: taskSession(true) })
    expect(screen.getByRole('button', { name: task.title, description: /Runs as · Untitled conversation/ })).toBeTruthy()
  })
})

describe('open detail naming', () => {
  /** The path owner's half: the shown detail and whether its disposer ran. */
  function detailOwner() {
    let shown: Parameters<NonNullable<TaskManagerPageProps['onShowDetail']>>[0] | undefined
    const onShowDetail: NonNullable<TaskManagerPageProps['onShowDetail']> = (detail) => {
      shown = detail
      return () => { if (shown === detail) shown = undefined }
    }
    return { onShowDetail, shown: () => shown }
  }

  it('names the open task and the open rule, and closes either on request', () => {
    const registry = new AutomationRuleRegistry()
    const provider = fakeSource({ status: 'ready', rows: [active] })
    registry.register(provider.source)
    const owner = detailOwner()
    mount({ rules: registry, onShowDetail: owner.onShowDetail })
    expect(owner.shown()).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: task.title }))
    expect(owner.shown()).toMatchObject({ id: task.id, label: task.title })
    act(() => { owner.shown()!.close() })
    expect(owner.shown()).toBeUndefined()

    fireEvent.click(screen.getByRole('button', { name: active.title }))
    expect(owner.shown()).toMatchObject({ id: `rule:${active.id}`, label: active.title })
    // A rule the feed stops listing is named by its kind while its detail stays open.
    provider.set({ status: 'ready', rows: [] })
    expect(owner.shown()).toMatchObject({ id: `rule:${active.id}`, label: en['rule.detail'] })
    act(() => { owner.shown()!.close() })
    expect(owner.shown()).toBeUndefined()
    expect(screen.queryByTestId('rule-detail')).toBeNull()
  })

  it('names an unsaved rule with the provider new-rule label', () => {
    const registry = new AutomationRuleRegistry()
    registry.register(fakeSource({ status: 'ready', rows: [] }).source)
    const owner = detailOwner()
    mount({ rules: registry, records: [], onShowDetail: owner.onShowDetail })
    fireEvent.click(screen.getAllByRole('button', { name: en['new.action'] })[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rule' }))
    expect(owner.shown()).toMatchObject({ id: 'rule:new', label: 'Rule' })
  })
})

describe('AutomationRuleRegistry', () => {
  const source = fakeSource({ status: 'loading' }).source

  it('holds one provider, notifies observers, and releases it on dispose', () => {
    const registry = new AutomationRuleRegistry()
    const heard = vi.fn()
    const unsubscribe = registry.subscribe(heard)
    expect(registry.getSnapshot()).toBeUndefined()
    const dispose = registry.register(source)
    expect(registry.getSnapshot()).toBe(source)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(() => registry.register(fakeSource({ status: 'loading' }).source)).toThrow('already registered')
    dispose()
    expect(registry.getSnapshot()).toBeUndefined()
    expect(heard).toHaveBeenCalledTimes(2)
    dispose()
    expect(heard).toHaveBeenCalledTimes(2)
    unsubscribe()
    registry.register(source)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('keeps a successor when a stale disposer runs', () => {
    const registry = new AutomationRuleRegistry()
    const stale = registry.register(source)
    stale()
    const successor = fakeSource({ status: 'loading' }).source
    registry.register(successor)
    stale()
    expect(registry.getSnapshot()).toBe(successor)
  })
})

describe('Automations page without a rule provider', () => {
  it('keeps the task-only page: no type filter and a direct New action', () => {
    const { props } = mount()
    expect(screen.queryByRole('group', { name: en['typeFilter.label'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    expect(props.onNewTask).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1, name: 'Automations' })).toBeTruthy()
  })

  it('titles the page in Chinese', () => {
    mount({ dictionary: zh })
    expect(screen.getByRole('heading', { level: 1, name: '自动化' })).toBeTruthy()
  })
})

describe('Automations page with a rule provider', () => {
  it('opens the rule editor directly while the rules are still loading', () => {
    const registry = new AutomationRuleRegistry()
    registry.register({ ...fakeSource({ status: 'loading' }).source, Proposal: () => null })
    mount({ rules: registry })
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rule' }))
    expect(screen.getByTestId('rule-detail').dataset.rule).toBe('new')
  })

  it('reports approvals as unknown while no rule list is read', () => {
    const registry = new AutomationRuleRegistry()
    registry.register(fakeSource({ status: 'failed', message: () => 'unavailable' }).source)
    mount({ rules: registry })
    expect(screen.getByText(en['catalog.approvals']).parentElement?.querySelector('dd')?.textContent).toBe('—')
  })

  it('lists tasks and rules together and filters them by type', () => {
    withSource({ status: 'ready', rows: [active, dormant] })
    expect(names()).toEqual(['Review release', 'Tag new records', 'Archive old pages'])
    const types = screen.getByRole('group', { name: en['typeFilter.label'] })
    expect(within(types).getAllByRole('button').map(button => button.textContent?.trim())).toEqual(['All 3', 'Scheduled tasks 1', 'Rules 2'])
    fireEvent.click(within(types).getByRole('button', { name: 'Rules' }))
    expect(names()).toEqual(['Tag new records', 'Archive old pages'])
    fireEvent.click(within(types).getByRole('button', { name: 'Scheduled tasks' }))
    expect(names()).toEqual(['Review release'])
    fireEvent.click(within(types).getByRole('button', { name: 'All' }))
    expect(names()).toHaveLength(3)
  })

  it('applies the status select and the search text to rules', () => {
    withSource({ status: 'ready', rows: [active, dormant] })
    const status = screen.getByRole('combobox', { name: en['statusFilter.label'] })
    fireEvent.change(status, { target: { value: 'inactive' } })
    expect(names()).toEqual(['Archive old pages'])
    fireEvent.change(status, { target: { value: 'active' } })
    expect(names()).toEqual(['Review release', 'Tag new records'])
    fireEvent.change(status, { target: { value: 'all' } })
    fireEvent.change(screen.getByRole('searchbox', { name: en['search.label'] }), { target: { value: 'beta' } })
    expect(names()).toEqual(['Archive old pages'])
    fireEvent.change(screen.getByRole('searchbox', { name: en['search.label'] }), { target: { value: 'tag new' } })
    expect(names()).toEqual(['Tag new records'])
    expect(screen.getByText('Record created · Alpha')).toBeTruthy()
  })

  it('marks an inactive rule with the Inactive status', () => {
    withSource({ status: 'ready', rows: [dormant] })
    const rule = screen.getByRole('button', { name: 'Archive old pages' })
    expect(within(rule).getByText(en['status.inactive'])).toBeTruthy()
    expect(within(rule).getByText('Schedule · Beta')).toBeTruthy()
  })

  it('opens a rule sheet and closes it with the close button, Escape, or the provider', () => {
    const { provider } = withSource({ status: 'ready', rows: [active] })
    const rule = screen.getByRole('button', { name: 'Tag new records' })
    expect(rule.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(rule)
    expect(screen.getByTestId('rule-detail').dataset.rule).toBe('rule-active')
    expect(rule.getAttribute('aria-expanded')).toBe('true')
    const sheet = screen.getByRole('dialog', { name: en['rule.detail'] })
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.contains(document.getElementById(rule.getAttribute('aria-controls') ?? ''))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['detail.close'] }))
    expect(screen.queryByTestId('rule-detail')).toBeNull()
    expect(document.activeElement).toBe(rule)
    fireEvent.click(rule)
    fireEvent.keyDown(screen.getByTestId('rule-detail'), { key: 'Escape' })
    expect(screen.queryByTestId('rule-detail')).toBeNull()
    fireEvent.click(rule)
    fireEvent.click(screen.getByRole('button', { name: 'finished' }))
    expect(screen.queryByTestId('rule-detail')).toBeNull()
    expect(provider.shown.every(props => props.ruleId === 'rule-active')).toBe(true)
  })

  it('reads the rules again when the detail reports a change', () => {
    const { provider } = withSource({ status: 'ready', rows: [active] })
    fireEvent.click(screen.getByRole('button', { name: 'Tag new records' }))
    fireEvent.click(screen.getByRole('button', { name: 'changed' }))
    expect(provider.refresh).toHaveBeenCalledTimes(1)
  })

  it('swaps the detail between a rule and a task and remounts the editor per rule', () => {
    withSource({ status: 'ready', rows: [active, dormant] })
    fireEvent.click(screen.getByRole('button', { name: 'Tag new records' }))
    expect(screen.queryByRole('complementary', { name: en['detail.label'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review release' }))
    expect(screen.queryByTestId('rule-detail')).toBeNull()
    expect(screen.getByRole('complementary', { name: en['detail.label'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tag new records' }))
    expect(screen.queryByRole('complementary', { name: en['detail.label'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Archive old pages' }))
    expect(screen.getByTestId('rule-detail').dataset.rule).toBe('rule-dormant')
  })

  it('offers both editors and a Work Session creator in one New menu', () => {
    const { props } = withSource({ status: 'ready', rows: [active] })
    const create = screen.getByRole('button', { name: en['new.action'] })
    expect(create.getAttribute('aria-haspopup')).toBe('menu')
    fireEvent.click(create)
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['Scheduled task', 'Rule', en['new.session']])
    fireEvent.click(screen.getByRole('menuitem', { name: en['new.session'] }))
    expect(props.onNewTask).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(create)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rule' }))
    expect(screen.getByTestId('rule-detail').dataset.rule).toBe('new')
    expect(props.onNewTask).toHaveBeenCalledTimes(1)
  })

  it('refuses to dismiss a schedule draft until Cancel discards it', () => {
    withSource({ status: 'ready', rows: [] })
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Scheduled task' }))
    const sheet = screen.getByRole('dialog', { name: en['editor.new'] })
    fireEvent.change(within(sheet).getByRole('textbox', { name: en['editor.name'] }), { target: { value: 'Draft' } })
    fireEvent.click(within(sheet).getByRole('button', { name: en['detail.close'] }))
    expect(screen.getByRole('dialog', { name: en['editor.new'] })).toBeTruthy()
    expect(within(sheet).getByText(en['drawer.unsaved'])).toBeTruthy()
    fireEvent.click(within(sheet).getByRole('button', { name: en['rule.cancel'] }))
    expect(screen.queryByRole('dialog', { name: en['editor.new'] })).toBeNull()
  })

  it('closes the New menu from an outside press without choosing', () => {
    const { props } = withSource({ status: 'ready', rows: [] })
    fireEvent.click(screen.getByRole('button', { name: en['new.action'] }))
    fireEvent.pointerDown(document.body)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(props.onNewTask).not.toHaveBeenCalled()
  })

  it('closes an open rule editor when the provider unregisters', () => {
    const { dispose } = withSource({ status: 'ready', rows: [active] })
    fireEvent.click(screen.getByRole('button', { name: 'Tag new records' }))
    expect(screen.getByTestId('rule-detail')).toBeTruthy()
    act(() => { dispose() })
    expect(screen.queryByTestId('rule-detail')).toBeNull()
    expect(screen.queryByRole('group', { name: en['typeFilter.label'] })).toBeNull()
    expect(names()).toEqual(['Review release'])
  })

  it('shows a provider failure with Retry and no rule rows', () => {
    const { provider } = withSource({ status: 'failed', message: () => 'Rules could not load.' })
    expect(screen.getByRole('alert').textContent).toBe('Rules could not load.')
    expect(screen.queryByText(en['list.empty'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['list.retry'] }))
    expect(provider.refresh).toHaveBeenCalledTimes(1)
    expect(names()).toEqual(['Review release'])
  })

  it('shows a locked provider as a status without Retry', () => {
    withSource({ status: 'locked', message: () => 'Sign in as a Space member.' })
    expect(screen.getByRole('status').textContent).toBe('Sign in as a Space member.')
    expect(screen.queryByRole('button', { name: en['list.retry'] })).toBeNull()
  })

  it('does not call a loading provider empty', () => {
    const { provider } = withSource({ status: 'loading' }, [])
    expect(screen.queryByText(en['list.empty'])).toBeNull()
    provider.set({ status: 'ready', rows: [] })
    expect(screen.getByText(en['list.empty'])).toBeTruthy()
  })

  it('shows the provider notice after the rows', () => {
    withSource({ status: 'ready', rows: [active], notice: () => 'More rules exist.' })
    expect(screen.getByRole('status').textContent).toBe('More rules exist.')
  })

  it('explains an empty rule list and starts a rule from its action', () => {
    withSource({ status: 'ready', rows: [] })
    fireEvent.click(within(screen.getByRole('group', { name: en['typeFilter.label'] })).getByRole('button', { name: 'Rules' }))
    expect(screen.getByRole('heading', { level: 2, name: en['list.emptyRules'] })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Rule' }))
    expect(screen.getByTestId('rule-detail').dataset.rule).toBe('new')
  })

  it('starts a task from the empty action outside the Rules type', () => {
    const { props } = withSource({ status: 'ready', rows: [] }, [])
    expect(screen.getByRole('heading', { level: 2, name: en['list.empty'] })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: en['empty.action'] }))
    expect(props.onNewTask).toHaveBeenCalledTimes(1)
  })

  it('separates no match and no inactive item from an empty catalog', () => {
    withSource({ status: 'ready', rows: [active] })
    fireEvent.change(screen.getByRole('searchbox', { name: en['search.label'] }), { target: { value: 'zzz' } })
    expect(screen.getByRole('heading', { level: 2, name: en['list.noMatches'] })).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: en['search.label'] }), { target: { value: '' } })
    const status = screen.getByRole('combobox', { name: en['statusFilter.label'] })
    fireEvent.change(status, { target: { value: 'inactive' } })
    expect(screen.getByRole('heading', { level: 2, name: en['list.emptyInactive'] })).toBeTruthy()
  })
})
