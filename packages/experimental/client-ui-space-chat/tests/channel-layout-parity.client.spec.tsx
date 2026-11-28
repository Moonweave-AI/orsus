// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { ChatBadge } from '../src/chat/ChatBadge.tsx'
import { en } from '../src/chat/locales.ts'
import { SpaceChat } from '../src/chat/SpaceChat.tsx'
import { channel, list, message, ok, port, timeline } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('groups retained messages by local date and lets the member close the roster from within it', async () => {
  const first = new Date(2026, 10, 22, 11).getTime()
  const later = new Date(2026, 10, 23, 11).getTime()
  const chat = timeline({
    messages: [
      message({ id: 'first', createdAt: first, content: 'First note' }),
      message({ id: 'same-date', createdAt: first + 60_000, content: 'Follow-up note' }),
      message({ id: 'next-date', createdAt: later, content: 'Next day note' }),
    ],
  })
  await act(async () => {
    render(<SpaceChat port={port({ getTimeline: async () => ok(chat) })} t={makeTranslate(en)} />)
  })
  expect(screen.getByText('Next day note')).toBeTruthy()
  const log = screen.getByRole('log')
  expect(Array.from(log.querySelectorAll('li[role="presentation"] time'), node => node.getAttribute('datetime')))
    .toEqual([new Date(first).toISOString(), new Date(later).toISOString()])
  expect(screen.getByRole('textbox', { name: en['composer.label'] }).getAttribute('placeholder'))
    .toBe('Message #Product engineering')
  const memberLabel = en['channel.members'].replace('{count}', '3')
  const toggle = screen.getByRole('button', { name: memberLabel })
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  const roster = screen.getByRole('complementary', { name: en['details.title'] })
  expect(within(roster).getByText('Analyst')).toBeTruthy()
  fireEvent.click(within(roster).getByRole('button', { name: en['details.hide'] }))
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
})

it('acknowledges the channel through the last retained message when it becomes visible', async () => {
  let intersects: ((visible: boolean) => void) | undefined
  class Observer {
    constructor(notify: (entries: readonly Pick<IntersectionObserverEntry, 'isIntersecting'>[]) => void) {
      intersects = (visible) => { notify([{ isIntersecting: visible }]) }
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', Observer)
  const unread = channel({ unreadCount: 3 })
  const remote = port({
    listChannels: async () => ok(list({ channels: [unread] })),
    getTimeline: async () => ok(timeline({
      channel: unread,
      messages: [message({ id: 'latest', content: 'Latest note' })],
    })),
    markRead: async () => ok({ unreadCount: 1 }),
  })
  const onRead = vi.fn()
  await act(async () => {
    render(<SpaceChat port={remote} t={makeTranslate(en)} onRead={onRead} />)
  })
  const label = (count: number) => en['channel.unread'].replace('{count}', String(count))
  expect(screen.getByLabelText(label(3)).textContent).toBe('3')
  expect(intersects).toBeDefined()
  intersects?.(false)
  expect(remote.markRead).not.toHaveBeenCalled()
  await act(async () => { intersects?.(true) })
  expect(remote.markRead).toHaveBeenCalledExactlyOnceWith({
    channelId: unread.id, throughMessageId: 'latest',
  }, expect.any(AbortSignal))
  expect(screen.queryByLabelText(label(3))).toBeNull()
  expect(screen.getByLabelText(label(1)).textContent).toBe('1')
  expect(onRead).toHaveBeenCalledOnce()
})

it('withdraws an unread badge when its member lease ends', async () => {
  let current: { revision: number; signal: AbortSignal | undefined } = { revision: 1, signal: undefined }
  const subscribers = new Set<() => void>()
  const memberAccess = {
    subscribe(listener: () => void) {
      subscribers.add(listener)
      return () => { subscribers.delete(listener) }
    },
    getSnapshot: () => current,
  }
  const lease = new AbortController()
  const updateAccess = (signal: AbortSignal | undefined) => {
    current = { revision: current.revision + 1, signal }
    for (const changed of subscribers) changed()
  }
  const remote = port()
  remote.listChannels.mockResolvedValueOnce(ok(list({
    channels: [channel({ unreadCount: 3 }), channel({ id: 'other', unreadCount: 2 })],
  })))
  const changes = new EventTarget()
  render(<ChatBadge port={remote} t={makeTranslate(en)} memberAccess={memberAccess} changes={changes} />)
  expect(remote.listChannels).not.toHaveBeenCalled()
  await act(async () => { updateAccess(lease.signal) })
  expect(screen.getByText('5').textContent).toBe('5')

  const pending = Promise.withResolvers<Awaited<ReturnType<typeof remote.listChannels>>>()
  remote.listChannels.mockReturnValueOnce(pending.promise)
  changes.dispatchEvent(new Event('change'))
  await act(async () => {
    lease.abort()
    updateAccess(undefined)
  })
  expect(screen.queryByText('5')).toBeNull()
  await act(async () => { pending.resolve(ok(list({ channels: [channel({ unreadCount: 9 })] }))) })
  expect(screen.queryByText('9')).toBeNull()
})
