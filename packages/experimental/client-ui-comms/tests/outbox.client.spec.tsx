// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useOutbox, type SendFailure } from '../src/messages/outbox.tsx'

const message = (body: string) => ({ conv: 'g1', scope: 's', body, attached: [] })

it('posts the first message at once, holds the next, and keeps a failed one for retry', async () => {
  const posted: string[] = []
  let answer: (failure: SendFailure | undefined) => void = () => {}
  const post = (body: string) => () => {
    posted.push(body)
    return new Promise<SendFailure | undefined>((resolve) => { answer = resolve })
  }
  const view = renderHook(() => useOutbox([], 'me'))
  act(() => {
    view.result.current.add(message('one'), post('one'), () => {})
    view.result.current.add(message('two'), post('two'), () => {})
  })
  expect(posted).toEqual(['one'])
  await act(async () => { answer({ reason: 'offline' }) })
  expect(posted).toEqual(['one', 'two'])
  expect(view.result.current.items[0]?.failed).toBe('offline')
  await act(async () => { answer(undefined) })
  expect(view.result.current.items.map(item => item.message.body)).toEqual(['one'])
})
