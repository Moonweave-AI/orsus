// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { LabToastHost } from '../src/client/LabToastHost.tsx'

let push: kit.LabToastPush
function Capture() {
  push = kit.useLabToast()
  return null
}
const show = (toast: kit.LabToast) => { act(() => { push(toast) }) }
const pass = (ms: number) => { act(() => { vi.advanceTimersByTime(ms) }) }

beforeEach(() => {
  vi.useFakeTimers()
  render(<LabToastHost><Capture /></LabToastHost>)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('LabToastHost', () => {
  it('removes a plain notice after four seconds', () => {
    show({ v: 'success', title: 'Saved', desc: 'Two files' })
    expect(screen.getByRole('status').textContent).toBe('SavedTwo files')
    pass(3999)
    expect(screen.queryByText('Saved')).not.toBeNull()
    pass(1)
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('leaves time to press an action, which runs once and closes the notice', () => {
    const undo = vi.fn()
    show({ v: 'info', title: 'Archived', action: 'Undo', onAction: undo })
    pass(8000)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledOnce()
    expect(screen.queryByText('Archived')).toBeNull()
  })

  it.each([
    { v: 'error', title: 'Failed' },
    { v: 'loading', title: 'Working' },
    { v: 'warning', title: 'Check this', sticky: true },
  ] satisfies kit.LabToast[])('keeps a $v notice until it is closed', (toast) => {
    show(toast)
    pass(600_000)
    expect(screen.getByRole(toast.v === 'error' ? 'alert' : 'status').textContent).toContain(toast.title)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(screen.queryByText(toast.title)).toBeNull()
  })

  it('shows the three newest notices', () => {
    for (const title of ['One', 'Two', 'Three', 'Four']) show({ v: 'success', title })
    expect(screen.getAllByRole('status').map(node => node.textContent)).toEqual(['Two', 'Three', 'Four'])
  })
})

it('takes a notice away when its signal aborts, and never shows one already aborted', () => {
  const later = new AbortController()
  show({ v: 'success', title: 'Reverted', action: 'Undo', signal: later.signal })
  expect(screen.queryByText('Reverted')).not.toBeNull()
  act(() => { later.abort() })
  expect(screen.queryByText('Reverted')).toBeNull()
  show({ v: 'success', title: 'Too late', signal: later.signal })
  expect(screen.queryByText('Too late')).toBeNull()
})
