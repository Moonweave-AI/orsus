// @vitest-environment jsdom
/** Inbox page: states, every item kind, allow scopes, deny, answers, Later, dismiss and restore, read marks, and the container. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { InboxEntity, PersonEntity } from '../src/kinds.ts'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
import { failureText } from '../src/inbox/InboxHost.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import { scopesOf, snoozePresets, tabOf } from '../src/inbox/model.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000
const t = makeTranslate(en)
const ok = () => Promise.resolve({ ok: true } as const)

const person = (id: string, name: string, kind: PersonEntity['kind'] = 'agent', status: PersonEntity['status'] = 'active'): PersonEntity =>
  ({ id, rev: 1, kind, name, status } as PersonEntity)
const PEOPLE = [person('atlas', 'Atlas'), person('chika', 'Chika', 'human'), person('ghost', 'Ghost', 'agent', 'retired')]

function item(id: string, patch: Partial<InboxEntity> = {}): InboxEntity {
  return {
    id, rev: 1, kind: 'approval', agent: 'atlas', title: `Item ${id}`, body: '', status: 'open', at: NOW - 5 * 60_000, unread: false,
    later: false, repeatable: true, dismissed: false, questions: [], actions: 0, ...patch,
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

describe('states', () => {
  it('shows the list with the waiting count and tab counts (Data)', () => {
    setup([item('a'), item('b', { kind: 'info', body: 'Done building.' }), item('c', { status: 'allowed', decidedBy: 'chika', decidedAt: NOW })])
    expect(screen.getByText('1 waiting on you')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Priority/ })).toBeTruthy()
    expect(screen.getByText('Item a')).toBeTruthy()
    expect(screen.getByText('Medium risk')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.getByText('Allowed · Chika')).toBeTruthy()
  })

  it('shows Inbox zero when nothing was ever posted (Empty)', () => {
    setup([])
    expect(screen.getByText('Inbox zero')).toBeTruthy()
    expect(screen.getByText('Nothing is waiting on you')).toBeTruthy()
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

  it('explains each empty tab and a search or filter with no match', () => {
    setup([item('a', { kind: 'info' }), item('b', { kind: 'question' })])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    expect(screen.getByText('Nothing in Later')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.getByText('Nothing handled yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Priority/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Update' }))
    expect(screen.getByText('Nothing matches the filter')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'zzz' } })
    expect(screen.getByText('No results for "zzz"')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' })[0] as HTMLElement)
    expect(screen.getByText('Item b')).toBeTruthy()
  })

  it('finds items by title or agent name across tabs', () => {
    setup([item('a', { title: 'Install the plugin' }), item('b', { status: 'denied', title: 'Delete branch' })])
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'delete' } })
    expect(screen.getByText('1 results')).toBeTruthy()
    expect(screen.getByText('Delete')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search inbox' }), { target: { value: 'atlas' } })
    expect(screen.getByText('2 results')).toBeTruthy()
  })
})

describe('item kinds', () => {
  it('renders an approval with its tool call, risk, and scope choices', () => {
    setup([item('a', {
      title: 'Run the migration', consequence: 'Changes the staging database', capability: 'run-code',
      toolCall: { toolName: 'terminal', arguments: 'pnpm migrate', sessionId: 's1' }, risk: { level: 'medium', note: 'Writes data' },
    })], {}, 'a')
    const card = screen.getByRole('group', { name: 'Run the migration' })
    expect(within(card).getByText('Changes the staging database')).toBeTruthy()
    expect(within(card).getByText('pnpm migrate')).toBeTruthy()
    expect(within(card).getByText('Writes data')).toBeTruthy()
    expect(within(card).getByText('Medium risk')).toBeTruthy()
    expect(within(card).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual(
      expect.arrayContaining(['This time', 'This session', '1 hour', 'Always (charter change)']))
  })

  it('offers only once and always for a high-risk approval', () => {
    setup([item('a', { repeatable: false })], {}, 'a')
    const card = screen.getByRole('group', { name: 'Item a' })
    expect(within(card).queryByRole('button', { name: 'This session' })).toBeNull()
    expect(within(card).queryByRole('button', { name: '1 hour' })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Always (charter change)' })).toBeTruthy()
    expect(scopesOf(item('x', { repeatable: true, risk: { level: 'high', note: '' } }))).toEqual(['once', 'always'])
  })

  it('renders a question with options and a free-text answer', async () => {
    const calls = setup([item('q', {
      kind: 'question', title: 'Which region?', body: 'Pick where to deploy.',
      questions: [{ id: 'q1', question: 'Region', header: 'Deploy', options: [{ label: 'EU' }, { label: 'US' }], multiSelect: false }],
    })], {}, 'q')
    expect(screen.getByText('Pick where to deploy.')).toBeTruthy()
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: ' Both ' } })
    fireEvent.click(send)
    await waitFor(() => { expect(calls.onAnswer).toHaveBeenCalledWith('q', { text: 'Both' }) })
  })

  it('answers a question with an option', async () => {
    const calls = setup([item('q', {
      kind: 'question', title: 'Which region?', questions: [{ id: 'q1', question: 'Region', options: [{ label: 'EU' }], multiSelect: false }],
    })], {}, 'q')
    fireEvent.click(screen.getByRole('button', { name: 'EU' }))
    await waitFor(() => { expect(calls.onAnswer).toHaveBeenCalledWith('q', { choice: 'EU' }) })
  })

  it('answers a decision and a review with approved or rejected', async () => {
    const calls = setup([item('d', { kind: 'decision', title: 'Ship it?' }), item('r', { kind: 'review', title: 'Review the task' })], {}, 'd')
    fireEvent.click(screen.getByRole('button', { name: 'Yes, go ahead' }))
    await waitFor(() => { expect(calls.onAnswer).toHaveBeenCalledWith('d', { choice: 'approved' }) })
    cleanup()
    const again = setup([item('r', { kind: 'review', title: 'Review the task' })], {}, 'r')
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    await waitFor(() => { expect(again.onAnswer).toHaveBeenCalledWith('r', { choice: 'rejected' }) })
  })

  it('renders a failure that opens its session or is dismissed', async () => {
    const calls = setup([item('f', { kind: 'failure', title: 'Build failed', toolCall: { toolName: 'build', sessionId: 'sess-9' } })], {}, 'f')
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(calls.onOpenSession).toHaveBeenCalledWith('sess-9')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('f') })
  })

  it('renders an update and a mention that are marked done and restored', async () => {
    const calls = setup([item('i', { kind: 'info', title: 'Release notes', body: 'Version 2 shipped.' })], {}, 'i')
    expect(screen.getByText('Version 2 shipped.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('i') })
    cleanup()
    const restored = setup([item('m', { kind: 'mention', title: 'Atlas mentioned you', dismissed: true, completion: 7 })], {}, 'm')
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(restored.onRestore).toHaveBeenCalledWith('m', 7) })
  })

  it('renders a drafted message', () => {
    setup([item('dr', { kind: 'decision', title: 'Send the reply?', draft: { to: ['chika'], subject: 'Re: launch', body: 'Hello team' } })], {}, 'dr')
    expect(screen.getByText('Re: launch')).toBeTruthy()
    expect(screen.getByText('Hello team')).toBeTruthy()
  })

  it('shows who decided a closed request and a withdrawn notice for a retired agent', () => {
    setup([item('a', { status: 'denied', decidedBy: 'chika', scope: 'once' }), item('w', { status: 'withdrawn', agent: 'ghost' })], {}, 'a')
    expect(screen.getByText('Denied by Chika · This time')).toBeTruthy()
    cleanup()
    setup([item('w', { status: 'withdrawn', agent: 'ghost' })], {}, 'w')
    expect(screen.getByRole('status').textContent).toBe('Ghost (retired) was retired, so this request was withdrawn.')
  })

  it('shows who answered a question and what was said', () => {
    setup([item('q', { kind: 'question', status: 'resolved', decidedBy: 'chika', answer: { text: '', choice: 'EU' } })], {}, 'q')
    expect(screen.getByText('Answered by Chika · EU')).toBeTruthy()
  })
})

describe('decisions', () => {
  it.each([
    ['This time', 'once'], ['This session', 'session'], ['1 hour', 'hour'], ['Always (charter change)', 'always'],
  ] as const)('allows with the %s scope', async (label, scope) => {
    const calls = setup([item('a'), item('b')], {}, 'a')
    fireEvent.click(within(screen.getByRole('group', { name: 'Item a' })).getByRole('button', { name: label }))
    if (scope === 'always') expect(screen.getByText(/Always changes this agent/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    await waitFor(() => { expect(calls.onAllow).toHaveBeenCalledWith('a', scope) })
    await waitFor(() => { expect(screen.getByRole('group', { name: 'Item b' })).toBeTruthy() })
  })

  it('denies from the button and from the D key, and allows from Cmd+Enter', async () => {
    const calls = setup([item('a', { at: NOW - 1000 }), item('b', { at: NOW - 2000 }), item('c', { at: NOW - 3000 })], {}, 'a')
    fireEvent.click(screen.getByRole('button', { name: /Deny/ }))
    await waitFor(() => { expect(calls.onDeny).toHaveBeenCalledWith('a') })
    await screen.findByRole('group', { name: 'Item b' })
    fireEvent.keyDown(document, { key: 'd' })
    await waitFor(() => { expect(calls.onDeny).toHaveBeenCalledWith('b') })
    await screen.findByRole('group', { name: 'Item c' })
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(calls.onAllow).toHaveBeenCalledWith('c', 'once') })
  })

  it('reports a refused decision inline and keeps the item open', async () => {
    const calls = setup([item('a')], {}, 'a')
    calls.onAllow.mockResolvedValueOnce({ ok: false, reason: 'This item was already handled.' } as never)
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('This item was already handled.')
    expect(screen.getByRole('group', { name: 'Item a' })).toBeTruthy()
  })

  it('translates the reasons of failed actions', () => {
    const failure = (status: 'refused' | 'unavailable', key: string) =>
      ({ ok: false, status, reason: { key }, error: { code: 'x', message: 'x' } }) as never
    expect(failureText({ ok: true, value: null } as never, t)).toBeUndefined()
    expect(failureText(failure('refused', 'inbox.not-open'), t)).toBe('This item was already handled.')
    expect(failureText(failure('refused', 'inbox.scope-not-offered'), t)).toContain('Pick another scope')
    expect(failureText(failure('refused', 'inbox.agent-decides'), t)).toBe('An agent cannot decide.')
    expect(failureText(failure('refused', 'inbox.answer-empty'), t)).toContain('Write an answer')
    expect(failureText(failure('refused', 'other'), t)).toBe('Could not complete this action.')
    expect(failureText(failure('unavailable', 'x'), t)).toContain('Could not reach')
  })
})

describe('read marks, Later, and keys', () => {
  it('marks an unread request read when it opens, and toggles the mark', async () => {
    const calls = setup([item('a', { unread: true, kind: 'question' })], {}, 'a')
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('a', true) })
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }))
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledTimes(2) })
  })

  it('leaves an unread update unread until the member decides, and marks all read', async () => {
    const calls = setup([item('i', { kind: 'info', unread: true }), item('j', { kind: 'info', unread: true })], {}, 'i')
    expect(calls.onRead).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }))
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('j', true) })
    expect(calls.onRead).toHaveBeenCalledWith('i', true)
  })

  it('snoozes with a preset', async () => {
    const calls = setup([item('q', { kind: 'question', title: 'Which region?' })], {}, 'q')
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'In 1 hour' }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('q', NOW + 3_600_000) })
  })

  it('validates a custom time and snoozes with a future one', async () => {
    const calls = setup([item('q', { kind: 'question' })], {}, 'q')
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pick date and time…' }))
    const field = screen.getByLabelText('Remind me at')
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(screen.getByText('Choose a date and time')).toBeTruthy()
    fireEvent.change(field, { target: { value: '2001-01-01T09:00' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(screen.getByText('Pick a time in the future')).toBeTruthy()
    fireEvent.change(field, { target: { value: '2099-01-01T09:00' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('q', new Date('2099-01-01T09:00').getTime()) })
  })

  it('cannot snooze an approval, and wakes or reschedules an item in Later', async () => {
    setup([item('a')], {}, 'a')
    expect(screen.getByText('The agent is waiting, so this cannot be snoozed')).toBeTruthy()
    cleanup()
    const calls = setup([item('q', { kind: 'question', snoozedUntil: NOW + 3_600_000 })], {}, 'q')
    expect(screen.getAllByText('Snoozed').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('q', null) })
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'In 1 hour' }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('q', NOW + 3_600_000) })
  })

  it('lists Later items by wake time and returns them when the time passes', () => {
    const woke = item('q', { kind: 'question', snoozedUntil: NOW - 1 })
    expect(tabOf(woke, NOW)).toBe('needs')
    expect(tabOf(item('q', { kind: 'question', later: true }), NOW)).toBe('later')
    expect(tabOf(item('i', { kind: 'info', dismissed: true }), NOW)).toBe('done')
    expect(tabOf(item('i', { kind: 'info' }), NOW)).toBe('updates')
    setup([item('a', { kind: 'question', title: 'Second', snoozedUntil: NOW + 7_200_000 }),
      item('b', { kind: 'question', title: 'First', snoozedUntil: NOW + 3_600_000 })])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    expect(screen.getAllByText(/^(First|Second)$/).map(row => row.textContent)).toEqual(['First', 'Second'])
    expect(snoozePresets(NOW, t).length).toBeGreaterThanOrEqual(3)
  })

  it('moves with J and K, steps with the pane controls, searches with /, and closes', async () => {
    setup([item('a', { at: NOW - 60_000 }), item('b', { at: NOW - 120_000 })], {}, 'a')
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'j' })
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'k' })
    expect(screen.getByText('1 / 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next item' }))
    expect(screen.getByText('2 / 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous item' }))
    fireEvent.keyDown(window, { key: '/' })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search inbox' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close reading pane' }))
    await waitFor(() => { expect(screen.queryByRole('complementary')).toBeNull() })
  })

  it('dismisses an open update with E and advances', async () => {
    const calls = setup([item('i', { kind: 'info', at: NOW - 60_000 }), item('j', { kind: 'info', title: 'Next update', at: NOW - 120_000 })], {}, 'i')
    fireEvent.keyDown(window, { key: 'e' })
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('i') })
    expect(screen.getByRole('complementary').textContent).toContain('Next update')
    fireEvent.keyDown(window, { key: 'u' })
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('j', false) })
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
