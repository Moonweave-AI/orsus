// @vitest-environment jsdom
/** SearchDialog scope, paging, failures, and access abort. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { SearchDialog } from '../src/chat/SearchDialog.tsx'
import { en } from '../src/chat/locales.ts'
import type { ChatChannelView, ChatSearchCursor } from '../src/chat/types.ts'
import { ANALYST, GENERATED_AT, channel, internal, ok, port } from './support.client.ts'

afterEach(cleanup)

const hit = (id: string) => ({ channelId: 'chan-1', channelName: 'Product engineering', messageId: id, author: ANALYST, snippet: `snippet ${id}`, createdAt: GENERATED_AT })
const cursor: ChatSearchCursor = { createdAt: GENERATED_AT, messageId: 'm1' }

function mountSearch(scripted: ReturnType<typeof port>, options: { current?: ChatChannelView; accessSignal?: AbortSignal } = {}) {
  const onOpen = vi.fn()
  render(<SearchDialog channels={[channel()]} current={options.current} port={scripted} t={makeTranslate(en)}
    accessSignal={options.accessSignal} onOpen={onOpen} onClose={vi.fn()} />)
  return onOpen
}

const type = (value: string): void => {
  fireEvent.change(screen.getByRole('textbox', { name: en['search.placeholder'] }), { target: { value } })
}

describe('search dialog', () => {
  it('limits the search to the open conversation and reports a failure', async () => {
    const scripted = port({ searchMessages: () => Promise.resolve(internal()) })
    mountSearch(scripted, { current: channel() })
    fireEvent.click(screen.getByRole('radio', { name: en['search.scopeThis'].replace('{name}', 'Product engineering') }))
    type('plan')
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(scripted.searchMessages).toHaveBeenCalledWith({ query: 'plan', channelId: 'chan-1' }, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('radio', { name: en['search.scopeAll'] }))
  })

  it('shows a generic error when the search rejects, and joins the access signal', async () => {
    const scripted = port({ searchMessages: () => Promise.reject(new Error('down')) })
    mountSearch(scripted, { accessSignal: new AbortController().signal })
    type('plan')
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('drops results that arrive after the access lease ends', async () => {
    const lease = new AbortController()
    const pending = Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof port>['searchMessages']>>>()
    const scripted = port({ searchMessages: () => pending.promise })
    mountSearch(scripted, { accessSignal: lease.signal })
    type('plan')
    await waitFor(() => { expect(scripted.searchMessages).toHaveBeenCalled() })
    lease.abort()
    pending.resolve(ok({ items: [hit('late')], hasMore: false }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.queryByText('snippet late')).toBeNull()
    cleanup()
    const lateFailure = Promise.withResolvers<never>()
    const rejecting = port({ searchMessages: () => lateFailure.promise })
    const second = new AbortController()
    mountSearch(rejecting, { accessSignal: second.signal })
    type('plan')
    await waitFor(() => { expect(rejecting.searchMessages).toHaveBeenCalled() })
    second.abort()
    lateFailure.reject(new Error('late'))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('loads older results once, appends them, and reports failures', async () => {
    const older = Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof port>['searchMessages']>>>()
    const answers = [
      () => Promise.resolve(ok({ items: [hit('m1')], hasMore: true, next: cursor })),
      () => older.promise,
      () => Promise.resolve(ok({ items: [hit('m3')], hasMore: false })),
      () => Promise.resolve(internal()),
      () => Promise.reject(new Error('down')),
    ]
    const scripted = port({ searchMessages: () => (answers.shift() as () => ReturnType<ReturnType<typeof port>['searchMessages']>)() })
    const onOpen = mountSearch(scripted)
    type('plan')
    const more = await screen.findByRole('button', { name: en['search.older'] })
    fireEvent.click(more)
    expect((more as HTMLButtonElement).disabled).toBe(true)
    older.resolve(ok({ items: [hit('m2')], hasMore: true, next: cursor }))
    await screen.findByText('snippet m2')
    expect(screen.getByText('snippet m1')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: en['search.older'] }))
    await screen.findByText('snippet m3')
    expect(scripted.searchMessages).toHaveBeenCalledTimes(3)
    fireEvent.click(screen.getByText('snippet m3'))
    expect(onOpen).toHaveBeenCalledWith('chan-1')
  })

  it('shows failures of the older page and the capped hint', async () => {
    const answers = [
      () => Promise.resolve(ok({ items: [hit('m1')], hasMore: true, next: cursor })),
      () => Promise.resolve(internal()),
      () => Promise.resolve(ok({ items: [hit('m1')], hasMore: true, next: cursor })),
      () => Promise.reject(new Error('down')),
    ]
    const scripted = port({ searchMessages: () => (answers.shift() as () => ReturnType<ReturnType<typeof port>['searchMessages']>)() })
    mountSearch(scripted)
    type('plan')
    fireEvent.click(await screen.findByRole('button', { name: en['search.older'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    type('plans')
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    fireEvent.click(await screen.findByRole('button', { name: en['search.older'] }))
    await waitFor(() => { expect(scripted.searchMessages).toHaveBeenCalledTimes(4) })
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
  })

  it('says when nothing matched, and when only the newest matches are listed', async () => {
    const answers = [
      () => Promise.resolve(ok({ items: [], hasMore: false })),
      () => Promise.resolve(ok({ items: [hit('m1')], hasMore: true })),
    ]
    const scripted = port({ searchMessages: () => (answers.shift() as () => ReturnType<ReturnType<typeof port>['searchMessages']>)() })
    mountSearch(scripted)
    type('zzz')
    expect(await screen.findByText(en['search.none'])).toBeTruthy()
    type('product')
    expect(await screen.findByText(en['search.more'])).toBeTruthy()
  })

  it('pages within the open conversation, and keeps an older page that lands after the query changed', async () => {
    const older = Promise.withResolvers<Awaited<ReturnType<ReturnType<typeof port>['searchMessages']>>>()
    const answers = [
      () => Promise.resolve(ok({ items: [hit('m1')], hasMore: true, next: cursor })),
      () => older.promise,
      () => Promise.resolve(ok({ items: [], hasMore: false })),
    ]
    const scripted = port({ searchMessages: () => (answers.shift() as () => ReturnType<ReturnType<typeof port>['searchMessages']>)() })
    const onOpen = mountSearch(scripted, { current: channel() })
    fireEvent.click(screen.getByRole('radio', { name: en['search.scopeThis'].replace('{name}', 'Product engineering') }))
    type('plan')
    fireEvent.click(await screen.findByRole('button', { name: en['search.older'] }))
    expect(scripted.searchMessages).toHaveBeenLastCalledWith({ query: 'plan', before: cursor, channelId: 'chan-1' }, undefined)
    type('product')
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(en['search.open'].replace('{name}', 'Product engineering')) }))
    expect(onOpen).toHaveBeenCalledWith('chan-1')
    older.resolve(ok({ items: [hit('m9')], hasMore: false }))
    await screen.findByText('snippet m9')
  })
})
