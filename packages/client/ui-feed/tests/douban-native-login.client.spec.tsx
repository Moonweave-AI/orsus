// @vitest-environment jsdom
/** Trusted-window authorization publishes only verified accounts and preserves grants through cancellation. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { brandString } from '@moonweaveai/orsus-brand'
import type { FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { DoubanNativeLogin } from '../src/client/DoubanNativeLogin.tsx'
import { FeedPage } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
type Props = ComponentProps<typeof DoubanNativeLogin>
const owner = { account: 'Douban listener', actor: '12345' }
function methods() {
  return {
    connection: null, t: makeTranslate(en), onConnected: vi.fn(), onUncertain: vi.fn(),
    connect: vi.fn<Props['connect']>().mockResolvedValue({ ok: true, value: owner }),
    disconnect: vi.fn<Props['disconnect']>().mockResolvedValue({ ok: true, value: true }),
  }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

it('opens only after a gesture and publishes the account only after Host verification', async () => {
  const m = methods()
  const result = deferred<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(result.promise)
  const view = render(<DoubanNativeLogin {...m} />)
  expect(m.connect).not.toHaveBeenCalled()
  expect(view.container.textContent).toMatchSnapshot('disconnected authorization')
  expect(view.container.querySelector('input,iframe,a')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  expect(m.connect.mock.calls[0]?.[0]).toBe(false)
  expect(m.connect.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal)
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(view.container.textContent).toMatchSnapshot('trusted window pending')
  await act(async () => { result.resolve({ ok: true, value: owner }) })
  expect(m.onConnected).toHaveBeenCalledExactlyOnceWith(owner)
  view.rerender(<DoubanNativeLogin {...m} connection={owner} />)
  expect(view.container.textContent).toMatchSnapshot('verified account')
})

it('aborts reconnect without revoking the prior account and waits for the owned operation to settle', async () => {
  const m = methods()
  const result = deferred<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(result.promise)
  render(<DoubanNativeLogin {...m} connection={owner} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  expect(m.connect.mock.calls[0]?.[1].aborted).toBe(true)
  expect(m.connect.mock.calls[0]?.[0]).toBe(true)
  expect(screen.getByText('Saved account Douban listener')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reconnect account' }).hasAttribute('disabled')).toBe(true)
  await act(async () => { result.resolve({ ok: false, code: 'denied' }) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.onUncertain).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('rechecks an account when commit wins the cancellation race without publishing the stale result', async () => {
  const m = methods()
  const result = deferred<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(result.promise)
  render(<DoubanNativeLogin {...m} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  await act(async () => { result.resolve({ ok: true, value: owner }) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.onUncertain).toHaveBeenCalledTimes(1)
})

it('aborts the owned window on unmount and ignores its late completion', async () => {
  const m = methods()
  const result = deferred<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(result.promise)
  const view = render(<DoubanNativeLogin {...m} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  view.unmount()
  expect(m.connect.mock.calls[0]?.[1].aborted).toBe(true)
  await act(async () => { result.resolve({ ok: true, value: owner }) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.onUncertain).not.toHaveBeenCalled()
})

it.each(['storage', 'unavailable'] as const)('requests an authoritative recheck for %s without claiming disconnect', async (code) => {
  const m = methods()
  m.disconnect.mockResolvedValue({ ok: false, code })
  render(<DoubanNativeLogin {...m} connection={owner} />)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByRole('alert')
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.onUncertain).toHaveBeenCalledTimes(1)
})

it('reports a provider denial and requires confirmed disconnect before clearing an account', async () => {
  const m = methods()
  m.connect.mockResolvedValue({ ok: false, code: 'denied' })
  m.disconnect.mockResolvedValueOnce({ ok: true, value: false })
  render(<DoubanNativeLogin {...m} connection={owner} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.accountDenied)
  expect(m.onUncertain).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(m.onUncertain).toHaveBeenCalledTimes(1) })
  expect(m.onConnected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(m.onConnected).toHaveBeenCalledExactlyOnceWith(null) })
})

it('contains a transport rejection and rechecks the authoritative account', async () => {
  const m = methods()
  m.connect.mockRejectedValue(new Error('connection lost'))
  render(<DoubanNativeLogin {...m} />)
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.accountUnavailable)
  expect(m.onUncertain).toHaveBeenCalledTimes(1)
  expect(m.onConnected).not.toHaveBeenCalled()
})

function feedPage(m: ReturnType<typeof methods>, flow: 'F2' | 'F6' = 'F6') {
  const source = brandString<FeedSourceId>('douban-fm')
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [{ id: flow === 'F2' ? 'feed:732449' : 'song:12',
    title: flow === 'F2' ? 'Native followed update' : 'Native saved song' }],
  fetchedAt: '2026-11-07T00:00:00.000Z' }))
  render(<FeedPage t={m.t} catalog={async () => [{ id: source, name: 'Douban FM', category: 'Audio', flows: [flow], available: [],
    nativeAccount: 'douban', nativeDoubanFlows: [flow], accountFlows: [flow] }]}
  read={read} readInput={read} mastodonConnection={async () => null} beginMastodon={async () => null}
  finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })}
  disconnectMastodon={async () => true} doubanNativeConnection={async () => null}
  connectDoubanNative={m.connect} disconnectDoubanNative={m.disconnect} />)
  return { source, read }
}

it('gates the normal Feed page saved-song read until trusted-window sign-in verifies the owner', async () => {
  const m = methods()
  const { source, read } = feedPage(m)
  fireEvent.click(await screen.findByRole('button', { name: /Douban FM/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('Saved account Douban listener')
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Native saved song')
  expect(read).toHaveBeenCalledExactlyOnceWith(source, 'F6')
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('connected saved-song collection')
})

it('keeps the normal Feed page private read unavailable after authorization cancellation', async () => {
  const m = methods()
  const result = deferred<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(result.promise)
  const { read } = feedPage(m)
  fireEvent.click(await screen.findByRole('button', { name: /Douban FM/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Saved & History/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByRole('button', { name: 'Close authorization' })
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  await act(async () => { result.resolve({ ok: false, code: 'denied' }) })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('cancelled authorization keeps private collection gated')
})


it('uses the existing verified native account for the normal followed-updates flow', async () => {
  const m = methods()
  const { source, read } = feedPage(m, 'F2')
  fireEvent.click(await screen.findByRole('button', { name: /Douban FM/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  await screen.findByText('Saved account Douban listener')
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Native followed update')
  expect(read).toHaveBeenCalledExactlyOnceWith(source, 'F2')
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('connected followed-update collection')
})
