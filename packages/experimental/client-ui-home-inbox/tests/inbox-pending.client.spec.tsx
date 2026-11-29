// @vitest-environment jsdom
/** Approvals and unsent text that outlive the Inbox view that made them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { DecisionToasts } from '../src/inbox/DecisionToasts.tsx'
import { Inbox, type InboxProps } from '../src/inbox/Inbox.tsx'
import { en } from '../src/inbox/locales.ts'
import { APPROVAL_SEND_DEADLINE_MS, APPROVAL_SEND_TIMEOUT_MS, APPROVAL_UNDO_MS } from '../src/inbox/pending-decisions.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxDecisionReport, InboxRow, InboxViewer } from '../src/inbox/types.ts'
import { GENERATED_AT, fail, ok } from './support.client.ts'
import { VIEWER, disposeInboxOwners, inboxOwner, memberAccess } from './support-inbox.client.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
})

const t = makeTranslate(en)

const ITEM: InboxRow = {
  id: 'a1', kind: 'approval', title: 'Approve the purchase', body: 'Body', section: 'important',
  storedSection: 'approval', read: false, state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {},
}

type Answer = Awaited<ReturnType<InboxPort['decide']>>
const settled = (ids: readonly string[] = ['a1']): Answer => ok({ settled: ids, failed: [] })

function scripted(options: { viewer?: InboxViewer; items?: readonly InboxRow[] } = {}) {
  const list = vi.fn<InboxPort['list']>(() => Promise.resolve(ok({
    generatedAt: GENERATED_AT, viewer: options.viewer ?? VIEWER, items: options.items ?? [ITEM], truncated: false,
  })))
  const decide = vi.fn<InboxPort['decide']>(request => Promise.resolve(settled(request.ids)))
  const reply = vi.fn<NonNullable<InboxPort['reply']>>(request => Promise.resolve(ok({ settled: [request.id], failed: [] })))
  return { list, decide, reply }
}

async function flush(ms = 0): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

/** The shell: the overlay stays mounted while the Inbox view comes and goes. */
async function shell(port: InboxPort, options: { access?: ReturnType<typeof memberAccess>; onSettled?: () => void } = {}) {
  const access = options.access ?? memberAccess()
  const decisions = inboxOwner(port, {
    memberAccess: access, ...(options.onSettled === undefined ? {} : { onSettled: options.onSettled }),
  })
  render(createElement(DecisionToasts, { decisions, memberAccess: access, t }))
  const open = async (props: Partial<InboxProps> = {}) => {
    const view = render(createElement(Inbox, { port, t, decisions, detailItem: 'a1', ...props }))
    await flush()
    return view
  }
  return { access, decisions, open }
}

const approve = () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.approve']}`) })) }
const banner = () => screen.getByRole('alert').textContent
const unload = (): boolean => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('an approval after its view is gone', () => {
  it('is sent after the undo window when the peek was closed', async () => {
    const port = scripted()
    const onSettled = vi.fn()
    const { open } = await shell(port, { onSettled })
    const view = await open()
    approve()
    view.unmount()
    await flush(7999)
    expect(port.decide).not.toHaveBeenCalled()
    expect(banner()).toContain('Approve the purchase')
    await flush(1)
    expect(port.decide).toHaveBeenCalledExactlyOnceWith(
      { ids: ['a1'], decision: 'approved', viewer: VIEWER }, expect.any(AbortSignal))
    expect(banner()).toContain(en['decision.approved'])
    expect(onSettled).toHaveBeenCalledOnce()
    await flush(9000)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is sent after the view was replaced for a new access revision, and the new view reloads', async () => {
    const port = scripted()
    const { open } = await shell(port)
    const first = await open({ accessSignal: new AbortController().signal })
    approve()
    first.unmount()
    await open({ accessSignal: new AbortController().signal })
    expect(screen.getByRole('button', { name: new RegExp(`^${en['action.approve']}`) }).hasAttribute('disabled')).toBe(true)
    const loads = port.list.mock.calls.length
    await flush(8000)
    expect(port.decide).toHaveBeenCalledOnce()
    expect(port.list.mock.calls.length).toBe(loads + 1)
  })

  it('can still be undone from the shell banner', async () => {
    const port = scripted()
    const { open } = await shell(port)
    ;(await open()).unmount()
    const view = await open()
    approve()
    view.unmount()
    fireEvent.click(screen.getByRole('button', { name: en['later.undo'] }))
    await flush(20_000)
    expect(port.decide).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('warns before the page unloads only while an approval is unanswered', async () => {
    const port = scripted()
    const answer = Promise.withResolvers<Answer>()
    port.decide.mockReturnValue(answer.promise)
    const { open, decisions } = await shell(port)
    await open()
    expect(unload()).toBe(false)
    approve()
    expect(unload()).toBe(true)
    await flush(8000)
    expect(banner()).toBe('Sending 1 approval…')
    expect(screen.queryByRole('button', { name: en['later.undo'] })).toBeNull()
    decisions.undo()
    expect(unload()).toBe(true)
    await act(async () => { answer.resolve(settled()) })
    expect(unload()).toBe(false)
  })
})

describe('an approval whose member access is withdrawn', () => {
  it.each<readonly [string, AbortSignal | undefined]>([
    ['sign-out leaves no verified member', undefined],
    ['sign-out or a connection reset replaces the access', new AbortController().signal],
  ])('is cancelled inside the undo window when %s, and stays unsent', async (_name, next) => {
    const port = scripted()
    const { open, access } = await shell(port)
    ;(await open()).unmount()
    const view = await open()
    approve()
    view.unmount()
    await flush(2000)
    act(() => { access.set(next) })
    expect(banner()).toContain(en['approval.notSent'])
    expect(banner()).not.toContain('Approve the purchase')
    expect(unload()).toBe(false)
    act(() => { access.set(new AbortController().signal) })
    await flush(5 * 3_600_000)
    expect(port.decide).not.toHaveBeenCalled()
    expect(banner()).toContain(en['approval.notSent'])
    expect(access.listeners.size).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: en['approval.dismiss'] }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('is cancelled as soon as the access it was made under aborts', async () => {
    const lease = new AbortController()
    const port = scripted()
    const access = memberAccess(lease.signal)
    const { open, decisions } = await shell(port, { access })
    await open()
    approve()
    // A notification that keeps the same access changes nothing.
    act(() => { access.set(lease.signal) })
    expect(decisions.getSnapshot().pending).toHaveLength(1)
    act(() => { lease.abort() })
    expect(decisions.getSnapshot().pending).toEqual([])
    await flush(8000)
    expect(port.decide).not.toHaveBeenCalled()
  })

  it('is not accepted while no member is verified', async () => {
    const port = scripted()
    const lapsed = new AbortController()
    lapsed.abort()
    for (const signal of [undefined, lapsed.signal]) {
      const access = memberAccess()
      access.set(signal)
      const owner = inboxOwner(port, { memberAccess: access })
      owner.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, undefined)
      expect(owner.getSnapshot()).toMatchObject({ pending: [], notices: [{ kind: 'not-sent' }] })
    }
    await flush(8000)
    expect(port.decide).not.toHaveBeenCalled()
  })
})

describe('an approval with a deadline', () => {
  it.each([[APPROVAL_SEND_DEADLINE_MS - APPROVAL_UNDO_MS, 1], [APPROVAL_SEND_DEADLINE_MS - APPROVAL_UNDO_MS + 1, 0], [5 * 3_600_000, 0]])(
    'sends a timer that fires %i ms late %i times', async (late, calls) => {
      const port = scripted()
      const { open } = await shell(port)
      await open()
      approve()
      // A suspended device or a throttled tab advances the clock without running the timer.
      vi.setSystemTime(Date.now() + late)
      await flush(APPROVAL_UNDO_MS)
      expect(port.decide).toHaveBeenCalledTimes(calls)
      if (calls === 0) expect(banner()).toContain(en['approval.notSent'])
      expect(unload()).toBe(false)
    })

  it('reports an unknown outcome when the send never settles, and releases the unload warning', async () => {
    const port = scripted()
    const answer = Promise.withResolvers<Answer>()
    port.decide.mockReturnValue(answer.promise)
    const onSettled = vi.fn()
    const { open, decisions } = await shell(port, { onSettled })
    ;(await open()).unmount()
    const view = await open()
    approve()
    view.unmount()
    await flush(APPROVAL_UNDO_MS + APPROVAL_SEND_TIMEOUT_MS - 1)
    expect(unload()).toBe(true)
    const reloads = decisions.getSnapshot().completed.sequence
    await flush(1)
    expect(unload()).toBe(false)
    expect(port.decide.mock.calls[0]?.[1]?.aborted).toBe(true)
    expect(banner()).toContain(en['approval.unknown'])
    expect(decisions.getSnapshot().completed.sequence).toBe(reloads + 1)
    await act(async () => { answer.resolve(settled()) })
    await flush()
    expect(onSettled).not.toHaveBeenCalled()
    expect(decisions.getSnapshot().notices.map(notice => notice.kind)).toEqual(['unknown'])
    fireEvent.click(screen.getByRole('button', { name: en['approval.dismiss'] }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('other items while an approval is unanswered', () => {
  const SECOND: InboxRow = { ...ITEM, id: 'a2', title: 'Second' }
  const button = (name: string): HTMLButtonElement =>
    screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(`^${name}`) })

  it('can be approved and rejected, while the pending item cannot be decided again', async () => {
    const port = scripted({ items: [ITEM, SECOND] })
    const { open } = await shell(port)
    const first = await open()
    approve()
    expect(button(en['action.approve']).disabled).toBe(true)
    expect(button(en['action.reject']).disabled).toBe(true)
    first.unmount()
    const second = await open({ detailItem: 'a2' })
    expect(button(en['action.reject']).disabled).toBe(false)
    expect(button(en['action.approve']).disabled).toBe(false)
    fireEvent.click(button(en['action.reject']))
    await flush()
    expect(port.decide).toHaveBeenCalledExactlyOnceWith({ ids: ['a2'], decision: 'rejected' }, expect.any(AbortSignal))
    approve()
    second.unmount()
    await flush(APPROVAL_UNDO_MS)
    expect(port.decide.mock.calls.map(call => call[0].ids)).toEqual([['a2'], ['a1'], ['a2']])
  })

  it('are the only ones a batch includes', async () => {
    const port = scripted({ items: [ITEM, SECOND] })
    const { open } = await shell(port)
    const peek = await open()
    approve()
    peek.unmount()
    await open({ detailItem: undefined })
    fireEvent.click(screen.getByRole('button', { name: en['list.selectMode'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getByRole('button', { name: en['batch.approve'] }))
    // Every selected item is already pending now, so a second click adds nothing.
    fireEvent.click(screen.getByRole('button', { name: en['batch.approve'] }))
    await flush(APPROVAL_UNDO_MS)
    expect(port.decide.mock.calls.map(call => call[0].ids)).toEqual([['a1'], ['a2']])
  })

  it('keeps a not-sent notice visible while another approval is sending', async () => {
    const port = scripted()
    port.decide.mockReturnValue(Promise.withResolvers<Answer>().promise)
    const { access, decisions } = await shell(port)
    act(() => { decisions.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, undefined) })
    act(() => { access.set(new AbortController().signal) })
    act(() => { decisions.approve({ ids: ['a2'], decision: 'approved', viewer: VIEWER }, undefined) })
    expect(banner()).toContain('Approval for 1 item ')
    await flush(APPROVAL_UNDO_MS)
    expect(banner()).toContain(en['approval.notSent'])
    fireEvent.click(screen.getByRole('button', { name: en['approval.dismiss'] }))
    expect(banner()).toBe('Sending 1 approval…')
  })
})

describe('an approval that did not succeed', () => {
  it.each<readonly [string, () => Promise<Answer>, string]>([
    ['another member signed in', () => Promise.resolve(fail(new RemoteError('inbox/identity-changed', 'changed', {}))), en['approval.identityChanged']],
    ['no verified member', () => Promise.resolve(fail(new RemoteError('inbox/unauthenticated', 'sign in', { reason: 'x' }))), en['approval.notSent']],
    ['the Host refused the item', () => Promise.resolve(ok<InboxDecisionReport>({ settled: [], failed: [{ id: 'a1', code: 'not-open' }] })), 'Could not approve 1 item.'],
    ['the member lost the approving role', () => Promise.resolve(ok<InboxDecisionReport>({ settled: [], failed: [{ id: 'a1', code: 'role-required' }] })), en['approval.roleRequired.one'].replace('{count}', '1')],
    ['the transport failed', () => Promise.resolve(fail(new RemoteError('gateway/internal', 'boom', {}))), en['approval.unknown']],
    ['the call threw', () => Promise.reject(new Error('down')), en['approval.unknown']],
  ])('keeps saying so until dismissed when %s, and keeps the note', async (_name, answer, text) => {
    const port = scripted()
    port.decide.mockImplementation(answer)
    const { open, decisions } = await shell(port)
    const view = await open()
    fireEvent.change(screen.getByLabelText(en['note.label']), { target: { value: 'check the total' } })
    approve()
    view.unmount()
    await flush(3_600_000)
    expect(banner()).toContain(text)
    expect(decisions.draft(VIEWER, 'a1').note).toBe('check the total')
    fireEvent.click(screen.getByRole('button', { name: en['approval.dismiss'] }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops unsent approvals with a warning when the Inbox is unregistered, and ignores a late answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const port = scripted()
    const unsent = inboxOwner(port)
    unsent.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, undefined)
    unsent.dispose()
    await flush(8000)
    expect(port.decide).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('1 approvals not sent'))
    expect(unload()).toBe(false)
    const answer = Promise.withResolvers<Answer>()
    port.decide.mockReturnValue(answer.promise)
    const sending = inboxOwner(port)
    sending.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, undefined)
    await flush(8000)
    sending.dispose()
    expect(port.decide.mock.calls[0]?.[1]?.aborted).toBe(true)
    await act(async () => { answer.resolve(settled()) })
    expect(sending.getSnapshot().notices).toEqual([])
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })
})

describe('other changes and unsent text', () => {
  const draftText = (label: string): string => screen.getByLabelText<HTMLTextAreaElement>(label).value

  it('keeps a note and a reply through closing the view, for the same member only', async () => {
    const mine = scripted({ items: [{ ...ITEM, canReply: true }] })
    const { open, decisions } = await shell(mine)
    const view = await open()
    fireEvent.change(screen.getByLabelText(en['note.label']), { target: { value: 'half a note' } })
    fireEvent.change(screen.getByLabelText(en['reply.label']), { target: { value: 'half a reply' } })
    view.unmount()
    const again = await open()
    expect(draftText(en['note.label'])).toBe('half a note')
    expect(draftText(en['reply.label'])).toBe('half a reply')
    fireEvent.click(screen.getByRole('button', { name: en['reply.send'] }))
    await flush()
    expect(mine.reply).toHaveBeenCalledWith({ id: 'a1', body: 'half a reply' }, expect.any(AbortSignal))
    expect(decisions.draft(VIEWER, 'a1')).toEqual({ note: 'half a note', reply: '' })
    again.unmount()
    const other = { ...VIEWER, principalId: 'member-other' }
    await open({ port: scripted({ viewer: other }) })
    expect(draftText(en['note.label'])).toBe('')
  })

  it.each<readonly [string, () => Promise<Answer>, string | undefined]>([
    ['succeeds', () => Promise.resolve(settled()), undefined],
    ['is refused', () => Promise.resolve(ok<InboxDecisionReport>({ settled: [], failed: [{ id: 'a1', code: 'not-open' }] })), '1 Inbox change did not take effect.'],
    ['gets no answer', () => Promise.resolve(fail(new RemoteError('gateway/internal', 'boom', {}))), en['change.unknown']],
    ['throws', () => Promise.reject(new Error('down')), en['change.unknown']],
  ])('does not cancel a rejection when the view closes before it %s', async (_name, answer, text) => {
    const port = scripted()
    const pending = Promise.withResolvers<undefined>()
    port.decide.mockImplementation(async () => { await pending.promise; return answer() })
    const onInboxChanged = vi.fn()
    const { open, decisions } = await shell(port)
    const view = await open({ onInboxChanged })
    fireEvent.change(screen.getByLabelText(en['note.label']), { target: { value: 'not this' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.reject']}`) }))
    view.unmount()
    expect(port.decide.mock.calls[0]?.[1]?.aborted).toBe(false)
    await act(async () => { pending.resolve(undefined) })
    await flush()
    if (text === undefined) {
      expect(screen.queryByRole('alert')).toBeNull()
      expect(onInboxChanged).toHaveBeenCalledOnce()
      expect(decisions.draft(VIEWER, 'a1').note).toBe('')
    } else {
      expect(banner()).toContain(text)
      expect(decisions.draft(VIEWER, 'a1').note).toBe('not this')
    }
  })
})

describe('changes the page refuses to send twice or after access ended', () => {
  it('reports a rejection that throws while its view is open', async () => {
    const port = scripted()
    port.decide.mockRejectedValue(new Error('down'))
    const { open } = await shell(port)
    await open()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.reject']}`) }))
    await flush()
    expect(screen.getByRole('alert').textContent).toBe(en['error.generic'])
  })

  it('sends one change when a second one arrives before the page redraws', async () => {
    const port = scripted()
    port.decide.mockReturnValue(Promise.withResolvers<Answer>().promise)
    const { open } = await shell(port)
    await open()
    const reject = screen.getByRole<HTMLButtonElement>('button', { name: new RegExp(`^${en['action.reject']}`) })
    act(() => {
      reject.click()
      reject.click()
    })
    expect(port.decide).toHaveBeenCalledOnce()
  })

  it('sends nothing once the view\'s access has ended', async () => {
    const port = scripted()
    const { open } = await shell(port)
    const access = new AbortController()
    await open({ accessSignal: access.signal })
    access.abort()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.reject']}`) }))
    approve()
    await flush(8000)
    expect(port.decide).not.toHaveBeenCalled()
  })

  it('names a batch by its count and replaces an earlier success banner', async () => {
    const port = scripted({ items: [ITEM, { ...ITEM, id: 'a2', title: 'Second' }] })
    const { open, decisions } = await shell(port)
    await open({ detailItem: undefined })
    fireEvent.click(screen.getByRole('button', { name: en['list.selectMode'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getByRole('button', { name: en['batch.approve'] }))
    expect(banner()).toContain('Approval for 2 items')
    await flush(8000)
    expect(banner()).toBe(en['decision.approved'])
    decisions.approve({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, undefined)
    expect(decisions.getSnapshot().notices).toEqual([])
  })
})
