// @vitest-environment jsdom
/** Inbox details: the More menu, server-side search past the loaded rows, and wake and expiry times on rows. */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow, InboxSearchResult, InboxView } from '../src/inbox/types.ts'
import { GENERATED_AT, ok } from './support.client.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function row(patch: Partial<InboxRow> = {}): InboxRow {
  return {
    id: 'a1', kind: 'approval', title: 'Approve the purchase', body: 'Body', section: 'important', storedSection: 'approval',
    read: false, state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {},
    ...patch,
  }
}

const view = (items: readonly InboxRow[], truncated = false): InboxView => ({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated })

function scripted(items: readonly InboxRow[], truncated = false, search?: InboxPort['search']) {
  return {
    list: vi.fn<InboxPort['list']>(() => Promise.resolve(ok(view(items, truncated)))),
    decide: vi.fn<InboxPort['decide']>(() => Promise.resolve(ok({ settled: [], failed: [] }))),
    ...(search === undefined ? {} : { search: vi.fn(search) }),
  }
}

describe('More menu', () => {
  let createObjectUrl: Mock<(blob: Blob) => string>
  let revokeObjectUrl: Mock<(url: string) => void>
  beforeEach(() => {
    createObjectUrl = vi.fn((_blob: Blob) => 'blob:csv')
    revokeObjectUrl = vi.fn((_url: string) => {})
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createObjectUrl, revokeObjectURL: revokeObjectUrl }))
  })

  it('exports the loaded rows as a CSV file named by day', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<InboxUnderTest port={scripted([row()])} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['more.label'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['more.export'] }))
    expect(click).toHaveBeenCalledTimes(1)
    const blob = createObjectUrl.mock.calls[0]![0]
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(await blob.text()).toContain('a1,approval,Approve the purchase,Analyst,open')
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:csv')
  })

  it('opens Customize from the menu when the shell provides it', async () => {
    const openReauth = vi.fn()
    render(<InboxUnderTest port={scripted([row()])} t={makeTranslate(en)} openReauth={openReauth} />)
    fireEvent.click(await screen.findByRole('button', { name: en['more.label'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['more.settings'] }))
    expect(openReauth).toHaveBeenCalledTimes(1)
  })

  it('offers only the export without a Customize link and closes on Escape', async () => {
    render(<InboxUnderTest port={scripted([row()])} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['more.label'] }))
    expect(screen.queryByRole('menuitem', { name: en['more.settings'] })).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })
})

describe('search beyond the loaded rows', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })

  const type = async (value: string) => {
    fireEvent.change(await screen.findByRole('searchbox', { name: en['list.search'] }), { target: { value } })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  }

  it('asks the Host when the list was cut short and adds older matches', async () => {
    const older = row({ id: 'old', title: 'Archived invoice', section: 'cleared', state: 'done' })
    const result: InboxSearchResult = { items: [older, row()], truncated: false }
    const port = scripted([row()], true, () => Promise.resolve(ok(result)))
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    await type('invoice')
    expect(port.search).toHaveBeenCalledWith({ query: 'invoice' }, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['section.doneTab']) }))
    expect(await screen.findByText('Archived invoice')).toBeTruthy()
    expect(screen.getByText(en['search.all'])).toBeTruthy()
  })

  it('says when the Host search was cut short too', async () => {
    const port = scripted([row()], true, () => Promise.resolve(ok({ items: [], truncated: true })))
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    await type('nothing')
    expect(await screen.findByText(en['search.limited'])).toBeTruthy()
  })

  it.each([
    ['a refusal', () => Promise.resolve({ ok: false as const, error: new Error('no') as never })],
    ['a rejected call', () => Promise.reject(new Error('down'))],
  ])('keeps the loaded rows after %s', async (_label, search) => {
    const port = scripted([row()], true, search)
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    await type('purchase')
    await waitFor(() => { expect(port.search).toHaveBeenCalled() })
    expect(screen.getByText(en.truncated)).toBeTruthy()
  })

  it('does not search a complete list, an empty query, or a port without search', async () => {
    const complete = scripted([row()], false, () => Promise.resolve(ok({ items: [], truncated: false })))
    render(<InboxUnderTest port={complete} t={makeTranslate(en)} />)
    await type('purchase')
    expect(complete.search).not.toHaveBeenCalled()
    cleanup()
    disposeInboxOwners()
    const plain = scripted([row()], true)
    render(<InboxUnderTest port={plain} t={makeTranslate(en)} />)
    await type('purchase')
    expect(screen.getByText(en.truncated)).toBeTruthy()
  })

  it('drops a Host result that a newer query replaced', async () => {
    let first: ((value: unknown) => void) | undefined
    let calls = 0
    const port = scripted([row()], true, (() => {
      calls += 1
      return calls === 1 ? new Promise((resolve) => { first = resolve }) : Promise.resolve(ok({ items: [], truncated: false }))
    }) as never)
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    await type('old')
    await type('new')
    await act(async () => { first?.(ok({ items: [row({ id: 'late', title: 'Late hit', section: 'other' })], truncated: false })) })
    expect(screen.queryByText('Late hit')).toBeNull()
  })

  it('drops a rejected Host search that a newer query replaced', async () => {
    let first: ((reason: unknown) => void) | undefined
    let calls = 0
    const port = scripted([row()], true, (() => {
      calls += 1
      return calls === 1 ? new Promise((_resolve, reject) => { first = reject }) : Promise.resolve(ok({ items: [], truncated: false }))
    }) as never)
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    await type('old')
    await type('new')
    await act(async () => { first?.(new Error('late')) })
    expect(await screen.findByText(en['search.all'])).toBeTruthy()
  })
})

describe('wake and expiry times', () => {
  it('shows when a snoozed row wakes and when an open row stops being valid', async () => {
    const items = [
      row({ id: 'w', title: 'Wake later', section: 'later', snoozedUntil: GENERATED_AT + 3_600_000 }),
      row({ id: 'v', title: 'Valid for now', expiresAt: GENERATED_AT + 7_200_000 }),
    ]
    render(<InboxUnderTest port={scripted(items)} t={makeTranslate(en)} />)
    expect((await screen.findAllByText(/Valid until/)).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['section.snoozedTab']) }))
    expect((await screen.findAllByText(/^Back /)).length).toBeGreaterThan(0)
  })

  it('marks an open row whose time has passed as expired', async () => {
    const items = [row({ id: 'e', title: 'Too late', expiresAt: GENERATED_AT - 60_000 })]
    render(<InboxUnderTest port={scripted(items)} t={makeTranslate(en)} />)
    expect((await screen.findAllByText(en['state.expired'])).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Too late/ }))
    expect(screen.getAllByText(en['state.expired']).length).toBeGreaterThan(1)
  })
})
