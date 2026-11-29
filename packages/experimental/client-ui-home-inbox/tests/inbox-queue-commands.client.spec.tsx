// @vitest-environment jsdom
/** Inbox queue commands: Later, timed snooze, restore, replies, their undo, and the keyboard routes to each. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxDecisionReport, InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, fail, ok } from './support.client.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
})

const t = makeTranslate(en)
const refusedOne = en['error.decide'].replace('{count}', '1')

function row(patch: Partial<InboxRow> & { readonly id: string }): InboxRow {
  return {
    kind: 'mention', title: `Title ${patch.id}`, body: `Body ${patch.id}`, section: 'other', storedSection: 'mention', read: false,
    state: 'open', from: 'Analyst', fromAgent: false, createdAt: GENERATED_AT - 1000, basis: {}, ...patch,
  }
}

const report = (settled: readonly string[], failed: InboxDecisionReport['failed'] = []) =>
  Promise.resolve(ok<InboxDecisionReport>({ settled, failed }))

function scripted(items: readonly InboxRow[], truncated = false) {
  const list = vi.fn<InboxPort['list']>(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated })))
  return {
    list,
    decide: vi.fn<InboxPort['decide']>(request => report(request.ids)),
    setLater: vi.fn<NonNullable<InboxPort['setLater']>>(request => report(request.ids)),
    snooze: vi.fn<NonNullable<InboxPort['snooze']>>(request => report(request.ids)),
    reopen: vi.fn<NonNullable<InboxPort['reopen']>>(request => report([request.id])),
    reply: vi.fn<NonNullable<InboxPort['reply']>>(request => report([request.id])),
  }
}

async function open(port: InboxPort) {
  const view = render(<InboxUnderTest port={port} t={t} />)
  await screen.findByRole('tab', { name: new RegExp(en['section.otherTab']) })
  return view
}

const TAB_NAME = {
  important: 'section.priority', other: 'section.otherTab', later: 'section.snoozedTab', cleared: 'section.doneTab',
} as const
const tab = (section: keyof typeof TAB_NAME) => {
  fireEvent.click(screen.getByRole('tab', { name: new RegExp(en[TAB_NAME[section]]) }))
}
const openItem = (id: string) => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`Title ${id}, from`) })) }
const page = () => screen.getByRole('article')
const key = (value: string, init: Record<string, unknown> = {}, target: Element = page()) =>
  fireEvent.keyDown(target, { key: value, ...init })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const toast = (text: string) => waitFor(() => { expect(screen.getByRole('alert').textContent).toContain(text) })
const undoAction = () => within(screen.getByRole('alert')).getByRole<HTMLButtonElement>('button', { name: en['later.undo'] })
const settle = () => act(async () => { await Promise.resolve() })

describe('Later', () => {
  it('defers from the keyboard when no timed menu exists and offers one undo', async () => {
    const { snooze: _snooze, ...port } = scripted([row({ id: 'a' })])
    await open(port)
    tab('other')
    openItem('a')
    key('h')
    await toast(en['later.moved'])
    expect(port.setLater.mock.calls[0]?.[0]).toEqual({ ids: ['a'], later: true })
    await settle()
    key('z')
    await toast(en['later.restored'])
    expect(port.setLater.mock.calls[1]?.[0]).toEqual({ ids: ['a'], later: false })
  })

  it('undoes a deferral from the confirmation itself', async () => {
    const { snooze: _snooze, ...port } = scripted([row({ id: 'a' })])
    await open(port)
    tab('other')
    openItem('a')
    fireEvent.click(button(en['later.save']))
    await toast(en['later.moved'])
    await waitFor(() => { fireEvent.click(undoAction()) })
    await toast(en['later.restored'])
    expect(port.setLater.mock.calls.map(call => call[0].later)).toEqual([true, false])
  })

  it('restores a deferred item with the keyboard and leaves a stored Later item alone', async () => {
    const port = scripted([
      row({ id: 'mine', section: 'later', deferred: true }), row({ id: 'stored', section: 'later', storedSection: 'later' }),
    ])
    await open(port)
    tab('later')
    openItem('stored')
    key('h')
    openItem('mine')
    key('h')
    await toast(en['later.restored'])
    expect(port.setLater).toHaveBeenCalledTimes(1)
    expect(port.setLater.mock.calls[0]?.[0]).toEqual({ ids: ['mine'], later: false })
    expect(screen.queryByRole('button', { name: en['later.undo'] })).toBeNull()
  })

  it('ignores the Later key when the page cannot defer', async () => {
    const { snooze: _snooze, setLater: _setLater, ...port } = scripted([row({ id: 'a' })])
    await open(port)
    tab('other')
    openItem('a')
    expect(key('h')).toBe(true)
    expect(key('z')).toBe(true)
  })

  it('confirms nothing when the Host settles no item', async () => {
    const port = scripted([row({ id: 'a' })])
    port.setLater.mockImplementation(() => report([], [{ id: 'a', code: 'not-open' }]))
    port.snooze.mockImplementation(() => report([], [{ id: 'a', code: 'not-open' }]))
    const { snooze, ...laterOnly } = port
    const first = await open(laterOnly)
    tab('other')
    openItem('a')
    key('h')
    await toast(refusedOne)
    first.unmount()
    await open({ ...laterOnly, snooze })
    tab('other')
    openItem('a')
    fireEvent.click(button(en['later.save']))
    fireEvent.click(screen.getByRole('menuitem', { name: en['later.hour'] }))
    await waitFor(() => { expect(port.snooze).toHaveBeenCalledOnce() })
    expect(screen.queryByText(en['later.moved'])).toBeNull()
  })

  it.each<[keyof typeof en, Date, Date]>([
    ['later.hour', new Date(2026, 10, 12, 10, 0), new Date(2026, 10, 12, 11, 0)],
    ['later.evening', new Date(2026, 10, 12, 10, 0), new Date(2026, 10, 12, 18, 0)],
    ['later.evening', new Date(2026, 10, 12, 20, 0), new Date(2026, 10, 13, 18, 0)],
    ['later.tomorrow', new Date(2026, 10, 12, 10, 0), new Date(2026, 10, 13, 9, 0)],
    ['later.week', new Date(2026, 10, 12, 10, 0), new Date(2026, 10, 16, 9, 0)],
    ['later.week', new Date(2026, 10, 16, 10, 0), new Date(2026, 10, 23, 9, 0)],
  ])('snoozes until the time %s names at %s', async (preset, now, until) => {
    const port = scripted([row({ id: 'a' })])
    await open(port)
    tab('other')
    openItem('a')
    key('h')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    fireEvent.click(screen.getByRole('menuitem', { name: en[preset] }))
    expect(port.snooze.mock.calls[0]?.[0]).toEqual({ ids: ['a'], until: until.getTime() })
    vi.useRealTimers()
    await toast(en['later.moved'])
  })

  it('closes the timed menu without deferring', async () => {
    const port = scripted([row({ id: 'a' })])
    await open(port)
    tab('other')
    openItem('a')
    fireEvent.click(button(en['later.save']))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(port.snooze).not.toHaveBeenCalled()
  })

  it('defers and snoozes a selection, and only restores deferred rows from Later', async () => {
    const port = scripted([
      row({ id: 'a' }), row({ id: 'b' }),
      row({ id: 'mine', section: 'later', deferred: true }), row({ id: 'stored', section: 'later', storedSection: 'later' }),
    ])
    const first = await open(port)
    tab('other')
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getAllByRole('button', { name: en['later.save'] })[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: en['later.hour'] }))
    await waitFor(() => { expect(port.snooze.mock.calls[0]?.[0].ids).toEqual(['a', 'b']) })
    await settle()
    tab('later')
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.select'].replace('{title}', 'Title mine') }))
    fireEvent.click(screen.getAllByRole('button', { name: en['later.restore'] }).find(node => node.closest('[data-pane="detail"]') === null)!)
    await waitFor(() => { expect(port.setLater.mock.calls[0]?.[0]).toEqual({ ids: ['mine'], later: false }) })
    first.unmount()
    const { snooze: _snooze, ...laterOnly } = port
    await open(laterOnly)
    tab('other')
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getAllByRole('button', { name: en['later.save'] })[0]!)
    await waitFor(() => { expect(port.setLater.mock.calls[1]?.[0]).toEqual({ ids: ['a', 'b'], later: true }) })
  })

  it('does not send an item whose approval is still unanswered', async () => {
    const port = scripted([row({ id: 'a', kind: 'approval', section: 'important', storedSection: 'approval' })])
    await open(port)
    openItem('a')
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.approve']}`) }))
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    const menu = screen.getAllByRole('button', { name: en['later.save'] })[0]!
    fireEvent.click(menu)
    fireEvent.click(screen.getByRole('menuitem', { name: en['later.hour'] }))
    expect(port.snooze).not.toHaveBeenCalled()
  })

  it('defers nothing when every selected item awaits an approval answer', async () => {
    const { snooze: _snooze, ...port } = scripted([row({ id: 'a', kind: 'approval', section: 'important', storedSection: 'approval' })])
    await open(port)
    openItem('a')
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['action.approve']}`) }))
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getAllByRole('button', { name: en['later.save'] })[0]!)
    expect(port.setLater).not.toHaveBeenCalled()
  })

  it('rereads the queue when the earliest snooze ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const port = scripted([
      row({ id: 'a', section: 'later', deferred: true, snoozedUntil: GENERATED_AT + 90_000 }),
      row({ id: 'b', section: 'later', deferred: true, snoozedUntil: GENERATED_AT + 60_000 }),
    ])
    const view = await open(port)
    tab('later')
    openItem('a')
    expect(screen.getByText(/Snoozed until/)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(59_000) })
    expect(port.list).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(port.list).toHaveBeenCalledTimes(2)
    view.unmount()
  })
})

describe('completion undo', () => {
  const done = () => row({ id: 'seen', section: 'cleared', state: 'done', completion: 3 })
  const marked = async (port: ReturnType<typeof scripted>) => {
    port.list.mockResolvedValueOnce(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items: [row({ id: 'seen' })], truncated: false }))
    const view = await open(port)
    tab('other')
    openItem('seen')
    key('e')
    await toast(en['decision.done'])
    await waitFor(() => { expect(undoAction()).toBeTruthy() })
    return view
  }

  it.each([
    ['the confirmation', () => { fireEvent.click(undoAction()) }],
    ['the Z key', () => { key('z') }],
  ])('reopens an acknowledgement from %s', async (_label, undo) => {
    const port = scripted([done()])
    await marked(port)
    undo()
    await toast(en['decision.reopened'])
    expect(port.reopen.mock.calls[0]?.[0]).toEqual({ id: 'seen', completion: 3 })
  })

  it('says nothing was reopened when the Host refuses', async () => {
    const port = scripted([done()])
    port.reopen.mockImplementation(() => report([], [{ id: 'seen', code: 'invalid' }]))
    await marked(port)
    key('z')
    await toast(refusedOne)
    expect(screen.queryByText(en['decision.reopened'])).toBeNull()
  })

  it('drops the undo once the confirmation is dismissed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const port = scripted([done()])
    await marked(port)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.queryByRole('alert')).toBeNull()
    key('z')
    expect(port.reopen).not.toHaveBeenCalled()
  })
})

describe('reply', () => {
  const askable = () => [row({ id: 'q', canReply: true })]

  it('moves focus to the reply box with Enter and sends it with the shortcut', async () => {
    const port = scripted(askable())
    await open(port)
    tab('other')
    openItem('q')
    key('Enter')
    const box = screen.getByLabelText<HTMLTextAreaElement>(en['reply.label'])
    await waitFor(() => { expect(document.activeElement).toBe(box) })
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(port.reply).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '  On it  ' } })
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true, repeat: true })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(port.reply).not.toHaveBeenCalled()
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true })
    await toast(en['reply.sent'])
    expect(port.reply.mock.calls[0]?.[0]).toEqual({ id: 'q', body: 'On it' })
    expect(box.value).toBe('')
  })

  it.each([
    ['blank', '   '],
    ['too long', 'x'.repeat(4001)],
  ])('keeps a %s reply unsent', async (_label, body) => {
    const port = scripted(askable())
    await open(port)
    tab('other')
    openItem('q')
    const box = screen.getByLabelText(en['reply.label'])
    fireEvent.change(box, { target: { value: body } })
    fireEvent.submit(box.closest('form')!)
    expect(port.reply).not.toHaveBeenCalled()
  })

  it('keeps the text when the reply is refused', async () => {
    const port = scripted(askable())
    port.reply.mockImplementation(() => report([], [{ id: 'q', code: 'not-found' }]))
    await open(port)
    tab('other')
    openItem('q')
    const box = screen.getByLabelText<HTMLTextAreaElement>(en['reply.label'])
    fireEvent.change(box, { target: { value: 'Hello' } })
    fireEvent.click(button(en['reply.send']))
    await toast(refusedOne)
    expect(box.value).toBe('Hello')
  })
})

describe('a change that fails while the page is open', () => {
  it('states the refusal the Host reports', async () => {
    const port = scripted([row({ id: 'a' })])
    port.decide.mockImplementation(() => Promise.resolve(fail(new RemoteError('inbox/invalid-request', 'no', { reason: 'ids' }))))
    await open(port)
    tab('other')
    openItem('a')
    key('e')
    await toast(en['error.invalid'])
  })
})

describe('keyboard selection and help', () => {
  const two = () => [row({ id: 'a' }), row({ id: 'b' })]

  it('selects and clears the visible queue with the platform shortcut', async () => {
    await open(scripted(two()))
    tab('other')
    key('a', { metaKey: true })
    expect(screen.getByText(en['batch.count'].replace('{count}', '2'))).toBeTruthy()
    key('a', { ctrlKey: true })
    expect(screen.queryByText(en['batch.count'].replace('{count}', '2'))).toBeNull()
    expect(key('a', { metaKey: true }, screen.getByRole('searchbox'))).toBe(true)
  })

  it('leaves selection mode and clears what was selected', async () => {
    await open(scripted(two()))
    tab('other')
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(button(en['list.selectMode']))
    expect(screen.queryByRole('checkbox', { name: en['list.selectAll'] })).toBeNull()
  })

  it('opens the shortcut help with a question mark and closes it with Escape', async () => {
    await open(scripted(two()))
    key('?')
    expect(screen.getByRole('region', { name: en['keys.help'] })).toBeTruthy()
    key('Escape')
    expect(screen.queryByRole('region', { name: en['keys.help'] })).toBeNull()
    expect(document.activeElement).toBe(button(en['keys.help']))
  })

  it('says part of a truncated queue is missing, also when no item was returned', async () => {
    const first = await open(scripted(two(), true))
    expect(screen.getByText(en['truncated'])).toBeTruthy()
    first.unmount()
    await open(scripted([], true))
    expect(screen.getByText(en['truncated'])).toBeTruthy()
  })

  it('counts the selected items the viewer may not decide', async () => {
    await open(scripted([row({
      id: 'a', kind: 'approval', section: 'important', storedSection: 'approval', read: false,
      authority: { canApprove: false, canReject: false, limit: 'owner' },
    })]))
    fireEvent.click(button(en['list.selectMode']))
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    expect(screen.getByText(en['batch.authority'].replace('{count}', '1'))).toBeTruthy()
  })

  it('groups every kind of item under its own heading', async () => {
    const kinds = ['requisition', 'proposal', 'reminder', 'assignment', 'alert', 'draft'] as const
    const view = await open(scripted(kinds.map(kind => row({ id: kind, kind }))))
    tab('other')
    expect(view.container.querySelectorAll('h3 svg')).toHaveLength(kinds.length)
  })

  it('moves focus back to the page when an approval disables the focused button', async () => {
    await open(scripted([row({ id: 'a', kind: 'approval', section: 'important', storedSection: 'approval' })]))
    openItem('a')
    vi.useFakeTimers()
    const approve = screen.getByRole('button', { name: new RegExp(`^${en['action.approve']}`) })
    approve.focus()
    fireEvent.click(approve)
    expect(document.activeElement).toBe(page())
  })
})
