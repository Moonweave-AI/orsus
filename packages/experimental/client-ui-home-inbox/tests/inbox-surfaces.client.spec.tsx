// @vitest-environment jsdom
/** Domain Inbox bulk selection, sort/filter menus, undo toast, sidebar count, notifications, and page paths. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { InboxEntity } from '../src/inbox/kinds.ts'
import { AllowanceNote, allowancesByItem, type InboxAllowance } from '../src/inbox/AllowanceNote.tsx'
import { InboxHost, type InboxHostProps } from '../src/inbox/InboxHost.tsx'
import { ApprovalCard } from '../src/inbox/ApprovalCard.tsx'
import { SnoozeMenu } from '../src/inbox/Snooze.tsx'
import { createInboxContainer } from '../src/inbox/container.ts'
import { requestWords } from '../src/inbox/request.ts'
import { InboxPage, type InboxPageProps } from '../src/inbox/InboxPage.tsx'
import { personName } from '../src/inbox/Reading.tsx'
import { InboxBadge, InboxNotifications } from '../src/inbox/Surfaces.tsx'
import { en, zh } from '../src/inbox/locales.ts'
import { agoLabel, categoryLabel, kindLabel, riskLabel, scopeLabel, localizedItem, snoozePresets, nextReminder, reminderLabel } from '../src/inbox/model.ts'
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
  it('selects all rows, marks them done, and clears', async () => {
    const calls = setup([item('a'), item('b')])
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mark read' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledTimes(2) })
    expect((await screen.findByRole('alert')).textContent).toBe('Marked 2 done')
  })

  it('denies only the selected approvals and questions, after a confirmation', async () => {
    const calls = setup([item('a', { kind: 'approval', title: 'Push' }), item('b', { kind: 'review' })])
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(screen.getByRole('dialog').textContent).toContain('Deny 1 request?')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deny' }))
    await waitFor(() => { expect(calls.onDeny).toHaveBeenCalledWith('a') })
    expect(calls.onDeny).toHaveBeenCalledTimes(1)
  })

  it('wakes selected rows in Snoozed and hides done actions there', async () => {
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
      item('a', { kind: 'review', at: NOW - 3 * 60_000 }),
      item('b', { kind: 'review', at: NOW - 1 * 60_000 }),
      item('c', { kind: 'review', at: NOW - 2 * 60_000 }),
    ])
    expect(rows()).toEqual(['Item b', 'Item c', 'Item a'])
    fireEvent.click(screen.getByRole('button', { name: 'Filter and sort' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Oldest first' }))
    expect(rows()).toEqual(['Item a', 'Item c', 'Item b'])
  })

  it('offers the settings entries and marks every open update done from More', async () => {
    const onOpenNotifications = vi.fn()
    const onOpenAgentSettings = vi.fn()
    const calls = setup([item('a'), item('d', { kind: 'review' })], { onOpenNotifications, onOpenAgentSettings })
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Notification settings' }))
    expect(onOpenNotifications).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agent allowances (Settings)' }))
    expect(onOpenAgentSettings).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark all updates done' }))
    await waitFor(() => { expect(calls.onDismiss).toHaveBeenCalledWith('a') })
    expect(calls.onDismiss).toHaveBeenCalledTimes(1)
  })
})

describe('surfaces', () => {
  const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)

  it('counts the Priority list in the badge', () => {
    const { container } = render(
      <InboxBadge
        t={t}
        useItems={source([
          item('apv', { kind: 'approval', category: undefined, task: undefined }),
          item('t1', { kind: 'review', category: 'task' }),
          item('g1', { kind: 'info', category: 'goal', task: undefined, goal: 'g1', unread: true }),
          item('done1', { kind: 'review', status: 'resolved' }),
          item('later1', { kind: 'review', later: true }),
          item('life', { kind: 'decision', section: 'resident-lifecycle' }),
        ])}
      />,
    )
    expect(container.textContent).toBe('2')
    cleanup()
    const empty = render(<InboxBadge t={t} useItems={source([item('a')])} />)
    expect(empty.container.textContent).toBe('')
  })

  it('notifies only about new domain items and ignores runtime permission approvals', async () => {
    const openInbox = vi.fn()
    const view = (items: readonly InboxEntity[], enabled: boolean, status = 'ready') => (
      <InboxNotifications t={t} useInbox={source({ status })} useItems={source(items)} useEnabled={source(enabled)} openInbox={openInbox} />
    )
    const { rerender } = render(view([], true, 'loading'))
    // The first complete load brings what was already waiting.
    rerender(view([item('a')], true))
    expect(screen.queryByText('Item a')).toBeNull()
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
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByText('Item a'))
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await screen.findByText('Marked done')
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalled()
    expect(screen.queryByText('Marked done')).toBeNull()
  })

  it('withdraws the earlier Undo while the next action is still being stored', async () => {
    const undos = [vi.fn(() => Promise.resolve({ ok: true })), vi.fn(() => Promise.resolve({ ok: true }))]
    const second = Promise.withResolvers<object>()
    const actFn = vi.fn().mockResolvedValueOnce({ ok: true, undo: { undo: undos[0] } }).mockReturnValueOnce(second.promise)
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source([item('a'), item('b')])} usePeople={source([])}
      act={actFn as never} refetch={() => Promise.resolve()} clock={() => NOW} />)
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByText('Item a'))
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    await screen.findByRole('button', { name: 'Undo' })
    // The detail moved on to Item b.
    fireEvent.click(screen.getByRole('button', { name: /Mark done/ }))
    expect(actFn).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    second.resolve({ ok: true, undo: { undo: undos[1] } })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(undos[0]).not.toHaveBeenCalled()
    expect(undos[1]).toHaveBeenCalledOnce()
  })

  it('takes back every item of a bulk Mark done with one Undo and counts the ones it could not', async () => {
    const undos = [
      vi.fn(() => Promise.resolve({ ok: true })),
      vi.fn(() => Promise.resolve({ ok: false, status: 'unavailable' })),
    ]
    let made = 0
    const actFn = vi.fn(() => Promise.resolve({ ok: true, undo: { undo: undos[made++]! } }))
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source([item('a'), item('b')])}
      usePeople={source([])} act={actFn as never} refetch={() => Promise.resolve()} clock={() => NOW} />)
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    for (const undo of undos) expect(undo).toHaveBeenCalledOnce()
    expect(await screen.findByText('Restored 1. 1 could not be restored')).toBeTruthy()
  })

  it('opens the item named in the address', () => {
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    window.history.replaceState(null, '', '#/inbox/b')
    try {
      render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never}
        useItems={source([item('a', { kind: 'review' }), item('b', { kind: 'review' })])} usePeople={source([])}
        act={vi.fn() as never} refetch={() => Promise.resolve()} clock={() => NOW} />)
      expect(within(screen.getByRole('complementary')).getByRole('heading', { name: 'Item b' })).toBeTruthy()
      window.history.replaceState(null, '', '#/inbox/a')
      fireEvent(window, new HashChangeEvent('hashchange'))
      expect(within(screen.getByRole('complementary')).getByRole('heading', { name: 'Item a' })).toBeTruthy()
    } finally {
      window.history.replaceState(null, '', window.location.pathname)
    }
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
    expect(personName(new Map(), 'session', t)).toBe('Work Session')
    const mondayLate = new Date(2026, 0, 5, 17, 0, 0, 0).getTime()
    expect(snoozePresets(mondayLate, t).map(p => p.id)).toEqual(['hour', 'tomorrow', 'monday'])
    expect(() => scopeLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => kindLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => riskLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
    expect(() => categoryLabel('bogus' as never, t)).toThrow('unhandled Inbox value')
  })
})

describe('host-written text', () => {
  it('writes a notice and a tool approval in the reader language and keeps other stored text', () => {
    const notice = localizedItem(item('a', {
      activity: { verb: 'taskCreated', actor: 'Scout', title: 'Ship', meta: { priority: 'P1' } },
    }), t)
    expect(notice.title).toContain('Ship')
    expect(notice.body).toContain('Scout')
    expect(notice.body).toContain('P1')
    const toolCall = { sessionId: 's', callId: 'c', toolName: 'bash' } as InboxEntity['toolCall']
    const approval = item('b', { kind: 'approval', toolCall, title: 'Approve bash', body: "Tool 'bash' needs approval." })
    expect(localizedItem(approval, t)).toMatchObject({ title: 'Approve Bash', body: 'The tool Bash needs approval.' })
    const own = item('c', { title: 'Old title', body: 'Old body' })
    expect(localizedItem(own, t)).toBe(own)
  })

  it('shows a title that Orsus wrote in the reader language and leaves content as it is', () => {
    const chinese = makeTranslate(zh)
    const call = item('d', {
      kind: 'approval', title: '“Report” wants to use a tool', body: "Call tool 'send' on MCP server 'mail' with {}",
      wording: {
        title: { key: 'automation.mcp-call', params: { name: 'Report' } },
        body: { key: 'automation.mcp-call.body', params: { tool: 'send', server: 'mail', input: '{"to":"{name}"}' } },
      },
    })
    expect(localizedItem(call, chinese)).toMatchObject({ title: '“Report”想使用一个工具', body: '调用 MCP 服务器“mail”上的工具“Send”，内容：{"to":"{name}"}' })
    expect(localizedItem(call, t).title).toBe('“Report” wants to use a tool')
    const note = 'The Session sandbox is read-only: the call cannot modify files.'
    const sandboxed = item('s', { kind: 'approval', consequence: note, risk: { level: 'low', sandboxMode: 'read-only', note } })
    expect(localizedItem(sandboxed, chinese)).toMatchObject({
      consequence: '会话沙箱为只读：这次调用不能修改文件。', risk: { note: '会话沙箱为只读：这次调用不能修改文件。' },
    })
    expect(localizedItem({ ...sandboxed, consequence: 'Merges review 7' }, chinese).consequence).toBe('Merges review 7')
    const request = item('e', { title: 'English', body: 'GET https://example.com/', wording: { title: { key: 'automation.http', params: { name: 'Report' } } } })
    expect(localizedItem(request, chinese)).toMatchObject({ title: '“Report”想发送一个网络请求', body: 'GET https://example.com/' })
    // A key this version does not know keeps the stored English text.
    const unknown = item('f', { title: 'Stored', body: 'Body', wording: { title: { key: 'from.the.future' } } })
    expect(localizedItem(unknown, chinese)).toBe(unknown)
  })
})

describe('reminders', () => {
  it('says so when a snoozed item returns at its time', () => {
    const snoozed = item('a', { kind: 'question', snoozedUntil: NOW + 60_000 })
    const page = (now: number) => <InboxPage t={t} status="ready" items={[snoozed]} people={[]} now={now} selectedId={undefined}
      onSelect={() => {}} onAllow={ok} onDeny={ok} onAnswer={ok} onRestore={ok} onDismiss={ok} onRead={ok} onSnooze={ok} />
    const view = render(page(NOW))
    view.rerender(page(NOW + 61_000))
    expect(screen.getByRole('alert').textContent).toContain('Item a')
  })
})

describe('approval decision source and allowance', () => {
  it('shows why the policy asked in plain language without raw rule IDs or capability codes, and nothing for an item without a record', () => {
    const askedBy = { actionClass: 'external-send', level: 2, mode: 'auto', by: 'rule', rule: 'AUTONOMY_L0' } as const
    setup([
      item('a', { kind: 'approval', title: 'Send', askedBy, capability: 'shell_exec' }),
      item('b', { kind: 'approval', title: 'Old' }),
    ])
    fireEvent.click(screen.getByText('Send'))
    const detailText = screen.getByRole('complementary').textContent ?? ''
    expect(detailText).not.toContain('AUTONOMY_L0')
    expect(detailText).not.toContain('external-send')
    expect(detailText).not.toContain('shell_exec')
    expect(detailText.toLowerCase()).toContain('running commands')
    expect(detailText.toLowerCase()).toContain('sending data externally')
    fireEvent.click(screen.getByText('Old'))
    expect(screen.queryByText('Decision source')).toBeNull()
  })

  it('shows a plain actionable message instead of a single word when an approval action throws', async () => {
    setup([item('a', { kind: 'approval', title: 'Push' })], {
      onAllow: () => Promise.reject(new Error('network drop')),
    })
    fireEvent.click(screen.getByText('Push'))
    fireEvent.click(screen.getByRole('button', { name: /Allow$/ }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(en.couldNotReachTheWorkspace)
    expect(alert.textContent).not.toBe('Failed')
  })

  it('reads allowances by the item that approved each, skipping unusable entries', () => {
    const byId = new Map<string, unknown>([
      ['1', { id: '1', item: 'a', capability: 'bash', scope: 'hour', status: 'active', expiresAt: NOW }],
      ['2', { id: '2', item: 'b', capability: 'bash', scope: 'bogus', status: 'active' }],
    ])
    expect([...allowancesByItem({ byId }).keys()]).toEqual(['a'])
    expect(allowancesByItem(undefined).size).toBe(0)
  })

  it('states an allowance, revokes an active one, and opens its settings', () => {
    const allowance: InboxAllowance = { id: 'g1', item: 'a', label: 'bash', scope: 'hour', status: 'active', expiresAt: NOW + 90_000 }
    const onRevoke = vi.fn()
    const onManage = vi.fn()
    const view = render(<AllowanceNote allowance={allowance} jobScoped={false} now={NOW} t={t} onRevoke={onRevoke} onManage={onManage} />)
    expect(view.container.textContent).toContain(t('allowance.minutesLeft', { n: 2 }))
    fireEvent.click(screen.getByRole('button', { name: en['allowance.revoke'] }))
    expect(onRevoke).toHaveBeenCalledWith('g1')
    fireEvent.click(screen.getByRole('button', { name: en['allowance.manage'] }))
    expect(onManage).toHaveBeenCalledOnce()
    for (const [patch, key] of [
      [{ status: 'revoked' }, 'allowance.revoked'], [{ status: 'expired' }, 'allowance.ended'],
      [{ expiresAt: undefined, scope: 'always' }, 'allowance.always'], [{ expiresAt: undefined }, 'allowance.thisSession'],
    ] as const) {
      view.rerender(<AllowanceNote allowance={{ ...allowance, ...patch }} jobScoped={false} now={NOW} t={t} onRevoke={onRevoke} />)
      expect(view.container.textContent).toContain(en[key])
    }
    view.rerender(<AllowanceNote allowance={{ ...allowance, scope: 'session', expiresAt: undefined }} jobScoped now={NOW} t={t} onRevoke={onRevoke} />)
    expect(view.container.textContent).toContain(en['allowance.scope.job'])
    expect(view.container.textContent).toContain(en['allowance.thisJob'])
    expect(view.container.textContent).not.toContain(en['allowance.scope.session'])
    expect(screen.queryByRole('button', { name: en['allowance.manage'] })).toBeNull()
  })
})

describe('reading pane keys, partial denial, and planned wave requests', () => {
  it('says how many selected requests could not be denied', async () => {
    const onDeny = vi.fn((id: string) => Promise.resolve(id === 'a' ? { ok: true } as const : { ok: false, message: 'no' } as never))
    setup([item('a', { kind: 'approval', title: 'Push' }), item('b', { kind: 'approval', title: 'Merge' })], { onDeny })
    fireEvent.click(screen.getByRole('button', { name: 'Select all 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Deny' }))
    expect((await screen.findByRole('alert')).textContent).toBe(t('deniedPartly', { n: 1, rest: 1 }))
  })

  it('leaves a focused field on Escape', () => {
    setup([item('a')])
    const field = document.body.appendChild(document.createElement('input'))
    field.focus()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(document.activeElement).toBe(document.body)
    field.remove()
  })

  it('writes a planned wave request in the reader language with the finished slices', () => {
    const wave = (verb: 'waveGate' | 'waveReview' | 'waveRequest', title: string, slices?: NonNullable<InboxEntity['activity']>['slices']) =>
      localizedItem(item('w', { activity: { verb, actor: 'Mira', title, ...slices === undefined ? {} : { slices } } }), t)
    expect(wave('waveGate', 'ship it')).toMatchObject({
      title: 'Confirm first: Mira', body: '@Mira Please review and confirm before proceeding: ship it',
    })
    expect(wave('waveReview', 'Ada', [{ who: 'Ada', summary: 'done' }, { who: 'Bo', summary: '', state: 'failed' }])).toMatchObject({
      title: 'Please confirm: Mira',
      body: '@Mira Review findings from Ada and confirm next steps.\n\nCompleted slices:\n- Ada: done\n- Bo (failed): failed',
    })
    expect(wave('waveRequest', 'Pick a date').body).toBe('@Mira Pick a date')
  })
  it('opens the source of a request from its history', async () => {
    const onOpenSource = vi.fn()
    setup([item('a', { kind: 'approval', title: 'Push', channelId: 'ch-1' })], { onOpenSource })
    fireEvent.click(screen.getByText('Push'))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${t('history')}`) }))
    fireEvent.click(await screen.findByRole('button', { name: t('openChannel') }))
    expect(onOpenSource).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })
  it('offers Retry on a failed-run alert and only there', async () => {
    const onRunAgain = vi.fn(() => Promise.resolve({ ok: true } as const))
    setup([item('a', { kind: 'failure', title: 'Weekly draft', automation: 'rule-1' }), item('b', { kind: 'failure', title: 'Sync' })], { onRunAgain })
    fireEvent.click(screen.getByText('Sync'))
    expect(screen.queryByRole('button', { name: en.retry })).toBeNull()
    fireEvent.click(screen.getByText('Weekly draft'))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(onRunAgain).toHaveBeenCalledWith(expect.objectContaining({ automation: 'rule-1' })) })
  })
  it('asks before closing a reminder dialog whose time was changed', async () => {
    setup([item('a', { kind: 'question', title: 'Which vendor' })])
    fireEvent.click(screen.getByText('Which vendor'))
    fireEvent.click(screen.getByRole('button', { name: t('snooze') }))
    fireEvent.click(await screen.findByRole('menuitem', { name: t('pickDateAndTime') }))
    const field = screen.getByLabelText(t('remindMeAt'))
    fireEvent.change(field, { target: { value: '2030-03-01T13:27' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: en['discard.keep'] }))
    expect(screen.getByLabelText<HTMLInputElement>(t('remindMeAt')).value).toBe('2030-03-01T13:27')
    fireEvent.keyDown(screen.getByLabelText(t('remindMeAt')), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: en['discard.confirm'] }))
    await waitFor(() => { expect(screen.queryByLabelText(t('remindMeAt'))).toBeNull() })
  })
})

describe('the connected Inbox sends each action to the workspace', () => {
  const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
  const ME = { id: 'me', rev: 1, kind: 'human', name: 'Me', status: 'active', self: true }

  function host(items: readonly InboxEntity[], patch: Partial<InboxHostProps> = {}) {
    const actFn = vi.fn<InboxHostProps['act']>(() => Promise.resolve({ ok: true, value: null } as never))
    const refetch = vi.fn(() => Promise.resolve())
    render(<InboxHost t={t} useInbox={source({ status: 'ready' }) as never} useItems={source(items)}
      usePeople={source([ME]) as never} act={actFn} refetch={refetch} clock={() => NOW} {...patch} />)
    return { actFn, refetch }
  }
  const open = (title: string) => { fireEvent.click(screen.getByText(title)) }
  const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

  it('allows, denies and reads an item by opening it', async () => {
    const toolCall = { sessionId: 's', toolName: 'bash', arguments: '{}' }
    const { actFn } = host([item('p', { kind: 'approval', title: 'Push', toolCall })])
    open('Push')
    await press(/Allow$/)
    expect(actFn).toHaveBeenCalledWith('allowRequest', { id: 'p', scope: 'once' })
    cleanup()
    const denied = host([item('p', { kind: 'approval', title: 'Push', toolCall })])
    open('Push')
    expect(screen.queryByRole('button', { name: 'Mark unread' })).toBeNull()
    await press(/Deny$/)
    expect(denied.actFn).toHaveBeenCalledWith('denyRequest', { id: 'p' })
  })

  it('answers with a choice, snoozes with a reminder notice, wakes, and restores', async () => {
    const { actFn } = host([item('r', { kind: 'review', title: 'Review me', snoozedUntil: NOW + 60_000 })])
    fireEvent.click(screen.getByRole('tab', { name: /Snoozed/ }))
    open('Review me')
    await press('Wake now')
    expect(actFn).toHaveBeenCalledWith('snoozeInbox', { id: 'r', until: null })
    fireEvent.click(screen.getByRole('button', { name: 'Reschedule' }))
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /In 1 hour/ })) })
    expect(actFn).toHaveBeenCalledWith('snoozeInbox', { id: 'r', until: NOW + 3_600_000 })
    await press('Accept')
    expect(actFn).toHaveBeenCalledWith('answerInbox', { id: 'r', choice: 'approved' })
    cleanup()
    const restored = host([item('d', { dismissed: true, completion: 3, title: 'Old news' }), item('e', { dismissed: true, title: 'Older' })])
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    open('Old news')
    await press('Restore')
    expect(restored.actFn).toHaveBeenCalledWith('restoreInboxItem', { id: 'd', completion: 3 })
  })

  it('reloads after a load error', async () => {
    const { refetch } = host([], { useInbox: source({ status: 'error' }) as never })
    await press('Retry')
    expect(refetch).toHaveBeenCalled()
  })

  it('names the people of a request from the member directory', () => {
    const request = { action: 'handoff', text: { key: 'people.handoff', params: { from: 'm-1', to: 'me' } } }
    host([item('h', { kind: 'approval', title: 'Approve handoff', request: request })], {
      useMembers: source([{ principalId: 'm-1', name: 'Robot', human: false }]) as never,
    })
    expect(screen.getByRole('region', { name: 'Inbox list' }).textContent).toContain(
      requestWords(request as never, t, id => ({ 'm-1': 'Robot', me: 'Me' })[id]).title,
    )
  })

  it('revokes an allowance from the decided request', async () => {
    const byId = new Map([['g', { id: 'g', item: 'a', capability: 'bash', scope: 'session', status: 'active' }]])
    const { actFn } = host([item('a', { kind: 'approval', status: 'allowed', title: 'Done ask' })],
      { useAllowances: source({ byId }) })
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    open('Done ask')
    await press(en['allowance.revoke'])
    expect(actFn).toHaveBeenCalledWith('revokeAllowance', { id: 'g' })
  })

  it('says why an allowance could not be revoked', async () => {
    const byId = new Map([['g', { id: 'g', item: 'a', capability: 'bash', scope: 'session', status: 'active' }]])
    const refused = vi.fn<InboxHostProps['act']>(() => Promise.resolve({ ok: false, status: 'unavailable' } as never))
    host([item('a', { kind: 'approval', status: 'allowed', title: 'Done ask' })], { useAllowances: source({ byId }), act: refused })
    fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
    open('Done ask')
    await press(en['allowance.revoke'])
    expect(screen.getByText(en.couldNotReachTheWorkspace)).toBeTruthy()
  })

  it('runs a failed rule again and then dismisses the alert, or says why the run did not start', async () => {
    const alert = item('f', { kind: 'failure', title: 'Weekly draft', automation: 'rule-1' })
    const runAgain = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 'unavailable' })
      .mockResolvedValue({ ok: true, value: null })
    const { actFn } = host([alert], { runAgain })
    open('Weekly draft')
    await press(en.retry)
    expect(screen.getByText(en.couldNotReachTheWorkspace)).toBeTruthy()
    expect(actFn).not.toHaveBeenCalledWith('dismissInbox', { id: 'f' })
    await press(en.retry)
    expect(runAgain).toHaveBeenLastCalledWith('rule-1')
    expect(actFn).toHaveBeenCalledWith('dismissInbox', { id: 'f' })
  })

  it('offers no Undo for an action without one, and drops the Undo failure notice', async () => {
    host([item('a', { title: 'Plain' })])
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    open('Plain')
    await press(/Mark done/)
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    cleanup()
    vi.useFakeTimers()
    try {
      const actFn = vi.fn(() => Promise.resolve({ ok: true, undo: { undo: () => Promise.resolve({ ok: false, status: 'unavailable' }) } }))
      host([item('a', { title: 'Plain' })], { act: actFn as never })
      fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
      open('Plain')
      await press(/Mark done/)
      await press('Undo')
      expect(screen.getByRole('alert').textContent).toBe(en.couldNotReachTheWorkspace)
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('approval card without a named asker', () => {
  const card = (patch: InboxPatch) => render(<ApprovalCard item={item('p', { kind: 'approval', ...patch })} agent={undefined}
    approver="Alice" t={t} globalKeys={false} onAllow={() => undefined} onDeny={() => undefined} />)

  it('offers no session choice for a request that names no Session', () => {
    card({ repeatable: true, sessionless: true })
    expect(screen.getByRole('button', { name: 'Allow similar from now on' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(2)
  })

  it('shows what is similar in the reader\'s language, keeps both lasting choices on the card, and sends their scope', () => {
    const onAllow = vi.fn()
    const toolCall = { toolName: 'bash', sessionId: 's', similar: { en: 'docker commands', zh: 'docker 命令' } }
    const cards = { t: (key: string) => key, resolveText: (text: { readonly zh?: string; readonly en: string }) => text.zh ?? text.en }
    render(<ApprovalCard item={item('p', { kind: 'approval', toolCall })} agent={undefined} approver="Alice" t={t}
      globalKeys={false} cards={cards} onAllow={onAllow} onDeny={() => undefined} />)
    expect(screen.getByText('Similar: docker 命令')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Allow similar from now on' }))
    expect(onAllow).toHaveBeenCalledWith('always')
  })

  it('offers only one allow for a call that needs its own decision, even with a similar phrase', () => {
    card({ repeatable: true, toolCall: { toolName: 'bash', sessionId: 's', freshApproval: true, similar: { en: 'docker commands' } } })
    expect(screen.queryByRole('button', { name: 'Allow similar from now on' })).toBeNull()
    expect(screen.queryByText(/Similar:/)).toBeNull()
  })

  it('names the Work Session or an unknown member, never the sender id, and explains why approval is needed without level/taint/sink jargon', () => {
    const askedBy = { actionClass: 'external-send', level: 0, mode: 'ask', by: 'level', rule: 'AUTONOMY_L0' } as const
    card({ agent: 'session', askedBy })
    expect(document.body.textContent).toContain('Work Session')
    expect(document.body.textContent).not.toContain('autonomy level')
    expect(document.body.textContent).not.toContain('AUTONOMY_L0')
    expect(document.body.textContent).not.toContain('external-send')
    cleanup()
    card({ agent: 'scout-7', askedBy: { actionClass: 'write_external', level: 1, mode: 'auto', by: 'sink', rule: 'TAINT_SINK_REFUSED' } })
    expect(document.body.textContent).toContain(`${en.unknownMember} asks first`)
    expect(document.body.textContent).not.toContain('TAINT_SINK_REFUSED')
    expect(document.body.textContent).not.toContain('write_external')
    expect(document.body.textContent?.toLowerCase()).not.toContain('taint')
    expect(document.body.textContent?.toLowerCase()).not.toContain('sink')
    expect(document.body.innerHTML).not.toContain('scout-7')
    cleanup()
    card({ agent: 'scout-7', title: 'Send it' })
    expect(document.body.innerHTML).not.toContain('scout-7')
    expect(document.querySelector('pre')).toBeNull()
    cleanup()
    const long = JSON.stringify({ command: 'git push --force-with-lease origin release/2026-12 --no-verify' })
    card({ toolCall: { sessionId: 's', toolName: 'bash', arguments: long } })
    expect(document.querySelector('pre')?.textContent).toBe(long)
  })
})

describe('reminder times', () => {
  it('moves the shortcut to tomorrow morning late in the day', () => {
    const late = new Date(2026, 0, 6, 15, 45).getTime()
    expect(new Date(nextReminder(late)).getDate()).toBe(7)
    expect(reminderLabel(nextReminder(late), 'en')).toContain('09:00')
  })

  it('starts the custom dialog at the current wake time, or tomorrow once that has passed', () => {
    const local = (at: number) => {
      const date = new Date(at)
      return new Date(at - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    }
    for (const [current, expected] of [[NOW + 7_200_000, NOW + 7_200_000], [NOW - 1, snoozePresets(NOW, t).find(p => p.id === 'tomorrow')!.until]]) {
      render(<SnoozeMenu now={NOW} label="Snooze" current={current} t={t} onSnooze={() => undefined} />)
      fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
      fireEvent.click(screen.getByRole('menuitem', { name: t('pickDateAndTime') }))
      expect(screen.getByLabelText<HTMLInputElement>(t('remindMeAt')).value).toBe(local(expected as number))
      cleanup()
    }
  })
})

describe('a notice for an item that is gone', () => {
  it('still says something needs the reader and opens the Inbox', async () => {
    const openInbox = vi.fn()
    const openItem = vi.fn()
    const view = (items: readonly InboxEntity[]) => (
      <InboxNotifications t={t} useInbox={source({ status: 'ready' })} useItems={source(items)} useEnabled={source(true)} openInbox={openInbox} openItem={openItem} />
    )
    const source = <T,>(value: T) => <S,>(select: (v: T) => S): S => select(value)
    const fresh = item('g', { category: 'goal', task: undefined, goal: 'g', title: 'Goal reached' })
    const { rerender } = render(view([]))
    rerender(view([fresh]))
    expect(await screen.findByText('Goal reached')).toBeTruthy()
    rerender(view([]))
    expect(screen.getByText(en.newDomainItemNeedsYou)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Inbox' }))
    expect(openInbox).toHaveBeenCalled()
    expect(openItem).not.toHaveBeenCalled()
  })
})

describe('host notices and requests in the reader words', () => {
  const body = (verb: string, meta: Record<string, string> | undefined) => localizedItem(item('a', {
    activity: { verb, actor: 'Scout', title: 'Ship', ...meta === undefined ? {} : { meta } } as NonNullable<InboxEntity['activity']>,
  }), t).body

  it('words health and status values it knows and repeats the others', () => {
    expect(body('taskCreated', { health: 'risk', status: 'review' }))
      .toContain(`${t('activityHealth', { value: t('activityHealth.risk') })} · ${t('activityStatus', { value: 'In review' })}`)
    expect(body('taskCreated', { health: 'on' })).toContain(t('activityHealth', { value: t('activityHealth.on') }))
    expect(body('taskCreated', { health: 'off' })).toContain(t('activityHealth', { value: t('activityHealth.off') }))
    expect(body('taskCreated', { health: 'unsure', status: 'parked', summary: 'Half way' }))
      .toContain(`${t('activityHealth', { value: 'unsure' })} · ${t('activityStatus', { value: 'parked' })} · Half way`)
    expect(body('taskCreated', undefined)).not.toContain('\n')
  })

  it('keeps a tool approval body an agent wrote itself', () => {
    const toolCall = { sessionId: 's', callId: 'c', toolName: 'bash' } as InboxEntity['toolCall']
    expect(localizedItem(item('b', { kind: 'approval', toolCall, title: 'Approve bash', body: 'Need it for the build' }), t))
      .toMatchObject({ body: 'Need it for the build' })
  })

  it('words plugin, switch and unknown values of a request', () => {
    const words = (key: string, params: Record<string, string | boolean>) =>
      requestWords({ action: 'x', text: { key, params } }, t).title
    expect(words('people.plugin-enabled', { name: 'Mail', on: false })).toBe('Turn off the plugin "Mail"')
    expect(words('people.plugin-enabled', { name: 'Mail', on: true })).toBe('Turn on the plugin "Mail"')
    expect(requestWords({ action: 'x', text: { key: 'people.access-set-ask', params: { name: 'Atlas', plugin: 'connector:mail' } } }, t)
      .title).toBe('Change the access of Atlas to the plugin "mail"')
    expect(requestWords({ action: 'x', text: { key: 'people.autonomy-set', params: { name: 'Atlas', autonomy: 'reckless' } } }, t))
      .toEqual({ title: 'Change the autonomy of Atlas' })
  })
})

describe('what the container reads from the workspace store', () => {
  function container(state: Record<string, unknown>, activity: unknown = { ok: false }) {
    const store = {
      load: vi.fn(() => Promise.resolve()), refetch: vi.fn(() => Promise.resolve()), selectKind: vi.fn(), project: vi.fn(),
      act: vi.fn(() => Promise.resolve({ ok: true })), activity: vi.fn(() => Promise.resolve(activity)),
      select: <T,>(read: (value: { kinds: Record<string, unknown> }) => T) =>
        ({ getSnapshot: () => read({ kinds: state }), subscribe: () => () => undefined }),
    }
    return { store, made: createInboxContainer(store as never) }
  }

  it('runs a failed rule as the kind that holds it, and names linked entities only when it can', async () => {
    const byId = new Map<string, unknown>([['s1', { title: 'Morning brief' }], ['x', 3], ['y', { name: 4 }]])
    const { store, made } = container({ schedule: { byId }, task: { byId }, allowance: 'cache' })
    await made.runAgain('s1')
    expect(store.act).toHaveBeenLastCalledWith('runNow', { kind: 'schedule', id: 's1' })
    await made.runAgain('other')
    expect(store.act).toHaveBeenLastCalledWith('runNow', { kind: 'automation', id: 'other' })
    expect([made.titleOf('task', 'x'), made.titleOf('task', 'y'), made.titleOf('project', 'p')]).toEqual([undefined, undefined, undefined])
    expect(made.hooks.allowances.getSnapshot()).toBe('cache')
    expect(await made.history('i')).toEqual([])
  })

  it('skips allowance records that cannot be shown', () => {
    const base = { item: 'a', capability: 'bash', scope: 'hour', status: 'active' }
    const byId = new Map<string, unknown>([
      ['1', { ...base, id: 1 }], ['2', { ...base, id: '2', status: 'lost' }],
      ['3', { ...base, id: '3', item: 'c', label: 'Shell', status: 'revoked' }], ['4', { ...base, id: '4', item: 'd', status: 'expired' }],
      ['5', { ...base, id: '5', item: 'e', status: 'ended', scope: 'once' }],
    ])
    const found = allowancesByItem({ byId })
    expect([...found.keys()]).toEqual(['c', 'd', 'e'])
    expect([found.get('c')?.label, found.get('d')?.label]).toEqual(['Shell', 'bash'])
    expect(found.get('d')).not.toHaveProperty('expiresAt')
    for (const cache of [null, {}, { byId: [] }]) expect(allowancesByItem(cache).size).toBe(0)
  })
})
