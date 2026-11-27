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
  storedSection: 'approval', state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {},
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
    expect(banner()).toBe('Sending 1 approvals…')
    expect(screen.queryByRole('button', { name: en['later.undo'] })).toBeNull()
    decisions.undo()
    expect(unload()).toBe(true)
    await act(async () => { answer.resolve(settled()) })
    expect(unload()).toBe(false)
  })
})

describe('an approval due while member access is unavailable', () => {
  it('waits without showing the title, and is sent when access returns', async () => {
    const port = scripted()
    const { open, access } = await shell(port)
    const view = await open()
    approve()
    view.unmount()
    act(() => { access.set(undefined) })
    expect(banner()).not.toContain('Approve the purchase')
    await flush(60_000)
    expect(port.decide).not.toHaveBeenCalled()
    expect(banner()).toContain('are not sent yet')
    expect(unload()).toBe(true)
    const lapsed = new AbortController()
    lapsed.abort()
    act(() => { access.set(lapsed.signal) })
    expect(port.decide).not.toHaveBeenCalled()
    act(() => { access.set(new AbortController().signal) })
    await flush()
    expect(port.decide).toHaveBeenCalledOnce()
    expect(access.listeners.size).toBe(1)
  })

  it('can be cancelled while it waits', async () => {
    const port = scripted()
    const { open, access } = await shell(port)
    await open()
    approve()
    act(() => { access.set(undefined) })
    await flush(8000)
    fireEvent.click(screen.getByRole('button', { name: en['approval.cancel'] }))
    expect(banner()).toContain(en['decision.approvalCancelled'])
    act(() => { access.set(new AbortController().signal) })
    await flush()
    expect(port.decide).not.toHaveBeenCalled()
  })
})

describe('an approval that did not succeed', () => {
  it.each<readonly [string, () => Promise<Answer>, string]>([
    ['another member signed in', () => Promise.resolve(fail(new RemoteError('inbox/identity-changed', 'changed', {}))), en['approval.identityChanged']],
    ['no verified member', () => Promise.resolve(fail(new RemoteError('inbox/unauthenticated', 'sign in', { reason: 'x' }))), en['approval.notSent']],
    ['the Host refused the item', () => Promise.resolve(ok<InboxDecisionReport>({ settled: [], failed: [{ id: 'a1', code: 'not-open' }] })), 'Could not approve 1 items.'],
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
    ['is refused', () => Promise.resolve(ok<InboxDecisionReport>({ settled: [], failed: [{ id: 'a1', code: 'not-open' }] })), '1 Inbox changes did not take effect.'],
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
