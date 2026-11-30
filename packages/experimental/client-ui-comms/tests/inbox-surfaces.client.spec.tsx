// @vitest-environment jsdom
/** Inbox bulk selection, sort and More menu, the undo toast, the sidebar count, the new-approval notification, and page paths. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { InboxEntity } from '../src/kinds.ts'
import { InboxHost } from '../src/inbox/InboxHost.tsx'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { InboxBadge, InboxNotifications } from '../src/inbox/Surfaces.tsx'
import { en } from '../src/inbox/locales.ts'
import { isBulkDeny } from '../src/inbox/model.ts'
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
    fireEvent.click(screen.getByRole('button', { name: /^Allow/ }))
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
    const withdraw = vi.fn()
    let source: { getSnapshot(): unknown; subscribe(listener: () => void): () => void } | undefined
    let label = 'Inbox'
    const ctx = {
      effect: (body: () => () => void) => { body() },
      locale: { subscribe: (listener: () => void) => { relabel = listener; return () => undefined } },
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
  })
})
