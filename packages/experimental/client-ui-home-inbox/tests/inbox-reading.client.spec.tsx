// @vitest-environment jsdom
/** Inbox reading pane: risk badge, plain-language preview, decision keys, resolved rows, and the next item opening itself. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en } from '../src/inbox/locales.ts'
import type { InboxPort } from '../src/inbox/port.ts'
import type { InboxRow } from '../src/inbox/types.ts'
import { GENERATED_AT, ok } from './support.client.ts'
import { InboxUnderTest, VIEWER, disposeInboxOwners } from './support-inbox.client.ts'

afterEach(() => {
  cleanup()
  disposeInboxOwners()
  vi.useRealTimers()
})

function row(id: string, patch: Partial<InboxRow> = {}): InboxRow {
  return {
    id, kind: 'approval', title: `Decision ${id}`, body: `Body ${id}`, section: 'important', storedSection: 'approval', read: false,
    state: 'open', from: 'Analyst', fromAgent: true, createdAt: GENERATED_AT - 1000, basis: {}, ...patch,
  }
}

/** A port whose list shrinks as decisions settle, like the Host's. */
function scripted(initial: readonly InboxRow[]) {
  let items = initial
  return {
    list: vi.fn<InboxPort['list']>(() => Promise.resolve(ok({ generatedAt: GENERATED_AT, viewer: VIEWER, items, truncated: false }))),
    decide: vi.fn<InboxPort['decide']>((request) => {
      items = items.map(item => request.ids.includes(item.id)
        ? { ...item, state: request.decision === 'approved' ? 'approved' : request.decision === 'rejected' ? 'rejected' : 'done',
          section: 'cleared', ...(request.decision === 'done' ? { completion: 3 } : {}) }
        : item)
      return Promise.resolve(ok({ settled: request.ids, failed: [] }))
    }),
    reopen: vi.fn<NonNullable<InboxPort['reopen']>>((request) => {
      items = items.map(item => item.id === request.id ? { ...item, state: 'open', section: 'other' } : item)
      return Promise.resolve(ok({ settled: [request.id], failed: [] }))
    }),
  }
}

async function open(port: ReturnType<typeof scripted>) {
  render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
  await screen.findByRole('tab', { name: /Priority/ })
  await screen.findByRole('heading', { level: 2 })
  selectFirst()
}

/** jsdom has no layout width, so the pane opens as it does on a narrow window: by choosing a row. */
function selectFirst(): void {
  const first = screen.getByRole('group', { name: en['list.label'] }).querySelector('button')
  if (first !== null) fireEvent.click(first)
}

const page = () => screen.getByRole('article')
const heading = () => screen.getByRole('heading', { level: 2 }).textContent
const press = (key: string, init: Record<string, unknown> = {}) => fireEvent.keyDown(page(), { key, ...init })
async function settleApproval(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(8000) })
}

describe('risk and preview', () => {
  it('labels the risk and says in one sentence what approving runs', async () => {
    const call = { toolName: 'bash', arguments: '{"command":"rm -rf build"}' }
    await open(scripted([row('a', { risk: 'high', toolCall: call, plain: { call: { kind: 'command', target: 'rm -rf build' }, toolName: 'bash' } })]))
    expect(screen.getAllByText(en['risk.high']).length).toBeGreaterThan(0)
    expect(screen.getByText(en['plain.command'].replace('{from}', 'Analyst').replace('{target}', 'rm -rf build'))).toBeTruthy()
  })

  it('falls back to a generic sentence when the call names no target', async () => {
    await open(scripted([row('a', { risk: 'medium', toolCall: { toolName: 'custom_tool' }, plain: { call: { kind: 'generic' }, toolName: 'custom_tool' } })]))
    expect(screen.getByText(en['plain.generic'].replace('{from}', 'Analyst').replace('{tool}', 'custom_tool'))).toBeTruthy()
  })

  it('words an autonomy draft in plain language and keeps the raw text under Details', async () => {
    const raw = 'bash (write-domain) at autonomy level 1\nThe turn carried untrusted input.\nArguments: {"command":"echo probe"}'
    await open(scripted([row('a', {
      kind: 'draft', title: 'Draft: bash', body: raw, risk: 'high', basis: { trigger: 'session resident-1234' },
      plain: {
        call: { kind: 'command', target: 'echo probe' }, toolName: 'bash', arguments: '{"command":"echo probe"}',
        autonomy: true, untrusted: true, session: 'resident-1234',
      },
    })]))
    expect(screen.getAllByText(en['plain.command'].replace('{from}', 'Analyst').replace('{target}', 'echo probe')).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en['reason.draftUntrusted']).length).toBeGreaterThan(0)
    expect(screen.queryByText('Draft: bash')).toBeNull()
    expect(screen.queryByText(en['basis.trigger'])).toBeNull()
    const details = screen.getByText(en['details.title']).closest('details')!
    expect(details.open).toBe(false)
    expect(details.textContent).toContain('resident-1234')
    expect(details.textContent).toContain('autonomy level 1')
  })
})

describe('autonomy wording', () => {
  it('explains a plain draft and a report of a call already made', async () => {
    await open(scripted([
      row('a', { kind: 'draft', title: 'Draft: web_fetch', plain: { call: { kind: 'fetch', target: 'https://x.test' }, toolName: 'web_fetch', autonomy: true } }),
      row('b', { kind: 'brief', title: 'Ran: grep', section: 'other', state: 'open', plain: { call: { kind: 'generic' }, toolName: 'grep', autonomy: true, ran: true } }),
    ]))
    expect(screen.getAllByText(en['reason.draft']).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('tab', { name: /Other/ }))
    expect(screen.getAllByText(en['reason.ran']).length).toBeGreaterThan(0)
    expect(screen.getAllByText(en['plain.ran.generic'].replace('{from}', 'Analyst').replace('{tool}', 'grep')).length).toBeGreaterThan(0)
  })
})

describe('decision keys', () => {
  it('approves with Cmd+Enter, folds the result into one row, and opens the next decision', async () => {
    const port = scripted([row('a'), row('b')])
    await open(port)
    expect(heading()).toBe('Decision a')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    press('Enter', { metaKey: true })
    await settleApproval()
    vi.useRealTimers()
    await waitFor(() => { expect(port.decide).toHaveBeenCalledExactlyOnceWith(
      { ids: ['a'], decision: 'approved', viewer: VIEWER }, expect.any(AbortSignal)) })
    await waitFor(() => { expect(heading()).toBe('Decision b') })
    const folded = screen.getByRole('list', { name: en['resolved.label'] })
    expect(within(folded).getByText(en['resolved.approved'].replace('{title}', 'Decision a'))).toBeTruthy()
  })

  it('answers with the number keys: 1 approves, 2 rejects', async () => {
    const port = scripted([row('a'), row('b')])
    await open(port)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    press('1')
    await settleApproval()
    vi.useRealTimers()
    await waitFor(() => { expect(port.decide).toHaveBeenCalledTimes(1) })
    await waitFor(() => { expect(heading()).toBe('Decision b') })
    press('2')
    await waitFor(() => { expect(port.decide).toHaveBeenCalledTimes(2) })
    expect(port.decide.mock.calls[1]?.[0]).toMatchObject({ ids: ['b'], decision: 'rejected' })
  })

  it('ignores a number with no matching answer', async () => {
    const port = scripted([row('a')])
    await open(port)
    press('3')
    await act(async () => { await Promise.resolve() })
    expect(port.decide).not.toHaveBeenCalled()
  })

  it('marks an acknowledgement read with U and reopens it with U on the folded row', async () => {
    const port = scripted([row('n', { kind: 'mention', section: 'other', storedSection: 'mention', read: false, fromAgent: false })])
    render(<InboxUnderTest port={port} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('tab', { name: /Other/ }))
    await screen.findByRole('heading', { level: 2 })
    selectFirst()
    press('u')
    await waitFor(() => { expect(port.decide).toHaveBeenCalledWith({ ids: ['n'], decision: 'done' }, expect.any(AbortSignal)) })
    const folded = await screen.findByRole('list', { name: en['resolved.label'] })
    fireEvent.click(within(folded).getByRole('button', { name: en['later.undo'] }))
    await waitFor(() => { expect(port.reopen).toHaveBeenCalledWith({ id: 'n', completion: 3 }, expect.any(AbortSignal)) })
  })

  it('undoes a held approval from its banner before it is sent', async () => {
    const port = scripted([row('a')])
    await open(port)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      press('1')
      const banner = await screen.findByRole('alert')
      fireEvent.click(within(banner).getByRole('button', { name: en['later.undo'] }))
      await settleApproval()
    } finally {
      vi.useRealTimers()
    }
    expect(port.decide).not.toHaveBeenCalled()
  })
})
