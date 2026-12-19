// @vitest-environment jsdom
/** Domain Inbox bulk selection, sort/filter menus, undo toast, sidebar count, notifications, and page paths. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { InboxHost } from '../src/inbox/InboxHost.tsx'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { personName } from '../src/inbox/Reading.tsx'
import { InboxBadge, InboxNotifications } from '../src/inbox/Surfaces.tsx'
import { en } from '../src/inbox/locales.ts'
import { agoLabel, categoryLabel, kindLabel, riskLabel, scopeLabel, snoozePresets } from '../src/inbox/model.ts'
import { registerPagePath } from '../src/client/paths.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000
const t = makeTranslate(en)
const ok = () => Promise.resolve({ ok: true } as const)

type InboxPatch = { readonly [K in keyof InboxEntity]?: InboxEntity[K] | undefined }

function item(id: string, patch: InboxPatch = {}): InboxEntity {
  return {
    id, rev: 1, kind: 'info', category: 'task', task: `task-${id}`, agent: 'atlas', title: `Item ${id}`, body: '', status: 'open', at: NOW - 5 * 60_000, unread: false,
    later: false, repeatable: false, dismissed: false, questions: [], actions: 0, ...patch,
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
  it('selects all rows, marks them read or done, and clears', async () => {
    const calls = setup([item('a'), item('b')])
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mark read' }))
    await waitFor(() => { expect(calls.onRead).toHaveBeenCalledWith('b', true) })
    expect(screen.queryByRole('toolbar')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledTimes(2) })
    expect(screen.getByRole('status').textContent).toBe('Marked 2 done')
  })

  it('wakes selected rows in Later and hides done actions there', async () => {
    const calls = setup([item('a', { later: true }), item('b', { snoozedUntil: NOW + 60_000 })])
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

  it('orders by newest and oldest', () => {
    setup([
      item('a', { at: NOW - 3 * 60_000 }),
      item('b', { at: NOW - 1 * 60_000 }),
      item('c', { at: NOW - 2 * 60_000 }),
    ])
    expect(rows()).toEqual(['Item b', 'Item c', 'Item a'])
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Oldest first' }))
    expect(rows()).toEqual(['Item a', 'Item c', 'Item b'])
  })

  it('offers More only with notification settings and never shows agent allowances', () => {
    const onOpenAllowances = vi.fn()
    const onOpenNotifications = vi.fn()
    setup([item('a')])
    expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
    cleanup()
    setup([item('a')], { onOpenAllowances, onOpenNotifications })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.queryByRole('menuitem', { name: /allowances/i })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Notification settings' }))
    expect(onOpenNotifications).toHaveBeenCalled()
  })
})

describe('surfaces', () => {
  const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)

  it('counts only open domain Inbox items in the badge and ignores runtime permission approvals', () => {
    const { container } = render(
      <InboxBadge
        t={t}
        useItems={source([
          item('apv', { kind: 'approval', category: undefined, task: undefined }),
          item('t1', { kind: 'review', category: 'task' }),
          item('g1', { kind: 'info', category: 'goal', task: undefined, goal: 'g1', unread: true }),
          item('done1', { kind: 'info', category: 'task', dismissed: true }),
        ])}
      />,
    )
    expect(container.textContent).toBe('2')
    cleanup()
    const empty = render(<InboxBadge t={t} useItems={source([item('apv', { kind: 'approval', category: undefined, task: undefined })])} />)
    expect(empty.container.textContent).toBe('')
  })

  it('notifies only about new domain items and ignores runtime permission approvals', async () => {
    const openInbox = vi.fn()
    const view = (items: readonly InboxEntity[], enabled: boolean) => (
      <InboxNotifications t={t} useItems={source(items)} useEnabled={source(enabled)} openInbox={openInbox} />
    )
    const { rerender } = render(view([item('a')], true))
    rerender(view([item('a'), item('apv', { kind: 'approval', category: undefined, task: undefined, title: 'Approve bash' })], true))
    expect(screen.queryByText('Approve bash')).toBeNull()

    rerender(view([item('a'), item('g2', { category: 'goal', task: undefined, goal: 'g2', title: 'Goal KR reached 60%' })], true))
    expect(await screen.findByText('Goal KR reached 60%')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Inbox' }))
    expect(openInbox).toHaveBeenCalled()
  })
})

describe('undo toast and page path', () => {
  it('offers Undo after marking a domain item done and takes it back', async () => {
    const undo = vi.fn(() => Promise.resolve({ ok: true }))
    const actFn = vi.fn(() => Promise.resolve({ ok: true, undo: { undo } }))
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source([item('a')])} usePeople={source([])} act={actFn as never}
      refetch={() => Promise.resolve()} clock={() => NOW} />)
    fireEvent.click(screen.getByText('Item a'))
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await screen.findByText('Marked done')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalled()
    expect(screen.queryByText('Marked done')).toBeNull()
  })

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
    registerPagePath(ctx as never, 'comms-inbox' as never, () => ({ group: 'Workspace', panel: label }))
    const listener = vi.fn()
    const stop = source?.subscribe(listener)
    expect(source?.getSnapshot()).toEqual([
      { id: 'comms-inbox:group', label: 'Workspace' },
      { id: 'comms-inbox', label: 'Inbox' },
    ])
    label = '收件箱'
    act(() => { relabel() })
    expect(listener).toHaveBeenCalled()
    expect(source?.getSnapshot()).toEqual([
      { id: 'comms-inbox:group', label: 'Workspace' },
      { id: 'comms-inbox', label: '收件箱' },
    ])
    stop?.()
    disposeEffect?.()
    expect(stopLocale).toHaveBeenCalledOnce()
    expect(withdraw).toHaveBeenCalledOnce()
  })

  it('covers model helper labels and assertNever guards', () => {
    expect(riskLabel('low', t)).toBe('Low risk')
    expect(agoLabel(NOW - 2 * 3_600_000, NOW, t)).toBe('2 h ago')
    expect(agoLabel(NOW - 3 * 86_400_000, NOW, t)).toBe('3 d ago')
    expect(personName(new Map(), undefined, t)).toBe('')
    const mondayLate = new Date(2026, 0, 5, 17, 0, 0, 0).getTime()
    expect(snoozePresets(mondayLate, t).map(p => p.id)).toEqual(['hour', 'tomorrow', 'monday'])
    expect(() => scopeLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => kindLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => riskLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => categoryLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
  })
})
