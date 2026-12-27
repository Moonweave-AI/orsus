// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { MessageEntity } from '../src/messages/entities.ts'
import { OutboxList, useOutbox, type SendFailure } from '../src/messages/outbox.tsx'
import { en } from '../src/messages/locales.ts'

const message = (body: string) => ({ conv: 'g1', scope: 's', body, attached: [] })
const t = makeTranslate(en)
const stored = (id: string, text: string): MessageEntity =>
  ({ id: EntityId(id), rev: 1, conv: 'g1', from: 'me', text, at: 1 }) as MessageEntity

/** A scripted post: every attempt is recorded with its request id and answered by the spec. */
function scripted() {
  const calls: { body: string; requestId: string; answer: (failure?: SendFailure) => void }[] = []
  const post = (body: string) => (requestId: string) => new Promise<SendFailure | undefined>((resolve) => {
    calls.push({ body, requestId, answer: resolve })
  })
  return { calls, post }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('posts every message at once, so an unanswered one holds back nothing', async () => {
  const { calls, post } = scripted()
  const view = renderHook(() => useOutbox([], 'me'))
  act(() => {
    view.result.current.add(message('one'), post('one'), () => {})
    view.result.current.add(message('two'), post('two'), () => {})
  })
  expect(calls.map(call => call.body)).toEqual(['one', 'two'])
  expect(calls[0]!.requestId).not.toBe(calls[1]!.requestId)
  await act(async () => { calls[1]!.answer() })
  expect(view.result.current.items.map(item => item.message.body)).toEqual(['one'])
})

it('reads as not delivered when the Host does not take it in time, and retries with the same request id', async () => {
  const { calls, post } = scripted()
  function Page() {
    const outbox = useOutbox([], 'me')
    return (
      <>
        <button type="button" onClick={() => { outbox.add(message('one'), post('one'), () => {}) }}>add</button>
        <OutboxList t={t} outbox={outbox} conv="g1" scope="s" disabled={false} />
      </>
    )
  }
  render(<Page />)
  fireEvent.click(screen.getByText('add'))
  await act(() => vi.advanceTimersByTimeAsync(1000))
  expect(screen.getByRole('status').textContent).toBe(en.sending)
  await act(() => vi.advanceTimersByTimeAsync(19_000))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(en.notDelivered)
  expect(screen.queryByRole('button', { name: en.putBack })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(calls.map(call => call.requestId)).toEqual([calls[0]!.requestId, calls[0]!.requestId])
  // The first attempt fails late; only the newest attempt may report.
  await act(async () => { calls[0]!.answer({ reason: 'late' }) })
  expect(screen.queryByRole('alert')).toBeNull()
  await act(async () => { calls[1]!.answer() })
  expect(screen.queryByText('one')).toBeNull()
})

it('posts again after a reconnect only what did not reach the Host, with the same request id', async () => {
  const { calls, post } = scripted()
  const view = renderHook(({ offline }) => useOutbox([], 'me', offline), { initialProps: { offline: false } })
  act(() => {
    view.result.current.add(message('lost'), post('lost'), () => {})
    view.result.current.add(message('refused'), post('refused'), () => {})
    view.result.current.add(message('pending'), post('pending'), () => {})
  })
  await act(async () => {
    calls[0]!.answer({ reason: 'offline', lost: true })
    calls[1]!.answer({ reason: 'not allowed' })
  })
  view.rerender({ offline: true })
  expect(calls).toHaveLength(3)
  view.rerender({ offline: false })
  expect(calls.slice(3).map(call => [call.body, call.requestId])).toEqual([
    ['lost', calls[0]!.requestId], ['pending', calls[2]!.requestId],
  ])
  expect(view.result.current.items.find(item => item.message.body === 'refused')?.failed).toBe('not allowed')
})

it('drops a message once it shows up stored, without hiding an equal one that is still on its way', async () => {
  const { calls, post } = scripted()
  const view = renderHook(({ all }) => useOutbox(all, 'me'), { initialProps: { all: [] as MessageEntity[] } })
  act(() => {
    view.result.current.add(message('same'), post('first'), () => {})
    view.result.current.add(message('same'), post('second'), () => {})
  })
  view.rerender({ all: [stored('m1', 'same')] })
  expect(view.result.current.items).toHaveLength(1)
  await act(async () => { calls[0]!.answer() })
  expect(view.result.current.items).toHaveLength(1)
  view.rerender({ all: [stored('m1', 'same'), stored('m2', 'same')] })
  expect(view.result.current.items).toHaveLength(0)
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(view.result.current.items).toHaveLength(0)
})
