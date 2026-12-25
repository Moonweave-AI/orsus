// @vitest-environment jsdom
/** The view-only bar: one request at a time, a waiting request from the Host, and a request that did not arrive. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ViewOnlyBar, type ViewOnlyRequest } from '../src/ViewOnlyBar.tsx'

afterEach(cleanup)

const request = (send: ViewOnlyRequest['send'], pending?: boolean): ViewOnlyRequest => (
  { label: 'Ask', pendingLabel: 'Waiting', failedText: 'Not sent.', send, pending }
)
const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })

it('shows only the sentence where nothing can be asked', () => {
  render(<ViewOnlyBar message="View only." />)
  expect(screen.getByRole('status').textContent).toBe('View only.')
  expect(screen.queryByRole('button')).toBeNull()
})

it('sends once and then waits', async () => {
  const send = vi.fn(async () => true)
  render(<ViewOnlyBar message="View only." request={request(send)} />)
  await act(async () => { fireEvent.click(button('Ask')) })
  expect(button('Waiting').disabled).toBe(true)
  fireEvent.click(button('Waiting'))
  expect(send).toHaveBeenCalledOnce()
})

it.each([async () => false, async () => { throw new Error('offline') }])('offers the request again when it was not filed', async (send) => {
  render(<ViewOnlyBar message="View only." request={request(send)} />)
  await act(async () => { fireEvent.click(button('Ask')) })
  expect(screen.getByRole('status').textContent).toContain('Not sent.')
  expect(button('Ask').disabled).toBe(false)
})

it('follows the waiting request the Host holds, and offers it again once it is closed', async () => {
  const send = vi.fn(async () => true)
  const view = render(<ViewOnlyBar message="View only." request={request(send, true)} />)
  expect(button('Waiting').disabled).toBe(true)
  view.rerender(<ViewOnlyBar message="View only." request={request(send, false)} />)
  expect(button('Ask').disabled).toBe(false)
})

it('drops the button and keeps the sentence when the request is withdrawn after a failure', async () => {
  const view = render(<ViewOnlyBar message="View only." request={request(async () => false)} />)
  await act(async () => { fireEvent.click(button('Ask')) })
  view.rerender(<ViewOnlyBar message="View only." />)
  expect(screen.getByRole('status').textContent?.trim()).toBe('View only.')
  expect(screen.queryByRole('button')).toBeNull()
})
