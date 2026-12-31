// @vitest-environment jsdom
/** Member-scoped panel states before the Host has said who this window acts as. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Context } from '@moonweaveai/cordis'
import { memberPanel } from '../src/client/member-panel.ts'

afterEach(cleanup)

describe('memberPanel', () => {
  it('shows a busy surface without sign-in text while pending, then the sign-in gate', () => {
    let snapshot: ReturnType<Context['uiSpaceMemberAccess']['getSnapshot']> = { signal: undefined, revision: 0, pending: true }
    const listeners = new Set<() => void>()
    const access: Context['uiSpaceMemberAccess'] = {
      getSnapshot: () => snapshot,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const Panel = memberPanel(() => <div>Panel body</div>)
    render(<Panel memberAccess={access} signInMessage="Please sign in" />)
    expect(screen.getByLabelText(kit.en.pageLoading).getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText('Please sign in')).toBeNull()
    act(() => {
      snapshot = { signal: undefined, revision: 1 }
      for (const listener of listeners) listener()
    })
    expect(screen.queryByLabelText(kit.en.pageLoading)).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('Please sign in')
  })

  it('offers to create a Space when none exists', () => {
    const snapshot = { signal: undefined, revision: 0 }
    const access: Context['uiSpaceMemberAccess'] = { getSnapshot: () => snapshot, subscribe: () => () => {} }
    const create = vi.fn()
    const Panel = memberPanel(() => null)
    render(<Panel memberAccess={access} signInMessage="Please sign in"
      help={{ onRetry: vi.fn(), noSpace: { source: { getSnapshot: () => 'none', subscribe: () => () => {} }, create } }} />)
    fireEvent.click(screen.getByRole('button', { name: kit.en.memberPageCreate }))
    expect(create).toHaveBeenCalledOnce()
    expect(screen.queryByText('Please sign in')).toBeNull()
  })
})
