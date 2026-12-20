// @vitest-environment jsdom
/** Native Maimai verification retains user control, private-account gating and attempt ownership. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { FeedSourceId, MaimaiNativeAuthorization, MaimaiNativeAuthorizationState } from '@moonweaveai/orsus-feed-collector/types'
import { FeedPage } from '../src/client/FeedPage.tsx'
import { MaimaiNativeLogin } from '../src/client/MaimaiNativeLogin.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const state = brandString<MaimaiNativeAuthorizationState>('maimai.' + 'a'.repeat(43))
const deadline = '2099-11-07T00:00:00Z'
const sent: MaimaiNativeAuthorization = { state, expiresAt: deadline, status: 'otp-sent' }
const challenge: MaimaiNativeAuthorization = { state, expiresAt: deadline, status: 'challenge',
  challenge: { kind: 'image', image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' } }
function methods() {
  return {
    begin: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['begin']>().mockResolvedValue({ ok: true, value: sent }),
    answer: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['answer']>().mockResolvedValue({ ok: true, value: sent }),
    finish: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['finish']>().mockResolvedValue({ ok: true,
      value: { kind: 'connected', connection: { account: 'Native owner' } } }),
    disconnect: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['disconnect']>().mockResolvedValue({ ok: true, value: true }),
    completeWidget: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['completeWidget']>().mockResolvedValue({ ok: true, value: sent }),
    cancel: vi.fn<ComponentProps<typeof MaimaiNativeLogin>['cancel']>().mockResolvedValue({ ok: true, value: true }),
    onConnected: vi.fn(), t: makeTranslate(en), connection: null,
  }
}
function enterPhone() {
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '13800000000' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
}

it('completes phone, image and OTP verification through Feed and only then enables private reads', async () => {
  const id = brandString<FeedSourceId>('maimai')
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: challenge })
  const read = vi.fn(async () => ({ status: 'ok' as const,
    items: [{ id: '1', title: 'Native feed item' }], fetchedAt: '2026-11-07' }))
  render(<FeedPage t={m.t} catalog={async () => [{ id, name: '脉脉', category: 'Work', flows: ['F1', 'F2'],
    accountFlows: ['F1', 'F2'], nativeMaimaiFlows: ['F1', 'F2'], nativeAccount: 'maimai', available: [] }]}
  read={read} readInput={read} mastodonConnection={async () => null} beginMastodon={async () => null}
  finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })} disconnectMastodon={async () => true}
  maimaiNativeConnection={async () => null} beginMaimaiNative={m.begin} answerMaimaiNativeChallenge={m.answer}
  finishMaimaiNative={m.finish} disconnectMaimaiNative={m.disconnect} cancelMaimaiNative={m.cancel}
  completeMaimaiNativeWidget={m.completeWidget} />)
  fireEvent.click(await screen.findByRole('button', { name: /脉脉/ }))
  fireEvent.click(screen.getByRole('button', { name: /^For You/ }))
  expect(m.begin).not.toHaveBeenCalled()
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('native phone sign-in')
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  enterPhone()
  await screen.findByAltText('Maimai image verification')
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('native image challenge')
  expect(m.begin).toHaveBeenCalledExactlyOnceWith('86', '13800000000', false)
  expect(screen.queryByLabelText('SMS code')).toBeNull()
  fireEvent.change(screen.getByLabelText('Text in the image'), { target: { value: 'sample' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue verification' }))
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  expect(m.answer).toHaveBeenCalledExactlyOnceWith(state, 'sample')
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText(/Saved account Native owner/)
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('verified native account')
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Native feed item')
  expect(m.finish).toHaveBeenCalledExactlyOnceWith(state, '123456')
  expect(read).toHaveBeenCalledExactlyOnceWith(id, 'F1')
})

it('keeps native widget verification interactive without a token field and cancels reconnect safely', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: { ...sent, status: 'challenge', challenge: { kind: 'yidun', captchaId: 'provider-captcha-id' } } })
  render(<MaimaiNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  enterPhone()
  const widget = await screen.findByTitle('Maimai verification widget')
  expect(widget.getAttribute('sandbox')).toBe('allow-scripts')
  expect(widget.getAttribute('srcdoc')).toContain('https://cstaticdun.126.net/load.min.js')
  expect(widget.getAttribute('srcdoc')).toContain('runEnv: 10')
  expect(screen.queryByLabelText('SMS code')).toBeNull()
  expect(screen.queryByLabelText(/token|validate/i)).toBeNull()
  expect(m.finish).not.toHaveBeenCalled()
  expect(m.onConnected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reconnect' }))
  await waitFor(() =>{  expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.disconnect).not.toHaveBeenCalled()
  expect(screen.getByText(/Saved account Existing owner/)).toBeTruthy()
})

it('never reports registration or additional verification as a connected account', async () => {
  const m = methods()
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'registration-required' } })
  render(<MaimaiNativeLogin {...m} />)
  enterPhone()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText('Complete account registration in the official Maimai app, then try signing in again.')
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(screen.queryByText(/Saved account/)).toBeNull()
})

it('sends once for same-render duplicate submits and cancels a late begin result after unmount', async () => {
  const m = methods()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof m.begin>>>()
  m.begin.mockReturnValue(pending.promise)
  const rendered = render(<MaimaiNativeLogin {...m} />)
  const phone = screen.getByLabelText('Phone number')
  fireEvent.change(phone, { target: { value: '13800000000' } })
  const form = phone.closest('form')!
  act(() => { fireEvent.submit(form); fireEvent.submit(form) })
  await waitFor(() =>{  expect(m.begin).toHaveBeenCalledTimes(1) })
  rendered.unmount()
  await act(async () => { pending.resolve({ ok: true, value: sent }); await pending.promise })
  await waitFor(() =>{  expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('cancels the known image attempt when its owner unmounts', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: challenge })
  const rendered = render(<MaimaiNativeLogin {...m} />)
  enterPhone()
  await screen.findByAltText('Maimai image verification')
  rendered.unmount()
  await waitFor(() =>{  expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.disconnect).not.toHaveBeenCalled()
})

it('accepts widget output only from its active iframe and still waits for provider acceptance and the SMS code', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: { ...sent, status: 'challenge', challenge: { kind: 'yidun', captchaId: 'provider-captcha-id' } } })
  render(<MaimaiNativeLogin {...m} />)
  enterPhone()
  const frame = await screen.findByTitle('Maimai verification widget') as HTMLIFrameElement
  const data = { type: 'maimai-yidun', state, kind: 'verified', validation: 'fixture-widget-result' }
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: window, data }))
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { ...data, state: 'different-attempt' } }))
  })
  expect(m.completeWidget).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('SMS code')).toBeNull()
  await act(async () => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })) })
  await screen.findByLabelText('SMS code')
  expect(m.completeWidget).toHaveBeenCalledExactlyOnceWith(state, 'fixture-widget-result')
  expect(m.finish).not.toHaveBeenCalled()
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('reports additional verification separately from registration and never as a connected account', async () => {
  const m = methods()
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'verification-required' } })
  render(<MaimaiNativeLogin {...m} />)
  enterPhone()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText(en.maimaiVerificationRequired)
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('disconnects a saved account, and keeps it when the Host did not remove the grant', async () => {
  const m = methods()
  m.disconnect.mockResolvedValueOnce({ ok: true, value: false })
  render(<MaimaiNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByText(en.accountStorage)
  expect(m.onConnected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(m.onConnected).toHaveBeenCalledExactlyOnceWith(null) })
})
