// @vitest-environment jsdom
/** Session header seat: the work session follows a product Session by id and its panel opens from the button. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { KindView } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { SessionChrome, workSessionOf, type SessionChromeProps } from '../src/session/SessionChrome.tsx'
import { en } from '../src/session/locales.ts'

afterEach(cleanup)

const session = (patch: Partial<SessionEntity> = {}): SessionEntity =>
  ({ id: EntityId('w1'), rev: 1, title: 'Fix login timeout', agent: 'atlas', status: 'running', created: 1, sessionId: 'product-1', ...patch })
const view = (items: readonly SessionEntity[], status: KindView<SessionEntity>['status'] = 'ready'): KindView<SessionEntity> =>
  ({ status, refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) })

function setup(
  items: readonly SessionEntity[],
  status: KindView<SessionEntity>['status'] = 'ready',
  checkpoints: readonly CheckpointEntity[] = [],
  allowances: readonly AllowanceEntity[] = [],
) {
  const act = vi.fn(() => Promise.resolve({ ok: true }))
  const props = {
    sessionId: 'product-1' as never, act: act as never, t: makeTranslate(en),
    useWorkSessions: <T,>(select: (v: KindView<SessionEntity>) => T) => select(view(items, status)),
    useCheckpoints: <T,>(select: (v: readonly CheckpointEntity[]) => T) => select(checkpoints),
    useAllowances: <T,>(select: (v: readonly AllowanceEntity[]) => T) => select(allowances),
    usePeople: <T,>(select: (v: readonly PersonEntity[]) => T) => select([{ id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false }]),
  } as SessionChromeProps
  render(<SessionChrome {...props} />)
  return act
}

describe('SessionChrome', () => {
  it('finds the work session by the product session id', () => {
    expect(workSessionOf([session({ sessionId: 'other' }), session()], 'product-1')?.id).toBe('w1')
    expect(workSessionOf([session({ sessionId: 'other' })], 'product-1')).toBeUndefined()
  })

  it('renders nothing while no work session follows the Session', () => {
    setup([session({ sessionId: 'other' })])
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the panel and runs the Session actions through the store', () => {
    const act = setup([session()])
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(screen.getByText('Fix login timeout')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'End session' }))
    expect(act).toHaveBeenCalledWith('closeSession', { id: 'w1' })
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(screen.queryByText('Fix login timeout')).toBeNull()
  })

  it('shows the loading and error states of the kind', () => {
    setup([session()], 'loading')
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(screen.queryByText('Fix login timeout')).toBeNull()
    cleanup()
    setup([session()], 'error')
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(screen.getByText(/Could not load/)).toBeTruthy()
  })

  it('wires rename, reopen, checkpoint, revert, revoke and grant', () => {
    const checkpoints: CheckpointEntity[] = [
      { id: EntityId('cp1'), rev: 1, session: 'w1', title: 'Initial', at: 1000, kind: 'checkpoint', status: 'open', by: 'atlas' },
      { id: EntityId('cp2'), rev: 1, session: 'w1', title: 'Latest', at: 2000, kind: 'checkpoint', status: 'open', by: 'atlas' },
    ]
    const allowances: AllowanceEntity[] = [
      { id: EntityId('al1'), rev: 1, agent: 'atlas', capability: 'run-code', scope: 'session', by: 'chika', createdAt: 1000, status: 'active', uses: 1 },
    ]
    const act = setup([session({ status: 'closed' })], 'ready', checkpoints, allowances)
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(act).toHaveBeenCalledWith('reopenSession', { id: 'w1' })
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }))
    const input = screen.getByRole('textbox', { name: 'Rename session' })
    fireEvent.change(input, { target: { value: 'Renamed' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(act).toHaveBeenCalledWith('renameSession', { id: 'w1', title: 'Renamed' })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    expect(act).toHaveBeenCalledWith('createCheckpoint', { session: 'w1' })
    fireEvent.click(screen.getByRole('button', { name: 'Revert to “Initial”' }))
    expect(act).toHaveBeenCalledWith('requestRevert', { checkpoint: 'cp1' })
    fireEvent.click(screen.getByRole('button', { name: /Allowances/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Run code in the sandbox' }))
    expect(act).toHaveBeenCalledWith('revokeAllowance', { id: 'al1' })
    fireEvent.click(screen.getByRole('button', { name: 'Allow Type into the terminal for 1 hour' }))
    expect(act).toHaveBeenCalledWith('grantAllowance', { agent: 'atlas', session: 'w1', capability: 'terminal-input', scope: 'hour' })
  })
})
