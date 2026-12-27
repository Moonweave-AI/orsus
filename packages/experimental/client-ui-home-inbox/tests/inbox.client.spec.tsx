// @vitest-environment jsdom
/** Inbox page tests: the four lists, every item kind, the reading pane, snooze, and the container. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntitySurfaceContext, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { InboxEntity, PersonEntity } from '../src/inbox/kinds.ts'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
import { failureText, InboxHost, type InboxHostProps } from '../src/inbox/InboxHost.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import { INBOX_CATEGORIES, categoryLabel, nextReminder, snoozePresets, tabOf } from '../src/inbox/model.ts'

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

/** Chooses one category in the Filter and sort menu. */
function filterBy(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name }))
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

describe('sender names', () => {
  const sender = '33dc746c-0000-4000-8000-000000000000'
  const view = (members: NonNullable<InboxHostProps['useMembers']> | undefined) => {
    const items = [item('r', { kind: 'decision', agent: sender, title: 'Approve review' })]
    const props = {
      t, useInbox: select => select({ status: 'ready' } as never), useItems: select => select(items),
      usePeople: select => select(PEOPLE), ...members === undefined ? {} : { useMembers: members },
      act: vi.fn(), refetch: vi.fn(), history: () => Promise.resolve([]), titleOf: () => undefined, cards: { t },
    } as Partial<InboxHostProps> as InboxHostProps
    render(<InboxHost {...props} />)
  }

  it('names a sender without a person entity from the Space member directory', () => {
    view(select => select([{ principalId: sender, name: 'Product teammate', human: true } as never]))
    expect(screen.getByText('Product teammate · Decision')).toBeTruthy()
    expect(document.body.textContent).not.toContain(sender)
  })

  it('names the automation behind an alert and draws no portrait for it', () => {
    setup([item('a', { kind: 'failure', agent: 'automations', title: 'Nightly check' })])
    expect(screen.getByText(`${en.automationSender} · ${en.runFailed}`)).toBeTruthy()
    expect(document.body.textContent).not.toContain(en.unknownMember)
    expect(document.querySelector('[data-row="a"] [data-size="28"] svg')).not.toBeNull()
  })

  it('calls a sender nobody holds an unknown member', () => {
    view(undefined)
    expect(screen.getByText(`${en.unknownMember} · Decision`)).toBeTruthy()
    expect(document.body.textContent).not.toContain(sender)
  })
})

describe('domain filtering and states', () => {
  it('puts requests in Priority and updates in Other, whatever raised them', () => {
    setup([
      item('apv', { kind: 'approval', category: undefined, task: undefined, title: 'Approve bash', unread: true }),
      item('q', { kind: 'question', category: undefined, task: undefined, title: 'Runtime question' }),
      item('m', { kind: 'mention', category: undefined, task: undefined, title: 'Mention in chat', unread: true }),
      item('g1', { category: 'goal', task: undefined, goal: 'goal-1', title: 'Goal KR 60/100' }),
    ])
    expect(screen.getByText('2 waiting on you')).toBeTruthy()
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Priority2', 'Other1', 'Snoozed', 'Done'])
    expect(screen.getByText('Approve bash')).toBeTruthy()
    expect(screen.getByText('Runtime question')).toBeTruthy()
    expect(screen.queryByText('Mention in chat')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    expect(screen.getByText('Mention in chat')).toBeTruthy()
    expect(screen.getByText('Goal KR 60/100')).toBeTruthy()
  })

  it('filters by item kind and by area', () => {
    setup([
      item('a', { kind: 'review', category: 'task', title: 'Review alpha' }),
      item('b', { kind: 'decision', category: 'goal', task: undefined, goal: 'g', title: 'Decide beta' }),
    ])
    // A narrow list caps the box around each row's badges, which the list names.
    expect(screen.getByText('Review alpha').closest('[role="listitem"]')
      ?.querySelector('[data-inbox-badges]')?.parentElement?.className).toContain('rowBadges')
    filterBy('Decision')
    expect(screen.queryByText('Review alpha')).toBeNull()
    filterBy('All')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Filter by area' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Tasks' }))
    expect(screen.getByText('Review alpha')).toBeTruthy()
    expect(screen.queryByText('Decide beta')).toBeNull()
  })

  it('shows Inbox zero when no items exist (Empty)', () => {
    setup([])
    expect(screen.getByText('Inbox zero')).toBeTruthy()
  })

  it.each([['Other', 'No other updates'], ['Snoozed', 'Nothing snoozed'], ['Done', 'Nothing handled yet']])(
    'explains the empty %s tab in its own words', (tab, title) => {
      setup([])
      fireEvent.click(screen.getByRole('tab', { name: tab }))
      expect(screen.getByRole('heading', { name: title })).toBeTruthy()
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

  it('explains empty lists, a filter, and a search with no match', () => {
    setup([item('t1', { kind: 'review', title: 'Task alpha' })])
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    expect(screen.getByText('No other updates')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    expect(screen.getByText('Nothing snoozed')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.getByText('Nothing handled yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Priority/ }))
    filterBy('Approval')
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
    expect(screen.getByText('1 result')).toBeTruthy()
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
      consequence: 'Updates [Roadmap](orsus://page/p-10) and [Deploy Checklist](orsus://task/t-77).',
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

  it('moves a settled item out of its list into Done', async () => {
    const resolvedShared = item('shared-1', { title: 'Shared resolved task', status: 'resolved', dismissed: false })
    expect(tabOf(resolvedShared, NOW)).toBe('done')

    function StatefulHost() {
      const [rows, setRows] = useState<readonly InboxEntity[]>([item('t1', { title: 'Task update 1' }), resolvedShared])
      const [selectedId, setSelectedId] = useState<string | undefined>()
      const settle = (id: string) => {
        setRows(prev => prev.map(row => row.id === id ? { ...row, status: 'resolved' } : row))
        return Promise.resolve({ ok: true } as const)
      }
      return (
        <InboxPage t={t} status="ready" items={rows} people={PEOPLE} now={NOW} selectedId={selectedId} onSelect={setSelectedId}
          onAllow={ok} onDeny={ok} onAnswer={settle} onRead={ok} onSnooze={ok} onDismiss={settle} onRestore={ok} />
      )
    }

    render(<StatefulHost />)
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByText('Task update 1'))
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await waitFor(() => { expect(screen.getByText('No other updates')).toBeTruthy() })
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    const listRegion = within(screen.getByRole('region', { name: 'Inbox list' }))
    expect(listRegion.getByText('Task update 1')).toBeTruthy()
    expect(listRegion.getByText('Shared resolved task')).toBeTruthy()
    fireEvent.click(listRegion.getByText('Task update 1'))
    expect(screen.queryByRole('button', { name: 'Mark unread' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark read' })).toBeNull()
  })

  it('answers a question and allows or denies an approval, showing the request and its history', async () => {
    const asked = setup([item('q', { kind: 'question', title: 'Which vendor?' })], {}, 'q')
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: ' Ask them ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => { expect(asked.onAnswer).toHaveBeenCalledWith('q', { text: 'Ask them' }) })
    cleanup()
    const history = vi.fn(() => Promise.resolve([{ id: 'e1', actor: 'chika', key: 'inbox.read-marked', at: NOW }]))
    const approval = item('p', {
      kind: 'approval', title: 'Push to main', capability: 'bash',
      toolCall: { toolName: 'bash', arguments: '{"command":"git push"}', sessionId: 's1' },
    })
    const calls = setup([approval], { history, titleOf: () => 'Ship 2.0' }, 'p')
    expect(screen.getByRole('complementary').textContent).toContain('git push')
    expect(await screen.findByText('2 events')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(calls.onAllow).toHaveBeenCalledWith('p', 'once') })
    cleanup()
    const denied = setup([approval], {}, 'p')
    fireEvent.click(screen.getByRole('button', { name: /Deny/ }))
    await waitFor(() => { expect(denied.onDeny).toHaveBeenCalledWith('p') })
  })

  it('advances after a snooze only while the reader is still in the list they snoozed from', async () => {
    let landed: (value: Awaited<ReturnType<typeof ok>>) => void = () => {}
    const onSnooze = vi.fn(() => new Promise<Awaited<ReturnType<typeof ok>>>((resolve) => { landed = resolve }))
    setup([item('t', { kind: 'review', title: 'First' }), item('u', { kind: 'review', title: 'Second' })], { onSnooze }, 't')
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ }))
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    await act(async () => { landed(await ok()) })
    expect(screen.getByRole('complementary').textContent).toContain('First')
    expect(screen.getByRole('tab', { name: /Snoozed/ }).getAttribute('aria-selected')).toBe('true')
  })

  it('snoozes, validates custom snooze time, and wakes items', async () => {
    const calls = setup([item('t', { kind: 'review', title: 'Task snooze' })], {}, 't')
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('t', NOW + 3_600_000) })

    // Snoozing closes the reading pane.
    await waitFor(() => { expect(screen.queryByRole('complementary')).toBeNull() })
    fireEvent.click(screen.getByText('Task snooze'))
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick date and time…' }))
    const field = screen.getByLabelText('Remind me at')
    fireEvent.change(field, { target: { value: '2001-01-01T09:00' } })
    const confirm = () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Snooze/ })) }
    confirm()
    expect(screen.getByText('Pick a time in the future')).toBeTruthy()
    fireEvent.change(field, { target: { value: '2099-01-01T09:00' } })
    confirm()
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('t', new Date('2099-01-01T09:00').getTime()) })

    cleanup()
    const woke = setup([item('s', { kind: 'review', snoozedUntil: NOW + 3_600_000 })], {}, 's')
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }))
    await waitFor(() => { expect(woke.onSnooze).toHaveBeenCalledWith('s', null) })
  })

  it('supports keyboard navigation, mark done with E, read toggle with U, and failure text mapping', async () => {
    const calls = setup([
      item('i', { kind: 'info', category: 'task', at: NOW - 60_000 }),
      item('j', { kind: 'info', category: 'project', task: undefined, project: 'p1', title: 'Next project update', at: NOW - 120_000 }),
    ], {}, 'i')
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'h' })
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('i', nextReminder(NOW)) })
    fireEvent.keyDown(window, { key: 'k' })
    fireEvent.keyDown(window, { key: 'j' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'k' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'e' })
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('i') })
    expect(screen.getByRole('complementary').textContent).toContain('Next project update')
    fireEvent.keyDown(window, { key: 'u' })
    expect(calls.onRead).not.toHaveBeenCalledWith('j', false)

    expect(INBOX_CATEGORIES).toEqual(['task', 'project', 'goal', 'calendar'])
    expect(categoryLabel('task', t)).toBe('Tasks')
    expect(categoryLabel('project', t)).toBe('Projects')
    expect(categoryLabel('goal', t)).toBe('Goals')
    expect(categoryLabel('calendar', t)).toBe('Calendar')
    expect(tabOf(item('w', { snoozedUntil: NOW - 1 }), NOW)).toBe('other')
    expect(snoozePresets(NOW, t).length).toBeGreaterThanOrEqual(3)

    const failure = (status: 'refused' | 'unavailable', key: string) =>
      ({ ok: false, status, reason: { key }, error: { code: 'x', message: 'x' } }) as never
    expect(failureText({ ok: true, value: null } as never, t)).toBeUndefined()
    expect(failureText(failure('refused', 'inbox.not-open'), t)).toBe('This item was already handled.')
    expect(failureText(failure('refused', 'inbox.decision-forbidden'), t)).toBe('Only an owner of this Space or an approver can decide this request.')
    expect(failureText(failure('unavailable', 'x'), t)).toContain('Could not reach')
    for (const key of ['inbox.question-closed', 'inbox.decision-invalid']) {
      expect(failureText(failure('refused', key), t, 'answerInbox')).toContain('no longer waiting')
      expect(failureText(failure('refused', key), t, 'decideInbox')).toBe('Could not complete this action.')
    }
  })
})

describe('copy and container', () => {
  it('has the same keys in both languages', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })

  it('creates sources that keep their reference and loads the kinds once', async () => {
    const source = { getSnapshot: () => [], subscribe: () => () => undefined }
    const byId = new Map([['t1', { title: 'Fix login' }], ['p1', { name: 'Ship 2.0' }]])
    const store = {
      load: vi.fn(() => Promise.resolve()), refetch: vi.fn(() => Promise.resolve()), selectKind: vi.fn(() => source),
      project: vi.fn(() => source), act: vi.fn(() => Promise.resolve({ ok: true })),
      select: vi.fn(() => ({ getSnapshot: () => ({ byId }), subscribe: () => () => undefined })),
      activity: vi.fn(() => Promise.resolve({ ok: true, value: { items: [
        { id: 'e2', actor: { id: 'chika' }, text: { key: 'inbox.snoozed' }, at: 2 },
        { id: 'e1', actor: { id: 'chika' }, text: { key: 'inbox.read-marked' }, at: 1 },
      ] } })),
    }
    const container = createInboxContainer(store as never)
    expect(store.load.mock.calls).toEqual([['inbox'], ['person'], ['task'], ['project'], ['allowance']])
    expect((await container.history('i1')).map(row => row.id)).toEqual(['e1', 'e2'])
    expect([container.titleOf('task', 't1'), container.titleOf('project', 'p1'), container.titleOf('task', 'none')])
      .toEqual(['Fix login', 'Ship 2.0', undefined])
    expect(container.hooks.items).toBe(source)
    await container.act('markInboxRead', { id: 'a' })
    expect(store.act).toHaveBeenCalledWith('markInboxRead', { id: 'a' })
    await container.runAgain('rule-1')
    expect(store.act).toHaveBeenCalledWith('runNow', { kind: 'automation', id: 'rule-1' })
    await act(async () => { await container.refetch() })
    expect(store.refetch.mock.calls).toEqual([['inbox'], ['person']])
  })
})

describe('a viewer of the Space', () => {
  it('reads a request with no way to decide, answer, snooze, or dismiss it', () => {
    const calls = setup([item('apv', { kind: 'approval', category: undefined, task: undefined, title: 'Approve bash' })], { viewer: true }, 'apv')
    expect(screen.queryByRole('button', { name: /^Allow/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Deny/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Snooze/ })).toBeNull()
    fireEvent.keyDown(window, { key: 'e' })
    fireEvent.keyDown(window, { key: 'h' })
    expect(calls.onDismiss).not.toHaveBeenCalled()
    expect(calls.onSnooze).not.toHaveBeenCalled()
  })
})

const rowTitles = (): string[] => Array.from(screen.getByRole('region', { name: 'Inbox list' }).querySelectorAll('[data-row]'))
  .map(row => row.getAttribute('data-row') as string)

const pickFromMenu = (menu: string, name: string): void => {
  fireEvent.click(screen.getByRole('button', { name: menu }))
  fireEvent.click(screen.getByRole(name === 'Unread only' ? 'menuitemcheckbox' : 'menuitemradio', { name }))
}

describe('finding the next thing to handle', () => {
  it('orders by risk, and the Snoozed list by wake time', () => {
    setup([
      item('note', { kind: 'question', at: NOW - 1 }),
      item('once', { kind: 'approval', at: NOW - 3 }),
      item('again', { kind: 'approval', repeatable: true, at: NOW - 2 }),
      item('older', { kind: 'question', at: NOW - 9 }),
      item('deferred', { kind: 'question', later: true }),
      item('timed', { kind: 'question', snoozedUntil: NOW + 3_600_000 }),
      item('deferred2', { kind: 'question', later: true }),
    ])
    pickFromMenu('Filter and sort', 'Highest risk first')
    expect(rowTitles()).toEqual(['once', 'again', 'note', 'older'])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    expect(rowTitles()).toEqual(['deferred', 'deferred2', 'timed'])
  })

  it('shows each filter as a chip that clears it', async () => {
    setup([item('a', { kind: 'review', unread: true }), item('b', { kind: 'decision' })])
    const clear = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }
    filterBy('Task review')
    expect(rowTitles()).toEqual(['a'])
    clear('Task review')
    pickFromMenu('Filter and sort', 'Unread only')
    expect(rowTitles()).toEqual(['a'])
    clear('Unread')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Filter by area' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Goals' }))
    expect(screen.getByText('Nothing matches the filter')).toBeTruthy()
    clear('Goals')
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Filter by area' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Calendar' }))
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Filter by area' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'All' }))
    expect(rowTitles()).toEqual(['a', 'b'])
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }))
    expect(await screen.findByText('All marked read')).toBeTruthy()
  })

  it('works the search box from the keyboard', () => {
    setup([item('a', { kind: 'review', title: 'Alpha report' }), item('b', { kind: 'review', title: 'Beta report', at: NOW - 9 * 60_000 })])
    const search = screen.getByRole<HTMLInputElement>('textbox', { name: 'Search inbox' })
    // A key the input method owns is no shortcut.
    fireEvent.keyDown(window, { key: '/', keyCode: 229 })
    expect(document.activeElement).not.toBe(search)
    fireEvent.keyDown(window, { key: '/' })
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'report' } })
    fireEvent.keyDown(search, { key: 'Escape', keyCode: 229 })
    expect(search.value).toBe('report')
    // Ordinary typing keys keep their browser default.
    expect(fireEvent.keyDown(search, { key: 'x' })).toBe(true)
    expect(search.value).toBe('report')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toContain('Alpha')
    search.focus()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    search.focus()
    // Enter that confirms composed text opens nothing.
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(search, { key: 'Enter', keyCode: 229 })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(document.activeElement).toBe(document.body)
    search.focus()
    fireEvent.change(search, { target: { value: 'nothing here' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.change(search, { target: { value: 'beta' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('complementary').textContent).toContain('Beta report')
  })

  it('moves along the rows with J and K while nothing is open', () => {
    setup([item('a', { kind: 'review' }), item('b', { kind: 'review', at: NOW - 9 * 60_000 })])
    const focused = () => document.activeElement?.textContent
    fireEvent.keyDown(window, { key: 'x' })
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.keyDown(window, { key: 'j' })
    expect(focused()).toContain('Item a')
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(focused()).toContain('Item b')
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(focused()).toContain('Item b')
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(focused()).toContain('Item a')
  })

  it('checks and unchecks the open item with X, and leaves E and H alone where they do not apply', () => {
    const calls = setup([item('a', { kind: 'review' }), item('s', { kind: 'question', later: true, snoozedUntil: NOW + 60_000 })], {}, 'a')
    fireEvent.keyDown(window, { key: 'x' })
    expect(screen.getByText('1 selected')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'x' })
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.keyDown(window, { key: 'e' })
    fireEvent.keyDown(window, { key: 'q' })
    expect(calls.onDismiss).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    fireEvent.click(screen.getByText('Item s'))
    fireEvent.keyDown(window, { key: 'h' })
    expect(calls.onSnooze).toHaveBeenCalledWith('s', nextReminder(NOW))
    expect(screen.getByRole('complementary').textContent).toContain('Item s')
  })

  it('steps through the list with the reading pane buttons', () => {
    setup([item('a', { kind: 'review' }), item('b', { kind: 'review', at: NOW - 9 * 60_000 })], {}, 'a')
    const pane = () => screen.getByRole('complementary').textContent
    fireEvent.click(screen.getByRole('button', { name: 'Next item' }))
    expect(pane()).toContain('Item b')
    fireEvent.click(screen.getByRole('button', { name: 'Previous item' }))
    expect(pane()).toContain('Item a')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('complementary')).toBeNull()
  })
})

describe('refused and bulk actions', () => {
  const refuse = (reason: string) => vi.fn(() => Promise.resolve({ ok: false as const, reason }))

  it('keeps the selection and says why when a bulk action is refused', async () => {
    setup([item('a'), item('b')], { onDismiss: refuse('') })
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(await screen.findByText('Could not complete this action.')).toBeTruthy()
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('counts the selected requests that Mark done leaves for the reader', async () => {
    const calls = setup([item('a', { kind: 'approval' }), item('b', { kind: 'question' })])
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(await screen.findByText('Marked 0 done. 1 need your own decision')).toBeTruthy()
    expect(calls.onDismiss).not.toHaveBeenCalled()
  })

  it('cancels a bulk denial, keeps the selection when every denial fails, and drops the notice later', async () => {
    vi.useFakeTimers()
    try {
      const onDeny = refuse('This item was already handled.')
      setup([item('a', { kind: 'approval' }), item('b', { kind: 'approval' })], { onDeny })
      fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
      fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
      expect(onDeny).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
      await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deny' })) })
      expect(screen.getByRole('alert').textContent).toBe('This item was already handled.')
      expect(screen.getByText('2 selected')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a question with one of its options from the More menu, and stays when it is refused', async () => {
    const questions = [{ id: 'q1', question: 'Which?', options: [{ label: 'Acme' }, { label: 'Globex' }], multiSelect: false }] as const satisfies InboxEntity['questions']
    const onAnswer = vi.fn()
      .mockResolvedValueOnce({ ok: false, reason: 'Write an answer or pick one.' })
      .mockResolvedValue({ ok: true })
    setup([item('q', { kind: 'question', title: 'Vendor', questions }), item('r', { kind: 'question', title: 'Next', at: NOW - 9 * 60_000 })],
      { onAnswer }, 'q')
    const answerWith = (option: string) => {
      const more = within(screen.getByRole('complementary')).getByRole('button', { name: 'Detail options' })
      fireEvent.click(more)
      fireEvent.click(screen.getByRole('menuitem', { name: `Answer: ${option}` }))
    }
    answerWith('Acme')
    expect(await screen.findByText('Write an answer or pick one.')).toBeTruthy()
    expect(screen.getByRole('complementary').textContent).toContain('Vendor')
    answerWith('Globex')
    await waitFor(() => { expect(screen.getByRole('complementary').textContent).toContain('Next') })
    expect(onAnswer).toHaveBeenLastCalledWith('q', { choice: 'Globex' })
  })

  it('asks for one answer per question and sends them together', async () => {
    const questions = [
      { id: 'q1', question: 'Which vendor?', options: [{ label: 'Acme' }, { label: 'Globex' }], multiSelect: false },
      { id: 'q2', question: 'Which regions?', options: [{ label: 'North' }, { label: 'South' }], multiSelect: true },
      { id: 'q3', question: 'Any limit?', options: [], multiSelect: false },
    ] satisfies InboxEntity['questions']
    const { onAnswer } = setup([item('q', { kind: 'question', title: 'Vendor', questions })], {}, 'q')
    const pane = within(screen.getByRole('complementary'))
    const send = pane.getByRole('button', { name: 'Send' })
    for (const name of ['Acme', 'Globex', 'North', 'South']) fireEvent.click(pane.getByRole('button', { name }))
    expect(send).toHaveProperty('disabled', true)
    expect(pane.getByText('Answer every question first.')).toBeTruthy()
    fireEvent.change(pane.getByRole('textbox', { name: 'Answer: Any limit?' }), { target: { value: ' 500 ' } })
    fireEvent.click(send)
    await waitFor(() => { expect(onAnswer).toHaveBeenCalledWith('q', { answers: [
      { id: 'q1', selected: ['Globex'] }, { id: 'q2', selected: ['North', 'South'] }, { id: 'q3', selected: [], text: '500' },
    ] }) })
  })

  it('labels handled, withdrawn and failed rows with who decided', () => {
    setup([
      item('yes', { kind: 'approval', status: 'allowed', decidedBy: 'chika' }),
      item('no', { kind: 'approval', status: 'denied' }),
      item('gone', { kind: 'question', status: 'withdrawn', decidedAt: NOW }),
    ])
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    const list = screen.getByRole('region', { name: 'Inbox list' }).textContent
    expect(list).toContain('Allowed · Chika')
    expect(list).toContain('Denied')
    expect(list).toContain('Withdrawn')
  })

  it('offers no Retry on a load error without a reload', () => {
    setup([], { status: 'error', onRetry: undefined })
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

describe('reading pane outcomes', () => {
  const allowance = { id: 'g1', item: 'yes', label: 'bash', scope: 'session', status: 'active' } as const

  it('states who closed a request and what was said', () => {
    const closed: [InboxPatch, string][] = [
      [{ kind: 'question', status: 'resolved', decidedBy: 'chika', answer: { text: 'Use Acme' } }, 'Answered by Chika: Use Acme'],
      [{ kind: 'question', status: 'resolved', answer: { text: '', choice: 'approved' } }, 'Answered · approved'],
      [{ kind: 'question', status: 'resolved', answer: { text: '' } }, 'Answered'],
      [{ kind: 'decision', status: 'resolved', decidedBy: 'chika' }, 'Chika · Done'],
      [{ kind: 'decision', status: 'resolved' }, 'Done'],
      [{ kind: 'approval', status: 'denied', decidedBy: 'ghost' }, 'Denied by Ghost (retired)'],
      [{ kind: 'approval', status: 'allowed', decidedBy: 'chika', scope: 'session' }, 'Allowed by Chika · This session'],
      [{ kind: 'approval', status: 'allowed', decidedBy: 'chika', storedAllowance: true }, 'Allowed by an allowance from Chika'],
      [{ kind: 'approval', status: 'allowed', decidedBy: 'chika', scope: 'session', allowanceNotStored: true }, en.allowanceNotStored],
    ]
    for (const [patch, words] of closed) {
      setup([item('c', { ...patch, title: 'Closed' })], {}, 'c')
      expect(screen.getByRole('complementary').textContent).toContain(words)
      cleanup()
    }
  })

  it('revokes the allowance an approval created and shows why it could not', async () => {
    const onRevokeAllowance = vi.fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValue({ ok: false, reason: 'Could not reach the workspace.' })
    const onOpenAgentSettings = vi.fn()
    setup([item('yes', { kind: 'approval', status: 'allowed', decidedBy: 'chika' })],
      { allowances: new Map([['yes', allowance]]), onRevokeAllowance, onOpenAgentSettings }, 'yes')
    fireEvent.click(screen.getByRole('button', { name: en['allowance.manage'] }))
    expect(onOpenAgentSettings).toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['allowance.revoke'] })) })
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en['allowance.revoke'] })) })
    expect(screen.getByRole('alert').textContent).toBe('Could not reach the workspace.')
    expect(onRevokeAllowance).toHaveBeenCalledWith('g1')
  })

  it('opens the work session from the history of a tool request, with unknown events read as a change', async () => {
    const onOpenSource = vi.fn()
    const history = () => Promise.resolve([{ id: 'e1', actor: 'chika', key: 'inbox.something-else', at: NOW }])
    const current = item('a', { kind: 'approval', toolCall: { sessionId: 's1', toolName: 'bash', arguments: '{}' } })
    const onOpenAgentSettings = vi.fn()
    setup([current], { history, onOpenSource, onOpenAgentSettings }, 'a')
    fireEvent.click(await screen.findByRole('button', { name: /History/ }))
    expect(screen.getByRole('complementary').textContent).toContain(en.eventChanged)
    fireEvent.click(screen.getByRole('button', { name: en.openSession }))
    expect(onOpenSource).toHaveBeenCalledWith(current)
    fireEvent.click(screen.getByRole('button', { name: en.askedAdjustLink }))
    expect(onOpenAgentSettings).toHaveBeenCalled()
  })

  it('keeps a question open with the reason when the answer is refused, and sends nothing empty', async () => {
    const onAnswer = vi.fn(() => Promise.resolve({ ok: false as const, reason: en.questionNoLongerWaiting }))
    setup([item('q', { kind: 'question' })], { onAnswer }, 'q')
    const field = screen.getByRole('textbox', { name: 'Answer' })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(onAnswer).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'Yes' } })
    await act(async () => { fireEvent.submit(field.closest('form') as HTMLFormElement) })
    expect(screen.getByRole('alert').textContent).toBe(en.questionNoLongerWaiting)
    fireEvent.click(screen.getByRole('button', { name: kit.en.dismissError }))
    expect(screen.queryByRole('alert')).toBeNull()
    await act(async () => { fireEvent.submit(field.closest('form') as HTMLFormElement) })
    expect(screen.getByRole('alert').textContent).toBe(en.questionNoLongerWaiting)
  })

  it('sends one answer while the first is still on its way', () => {
    const onAnswer = vi.fn(() => new Promise<never>(() => {}))
    setup([item('q', { kind: 'question' })], { onAnswer }, 'q')
    const field = screen.getByRole('textbox', { name: 'Answer' })
    fireEvent.change(field, { target: { value: 'Yes' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(onAnswer).toHaveBeenCalledOnce()
  })

  it('offers to open the work session of a question and answers it in place', async () => {
    const onOpenSource = vi.fn()
    const current = item('w', { kind: 'question', workSession: 'work-1' })
    const calls = setup([current], { onOpenSource }, 'w')
    // The reply row and the history both offer the Session.
    fireEvent.click(screen.getAllByRole('button', { name: en.openSession }).at(-1)!)
    expect(onOpenSource).toHaveBeenCalledWith(current)
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: 'Yes' } })
    await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: 'Answer' }).closest('form') as HTMLFormElement) })
    expect(calls.onAnswer).toHaveBeenCalledOnce()
  })

  it('closes the question of an agent without an answer', async () => {
    const calls = setup([item('w', { kind: 'question', workSession: 'work-1' })], {}, 'w')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.notNow })) })
    expect(calls.onDismiss).toHaveBeenCalledWith('w')
  })

  it('offers the session and dismissal on a failed run', async () => {
    const onOpenSource = vi.fn()
    const current = item('f', { kind: 'failure', channelId: 'ch-1' })
    const calls = setup([current], { onOpenSource }, 'f')
    fireEvent.click(screen.getByRole('button', { name: en.openSession }))
    expect(onOpenSource).toHaveBeenCalledWith(current)
    fireEvent.click(screen.getByRole('button', { name: en.dismiss }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('f') })
  })

  it('tells a viewer why a question cannot be answered', () => {
    setup([item('q', { kind: 'question' })], { viewer: true }, 'q')
    expect(screen.getByText(en['viewer.body'])).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Answer' })).toBeNull()
  })
})

describe('closing the reading pane', () => {
  it('closes on Escape from inside the pane and ignores history that arrives afterwards', async () => {
    let arrive: (rows: readonly never[]) => void = () => {}
    const history = () => new Promise<readonly never[]>((resolve) => { arrive = resolve })
    setup([item('a', { kind: 'review' })], { history }, 'a')
    const inside = within(screen.getByRole('complementary')).getByRole('button', { name: en.previousItem })
    inside.focus()
    fireEvent.keyDown(inside, { key: 'Escape' })
    expect(screen.queryByRole('complementary')).toBeNull()
    await act(async () => { arrive([]) })
  })
})
