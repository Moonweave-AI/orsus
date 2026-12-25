// @vitest-environment jsdom
/** Allowance popover of a Session, and the Session dictionaries. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AllowanceEntity } from '../src/kinds.ts'
import { GrantsPopover, type GrantsPopoverProps } from '../src/session/GrantsPopover.tsx'
import { en, zh } from '../src/session/locales.ts'

afterEach(cleanup)

const NOW = 1_700_000_000_000

const allowance = (id: string, patch: Partial<AllowanceEntity> = {}): AllowanceEntity =>
  ({ id: EntityId(id), rev: 1, agent: 'atlas', capability: 'run-code', scope: 'session', by: 'chika', createdAt: NOW, status: 'active', uses: 2, ...patch })

function props(patch: Partial<GrantsPopoverProps> = {}): GrantsPopoverProps {
  return {
    agentName: 'Atlas',
    allowances: [
      allowance('a1'),
      allowance('a2', { capability: 'plugin-write', scope: 'hour', expiresAt: NOW + 20 * 60_000 }),
      allowance('a3', { status: 'revoked' }),
    ],
    now: NOW,
    viewer: false,
    t: makeTranslate(en),
    onRevoke: vi.fn(),
    onGrant: vi.fn(),
    onClose: vi.fn(),
    ...patch,
  }
}

const open = (p: GrantsPopoverProps) => render(<GrantsPopover {...p} />)

it('has both dictionaries with the same keys', () => {
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
})

describe('allowances', () => {
  it('lists only the active allowances of the session agent', () => {
    open(props())
    const dialog = screen.getByRole('dialog', { name: 'Grants and access' })
    expect(within(dialog).getByText('Valid for this session', { exact: false })).toBeTruthy()
    expect(within(dialog).getByText(/20 min left/)).toBeTruthy()
    expect(within(dialog).getAllByText(/used 2x/)).toHaveLength(2)
    expect(within(dialog).getAllByRole('button', { name: /^Revoke/ })).toHaveLength(2)
  })

  it('revokes an allowance', () => {
    const p = props()
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Write through a plugin' }))
    expect(p.onRevoke).toHaveBeenCalledWith('a2')
  })

  it('says the agent asks each time when nothing is allowed', () => {
    open(props({ allowances: [] }))
    expect(screen.getByText('No active allowances. Atlas asks each time.')).toBeTruthy()
  })

  it('labels a one-time allowance and an unknown capability', () => {
    open(props({ allowances: [allowance('a1', { scope: 'once', capability: 'custom-tool' })] }))
    expect(screen.getByText('custom-tool')).toBeTruthy()
    expect(screen.getByText(/Valid once/)).toBeTruthy()
  })

  it('grants a capability for a session or an hour from its request card', () => {
    const p = props({ allowances: [] })
    open(p)
    fireEvent.click(screen.getByRole('button', { name: 'Allow Run code in the sandbox for this session' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow Type into the terminal for 1 hour' }))
    expect(p.onGrant).toHaveBeenNthCalledWith(1, { capability: 'run-code', scope: 'session' })
    expect(p.onGrant).toHaveBeenNthCalledWith(2, { capability: 'terminal-input', scope: 'hour' })
    expect(screen.getAllByText(/^Atlas wants to:/)).toHaveLength(4)
  })

  it('shows an already granted capability as allowed without grant buttons', () => {
    open(props())
    expect(screen.getAllByText('Allowed')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Allow Run code in the sandbox for this session' })).toBeNull()
  })

  it('does not let a viewer grant or revoke', () => {
    open(props({ viewer: true }))
    expect(screen.getByRole('button', { name: 'Allow Type into the terminal for 1 hour' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Revoke Run code in the sandbox' })).toHaveProperty('disabled', true)
  })

  it('closes on Escape only', () => {
    const p = props()
    open(p)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter' })
    expect(p.onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalledOnce()
  })
})
