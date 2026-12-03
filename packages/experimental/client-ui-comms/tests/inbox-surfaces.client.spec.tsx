// @vitest-environment jsdom
/** Inbox bulk selection, sort and More menu, the undo toast, the sidebar count, the new-approval notification, and page paths. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { InboxEntity } from '../src/kinds.ts'
import { InboxHost } from '../src/inbox/InboxHost.tsx'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { personName } from '../src/inbox/Reading.tsx'
import { InboxBadge, InboxNotifications } from '../src/inbox/Surfaces.tsx'
import { en } from '../src/inbox/locales.ts'
import { agoLabel, isBulkDeny, kindLabel, riskLabel, scopeLabel, snoozePresets } from '../src/inbox/model.ts'
import { registerPagePath } from '../src/client/paths.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000
const t = makeTranslate(en)
const ok = () => Promise.resolve({ ok: true } as const)

function item(id: string, patch: Partial<InboxEntity> = {}): InboxEntity {
  return {
    id, rev: 1, kind: 'approval', agent: 'atlas', title: `Item ${id}`, body: '', status: 'open', at: NOW - 5 * 60_000, unread: false,
    later: false, repeatable: true, dismissed: false, questions: [], actions: 0, ...patch,
  } as InboxEntity
}

function setup(items: readonly InboxEntity[], patch: Partial<InboxPageProps> = {}) {
  const calls = { onDeny: vi.fn(ok), onDismiss: vi.fn(ok), onRead: vi.fn(ok), onSnooze: vi.fn(ok) }
  function Host() {
    const [selectedId, setSelectedId] = useState<string>()
    return <InboxPage t={t} status="ready" items={items} people={[]} now={NOW} selectedId={selectedId} onSelect={setSelectedId}
      onAllow={ok} onAnswer={ok} onRestore={ok} {...calls} {...patch} />
  }
  render(<Host />)
  return calls
}

describe('bulk selection', () => {
  it('selects all rows, marks them read, and clears', async () => {
    const calls = setup([item('a'), item('b')])
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }))
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('b', true) })
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select' })[0] as HTMLElement)
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select' })[0] as HTMLElement)
    expect(screen.queryByRole('toolbar')).toBeNull()
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Select' })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('denies the selected approvals after a confirmation and tells the agents', async () => {
    const calls = setup([item('a'), item('q', { kind: 'question' })])
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(screen.getByText('Deny 1 requests?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Deny 1 requests?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Deny' }).at(-1) as HTMLElement)
    await waitFor(() => { expect(calls.onDeny).toHaveBeenCalledWith('a') })
    expect(calls.onDeny).toHaveBeenCalledTimes(1)
    expect(isBulkDeny('question')).toBe(false)
  })

  it('marks updates done and reports the rows that need their own decision', async () => {
    const calls = setup([item('i', { kind: 'info' }), item('j', { kind: 'mention' }), item('a')])
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledTimes(2) })
    expect(screen.getByRole('status').textContent).toBe('Marked 2 done')
    fireEvent.click(screen.getByRole('tab', { name: /Priority/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(screen.getByRole('status').textContent).toBe('Marked 0 done. 1 need your own decision')
  })

  it('wakes selected rows in Later and hides done actions there', async () => {
    const calls = setup([item('a', { kind: 'question', later: true }), item('b', { kind: 'question', snoozedUntil: NOW + 60_000 })])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }))
    await waitFor(() => { expect(calls.onSnooze).toHaveBeenCalledWith('b', null) })
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.queryByRole('button', { name: /Select all/ })).toBeNull()
  })
})

describe('sort and menus', () => {
  const rows = () => screen.getAllByText(/^Item [abc]$/).map(row => row.textContent)

  it('orders by newest, oldest, and highest risk', () => {
    setup([item('a', { at: NOW - 3 * 60_000, risk: { level: 'low', note: '' } }), item('b', { at: NOW - 1 * 60_000, risk: { level: 'medium', note: '' } }),
      item('c', { at: NOW - 2 * 60_000, risk: { level: 'high', note: '' } })])
    expect(rows()).toEqual(['Item b', 'Item c', 'Item a'])
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Oldest first' }))
    expect(rows()).toEqual(['Item a', 'Item c', 'Item b'])
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Highest risk first' }))
    expect(rows()).toEqual(['Item c', 'Item b', 'Item a'])
  })

  it('shows filter chips that clear their filter', () => {
    setup([item('a'), item('i', { kind: 'info', unread: true })])
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unread only' }))
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Approval' }))
    fireEvent.click(screen.getByRole('button', { name: 'Approval' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })

  it('offers More only with a destination, and opens it', () => {
    const onOpenAllowances = vi.fn()
    const onOpenNotifications = vi.fn()
    setup([item('a')])
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    cleanup()
    setup([item('a')], { onOpenAllowances, onOpenNotifications })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agent allowances (Settings)' }))
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Notification settings' }))
    expect(onOpenAllowances).toHaveBeenCalled()
    expect(onOpenNotifications).toHaveBeenCalled()
  })
})

describe('surfaces', () => {
  const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)

  it('counts only the items waiting in Priority in the badge', () => {
    const { container } = render(<InboxBadge t={t} useItems={source([item('a'), item('b'), item('i', { kind: 'info' }), item('c', { status: 'denied' })])} />)
    expect(container.textContent).toBe('2')
    cleanup()
    const empty = render(<InboxBadge t={t} useItems={source([])} />)
    expect(empty.container.textContent).toBe('')
  })

  it('notifies about an approval that arrives after the first read, while notifications are on', async () => {
    const openInbox = vi.fn()
    const view = (items: readonly InboxEntity[], enabled: boolean) => (
      <InboxNotifications t={t} useItems={source(items)} useEnabled={source(enabled)} openInbox={openInbox} />
    )
    const { rerender } = render(view([item('a')], true))
    expect(screen.queryByText('An agent request needs your decision.')).toBeNull()
    rerender(view([item('a'), item('b')], true))
    expect(await screen.findByText('An agent request needs your decision.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Inbox' }))
    expect(openInbox).toHaveBeenCalled()
    rerender(view([], true))
    rerender(view([item('c')], false))
    expect(screen.queryByText('An agent request needs your decision.')).toBeNull()
  })
})

describe('undo toast', () => {
  it('offers Undo after an allow and takes the decision back', async () => {
    const undo = vi.fn(() => Promise.resolve({ ok: true }))
    const act = vi.fn(() => Promise.resolve({ ok: true, undo: { undo } }))
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source([item('a')])} usePeople={source([])} act={act as never}
      refetch={() => Promise.resolve()} clock={() => NOW} />)
    fireEvent.click(screen.getByText('Item a'))
    fireEvent.click(screen.getByRole('button', { name: /Allow/ }))
    await screen.findByText('Allowed')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalled()
    expect(screen.queryByText('Allowed')).toBeNull()
  })

  it('does not offer Undo after waking an item', async () => {
    const act = vi.fn(() => Promise.resolve({ ok: true, undo: { undo: vi.fn() } }))
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source([item('q', { kind: 'question', later: true })])}
      usePeople={source([])} act={act as never} refetch={() => Promise.resolve()} clock={() => NOW} />)
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    fireEvent.click(screen.getByText('Item q'))
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('snoozeInbox', { id: 'q', until: null }) })
    expect(screen.queryByText('Moved to Later')).toBeNull()
  })
})

describe('page path', () => {
  it('registers a one-crumb path that follows the locale and withdraws with the effect', () => {
    let relabel = (): void => undefined
    const stopLocale = vi.fn()
    const withdraw = vi.fn()
    let disposeEffect: (() => void) | undefined
    let source: { getSnapshot(): unknown; subscribe(listener: () => void): () => void } | undefined
    let label = 'Inbox'
    const ctx = {
      effect: (body: () => () => void) => { disposeEffect = body() },
      locale: { subscribe: (listener: () => void) => { relabel = listener; return stopLocale } },
      breadcrumbs: { register: (_id: string, registered: NonNullable<typeof source>) => { source = registered; return withdraw } },
    }
    registerPagePath(ctx as never, 'comms-inbox' as never, () => label)
    const listener = vi.fn()
    const stop = source?.subscribe(listener)
    expect(source?.getSnapshot()).toEqual([{ id: 'comms-inbox', label: 'Inbox' }])
    label = '收件箱'
    act(() => { relabel() })
    expect(listener).toHaveBeenCalled()
    expect(source?.getSnapshot()).toEqual([{ id: 'comms-inbox', label: '收件箱' }])
    stop?.()
    disposeEffect?.()
    expect(stopLocale).toHaveBeenCalledOnce()
    expect(withdraw).toHaveBeenCalledOnce()
  })
})

describe('inbox model, reading, page, and host edge branches', () => {
  const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)

  it('covers model labels, age buckets, snooze presets, and assertNever', () => {
    expect(riskLabel('low', t)).toBe('Low risk')
    expect(agoLabel(NOW - 2 * 3_600_000, NOW, t)).toBe('2 h ago')
    expect(agoLabel(NOW - 3 * 86_400_000, NOW, t)).toBe('3 d ago')
    expect(personName(new Map(), undefined, t)).toBe('')

    // Monday at 17:00 local time: toMonday wraps to 7 and 'today' (16:00) is omitted
    const mondayLate = new Date(2026, 0, 5, 17, 0, 0, 0).getTime()
    const presets = snoozePresets(mondayLate, t)
    expect(presets.map(p => p.id)).toEqual(['hour', 'tomorrow', 'monday'])

    expect(() => scopeLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => kindLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => riskLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
  })

  it('handles search keyboard, filter reset, sorting ties, empty tabs, typing guards, and overlay close', () => {
    const calls = setup([
      item('a', { at: NOW - 10_000, unread: true, consequence: 'Deletes cache', risk: { level: 'low', note: '' } }),
      item('b', { at: NOW - 20_000, unread: false, kind: 'question' }),
      item('c', { at: NOW - 30_000, kind: 'question' }),
      item('d1', { status: 'denied', decidedAt: NOW - 5_000, at: NOW - 50_000 }),
      item('d2', { status: 'withdrawn', at: NOW - 40_000 }),
      item('l1', { kind: 'question', later: true }),
      item('l2', { kind: 'question', later: true }),
    ])

    // Typing guards on input, textarea, contenteditable
    const ta = document.createElement('textarea')
    const ce = document.createElement('div')
    Object.defineProperty(ce, 'isContentEditable', { value: true })
    document.body.append(ta, ce)
    fireEvent.keyDown(ta, { key: 'j' })
    fireEvent.keyDown(ce, { key: 'j' })
    ta.remove()
    ce.remove()

    // Mark all read with mixed read/unread items
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }))
    expect(calls.onRead).toHaveBeenCalledWith('a', true)

    // Risk sort with non-approval (undefined risk -> low) and tie-breaker
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Highest risk first' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Approval' }))
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'All' }))

    // Empty updates tab, done tab sort, later tab sort
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    expect(screen.getByText('No other updates')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'j' }) // step on empty list
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    expect(screen.getByText('Withdrawn')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))

    // Search input Escape/Enter/other keys & clear search button
    fireEvent.click(screen.getByRole('tab', { name: /Priority/ }))
    const search = screen.getByRole('textbox', { name: /search inbox/i })
    fireEvent.keyDown(search, { key: 'a' })
    fireEvent.keyDown(search, { key: 'Escape' })
    fireEvent.change(search, { target: { value: 'deletes cache' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getByRole('group', { name: 'Item a' })).toBeTruthy()
    // ApprovalCard keyboard guards: typing in input + unrelated key
    fireEvent.keyDown(search, { key: 'd' })
    fireEvent.keyDown(document.body, { key: 'x' })
    // Close OverlayPanel via Escape
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect((search as HTMLInputElement).value).toBe('')
    fireEvent.change(search, { target: { value: 'zzzz-no-match' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear search' }).at(-1) as HTMLElement)
    expect((search as HTMLInputElement).value).toBe('')
  })

  it('renders error without retry and reading pane details/outcomes', () => {
    setup([], { status: 'error', onRetry: undefined })
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()

    const onOpenSession = vi.fn()
    const items: InboxEntity[] = [
      item('q1', {
        kind: 'question', consequence: 'Needs choice', basis: 'Policy 1',
        questions: [{ id: 'qq1', question: 'Pick?', detail: 'More detail', multiSelect: false, options: [{ label: 'Opt' }] }],
      }),
      item('f1', { kind: 'failure', toolCall: { toolName: 'run', sessionId: 'sess-1' } }),
      item('c1', { status: 'allowed' } as never),
      item('c2', { kind: 'question', status: 'answered', answer: { text: 'Yes' } } as never),
      item('c3', { kind: 'question', status: 'answered', decidedBy: 'chika', answer: { text: '' } } as never),
    ]
    setup(items, { onOpenSession })
    fireEvent.click(screen.getByText('Item q1'))
    expect(screen.getByText('Needs choice')).toBeTruthy()
    expect(screen.getByText('Policy 1')).toBeTruthy()
    expect(screen.getByText('More detail')).toBeTruthy()
    // Submit empty reply form
    const input = screen.getByPlaceholderText('Write your answer')
    fireEvent.submit(input.closest('form') as HTMLFormElement)

    fireEvent.click(screen.getByText('Item f1'))
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(onOpenSession).toHaveBeenCalledWith('sess-1')

    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    fireEvent.click(screen.getByText('Item c1'))
    expect(screen.getAllByText(/Allowed/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByText('Item c2'))
    expect(screen.getByText('Answered: Yes')).toBeTruthy()
    fireEvent.click(screen.getByText('Item c3'))
    expect(screen.getByText('Answered by chika')).toBeTruthy()
  })

  it('wires InboxHost status states, focus listener, clock tick, all action callbacks, failures, and toast onDone', async () => {
    vi.useFakeTimers()
    try {
      const refetch = vi.fn(() => Promise.resolve())
      const actFn = vi.fn(async (name: string) => {
        if (name === 'denyRequest') return { ok: false as const, status: 'unavailable' as const }
        return { ok: true as const, undo: { undo: vi.fn() } }
      })
      let focusListener: ((id: string) => void) | undefined
      const onFocusItem = (listener: (id: string) => void) => { focusListener = listener; return () => { focusListener = undefined } }

      const { rerender } = render(<InboxHost t={t} useInbox={source({ status: 'loading' }) as never} useItems={source([])} usePeople={source([])}
        act={actFn as never} refetch={refetch} clock={() => NOW} />)
      expect(screen.getByRole('status')).toBeTruthy()

      rerender(<InboxHost t={t} useInbox={source({ status: 'error' }) as never} useItems={source([])} usePeople={source([])}
        act={actFn as never} refetch={refetch} clock={() => NOW} />)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(refetch).toHaveBeenCalledOnce()

      const items: InboxEntity[] = [
        item('a1'),
        item('d1', { kind: 'decision' }),
        item('q1', { kind: 'question', questions: [] }),
        item('i1', { kind: 'info' }),
        item('r1', { kind: 'info', dismissed: true }),
        item('r2', { kind: 'info', dismissed: true, completion: 42 }),
      ]
      let clockTick = NOW
      rerender(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source(items)} usePeople={source([])}
        act={actFn as never} refetch={refetch} onFocusItem={onFocusItem} clock={() => { clockTick += 1000; return clockTick }} />)

      act(() => { vi.advanceTimersByTime(30_000) })
      act(() => { focusListener?.('a1') })
      fireEvent.click(screen.getByRole('button', { name: /Deny/ }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('denyRequest', { id: 'a1' })

      fireEvent.click(screen.getByRole('button', { name: 'Mark unread' }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('markInboxRead', { id: 'a1', read: false })

      // Answer with choice
      act(() => { focusListener?.('d1') })
      fireEvent.click(screen.getByRole('button', { name: /Yes, go ahead/ }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('answerInbox', { id: 'd1', choice: 'approved' })

      // Answer with text
      act(() => { focusListener?.('q1') })
      const input = screen.getByPlaceholderText('Write your answer')
      fireEvent.change(input, { target: { value: 'Looks good' } })
      fireEvent.submit(input.closest('form') as HTMLFormElement)
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('answerInbox', { id: 'q1', text: 'Looks good' })

      // Dismiss and let undo toast auto-close via onDone
      act(() => { focusListener?.('i1') })
      fireEvent.click(screen.getByRole('button', { name: /^Mark done/ }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('dismissInbox', { id: 'i1' })
      act(() => { vi.advanceTimersByTime(10_000) })

      // Restore without and with completion
      act(() => { focusListener?.('r1') })
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('restoreInboxItem', { id: 'r1' })

      act(() => { focusListener?.('r2') })
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
      await act(async () => { await Promise.resolve() })
      expect(actFn).toHaveBeenCalledWith('restoreInboxItem', { id: 'r2', completion: 42 })

      // InboxNotifications toast auto-dismiss onDone
      cleanup()
      const { rerender: rerenderNotif } = render(
        <InboxNotifications t={t} useItems={source([item('n1')])} useEnabled={source(true)} openInbox={vi.fn()} />,
      )
      rerenderNotif(<InboxNotifications t={t} useItems={source([item('n1'), item('n2')])} useEnabled={source(true)} openInbox={vi.fn()} />)
      expect(screen.getByText('An agent request needs your decision.')).toBeTruthy()
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(screen.queryByText('An agent request needs your decision.')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
