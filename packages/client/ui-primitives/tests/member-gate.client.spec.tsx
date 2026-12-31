// @vitest-environment jsdom
/** Pages without their own Space dependency tell a window without a bound member why they stay empty. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { kit } from '../src/index.ts'

afterEach(cleanup)

const Page = () => <p>page content</p>

describe('memberGate', () => {
  it('replaces the page only while the Host binds no member', () => {
    let state: { signal: AbortSignal | undefined; revision: number; unbound?: boolean } = { signal: undefined, revision: 1 }
    const listeners = new Set<() => void>()
    const access: kit.LabSource<kit.MemberAccessSnapshot> = {
      getSnapshot: () => state,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    }
    const retry = vi.fn()
    const services = (name: string): unknown => ({ uiSpaceMemberAccess: access, uiSpaceMembers: { retry } })[name]
    const Guarded = kit.memberGate(services, Page)
    const Named = kit.memberGate(services, () => null, { title: () => 'No access', body: () => 'why' })
    render(<><Guarded /><Named /></>)
    // A lost connection has no signal either, and keeps the page.
    expect(screen.getByText('page content')).toBeTruthy()
    act(() => { state = { signal: undefined, revision: 2, unbound: true }; for (const listener of listeners) listener() })
    expect(screen.queryByText('page content')).toBeNull()
    expect(screen.getAllByRole('status').map(notice => notice.textContent)).toEqual([kit.en.memberPageTitle, 'No access'])
    expect(screen.getByText('why')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: kit.en.memberPageRetry })[0]!)
    expect(retry).toHaveBeenCalledOnce()
  })

  it('renders the page in a composition without member access', () => {
    const Guarded = kit.memberGate(() => undefined, Page)
    render(<Guarded />)
    expect(screen.getByText('page content')).toBeTruthy()
  })
})
