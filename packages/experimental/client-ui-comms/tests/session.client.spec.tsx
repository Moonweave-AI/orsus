// @vitest-environment jsdom
/** Session chrome panel: states, rename, close and reopen, checkpoints, and the allowance popover. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain/types'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { AllowanceEntity, CheckpointEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { SessionPanel, type SessionPanelProps } from '../src/session/SessionPanel.tsx'
import { en, zh } from '../src/session/locales.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000
const t = makeTranslate(en)

const session = (patch: Partial<SessionEntity> = {}): SessionEntity =>
  ({ id: EntityId('s1'), rev: 1, title: 'Fix login timeout', agent: 'atlas', status: 'running', created: NOW - 3_600_000, ...patch })
const person = (id: string, name: string, kind: PersonEntity['kind'] = 'agent'): PersonEntity =>
  ({ id: EntityId(id), rev: 1, kind, name, status: 'active', self: false })
const checkpoint = (id: string, patch: Partial<CheckpointEntity> = {}): CheckpointEntity =>
  ({ id: EntityId(id), rev: 1, session: 's1', title: id, at: NOW, kind: 'checkpoint', status: 'open', by: 'chika', ...patch })
const allowance = (id: string, patch: Partial<AllowanceEntity> = {}): AllowanceEntity =>
  ({ id: EntityId(id), rev: 1, agent: 'atlas', capability: 'run-code', scope: 'session', by: 'chika', createdAt: NOW, status: 'active', uses: 2, ...patch })

function props(patch: Partial<SessionPanelProps> = {}): SessionPanelProps {
  return {
    session: session(),
    checkpoints: [
      checkpoint('before-retry', { title: 'Before retry change', at: NOW - 120_000 }),
      checkpoint('latest', { title: 'Latest', at: NOW }),
      checkpoint('other-session', { session: 's2', title: 'Elsewhere' }),
      checkpoint('feature', { kind: 'branch', title: 'Feature branch', at: NOW - 60_000 }),
    ],
    allowances: [
      allowance('a1'),
      allowance('a2', { capability: 'plugin-write', scope: 'hour', expiresAt: NOW + 20 * 60_000 }),
      allowance('a3', { status: 'revoked' }),
      allowance('a4', { agent: 'other' }),
    ],
    people: [person('atlas', 'Atlas'), person('chika', 'Chika', 'human')],
    now: NOW,
    t,
    onRename: vi.fn(),
    onClose: vi.fn(),
    onReopen: vi.fn(),
    onCheckpoint: vi.fn(),
    onRevert: vi.fn(),
    onRevoke: vi.fn(),
    onGrant: vi.fn(),
    ...patch,
  }
}

const open = (p: SessionPanelProps) => render(<SessionPanel {...p} />)
const openGrants = () => { fireEvent.click(screen.getByRole('button', { name: /Allowances/ })) }

describe('states', () => {
  it('shows title, agent, status and the checkpoints of this session', () => {
    open(props())
    expect(screen.getByText('Fix login timeout')).toBeTruthy()
    expect(screen.getByText('Atlas')).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.getByText('Latest')).toBeTruthy()
    expect(screen.queryByText('Elsewhere')).toBeNull()
    expect(screen.getByText('2 checkpoints')).toBeTruthy()
  })

  it('names each status', () => {
    for (const [status, label] of [['waiting', 'Needs approval'], ['idle', 'Idle'], ['closed', 'Closed']] as const) {
      const view = open(props({ session: session({ status }) }))
      expect(screen.getByText(label)).toBeTruthy()
      view.unmount()
    }
  })

  it('shows the empty state without a session', () => {
    open(props({ session: undefined }))
    expect(screen.getByText('No session')).toBeTruthy()
  })

  it('shows the loading skeleton as a busy region', () => {
    open(props({ loading: true }))
    expect(screen.getAllByRole('status')[0]?.getAttribute('aria-busy')).toBe('true')
  })

  it('shows the error state and retries', () => {
    const onRetry = vi.fn()
    open(props({ error: true, onRetry }))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('shows the error state without a retry button when none is given', () => {
    open(props({ error: true }))
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('renders both dictionaries with the same keys', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })
})

describe('header actions', () => {
  it('renames on Enter with a trimmed new title, and ignores an unchanged or empty one', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }))
    const input = screen.getByRole('textbox', { name: 'Rename session' })
    fireEvent.change(input, { target: { value: '  Fix retries  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(p.onRename).toHaveBeenCalledWith('Fix retries')
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename session' }), { key: 'Enter' })
    expect(p.onRename).toHaveBeenCalledOnce()
  })

  it('cancels a rename on Escape and on blur', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename session' }), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }))
    fireEvent.blur(screen.getByRole('textbox', { name: 'Rename session' }))
    expect(screen.getByRole('button', { name: 'Rename session' })).toBeTruthy()
    expect(p.onRename).not.toHaveBeenCalled()
  })

  it('ends a running session', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'End session' }))
    expect(p.onClose).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull()
  })

  it('reopens a closed session', () => {
    const p = props({ session: session({ status: 'closed' }) })
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(p.onReopen).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'End session' })).toBeNull()
  })

  it('disables every change for a viewer', () => {
    open(props({ viewer: true }))
    expect(screen.getByRole('button', { name: 'Rename session' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'End session' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Create checkpoint' })).toHaveProperty('disabled', true)
    expect(screen.getByText('Viewers cannot create or restore checkpoints.')).toBeTruthy()
  })
})

describe('checkpoints', () => {
  it('creates a named checkpoint and clears the field', () => {
    const p = props()
    open(p)
    const field = screen.getByRole('textbox', { name: 'Checkpoint name' }) as HTMLInputElement
    fireEvent.change(field, { target: { value: ' Before refactor ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    expect(p.onCheckpoint).toHaveBeenCalledWith({ title: 'Before refactor' })
    expect(field.value).toBe('')
  })

  it('creates an unnamed checkpoint from the empty field', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint' }))
    expect(p.onCheckpoint).toHaveBeenCalledWith({})
  })

  it('creates a checkpoint when the form is submitted', () => {
    const p = props()
    open(p)
    fireEvent.submit(screen.getByRole('textbox', { name: 'Checkpoint name' }).closest('form') as HTMLFormElement)
    expect(p.onCheckpoint).toHaveBeenCalledWith({})
  })

  it('branches from a checkpoint', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Branch from “Before retry change”' }))
    expect(p.onCheckpoint).toHaveBeenCalledWith({ branch: true, from: 'before-retry' })
  })

  it('requests a revert to an older checkpoint but not to the current one', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Revert to “Before retry change”' }))
    expect(p.onRevert).toHaveBeenCalledWith('before-retry')
    const current = screen.getByRole('button', { name: 'Revert to “Latest”' }) as HTMLButtonElement
    expect(current).toHaveProperty('disabled', true)
    expect(current.textContent).toBe('Current')
  })

  it('lists branches and names unnamed rows', () => {
    open(props({ checkpoints: [checkpoint('c1', { title: '' }), checkpoint('b1', { kind: 'branch', title: '' }), checkpoint('r1', { status: 'reverted' })] }))
    expect(screen.getByText('Unnamed checkpoint')).toBeTruthy()
    expect(screen.getByText('Unnamed branch')).toBeTruthy()
    expect(screen.getByText('1 checkpoints')).toBeTruthy()
  })

  it('falls back to the person id when the creator is unknown', () => {
    open(props({ checkpoints: [checkpoint('c1', { by: 'ghost' })] }))
    expect(screen.getByText(/by ghost/)).toBeTruthy()
  })
})

describe('allowances', () => {
  it('lists only the active allowances of the session agent', () => {
    open(props())
    expect(screen.getByRole('button', { name: 'Allowances 2' })).toBeTruthy()
    openGrants()
    const dialog = screen.getByRole('dialog', { name: 'Grants and access' })
    expect(within(dialog).getByText('Valid for this session', { exact: false })).toBeTruthy()
    expect(within(dialog).getByText(/20 min left/)).toBeTruthy()
    expect(within(dialog).getAllByText(/used 2x/)).toHaveLength(2)
    expect(within(dialog).getAllByRole('button', { name: /^Revoke/ })).toHaveLength(2)
  })

  it('revokes an allowance', () => {
    const p = props()
    open(p)
    openGrants()
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Write through a plugin' }))
    expect(p.onRevoke).toHaveBeenCalledWith('a2')
  })

  it('says the agent asks each time when nothing is allowed', () => {
    open(props({ allowances: [] }))
    openGrants()
    expect(screen.getByText('No active allowances. Atlas asks each time.')).toBeTruthy()
  })

  it('labels a one-time allowance and an unknown capability', () => {
    open(props({ allowances: [allowance('a1', { scope: 'once', capability: 'custom-tool' })] }))
    openGrants()
    expect(screen.getByText('custom-tool')).toBeTruthy()
    expect(screen.getByText(/Valid once/)).toBeTruthy()
  })

  it('grants a capability for a session or an hour from its request card', () => {
    const p = props({ allowances: [] })
    open(p)
    openGrants()
    fireEvent.click(screen.getByRole('button', { name: 'Allow Run code in the sandbox for this session' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow Type into the terminal for 1 hour' }))
    expect(p.onGrant).toHaveBeenNthCalledWith(1, { capability: 'run-code', scope: 'session' })
    expect(p.onGrant).toHaveBeenNthCalledWith(2, { capability: 'terminal-input', scope: 'hour' })
    expect(screen.getAllByText(/^Atlas wants to:/)).toHaveLength(4)
  })

  it('shows an already granted capability as allowed without grant buttons', () => {
    open(props())
    openGrants()
    expect(screen.getAllByText('Allowed')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Allow Run code in the sandbox for this session' })).toBeNull()
  })

  it('does not let a viewer grant or revoke', () => {
    open(props({ viewer: true }))
    openGrants()
    expect(screen.getByRole('button', { name: 'Allow Type into the terminal for 1 hour' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Revoke Run code in the sandbox' })).toHaveProperty('disabled', true)
  })

  it('closes on Escape and on an outside pointer', () => {
    open(props())
    openGrants()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: /Allowances/ }), { key: 'Escape' })
    openGrants()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
