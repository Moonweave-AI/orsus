// @vitest-environment jsdom
/** Inbox page: one reading column, sections, detail, batch decisions, and keyboard. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en, zh } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow, InboxView } from '../src/inbox/types.ts'
import { GENERATED_AT, fail, ok } from './support.client.ts'
import { formatTime } from '../src/home/model.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
})

async function advanceApproval(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
  vi.useRealTimers()
}

function row(patch: Omit<Partial<InboxRow>, 'expiresAt'> & { readonly expiresAt?: number | undefined } = {}): InboxRow {
  const { expiresAt: given, ...rest } = patch
  const expiresAt = 'expiresAt' in patch ? given : GENERATED_AT + 3_600_000
  const item: InboxRow = {
    id: 'a1', kind: 'approval', title: 'Approve the purchase', body: 'Line one\nLine two\nLine three',
    section: 'important', storedSection: 'approval', state: 'open', from: 'Analyst', fromAgent: true,
    createdAt: GENERATED_AT - 1000,
    basis: { trigger: 'feed:1', triage: 'act', facts: ['f1', 'f2'], diff: '-a\n+b' },
    ...rest,
  }
  return expiresAt === undefined ? item : { ...item, expiresAt }
}

function view(items: readonly InboxRow[], truncated = false): InboxView {
  return { generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated }
}

function port(patch: Partial<InboxPort> = {}, items: readonly InboxRow[] = [row()]) {
  return {
    list: vi.fn<InboxPort['list']>(patch.list ?? (() => Promise.resolve(ok(view(items))))),
    decide: vi.fn<InboxPort['decide']>(patch.decide ?? (() => Promise.resolve(ok({ settled: items.map(item => item.id), failed: [] })))),
  }
}

async function open(scripted: InboxPort = port(), locale: typeof en | typeof zh = en) {
  const rendered = render(<InboxUnderTest port={scripted} t={makeTranslate(locale)} />)
  await screen.findByRole('tab', { name: /Needs you|待你处理/ })
  selectFirst(locale)
  return rendered
}

function selectFirst(locale: typeof en | typeof zh = en): void {
  const queue = screen.queryByRole('group', { name: locale['list.label'] })
  const first = queue?.querySelector('button')
  if (first !== null && first !== undefined) fireEvent.click(first)
}

function enableMultiSelect(): void {
  const toggle = screen.getByRole('button', { name: en['list.selectMode'] })
  if (toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle)
}

const unauthenticated = () => fail(new RemoteError('inbox/unauthenticated', 'sign in', { reason: 'no peer' }))
const invalid = () => fail(new RemoteError('inbox/invalid-request', 'no', { reason: 'ids' }))
const internal = () => fail(new RemoteError('gateway/internal', 'boom', {}))

it('keeps the page idle when member access already ended before its first load', () => {
  const scripted = port()
  const access = new AbortController()
  access.abort()
  render(<InboxUnderTest port={scripted} t={makeTranslate(en)} accessSignal={access.signal} />)
  expect(scripted.list).not.toHaveBeenCalled()
})

describe('reading', () => {
  const items = [
    row(),
    row({
      id: 'd1', kind: 'draft', title: 'Draft the reply', body: '   ', from: ' ', fromAgent: false,
      basis: {}, expiresAt: undefined, section: 'important',
    }),
    row({
      id: 'm1', kind: 'mention', title: 'You were mentioned', section: 'other',
      storedSection: 'mention', basis: {}, expiresAt: undefined,
    }),
    row({ id: 'l1', kind: 'approval', title: 'Read later', section: 'later', storedSection: 'later', basis: {}, expiresAt: undefined }),
    row({ id: 'c1', kind: 'approval', title: 'Already decided', section: 'cleared', state: 'approved', basis: {}, expiresAt: undefined }),
    row({ id: 'u1', kind: 'custom', title: 'Unknown kind', section: 'other', state: 'rejected', basis: {}, expiresAt: undefined }),
  ]

  it('starts without a selection and filters only the current queue', async () => {
    render(<InboxUnderTest port={port({}, items)} t={makeTranslate(en)} />)
    const search = await screen.findByRole('searchbox', { name: en['list.search'] })
    expect(screen.getByText(en['detail.select'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['action.approve'] })).toBeNull()
    fireEvent.change(search, { target: { value: 'draft' } })
    expect(screen.getByRole('button', { name: /Draft the reply/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Approve the purchase/ })).toBeNull()
    fireEvent.change(search, { target: { value: 'nothing matches' } })
    expect(screen.getByText(en['section.noResults'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['list.clearSearch'] }))
    expect(screen.getByRole('button', { name: /Approve the purchase/ })).toBeTruthy()
  })

  it('shows the section, avatar, title, two-line body, time, and the selected item', async () => {
    const scripted = port({}, items)
    await open(scripted)
    expect(scripted.list).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: 'Inbox', level: 1 })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Needs you/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getAllByText('Approve the purchase').length).toBeGreaterThan(0)
    expect(document.querySelector('[class*="summary"]')?.textContent).toContain('Line one')
    expect(document.querySelector('[class*="body"]')?.textContent).toContain('Line three')
    expect(screen.getAllByText(formatTime(GENERATED_AT - 1000, GENERATED_AT)).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en['kind.approval']).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Approve the purchase')
    expect(screen.getByText(en['detail.from'].replace('{from}', 'Analyst'))).toBeTruthy()
    expect(screen.getByText(en['detail.expires'].replace('{time}', formatTime(GENERATED_AT + 3_600_000, GENERATED_AT)))).toBeTruthy()
    expect(screen.getByText('feed:1')).toBeTruthy()
    expect(screen.getByText('act')).toBeTruthy()
    expect(screen.getByText('f1')).toBeTruthy()
    expect(screen.getByText('f2')).toBeTruthy()
    expect(document.querySelector('pre')?.textContent).toBe('-a\n+b')
    expect(screen.getByRole('button', { name: en['action.approve'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: en['action.reject'] })).toBeTruthy()
    const avatar = document.querySelector('[data-from="agent"]')
    expect(avatar?.textContent).toContain('A')
  })

  it('navigates the details with previous and next controls and returns to the queue', async () => {
    await open(port({}, items))
    expect((screen.getByRole('button', { name: en['detail.previous'] }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['detail.next'] }))
    expect(screen.getByRole('heading', { name: 'Draft the reply' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['detail.previous'] }))
    expect(screen.getByRole('heading', { name: 'Approve the purchase' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Draft the reply, from/ }))
    expect(document.querySelector('[data-pane="detail"]')).toBeTruthy()
    fireEvent.click(screen.getByTitle(en['detail.back']))
    expect(document.querySelector('[data-pane="queue"]')).toBeTruthy()
  })

  it('offers the authorized review conversation only for requisitions', async () => {
    const openRequisitionReview = vi.fn(async () => false)
    render(<InboxUnderTest port={port({}, [row({ kind: 'requisition' })])} t={makeTranslate(en)} openRequisitionReview={openRequisitionReview} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    selectFirst()
    fireEvent.click(screen.getByRole('button', { name: en['review.open'] }))
    expect(openRequisitionReview).toHaveBeenCalledWith('a1')
    expect((await screen.findByRole('alert')).textContent).toBe(en['review.failed'])
  })

  it('selects the requested item and its current queue when opened from another panel', async () => {
    const takeInitialItem = vi.fn(() => 'l1')
    render(<InboxUnderTest port={port({}, items)} t={makeTranslate(en)} takeInitialItem={takeInitialItem} />)
    await screen.findByRole('heading', { name: 'Read later' })
    expect(screen.getByRole('tab', { name: /Later/ }).getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('[data-pane="detail"]')).toBeTruthy()
  })

  it('shows an empty body, a person with no name, and no basis', async () => {
    await open(port({}, [row({ body: '  ', from: '  ', fromAgent: false, basis: {}, expiresAt: undefined })]))
    expect(screen.getAllByText(en['list.summaryEmpty'])).toHaveLength(2)
    expect(screen.getByText(en['basis.empty'])).toBeTruthy()
    expect(document.querySelector('[data-from="human"]')).not.toBeNull()
  })

  it('shows only the basis fields that were recorded', async () => {
    await open(port({}, [row({ basis: { trigger: 'only-trigger' }, expiresAt: undefined })]))
    expect(screen.getByText('only-trigger')).toBeTruthy()
    expect(screen.queryByText(en['basis.triage'])).toBeNull()
    expect(screen.queryByText(en['basis.facts'])).toBeNull()
    expect(screen.queryByText(en['basis.diff'])).toBeNull()
    cleanup()
    await open(port({}, [row({ basis: { triage: 'only-triage' }, expiresAt: undefined })]))
    expect(screen.getByText('only-triage')).toBeTruthy()
    expect(screen.queryByText(en['basis.trigger'])).toBeNull()
    expect(screen.queryByText(en['detail.expires'].replace('{time}', ''))).toBeNull()
  })

  it('lists All, Later, and Cleared, and says Later cannot be written', async () => {
    await open(port({}, items))
    fireEvent.click(screen.getByRole('tab', { name: /All/ }))
    expect(screen.getAllByText('You were mentioned').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve the purchase').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /You were mentioned/ }))
    expect(screen.getByRole('button', { name: en['action.done'] })).toBeTruthy()
    expect(screen.getByText(en['state.rejected'])).toBeTruthy()
    expect(screen.getAllByText(en['kind.unknown']).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /Later/ }))
    expect(screen.getByText(en['later.note'])).toBeTruthy()
    expect(screen.getAllByText('Read later').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /^Done/ }))
    expect(screen.getAllByText(en['state.approved']).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: en['action.approve'] })).toBeNull()
    expect(screen.queryByLabelText(en['note.label'])).toBeNull()
  })

  it('uses one sentence when a section is empty and names a truncated scan', async () => {
    const scripted = port({ list: () => Promise.resolve(ok(view([], true))) })
    await open(scripted)
    expect(screen.getByText(en['section.empty'])).toBeTruthy()
    expect(screen.getByText(en['truncated'])).toBeTruthy()
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
  })

  it('renders the section labels in Chinese', async () => {
    await open(port(), zh)
    expect(screen.getByRole('tab', { name: /待你处理/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /已处理/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['keys.help'] }))
    expect(screen.getByText(zh['keys.hint'])).toBeTruthy()
  })
})

describe('Later and replies', () => {
  it('moves the selected item to Later, restores it via Undo, and refreshes the queue', async () => {
    let later = false
    const scripted = port({ list: () => Promise.resolve(ok(view([
      row(later ? { section: 'later', deferred: true } : {}),
    ]))) })
    const setLater = vi.fn<NonNullable<InboxPort['setLater']>>(async (request) => {
      later = request.later
      return ok({ settled: request.ids, failed: [] })
    })
    render(<InboxUnderTest t={makeTranslate(en)} port={{ ...scripted, setLater }} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    selectFirst()
    fireEvent.click(await screen.findByRole('button', { name: en['later.save'] }))
    await screen.findByText(en['later.moved'])
    expect(setLater).toHaveBeenCalledWith({ ids: ['a1'], later: true }, expect.any(AbortSignal))
    await screen.findByText(en['section.clear'])
    await waitFor(() => expect((screen.getByRole('button', { name: en['later.undo'] }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: en['later.undo'] }))
    expect(setLater).toHaveBeenLastCalledWith({ ids: ['a1'], later: false }, expect.any(AbortSignal))
    await screen.findByRole('heading', { name: 'Approve the purchase' })
  })

  it('sends a timed snooze from the Later menu', async () => {
    const snooze = vi.fn<NonNullable<InboxPort['snooze']>>(async ({ ids }) => ok({ settled: ids, failed: [] }))
    await open({ ...port(), snooze })
    fireEvent.click(screen.getByRole('button', { name: en['later.save'] }))
    const earliest = Date.now() + 60 * 60 * 1000
    fireEvent.click(await screen.findByRole('menuitem', { name: en['later.hour'] }))
    const latest = Date.now() + 60 * 60 * 1000
    const request = snooze.mock.calls[0]?.[0]
    expect(request?.ids).toEqual(['a1'])
    expect(request?.until).toBeGreaterThanOrEqual(earliest)
    expect(request?.until).toBeLessThanOrEqual(latest)
  })

  it('retains a refused reply and sends only for a replyable sender', async () => {
    const scripted = port({}, [row({ fromAgent: false, canReply: true })])
    const reply = vi.fn<NonNullable<InboxPort['reply']>>()
      .mockResolvedValueOnce(ok({ settled: [], failed: [{ id: 'a1', code: 'not-found' }] }))
      .mockResolvedValueOnce(ok({ settled: ['a1'], failed: [] }))
    render(<InboxUnderTest t={makeTranslate(en)} port={{ ...scripted, reply }} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    selectFirst()
    const area = await screen.findByLabelText<HTMLTextAreaElement>(en['reply.label'])
    fireEvent.change(area, { target: { value: ' Details ' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(reply).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['reply.send'] }))
    await screen.findByRole('alert')
    expect(area.value).toBe(' Details ')
    await waitFor(() => expect((screen.getByRole('button', { name: en['reply.send'] }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.change(area, { target: { value: ' Details\nSecond line ' } })
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(reply).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true })
    expect(reply).toHaveBeenLastCalledWith({ id: 'a1', body: 'Details\nSecond line' }, expect.any(AbortSignal))
    await screen.findByText(en['reply.sent'])
    expect(area.value).toBe('')
  })
})

describe('decisions', () => {
  it('does not submit a visible decision after member access ends', async () => {
    const scripted = port()
    const access = new AbortController()
    render(<InboxUnderTest port={scripted} t={makeTranslate(en)} accessSignal={access.signal} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    selectFirst()
    const approve = await screen.findByRole('button', { name: en['action.approve'] })
    access.abort()
    fireEvent.click(approve)
    expect(scripted.decide).not.toHaveBeenCalled()
  })

  it('approves the focused item with its note and reloads', async () => {
    const items = [row(), row({ id: 'a2', title: 'Second' })]
    let calls = 0
    const scripted = port({
      list: () => {
        calls += 1
        return Promise.resolve(ok(view(calls === 1 ? items : [items[1] as InboxRow])))
      },
      decide: () => Promise.resolve(ok({ settled: ['a1'], failed: [] })),
    })
    await open(scripted)
    fireEvent.change(screen.getByLabelText(en['note.label']), { target: { value: '  ship it  ' } })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
    await advanceApproval()
    await waitFor(() => { expect(scripted.list).toHaveBeenCalledTimes(2) })
    expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'approved', note: 'ship it', viewer: VIEWER }, expect.any(AbortSignal))
    expect(screen.getByText(en['decision.approved'])).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en['decision.approved'])
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Second')
  })

  it.each(['button', 'keyboard'] as const)('cancels a pending approval with the undo %s', async (method) => {
    const scripted = port()
    await open(scripted)
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
    await act(async () => { await vi.advanceTimersByTimeAsync(7999) })
    expect(scripted.decide).not.toHaveBeenCalled()
    if (method === 'button') fireEvent.click(screen.getByRole('button', { name: en['later.undo'] }))
    else fireEvent.keyDown(screen.getByRole('article'), { key: 'z' })
    await advanceApproval()
    expect(scripted.decide).not.toHaveBeenCalled()
    expect(screen.getByText(en['decision.approvalCancelled'])).toBeTruthy()
    expect(screen.getByRole('button', { name: en['action.approve'] })).toBeTruthy()
  })

  it('sends no note when the field is blank', async () => {
    const scripted = port()
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['action.reject'] }))
    await waitFor(() => { expect(scripted.decide).toHaveBeenCalledTimes(1) })
    expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'rejected' }, expect.any(AbortSignal))
  })

  it('keeps the note and the failed id when one of a batch is refused', async () => {
    const items = [row(), row({ id: 'm1', kind: 'mention', title: 'Ping', section: 'important' })]
    const scripted = port({
      decide: () => Promise.resolve(ok({ settled: ['a1'], failed: [{ id: 'm1', code: 'invalid' }] })),
    }, items)
    await open(scripted)
    enableMultiSelect()
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    fireEvent.click(screen.getByRole('button', { name: en['batch.reject'] }))
    await waitFor(() => { expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'rejected' }, expect.any(AbortSignal)) })
    enableMultiSelect()
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.selectAll'] }))
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: en['batch.approve'] }))
    await advanceApproval()
    expect((await screen.findByRole('alert')).textContent).toContain('Could not approve 1 items.')
    expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'approved', viewer: VIEWER }, expect.any(AbortSignal))
  })

  it('marks done for an acknowledgement and skips approve', async () => {
    const scripted = port({}, [row({ kind: 'mention', section: 'other' })])
    await open(scripted)
    fireEvent.click(screen.getByRole('tab', { name: /All/ }))
    enableMultiSelect()
    fireEvent.click(screen.getByRole('checkbox', { name: en['list.select'].replace('{title}', 'Approve the purchase') }))
    expect((screen.getByRole('button', { name: en['batch.approve'] }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: en['batch.done'] }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: en['batch.done'] }))
    await waitFor(() => { expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'done' }, expect.any(AbortSignal)) })
  })

  it('shows a refused decision and a rejected call, and retries', async () => {
    const refused = port({ decide: () => Promise.resolve(invalid()) })
    await open(refused)
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
    await advanceApproval()
    expect((await screen.findByRole('alert')).textContent).toContain(en['approval.notSent'])
    const rejected = port({ decide: () => Promise.reject(new Error('down')) })
    cleanup()
    await open(rejected)
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: en['action.approve'] }))
    await advanceApproval()
    expect((await screen.findByRole('alert')).textContent).toContain(en['approval.unknown'])
  })

  it('selects one row, then all, then none', async () => {
    const items = [row(), row({ id: 'a2', title: 'Second' })]
    await open(port({}, items))
    fireEvent.click(screen.getByRole('button', { name: /Second, from/ }))
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Second')
    enableMultiSelect()
    const all = screen.getByRole('checkbox', { name: en['list.selectAll'] }) as HTMLInputElement
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Approve the purchase' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Approve the purchase' }))
    expect(screen.queryByText('1 selected')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Approve the purchase' }))
    expect(all.indeterminate).toBe(true)
    expect(screen.getByText('1 selected')).toBeTruthy()
    fireEvent.click(all)
    expect(all.checked).toBe(true)
    expect(all.indeterminate).toBe(false)
    fireEvent.click(all)
    expect(all.checked).toBe(false)
    expect(screen.queryByText(/selected/)).toBeNull()
  })

  it('moves with j and k, approves with a, and ignores keys while typing or modified', async () => {
    const items = [row(), row({ id: 'a2', title: 'Second', kind: 'mention' })]
    const scripted = port({}, items)
    await open(scripted)
    const article = screen.getByRole('article')
    fireEvent.keyDown(article, { key: 'x' })
    fireEvent.keyDown(article, { key: 'j', repeat: true })
    fireEvent.keyDown(article, { key: 'j', metaKey: true })
    fireEvent.keyDown(article, { key: 'j', ctrlKey: true })
    fireEvent.keyDown(article, { key: 'j', altKey: true })
    fireEvent.change(screen.getByLabelText(en['note.label']), { target: { value: 'keep' } })
    fireEvent.keyDown(screen.getByLabelText(en['note.label']), { key: 'j' })
    expect((screen.getByLabelText(en['note.label']) as HTMLTextAreaElement).value).toBe('keep')
    fireEvent.keyDown(article, { key: 'j' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Second')
    fireEvent.keyDown(article, { key: 'j' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Second')
    fireEvent.keyDown(article, { key: 'a' })
    expect(scripted.decide).not.toHaveBeenCalled()
    fireEvent.keyDown(article, { key: 'k' })
    fireEvent.keyDown(article, { key: 'e' })
    expect(scripted.decide).not.toHaveBeenCalled()
    vi.useFakeTimers()
    fireEvent.keyDown(article, { key: 'a' })
    await advanceApproval()
    // The note typed before moving away is still attached to that item.
    await waitFor(() => { expect(scripted.decide).toHaveBeenCalledWith({ ids: ['a1'], decision: 'approved', note: 'keep', viewer: VIEWER }, expect.any(AbortSignal)) })
  })

  it('does nothing with a when the section is empty', async () => {
    const scripted = port({ list: () => Promise.resolve(ok(view([]))) })
    await open(scripted)
    fireEvent.keyDown(screen.getByRole('article'), { key: 'a' })
    fireEvent.keyDown(screen.getByRole('article'), { key: 'k' })
    expect(scripted.decide).not.toHaveBeenCalled()
  })

  it('ignores a decision key while a decision is in flight', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ settled: string[]; failed: [] }>>>()
    const scripted = port({ decide: () => pending.promise })
    await open(scripted)
    fireEvent.keyDown(screen.getByRole('article'), { key: 'r' })
    fireEvent.keyDown(screen.getByRole('article'), { key: 'j' })
    expect(scripted.decide).toHaveBeenCalledTimes(1)
    pending.resolve(ok({ settled: ['a1'], failed: [] }))
    await waitFor(() => { expect(scripted.list).toHaveBeenCalledTimes(2) })
  })
})

describe('keyboard and accessibility', () => {
  const many = () => [row(), row({ id: 'a2', title: 'Second' }), row({ id: 'a3', title: 'Third' })]

  it('keeps approval groups ahead of drafts and traverses them in that order', async () => {
    render(<InboxUnderTest port={port({}, [row({ id: 'draft', kind: 'draft', title: 'New draft' }), row()])} t={makeTranslate(en)} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    const list = screen.getByRole('group', { name: en['list.label'] })
    fireEvent.keyDown(list, { key: 'j' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Approve the purchase')
    fireEvent.keyDown(list, { key: 'j' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('New draft')
  })

  it('keeps one tab stop in the list and labels it', async () => {
    await open(port({}, many()))
    expect(screen.getByRole('group', { name: en['list.label'] })).toBeTruthy()
    const rows = screen.getAllByRole('button').filter(node => node.getAttribute('aria-label')?.includes('Analyst'))
    expect(rows.map(node => node.tabIndex)).toEqual([0, -1, -1])
    enableMultiSelect()
    const boxes = screen.getAllByRole('checkbox').filter(node => node.getAttribute('aria-label')?.startsWith('Select ') && node.getAttribute('aria-label') !== en['list.selectAll'])
    expect(boxes.map(node => node.tabIndex)).toEqual([0, -1, -1])
  })

  it('moves focus with arrow keys, Home, and End and clamps at the ends', async () => {
    await open(port({}, many()))
    const list = screen.getByRole('group', { name: en['list.label'] })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Second')
    expect(document.activeElement?.getAttribute('aria-label')).toContain('Second')
    fireEvent.keyDown(list, { key: 'End' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Third')
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Third')
    fireEvent.keyDown(list, { key: 'Home' })
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Approve the purchase')
  })

  it('ignores modified keys and typing in the list, and unrelated keys', async () => {
    await open(port({}, many()))
    const list = screen.getByRole('group', { name: en['list.label'] })
    fireEvent.keyDown(list, { key: 'ArrowDown', ctrlKey: true })
    fireEvent.keyDown(list, { key: 'ArrowDown', metaKey: true })
    fireEvent.keyDown(list, { key: 'ArrowDown', altKey: true })
    fireEvent.keyDown(list, { key: 'q' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Approve the purchase')
    fireEvent.keyDown(screen.getByLabelText(en['note.label']), { key: 'ArrowDown' })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Approve the purchase')
  })

  it('navigates tabs with arrow keys and keeps one tab stop', async () => {
    await open(port({}, many()))
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(node => node.tabIndex)).toEqual([0, -1, -1, -1])
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    expect(screen.getAllByRole('tab')[1]?.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(screen.getAllByRole('tab')[1])
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' })
    expect(screen.getAllByRole('tab')[3]?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'Home' })
    expect(screen.getAllByRole('tab')[0]?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'x' })
    expect(screen.getAllByRole('tab')[0]?.getAttribute('aria-selected')).toBe('true')
  })

  it('leaves modified arrow keys to the browser on the tabs', async () => {
    await open(port({}, many()))
    const tabs = screen.getByRole('tablist')
    for (const modifier of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      expect(fireEvent.keyDown(tabs, { key: 'ArrowRight', ...modifier })).toBe(true)
    }
    expect(screen.getAllByRole('tab')[0]?.getAttribute('aria-selected')).toBe('true')
  })

  it('keeps the selection when Escape comes from a native select or text input, but not from a checkbox', async () => {
    await open(port({}, many()))
    enableMultiSelect()
    fireEvent.click(screen.getByLabelText(en['list.selectAll']))
    const article = screen.getByRole('article')
    const select = document.createElement('select')
    const text = document.createElement('input')
    text.type = 'text'
    article.append(select, text)
    const count = en['batch.count'].replace('{count}', '3')
    fireEvent.keyDown(select, { key: 'Escape' })
    fireEvent.keyDown(text, { key: 'Escape' })
    expect(screen.getByText(count)).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText(en['list.selectAll']), { key: 'Escape' })
    expect(screen.queryByText(count)).toBeNull()
    select.remove()
    text.remove()
  })

  it('ignores tab arrows while a decision is in flight', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ settled: string[]; failed: [] }>>>()
    await open(port({ decide: () => pending.promise }, many()))
    fireEvent.keyDown(screen.getByRole('article'), { key: 'r' })
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    expect(screen.getAllByRole('tab')[0]?.getAttribute('aria-selected')).toBe('true')
    pending.resolve(ok({ settled: ['a1'], failed: [] }))
    await waitFor(() => { expect(screen.getAllByRole('tab')[0]?.hasAttribute('disabled')).toBe(false) })
  })

  it('clears the selection with Escape and returns focus from the note field', async () => {
    await open(port({}, many()))
    enableMultiSelect()
    fireEvent.click(screen.getByLabelText(en['list.selectAll']))
    expect(screen.getByText(en['batch.count'].replace('{count}', '3'))).toBeTruthy()
    const article = screen.getByRole('article')
    fireEvent.keyDown(article, { key: 'Escape', ctrlKey: true })
    expect(screen.getByText(en['batch.count'].replace('{count}', '3'))).toBeTruthy()
    fireEvent.keyDown(article, { key: 'Escape' })
    expect(screen.queryByText(en['batch.count'].replace('{count}', '3'))).toBeNull()
    fireEvent.keyDown(article, { key: 'Escape' })
    const note = screen.getByLabelText(en['note.label'])
    note.focus()
    fireEvent.keyDown(note, { key: 'Escape' })
    expect(document.activeElement).toBe(article)
  })

  it('marks long lists for off-screen layout skipping and rejects an invalid threshold', async () => {
    render(<InboxUnderTest port={port({}, many())} t={makeTranslate(en)} longListThreshold={2} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    expect(screen.getByRole('group', { name: en['list.label'] }).getAttribute('data-long')).toBe('true')
    cleanup()
    render(<InboxUnderTest port={port({}, many())} t={makeTranslate(en)} longListThreshold={3} />)
    await screen.findByRole('tab', { name: /Needs you/ })
    expect(screen.getByRole('group', { name: en['list.label'] }).hasAttribute('data-long')).toBe(false)
    cleanup()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<InboxUnderTest port={port()} t={makeTranslate(en)} longListThreshold={0} />)).toThrow(/positive integer/)
    quiet.mockRestore()
  })

  it('gives each row title its full text and styles focus, narrow widths, and long lists', async () => {
    await open(port({}, many()))
    expect(document.querySelector('[title="Second"]')).not.toBeNull()
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/inbox/Inbox.module.css'), 'utf8')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
    expect(sheet).toContain('content-visibility: auto')
    expect(sheet).toContain('@container (max-width: 680px)')
  })
})

describe('loading and failure', () => {
  it('centers a signed-out failure in the same stage as the first load', async () => {
    const pending = Promise.withResolvers<never>()
    const loading = render(<InboxUnderTest port={port({ list: () => pending.promise })} t={makeTranslate(en)} />)
    const stage = loading.getByRole('status').className
    loading.unmount()
    render(<InboxUnderTest port={port({ list: () => Promise.resolve(unauthenticated()) })} t={makeTranslate(en)} />)
    const alert = await screen.findByRole('alert')
    expect(alert.parentElement?.parentElement?.className).toBe(stage)
  })

  it('centers a spinner and no loading sentence', () => {
    const pending = Promise.withResolvers<never>()
    render(<InboxUnderTest port={port({ list: () => pending.promise })} t={makeTranslate(en)} />)
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-label')).toBe(en['page.loading'])
    expect(status.textContent).toBe('')
  })

  it.each([
    ['unauthenticated', unauthenticated, en['error.unauthenticated']],
    ['invalid', invalid, en['error.invalid']],
    ['internal', internal, en['error.generic']],
  ])('keeps a column for a %s failure and retries', async (_name, failure, message) => {
    let attempts = 0
    const scripted = port({ list: () => Promise.resolve(attempts++ === 0 ? failure() : ok(view([row()]))) })
    render(<InboxUnderTest port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    expect(await screen.findByRole('tab', { name: /Needs you/ })).toBeTruthy()
    expect(scripted.list).toHaveBeenCalledTimes(2)
  })

  it('keeps the loaded column when a refresh fails, then retries', async () => {
    let attempts = 0
    const scripted = port({ list: () => Promise.resolve(attempts++ === 1 ? internal() : ok(view([row()]))) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getAllByText('Approve the purchase').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  })

  it('keeps the loaded column when a refresh rejects', async () => {
    let attempts = 0
    const scripted = port({ list: () => attempts++ === 0 ? Promise.resolve(ok(view([row()]))) : Promise.reject(new Error('down')) })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getAllByText('Approve the purchase').length).toBeGreaterThan(0)
  })

  it('reports a rejected first read as a generic failure', async () => {
    render(<InboxUnderTest port={port({ list: () => Promise.reject(new Error('down')) })} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('reloads on Refresh and cancels the previous read', async () => {
    const second = Promise.withResolvers<ReturnType<typeof ok<InboxView>>>()
    let attempts = 0
    const scripted = port({ list: () => {
      attempts += 1
      return attempts === 1 ? Promise.resolve(ok(view([row()]))) : second.promise
    } })
    await open(scripted)
    const first = vi.mocked(scripted.list).mock.calls[0]?.[0]
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => { expect(scripted.list).toHaveBeenCalledTimes(2) })
    expect(first?.aborted).toBe(true)
    expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(true)
    second.resolve(ok(view([row()])))
    await waitFor(() => { expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(false) })
  })

  it('ignores an answer that arrives after the page unmounts', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<InboxView>>>()
    const scripted = port({ list: () => pending.promise })
    const { unmount } = render(<InboxUnderTest port={scripted} t={makeTranslate(en)} />)
    unmount()
    pending.resolve(ok(view([row()])))
    await pending.promise
    expect(vi.mocked(scripted.list).mock.calls[0]?.[0]?.aborted).toBe(true)
  })

  it('ignores a rejection after the page unmounts', async () => {
    const pending = Promise.withResolvers<never>()
    const { unmount } = render(<InboxUnderTest port={port({ list: () => pending.promise })} t={makeTranslate(en)} />)
    unmount()
    pending.reject(new Error('aborted'))
    await expect(pending.promise).rejects.toThrow('aborted')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a decision that settles after the page unmounts', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof ok<{ settled: string[]; failed: [] }>>>()
    const scripted = port({ decide: () => pending.promise })
    const { unmount } = await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['action.reject'] }))
    unmount()
    pending.resolve(ok({ settled: ['a1'], failed: [] }))
    await pending.promise
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores a decision that rejects after the page unmounts', async () => {
    const pending = Promise.withResolvers<never>()
    const scripted = port({ decide: () => pending.promise })
    const { unmount } = await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['action.reject'] }))
    unmount()
    pending.reject(new Error('aborted'))
    await expect(pending.promise).rejects.toThrow('aborted')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('column stylesheet', () => {
  const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/inbox/Inbox.module.css'), 'utf8')

  it('keeps independently scrolling queues and switches to one pane in a narrow panel', () => {
    expect(stylesheet).toContain('grid-template-columns: minmax(300px, 440px) minmax(0, 1fr)')
    expect(stylesheet).toContain('max-height: calc(100dvh - 295px)')
    expect(stylesheet).toContain('@container (max-width: 680px)')
    expect(stylesheet).toContain(".panes[data-pane='detail'] .queue")
    expect(stylesheet).toContain('content-visibility: auto')
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
  })
})
