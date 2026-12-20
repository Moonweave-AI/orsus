// @vitest-environment jsdom
/** Domain Inbox tests: 4 categories (task/project/calendar/goal), approval exclusion, reading pane, snooze, and container. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntitySurfaceContext, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { InboxEntity, PersonEntity } from '../src/inbox/kinds.ts'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
import { failureText } from '../src/inbox/InboxHost.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import { INBOX_CATEGORIES, categoryLabel, inboxCategoryOf, isRuntimePermissionItem, isWorkspaceInboxItem, snoozePresets, tabOf } from '../src/inbox/model.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000
const t = makeTranslate(en)
const ok = () => Promise.resolve({ ok: true } as const)

const person = (id: string, name: string, kind: PersonEntity['kind'] = 'agent', status: PersonEntity['status'] = 'active'): PersonEntity =>
  ({ id, rev: 1, kind, name, status } as PersonEntity)
const PEOPLE = [person('atlas', 'Atlas'), person('chika', 'Chika', 'human'), person('ghost', 'Ghost', 'agent', 'retired')]

type InboxPatch = { readonly [K in keyof InboxEntity]?: InboxEntity[K] | undefined }

function item(id: string, patch: InboxPatch = {}): InboxEntity {
  return {
    id, rev: 1, kind: 'info', category: 'task', task: `task-${id}`, agent: 'atlas', title: `Item ${id}`, body: '', status: 'open', at: NOW - 5 * 60_000, unread: false,
    later: false, repeatable: false, dismissed: false, questions: [], actions: 0, ...patch,
  } as InboxEntity
}

function setup(items: readonly InboxEntity[], patch: Partial<InboxPageProps> = {}, open?: string) {
  const calls = {
    onAllow: vi.fn(ok), onDeny: vi.fn(ok), onAnswer: vi.fn(ok), onRead: vi.fn(ok), onSnooze: vi.fn(ok), onDismiss: vi.fn(ok),
    onRestore: vi.fn(ok), onRetry: vi.fn(), onOpenSession: vi.fn(),
  }
  function Host() {
    const [selectedId, setSelectedId] = useState<string | undefined>(open)
    return <InboxPage t={t} status="ready" items={items} people={PEOPLE} now={NOW} selectedId={selectedId} onSelect={setSelectedId}
      {...calls} {...patch} />
  }
  render(<Host />)
  return calls
}

describe('domain filtering and states', () => {
  it('shows only task, project, calendar, and goal items and excludes runtime permission approvals, drafts, questions, and mentions', () => {
    const runtimeApproval = item('apv', {
      kind: 'approval', category: undefined, task: undefined, title: 'Approve bash',
      toolCall: { toolName: 'bash', arguments: '{"command":"ls"}', sessionId: 's1' },
    })
    const draft = item('dr', { kind: 'decision', category: undefined, task: undefined, title: 'Draft: web_fetch' })
    const question = item('q', { kind: 'question', category: undefined, task: undefined, title: 'Runtime question' })
    const mention = item('m', { kind: 'mention', category: undefined, task: undefined, title: 'Mention in chat' })
    const taskItem = item('t1', { category: 'task', task: 'CAN-1', title: 'Task CAN-1 updated' })
    const projectItem = item('p1', { category: 'project', task: undefined, project: 'proj-1', title: 'Project health at risk', kind: 'review' })
    const calItem = item('c1', { category: 'calendar', task: undefined, calendar: 'blk-1', title: 'Calendar standup block' })
    const goalItem = item('g1', { category: 'goal', task: undefined, goal: 'goal-1', title: 'Goal KR 60/100' })

    expect(isWorkspaceInboxItem(runtimeApproval)).toBe(false)
    expect(isWorkspaceInboxItem(draft)).toBe(false)
    expect(isWorkspaceInboxItem(question)).toBe(false)
    expect(isWorkspaceInboxItem(mention)).toBe(false)
    expect(inboxCategoryOf(taskItem)).toBe('task')
    expect(inboxCategoryOf(projectItem)).toBe('project')
    expect(inboxCategoryOf(calItem)).toBe('calendar')
    expect(inboxCategoryOf(goalItem)).toBe('goal')

    setup([runtimeApproval, draft, question, mention, taskItem, projectItem, calItem, goalItem])
    expect(screen.getByText('4 waiting on you')).toBeTruthy()
    expect(screen.queryByText('Approve bash')).toBeNull()
    expect(screen.queryByText('Draft: web_fetch')).toBeNull()
    expect(screen.queryByText('Runtime question')).toBeNull()
    expect(screen.queryByText('Mention in chat')).toBeNull()
    expect(screen.getByText('Task CAN-1 updated')).toBeTruthy()
    expect(screen.getByText('Project health at risk')).toBeTruthy()
    expect(screen.getByText('Calendar standup block')).toBeTruthy()
    expect(screen.getByText('Goal KR 60/100')).toBeTruthy()

    // Filter by category pills
    fireEvent.click(screen.getByRole('button', { name: /Goals/ }))
    expect(screen.getByText('Goal KR 60/100')).toBeTruthy()
    expect(screen.queryByText('Task CAN-1 updated')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /All/ }))
    expect(screen.getByText('Task CAN-1 updated')).toBeTruthy()
  })

  it('excludes every runtime permission predicate from Inbox rows, tabs, counts, and category pills even when tagged with a workspace category', () => {
    const runtimeItems: readonly InboxEntity[] = [
      item('rp-kind', { kind: 'approval', category: 'task', task: 'CAN-10', title: 'Runtime kind approval' }),
      item('rp-tool', {
        kind: 'info', category: 'task', task: 'CAN-11', title: 'Runtime toolCall request',
        toolCall: { toolName: 'bash', arguments: '{"command":"rm -rf /tmp/x"}', sessionId: 's1' },
      }),
      item('rp-draft', { kind: 'decision', category: 'project', project: 'p1', title: 'Draft: delete_file' }),
      item('rp-session', { kind: 'decision', category: 'task', basis: 'session-approval:s1:1', title: 'Session approval gate' }),
      item('rp-autonomy', { kind: 'info', category: 'goal', basis: 'autonomy:shell', title: 'Autonomy grant prompt' }),
      item('rp-action', {
        kind: 'info', category: 'calendar', basis: 'workspace-action:cal-1', title: 'Workspace action gate', dismissed: true,
      }),
    ]
    const taskItem = item('ws-task', { category: 'task', task: 'CAN-1', title: 'Task review ready', unread: true })

    for (const candidate of runtimeItems) {
      expect(isRuntimePermissionItem(candidate)).toBe(true)
      expect(isWorkspaceInboxItem(candidate)).toBe(false)
    }

    setup([...runtimeItems, taskItem])
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(3)
    expect(tabs.map(tab => tab.textContent)).toEqual(['Open1', 'Snoozed', 'Done'])
    expect(screen.getByText('1 waiting on you')).toBeTruthy()
    expect(screen.getByRole('button', { name: /All/ }).textContent).toBe('All1')
    expect(screen.getByRole('button', { name: /Tasks/ }).textContent).toBe('Tasks1')
    for (const candidate of runtimeItems) {
      expect(screen.queryByText(candidate.title)).toBeNull()
    }
    expect(screen.getByText('Task review ready')).toBeTruthy()

    // Mark all read is accessible in More when open items have unread state.
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Mark all read' })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.queryByText('Workspace action gate')).toBeNull()
  })

  it('shows Inbox zero when only non-domain items or no items exist (Empty)', () => {
    setup([item('apv', { kind: 'approval', category: undefined, task: undefined })])
    expect(screen.getByText('Inbox zero')).toBeTruthy()
  })

  it('shows a loading region while the kind loads (Loading)', () => {
    setup([], { status: 'loading' })
    expect(screen.getByRole('status', { name: 'Loading the inbox' })).toBeTruthy()
  })

  it('shows an alert with Retry when the load failed (Error)', () => {
    const calls = setup([], { status: 'error' })
    expect(screen.getByRole('alert').textContent).toContain('Could not load the inbox')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(calls.onRetry).toHaveBeenCalled()
  })

  it('explains empty tabs, category filter, and search with no match', () => {
    setup([item('t1', { category: 'task', title: 'Task alpha' })])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    expect(screen.getByText('Nothing in Later')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.getByText('Nothing handled yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Open/ }))
    fireEvent.click(screen.getByRole('button', { name: /Calendar/ }))
    expect(screen.getByText('Nothing matches the filter')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No results for "zzz"')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' })[0] as HTMLElement)
    expect(screen.getByText('Task alpha')).toBeTruthy()
  })

  it('finds items by title or agent name across tabs', () => {
    setup([
      item('a', { title: 'Review task A' }),
      item('b', { dismissed: true, title: 'Archived goal check-in', category: 'goal', task: undefined, goal: 'g1' }),
    ])
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'goal' } })
    expect(screen.getByText('1 results')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'atlas' } })
    expect(screen.getByText('2 results')).toBeTruthy()
  })
})

describe('reading pane and item actions', () => {
  it('answers a domain review or decision item with accept or request changes', async () => {
    const calls = setup([item('r', { kind: 'review', category: 'task', title: 'Review CAN-1' })], {}, 'r')
    fireEvent.click(screen.getByRole('button', { name: /Accept/ }))
    await waitFor(() => { expect(calls.onAnswer).toHaveBeenCalledWith('r', { choice: 'approved' }) })
    cleanup()
    const again = setup([item('d', { kind: 'decision', category: 'project', task: undefined, project: 'p1', title: 'Project risk review' })], {}, 'd')
    fireEvent.click(screen.getByRole('button', { name: /No, hold off/ }))
    await waitFor(() => { expect(again.onAnswer).toHaveBeenCalledWith('d', { choice: 'rejected' }) })
  })

  it('renders orsus:// links in Reading body and consequence via EntityRichText and uses persisted PersonAvatar looks', () => {
    kit.syncAgentLooks([{ id: 'atlas', avatar: 'crown:amber' }])
    const opened: string[] = []
    const richItem = item('rich', {
      kind: 'info',
      category: 'task',
      title: 'Check linked deliverable',
      consequence: 'Updates [Roadmap](orsus://page/p-10)',
      body: 'Inspect [Deploy Checklist](orsus://task/t-77) before merging.',
    })
    render(
      <EntitySurfaceContext.Provider
        value={{
          renderChip: () => null,
          renderEmbed: () => null,
          open: (ref) => { opened.push(`${ref.kind}:${ref.id}`) },
        }}
      >
        <InboxPage
          t={t}
          status="ready"
          items={[richItem]}
          people={PEOPLE}
          now={NOW}
          selectedId="rich"
          onSelect={vi.fn()}
          onAllow={vi.fn(ok)}
          onDeny={vi.fn(ok)}
          onAnswer={vi.fn(ok)}
          onRead={vi.fn(ok)}
          onSnooze={vi.fn(ok)}
          onDismiss={vi.fn(ok)}
          onRestore={vi.fn(ok)}
        />
      </EntitySurfaceContext.Provider>,
    )
    expect(screen.getByText('Roadmap')).toBeTruthy()
    expect(screen.getByText('Deploy Checklist')).toBeTruthy()
    expect(screen.queryByText(/orsus:\/\//)).toBeNull()
    fireEvent.click(screen.getByText('Deploy Checklist'))
    expect(opened).toEqual(['task:t-77'])
  })

  it('marks domain updates done and restores them', async () => {
    const calls = setup([item('i', { kind: 'info', category: 'goal', task: undefined, goal: 'g1', title: 'Goal KR updated', body: 'Now 60/100.' })], {}, 'i')
    expect(screen.getByText('Now 60/100.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('i') })
    cleanup()
    const restored = setup([item('i2', { kind: 'info', category: 'calendar', task: undefined, calendar: 'b1', title: 'Calendar reminder', dismissed: true, completion: 7 })], {}, 'i2')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(restored.onRestore).toHaveBeenCalledWith('i2', 7) })
  })

  it('moves resolved info items out of Open into Done even when dismissed is false, and clears Open on live settlement', async () => {
    const resolvedShared = item('shared-1', { kind: 'info', category: 'task', title: 'Shared resolved task', status: 'resolved', dismissed: false })
    expect(tabOf(resolvedShared, NOW)).toBe('done')

    function StatefulHost() {
      const [rows, setRows] = useState<readonly InboxEntity[]>([
        item('t1', { kind: 'info', category: 'task', title: 'Task update 1' }),
        item('t2', { kind: 'decision', category: 'project', task: undefined, project: 'p1', title: 'Project risk 2' }),
        resolvedShared,
      ])
      const [selectedId, setSelectedId] = useState<string | undefined>()
      const settle = (id: string) => {
        setRows(prev => prev.map(row => row.id === id ? { ...row, status: 'resolved', dismissed: false } : row))
        return Promise.resolve({ ok: true } as const)
      }
      return (
        <InboxPage
          t={t}
          status="ready"
          items={rows}
          people={PEOPLE}
          now={NOW}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onAllow={ok}
          onDeny={ok}
          onAnswer={id => settle(id)}
          onRead={ok}
          onSnooze={ok}
          onDismiss={id => settle(id)}
          onRestore={ok}
        />
      )
    }

    render(<StatefulHost />)
    expect(screen.queryByText('Shared resolved task')).toBeNull()
    expect(screen.getByText('Task update 1')).toBeTruthy()
    expect(screen.getByText('Project risk 2')).toBeTruthy()

    // Open item 1 and mark done from Reading pane — disappears from Open immediately
    fireEvent.click(screen.getByText('Task update 1'))
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await waitFor(() => { expect(screen.queryByText('Task update 1')).toBeNull() })
    expect(screen.getAllByText('Project risk 2').length).toBeGreaterThanOrEqual(1)

    // Use header Mark all done to settle remaining decision item too
    fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }))
    await waitFor(() => { expect(screen.getByText('Nothing needs you')).toBeTruthy() })

    // Switch to Done tab and confirm all 3 settled items appear there
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    const listRegion = within(screen.getByRole('region', { name: 'Inbox list' }))
    expect(listRegion.getByText('Task update 1')).toBeTruthy()
    expect(listRegion.getByText('Project risk 2')).toBeTruthy()
    expect(listRegion.getByText('Shared resolved task')).toBeTruthy()
  })

  it('snoozes, validates custom snooze time, and wakes items', async () => {
    const calls = setup([item('t', { category: 'task', title: 'Task snooze' })], {}, 't')
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('t', NOW + 3_600_000) })

    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick date and time…' }))
    const field = screen.getByLabelText('Remind me at')
    fireEvent.change(field, { target: { value: '2001-01-01T09:00' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(screen.getByText('Pick a time in the future')).toBeTruthy()
    fireEvent.change(field, { target: { value: '2099-01-01T09:00' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('t', new Date('2099-01-01T09:00').getTime()) })

    cleanup()
    const woke = setup([item('s', { category: 'task', snoozedUntil: NOW + 3_600_000 })], {}, 's')
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }))
    await waitFor(() => { expect(woke.onSnooze).toHaveBeenCalledWith('s', null) })
  })

  it('supports keyboard navigation, mark done with E, read toggle with U, and failure text mapping', async () => {
    const calls = setup([
      item('i', { kind: 'info', category: 'task', at: NOW - 60_000 }),
      item('j', { kind: 'info', category: 'project', task: undefined, project: 'p1', title: 'Next project update', at: NOW - 120_000 }),
    ], {}, 'i')
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'j' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'k' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'e' })
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('i') })
    expect(screen.getByRole('complementary').textContent).toContain('Next project update')
    fireEvent.keyDown(window, { key: 'u' })
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('j', false) })

    expect(INBOX_CATEGORIES).toEqual(['task', 'project', 'goal', 'calendar'])
    expect(categoryLabel('task', t)).toBe('Tasks')
    expect(categoryLabel('project', t)).toBe('Projects')
    expect(categoryLabel('goal', t)).toBe('Goals')
    expect(categoryLabel('calendar', t)).toBe('Calendar')
    const filterButtons = screen.getAllByRole('button').filter(btn => btn.getAttribute('aria-pressed') !== null)
    const pillLabels = filterButtons.map(btn => btn.textContent?.replace(/\d+$/, '').trim())
    expect(pillLabels.slice(-4)).toEqual(['Tasks', 'Projects', 'Goals', 'Calendar'])
    expect(tabOf(item('w', { snoozedUntil: NOW - 1 }), NOW)).toBe('updates')
    expect(snoozePresets(NOW, t).length).toBeGreaterThanOrEqual(3)

    const failure = (status: 'refused' | 'unavailable', key: string) =>
      ({ ok: false, status, reason: { key }, error: { code: 'x', message: 'x' } }) as never
    expect(failureText({ ok: true, value: null } as never, t)).toBeUndefined()
    expect(failureText(failure('refused', 'inbox.not-open'), t)).toBe('This item was already handled.')
    expect(failureText(failure('unavailable', 'x'), t)).toContain('Could not reach')
  })
})

describe('copy and container', () => {
  it('has the same keys in both languages', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })

  it('creates sources that keep their reference and loads the kinds once', async () => {
    const source = { getSnapshot: () => [], subscribe: () => () => undefined }
    const store = {
      load: vi.fn(() => Promise.resolve()), refetch: vi.fn(() => Promise.resolve()), selectKind: vi.fn(() => source),
      project: vi.fn(() => source), act: vi.fn(() => Promise.resolve({ ok: true })),
    }
    const container = createInboxContainer(store as never)
    expect(store.load.mock.calls).toEqual([['inbox'], ['person']])
    expect(container.hooks.items).toBe(source)
    await container.act('markInboxRead', { id: 'a' })
    expect(store.act).toHaveBeenCalledWith('markInboxRead', { id: 'a' })
    await act(async () => { await container.refetch() })
    expect(store.refetch.mock.calls).toEqual([['inbox'], ['person']])
  })
})
