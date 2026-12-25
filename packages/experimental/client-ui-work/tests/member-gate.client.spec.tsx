// @vitest-environment jsdom
/** The work pages state that a window without a bound member has no access, and keep their content otherwise. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-ui-space/client'
import { memberGate } from '../src/client/member-gate.ts'

afterEach(cleanup)

const Page = () => <p>page content</p>

describe('memberGate', () => {
  it('replaces the page only while the Host binds no member', () => {
    let state: { signal: AbortSignal | undefined; revision: number; unbound?: boolean } = { signal: undefined, revision: 1 }
    const listeners = new Set<() => void>()
    const access: Context['uiSpaceMemberAccess'] = {
      getSnapshot: () => state,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const onSignIn = vi.fn()
    const Guarded = memberGate(() => access, Page, { title: () => 'No access', body: () => 'why', signIn: () => 'Sign in', onSignIn })
    render(<Guarded />)
    // A lost connection has no signal either, and keeps the page.
    expect(screen.getByText('page content')).toBeTruthy()
    act(() => { state = { signal: undefined, revision: 2, unbound: true }; for (const listener of listeners) listener() })
    expect(screen.queryByText('page content')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(onSignIn).toHaveBeenCalledOnce()
  })

  it('renders the page in a composition without member access', () => {
    const Guarded = memberGate(() => undefined, Page, { title: () => '', body: () => '', signIn: () => '', onSignIn: () => {} })
    render(<Guarded />)
    expect(screen.getByText('page content')).toBeTruthy()
  })
})
