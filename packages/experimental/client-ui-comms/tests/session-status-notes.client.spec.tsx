// @vitest-environment jsdom
/** Stored Session facts: the allowance note under the latest Turn and the header's waiting-approval label. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { createSessionAgentSelectionStore } from '../src/session/SessionAgentSeat.tsx'
import { SessionAllowanceNote, SessionApprovalStatus } from '../src/session/SessionStatusNotes.tsx'
import { en } from '../src/session/locales.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const sessionId = SessionId('sess-main')
const workSession = { id: 'ws-1', rev: 1, sessionId: 'sess-main', agent: 'scout', title: 'Main', status: 'idle' }
const timeline = { turnOrder: [1, 2], turns: new Map([[1, { end: { data: { reason: { kind: 'completed' } } } }], [2, { end: { data: { reason: { kind: 'aborted' } } } }]]) }

function note(allowances: readonly unknown[], turn: number, act = vi.fn(async () => ({ ok: true })), self: object = {}, archived = false) {
  render(
    <SessionAllowanceNote
      sessionId={sessionId}
      turn={{ turn } as never}
      useChat={((select: (snapshot: unknown) => unknown) => select({ timeline })) as never}
      useWorkSessions={select => select({ status: 'ready', refreshing: false, byId: new Map(), items: [workSession] } as never)}
      usePeople={select => select([{ id: 'scout', rev: 1, kind: 'agent', name: 'Scout', status: 'active' }, self] as never)}
      useAllowances={select => select(allowances as never)}
      useArchived={select => select(archived)}
      selection={createSessionAgentSelectionStore({} as never)}
      act={act as never}
      t={t}
    />,
  )
  return act
}

const allowance = { id: 'al-1', agent: 'scout', status: 'active', scope: 'session', session: 'sess-main', label: 'git push', createdAt: 1 }

describe('SessionAllowanceNote', () => {
  it('names the standing allowance of the latest completed turn and revokes it', async () => {
    const act = note([allowance], 1)
    expect(screen.getByText(t('allowanceSession', { label: 'git push' }), { exact: false })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.revoke2 }))
    await waitFor(() => { expect(act).toHaveBeenCalledWith('revokeAllowance', { id: 'al-1' }) })
  })

  it('shows nothing under another turn, for another session, or after an hour allowance expires', () => {
    note([allowance], 2)
    note([{ ...allowance, session: 'sess-other' }], 1)
    note([{ ...allowance, scope: 'hour', expiresAt: 1 }], 1)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows nothing on an archived Session', () => {
    note([allowance], 1, undefined, {}, true)
    expect(screen.queryByText(t('allowanceSession', { label: 'git push' }), { exact: false })).toBeNull()
  })
})

describe('SessionApprovalStatus', () => {
  const stored = {
    id: 'in-1', rev: 1, kind: 'approval', status: 'open', agent: 'scout', title: 'Run', body: '',
    toolCall: { toolName: 'bash', sessionId: 'sess-main' },
  }
  const status = (running: boolean) => render(
    <SessionApprovalStatus
      sessionId={sessionId}
      useSessionStatus={((select: (map: ReadonlyMap<string, unknown>) => unknown) =>
        select(new Map([['sess-main', { running }]]))) as never}
      useItems={select => select([stored as never])}
      t={t}
    />,
  )

  it('labels a stored approval only while no turn is running', () => {
    expect(status(false).container.textContent).toBe(en.needsApproval)
    cleanup()
    expect(status(true).container.textContent).toBe('')
  })
})

describe('a viewer of the Space', () => {
  const me = (spaceRole: string) => ({ id: 'me', rev: 1, kind: 'human', name: 'Me', status: 'active', self: true, spaceRole })

  it('sees no standing allowance, which only a member may revoke', () => {
    note([allowance], 1, undefined, me('guest'))
    expect(screen.queryByText(t('allowanceSession', { label: 'git push' }), { exact: false })).toBeNull()
  })
})

describe('hour allowances', () => {
  const later = Date.now() + 3_600_000
  const hour = { ...allowance, scope: 'hour', expiresAt: later }

  it('names the newest live one, by capability when it has no label', () => {
    note([
      { ...hour, id: 'old', label: 'older', createdAt: 1 },
      { ...hour, id: 'new', label: undefined, capability: 'web', createdAt: 2 },
      { ...hour, id: 'timeless', expiresAt: undefined, createdAt: 3 },
    ], 1)
    expect(screen.getByText(t('allowanceHour', { label: 'web' }), { exact: false })).toBeTruthy()
  })
})
