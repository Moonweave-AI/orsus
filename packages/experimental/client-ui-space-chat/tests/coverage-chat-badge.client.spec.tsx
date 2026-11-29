// @vitest-environment jsdom
/** ChatBadge counting rules and failed refreshes. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { ChatBadge } from '../src/chat/ChatBadge.tsx'
import { en } from '../src/chat/locales.ts'
import { channel, internal, list, ok, port } from './support.client.ts'

afterEach(cleanup)

const lease = new AbortController()
const snapshot = { revision: 1, signal: lease.signal }
const memberAccess = { subscribe: () => () => undefined, getSnapshot: () => snapshot }

function mountBadge(remote: ReturnType<typeof port>, changes = new EventTarget()) {
  render(<ChatBadge port={remote} t={makeTranslate(en)} memberAccess={memberAccess} changes={changes} />)
  return changes
}

it('counts a muted channel only when it needs the member, and unread otherwise', async () => {
  const remote = port({
    listChannels: () => Promise.resolve(ok(list({
      channels: [
        channel({ id: 'a', unreadCount: 4, muted: true, needsYou: true }),
        channel({ id: 'b', unreadCount: 7, muted: true }),
        channel({ id: 'c', unreadCount: 2 }),
      ],
    }))),
  })
  await act(async () => { mountBadge(remote) })
  expect(screen.getByText('3')).toBeTruthy()
})

it('withdraws the count when a refresh fails or rejects', async () => {
  const remote = port()
  remote.listChannels.mockResolvedValueOnce(ok(list({ channels: [channel({ unreadCount: 2 })] })))
  let changes = new EventTarget()
  await act(async () => { changes = mountBadge(remote) })
  expect(screen.getByText('2')).toBeTruthy()
  remote.listChannels.mockResolvedValueOnce(internal())
  await act(async () => { changes.dispatchEvent(new Event('change')) })
  expect(screen.queryByText('2')).toBeNull()
  remote.listChannels.mockResolvedValueOnce(ok(list({ channels: [channel({ unreadCount: 6 })] })))
  await act(async () => { changes.dispatchEvent(new Event('change')) })
  expect(screen.getByText('6')).toBeTruthy()
  remote.listChannels.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { changes.dispatchEvent(new Event('change')) })
  expect(screen.queryByText('6')).toBeNull()
})

it('ignores a rejection that arrives after a newer refresh replaced the request', async () => {
  const remote = port()
  const stale = Promise.withResolvers<Awaited<ReturnType<typeof remote.listChannels>>>()
  remote.listChannels.mockReturnValueOnce(stale.promise)
  remote.listChannels.mockResolvedValueOnce(ok(list({ channels: [channel({ unreadCount: 4 })] })))
  let changes = new EventTarget()
  await act(async () => { changes = mountBadge(remote) })
  await act(async () => { changes.dispatchEvent(new Event('change')) })
  expect(screen.getByText('4')).toBeTruthy()
  await act(async () => { stale.reject(new Error('stale')) })
  expect(screen.getByText('4')).toBeTruthy()
})
