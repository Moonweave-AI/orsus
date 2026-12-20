// @vitest-environment jsdom
/** Native password login sends one transient request and keeps the last verified account through replacement failures. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { brandString } from '@moonweaveai/orsus-brand'
import type { FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { LizhiNativeLogin } from '../src/client/LizhiNativeLogin.tsx'
import { FeedPage } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
type Props = ComponentProps<typeof LizhiNativeLogin>
const owner = { account: 'Lizhi listener', actor: '12345' }
function methods() {
  return {
    connection: null, t: makeTranslate(en), onConnected: vi.fn(), onUncertain: vi.fn(),
    connect: vi.fn<Props['connect']>().mockResolvedValue({ ok: true, value: owner }),
    disconnect: vi.fn<Props['disconnect']>().mockResolvedValue({ ok: true, value: true }),
  }
}
function enterCredentials(password = ' fixture password ') {
  fireEvent.change(screen.getByLabelText(en.lizhiPhone), { target: { value: '13800138000' } })
  fireEvent.change(screen.getByLabelText(en.lizhiPassword), { target: { value: password } })
}
function submit() { fireEvent.submit(screen.getByLabelText(en.lizhiPassword).closest('form')!) }

it('submits separate normal login fields once, clears secrets immediately, and publishes only the verified response', async () => {
  const m = methods()
  const response = Promise.withResolvers<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(response.promise)
  const view = render(<LizhiNativeLogin {...m} />)
  expect(m.connect).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: en.connect }).hasAttribute('disabled')).toBe(true)
  expect(view.container.textContent).toMatchSnapshot('disconnected native password login')
  expect(screen.getByLabelText(en.lizhiPassword).getAttribute('type')).toBe('password')
  expect(screen.getByLabelText(en.lizhiPassword).getAttribute('autocomplete')).toBe('off')
  enterCredentials()
  submit(); submit()
  expect(screen.getByLabelText(en.lizhiPhone)).toHaveProperty('value', '')
  expect(screen.getByLabelText(en.lizhiPassword)).toHaveProperty('value', '')
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  expect(m.connect.mock.calls[0]?.slice(0, 4)).toEqual(['86', '13800138000', ' fixture password ', false])
  expect(m.connect.mock.calls[0]?.[4]).toBeInstanceOf(AbortSignal)
  expect(m.onConnected).not.toHaveBeenCalled()
  await act(async () => { response.resolve({ ok: true, value: owner }) })
  expect(m.onConnected).toHaveBeenCalledExactlyOnceWith(owner)
  view.rerender(<LizhiNativeLogin {...m} connection={owner} />)
  expect(view.container.textContent).toMatchSnapshot('verified account without password fields')
  expect(screen.queryByLabelText(en.lizhiPassword)).toBeNull()
})

it.each([
  ['invalid-input', en.accountInvalid], ['denied', en.accountDenied], ['rate-limited', en.accountRateLimited],
  ['protocol', en.accountProtocol], ['storage', en.accountStorage], ['unavailable', en.accountUnavailable],
] as const)('shows %s without retaining or retrying the submitted credentials', async (code, message) => {
  const m = methods()
  m.connect.mockResolvedValue({ ok: false, code })
  const view = render(<LizhiNativeLogin {...m} />)
  enterCredentials('private-failed-password')
  submit()
  expect((await screen.findByRole('alert')).textContent).toBe(message)
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.connect).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText(en.lizhiPassword)).toHaveProperty('value', '')
  expect(view.container.innerHTML).not.toContain('private-failed-password')
  expect(m.onUncertain).toHaveBeenCalledTimes(code === 'storage' || code === 'unavailable' ? 1 : 0)
})

it('cancels reconnect without removing the previous account or publishing a late response', async () => {
  const m = methods()
  const response = Promise.withResolvers<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(response.promise)
  render(<LizhiNativeLogin {...m} connection={owner} />)
  fireEvent.click(screen.getByRole('button', { name: en.reconnect }))
  enterCredentials()
  submit()
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  expect(m.connect.mock.calls[0]?.[3]).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en.closeAuthorization }))
  expect(m.connect.mock.calls[0]?.[4].aborted).toBe(true)
  expect(screen.getByText(`${en.connected} Lizhi listener`)).toBeTruthy()
  expect(m.disconnect).not.toHaveBeenCalled()
  await act(async () => { response.resolve({ ok: false, code: 'denied' }) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.cancelReconnect }))
  expect(screen.queryByLabelText(en.lizhiPassword)).toBeNull()
})

it('rechecks the authoritative account if commit wins cancellation and suppresses callbacks after unmount', async () => {
  const m = methods()
  const response = Promise.withResolvers<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(response.promise)
  const view = render(<LizhiNativeLogin {...m} />)
  enterCredentials(); submit()
  await waitFor(() => { expect(m.connect).toHaveBeenCalledTimes(1) })
  fireEvent.click(screen.getByRole('button', { name: en.closeAuthorization }))
  await act(async () => { response.resolve({ ok: true, value: owner }) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(m.onUncertain).toHaveBeenCalledOnce()
  view.unmount()

  const late = methods()
  const pending = Promise.withResolvers<Awaited<ReturnType<Props['connect']>>>()
  late.connect.mockReturnValue(pending.promise)
  const retry = render(<LizhiNativeLogin {...late} />)
  enterCredentials(); submit()
  await waitFor(() => { expect(late.connect).toHaveBeenCalledTimes(1) })
  retry.unmount()
  expect(late.connect.mock.calls[0]?.[4].aborted).toBe(true)
  await act(async () => { pending.resolve({ ok: true, value: owner }) })
  expect(late.onConnected).not.toHaveBeenCalled()
  expect(late.onUncertain).not.toHaveBeenCalled()
})

it('contains transport errors and requires confirmed account removal before clearing saved identity', async () => {
  const m = methods()
  m.connect.mockRejectedValue(new Error('private-response-password'))
  const view = render(<LizhiNativeLogin {...m} />)
  enterCredentials(); submit()
  expect((await screen.findByRole('alert')).textContent).toBe(en.accountUnavailable)
  expect(view.container.innerHTML).not.toContain('private-response-password')
  view.unmount()

  const saved = methods()
  saved.disconnect.mockResolvedValueOnce({ ok: true, value: false })
  render(<LizhiNativeLogin {...saved} connection={owner} />)
  fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
  expect((await screen.findByRole('alert')).textContent).toBe(en.accountStorage)
  expect(saved.onConnected).not.toHaveBeenCalled()
  expect(saved.onUncertain).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
  await waitFor(() => { expect(saved.onConnected).toHaveBeenCalledExactlyOnceWith(null) })
})

function feedPage(m: ReturnType<typeof methods>) {
  const source = brandString<FeedSourceId>('lizhi-fm')
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [{ id: '3123456789012345678', title: 'Native subscribed voice' }],
    fetchedAt: '2026-11-07T00:00:00.000Z' }))
  render(<FeedPage t={m.t} catalog={async () => [{ id: source, name: '荔枝FM', category: 'Audio', flows: ['F2'], available: [],
    nativeAccount: 'lizhi', nativeLizhiFlows: ['F2'], accountFlows: ['F2'] }]}
  read={read} readInput={read} mastodonConnection={async () => null} beginMastodon={async () => null}
  finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })}
  disconnectMastodon={async () => true} lizhiNativeConnection={async () => null}
  connectLizhiNative={m.connect} disconnectLizhiNative={m.disconnect} />)
  return { source, read }
}

it('gates normal Feed F2 reads until the native password response verifies the owner', async () => {
  const m = methods()
  const { source, read } = feedPage(m)
  fireEvent.click(await screen.findByRole('button', { name: /荔枝FM/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(read).not.toHaveBeenCalled()
  enterCredentials(); submit()
  await screen.findByText(`${en.connected} Lizhi listener`)
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Native subscribed voice')
  expect(read).toHaveBeenCalledExactlyOnceWith(source, 'F2')
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('verified native subscription collection')
})

it('keeps normal Feed F2 unavailable after sign-in cancellation', async () => {
  const m = methods()
  const response = Promise.withResolvers<Awaited<ReturnType<Props['connect']>>>()
  m.connect.mockReturnValue(response.promise)
  const { read } = feedPage(m)
  fireEvent.click(await screen.findByRole('button', { name: /荔枝FM/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  enterCredentials(); submit()
  await screen.findByRole('button', { name: en.closeAuthorization })
  fireEvent.click(screen.getByRole('button', { name: en.closeAuthorization }))
  await act(async () => { response.resolve({ ok: false, code: 'denied' }) })
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(read).not.toHaveBeenCalled()
})
