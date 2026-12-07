// @vitest-environment jsdom
/** SMS, official widget output and account grants remain separately owned transitions. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { FeedSourceId, YangshipinNativeAuthorization, YangshipinNativeAuthorizationState } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedPage } from '../src/client/FeedPage.tsx'
import { YangshipinNativeLogin } from '../src/client/YangshipinNativeLogin.tsx'
import { YangshipinTencentChallenge } from '../src/client/YangshipinTencentChallenge.tsx'
import { en } from '../src/client/locales.ts'

beforeEach(() => { vi.stubGlobal('location', new URL('cantilune-app://app/')) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const state = brandString<YangshipinNativeAuthorizationState>('yangshipin.' + 'a'.repeat(43))
const sent: YangshipinNativeAuthorization = { state, expiresAt: '2099-11-07T00:00:00Z', status: 'otp-sent' }
const challenge: YangshipinNativeAuthorization = { ...sent, status: 'challenge', challenge: { kind: 'tencent', captchaId: '2041992472' } }
function methods() {
  return {
    connection: null, t: makeTranslate(en), onConnected: vi.fn(),
    begin: vi.fn<ComponentProps<typeof YangshipinNativeLogin>['begin']>().mockResolvedValue({ ok: true, value: sent }),
    answer: vi.fn<ComponentProps<typeof YangshipinNativeLogin>['answer']>().mockResolvedValue({ ok: true, value: sent }),
    finish: vi.fn<ComponentProps<typeof YangshipinNativeLogin>['finish']>().mockResolvedValue({ ok: true,
      value: { kind: 'connected', connection: { account: 'Yangshipin owner' } } }),
    cancel: vi.fn<ComponentProps<typeof YangshipinNativeLogin>['cancel']>().mockResolvedValue({ ok: true, value: true }),
    disconnect: vi.fn<ComponentProps<typeof YangshipinNativeLogin>['disconnect']>().mockResolvedValue({ ok: true, value: true }),
  }
}
function send() {
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '13800000000' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
}
function frame() {
  const value = screen.getByTitle('Yangshipin verification widget')
  if (!(value instanceof HTMLIFrameElement)) throw new Error('Missing Tencent verification frame')
  return value
}
function answer(data: Record<string, unknown>, source: MessageEventSource | null = frame().contentWindow) {
  window.dispatchEvent(new MessageEvent('message', { source, origin: 'cantilune-app://yangshipin-widget', data: { type: 'yangshipin-tencent', state, ...data } }))
}

it('requests SMS only after a gesture, then verifies the code before publishing a connected account', async () => {
  const m = methods()
  render(<YangshipinNativeLogin {...m} />)
  expect(m.begin).not.toHaveBeenCalled()
  expect(screen.getByText(/Sign in to Yangshipin/).parentElement?.textContent).toMatchSnapshot('phone consent')
  send()
  await screen.findByLabelText('SMS code')
  expect(m.begin).toHaveBeenCalledExactlyOnceWith('86', '13800000000', false)
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(screen.getByText(/platform accepted/).parentElement?.textContent).toMatchSnapshot('accepted SMS request')
  fireEvent.change(screen.getByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => { expect(m.onConnected).toHaveBeenCalledExactlyOnceWith({ account: 'Yangshipin owner' }) })
  expect(m.finish).toHaveBeenCalledExactlyOnceWith(state, '123456')
})

it('gates the normal Feed page Yangshipin Following read until native phone verification connects the owner', async () => {
  const m = methods()
  const source = brandString<FeedSourceId>('yangshipin')
  const read = vi.fn(async () => ({ status: 'ok' as const, items: [{ id: '123', title: 'Followed creator update' }],
    fetchedAt: '2026-11-07T00:00:00.000Z' }))
  render(<FeedPage t={m.t} catalog={async () => [{ id: source, name: '央视频', category: 'Video', flows: ['F2'], available: [],
    nativeAccount: 'yangshipin', nativeYangshipinFlows: ['F2'], accountFlows: ['F2'] }]}
  read={read} readInput={read} mastodonConnection={async () => null} beginMastodon={async () => null}
  finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })}
  disconnectMastodon={async () => true} yangshipinNativeConnection={async () => null}
  beginYangshipinNative={m.begin} answerYangshipinNativeChallenge={m.answer} finishYangshipinNative={m.finish}
  cancelYangshipinNative={m.cancel} disconnectYangshipinNative={m.disconnect} />)
  fireEvent.click(await screen.findByRole('button', { name: /央视频/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  expect(m.begin).not.toHaveBeenCalled()
  send()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText(/Saved account Yangshipin owner/)
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Followed creator update')
  expect(read).toHaveBeenCalledExactlyOnceWith(source, 'F2')
  expect(screen.getByRole('main').textContent).toMatchSnapshot('connected Following collection')
})

it('accepts one active official-widget result and still waits for server acceptance and SMS verification', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: challenge })
  render(<YangshipinNativeLogin {...m} />)
  send()
  await screen.findByTitle('Yangshipin verification widget')
  expect(frame().getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
  expect(frame().src).toBe(`cantilune-app://yangshipin-widget/challenge?state=${state}`)
  expect(frame().srcdoc).toBe('')
  expect(screen.queryByLabelText('SMS code')).toBeNull()
  expect(screen.queryByLabelText(/ticket|randstr|token/i)).toBeNull()
  await act(async () => {
    answer({ kind: 'verified', ticket: 'ticket', randStr: 'random' }, window)
    answer({ kind: 'verified', state: 'another', ticket: 'ticket', randStr: 'random' })
    answer({ kind: 'verified', ticket: 'trerror_disaster', randStr: 'random' })
  })
  expect(m.answer).not.toHaveBeenCalled()
  await act(async () => { answer({ kind: 'verified', ticket: 'ticket', randStr: 'random' }) })
  await screen.findByLabelText('SMS code')
  expect(m.answer).toHaveBeenCalledExactlyOnceWith(state, { kind: 'tencent', ticket: 'ticket', randStr: 'random' })
  expect(m.finish).not.toHaveBeenCalled()
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('rejects replay after callback-only rerenders and removes listeners when unmounted', async () => {
  const verified = vi.fn()
  const fail = vi.fn()
  const view = render(<YangshipinTencentChallenge state={state} t={makeTranslate(en)} onVerified={verified} onFailure={fail} />)
  const activeFrame = frame().contentWindow
  act(() => { answer({ kind: 'verified', ticket: 'ticket', randStr: 'random' }) })
  const next = vi.fn()
  view.rerender(<YangshipinTencentChallenge state={state} t={makeTranslate(en)} onVerified={next} onFailure={vi.fn()} />)
  act(() => { answer({ kind: 'verified', ticket: 'ticket', randStr: 'random' }) })
  expect(verified).toHaveBeenCalledTimes(1)
  expect(next).not.toHaveBeenCalled()
  view.unmount()
  act(() => { answer({ kind: 'verified', ticket: 'ticket', randStr: 'random' }, activeFrame) })
  expect(next).not.toHaveBeenCalled()
})

it('opens a fresh widget only when the provider issues another challenge on the same attempt', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: challenge })
  m.answer.mockResolvedValueOnce({ ok: true, value: challenge })
  render(<YangshipinNativeLogin {...m} />)
  send()
  await screen.findByTitle('Yangshipin verification widget')
  const oldFrame = frame()
  const old = oldFrame.contentWindow
  await act(async () => { answer({ kind: 'verified', ticket: 'first-ticket', randStr: 'random' }) })
  await waitFor(() => { expect(frame() === oldFrame).toBe(false) })
  await act(async () => { answer({ kind: 'verified', ticket: 'first-ticket', randStr: 'random' }, old) })
  expect(m.answer).toHaveBeenCalledTimes(1)
  await act(async () => { answer({ kind: 'verified', ticket: 'second-ticket', randStr: 'random' }) })
  await screen.findByLabelText('SMS code')
  expect(m.answer).toHaveBeenCalledTimes(2)
})

it('keeps a cancelled or failed widget closed to late successful callbacks', () => {
  const verified = vi.fn()
  const failed = vi.fn()
  render(<YangshipinTencentChallenge state={state} t={makeTranslate(en)} onVerified={verified} onFailure={failed} />)
  act(() => {
    answer({ kind: 'failed' })
    answer({ kind: 'verified', ticket: 'late-ticket', randStr: 'random' })
  })
  expect(failed).toHaveBeenCalledTimes(1)
  expect(verified).not.toHaveBeenCalled()
})

it('rejects a result with the active frame and attempt but a different origin', () => {
  const verified = vi.fn()
  render(<YangshipinTencentChallenge state={state} t={makeTranslate(en)} onVerified={verified} onFailure={vi.fn()} />)
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { source: frame().contentWindow, origin: 'cantilune-app://app',
      data: { type: 'yangshipin-tencent', state, kind: 'verified', ticket: 'ticket', randStr: 'random' } }))
  })
  expect(verified).not.toHaveBeenCalled()
})

it('reports unavailable in a Web page without granting a same-origin verification frame', () => {
  vi.stubGlobal('location', new URL('https://cantilune.example/'))
  render(<YangshipinTencentChallenge state={state} t={makeTranslate(en)} onVerified={vi.fn()} onFailure={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toBe(en.desktopOnly)
  expect(screen.queryByTitle('Yangshipin verification widget')).toBeNull()
})

it('retains the older grant when reconnect is cancelled or disconnect storage fails', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: challenge })
  m.disconnect.mockResolvedValue({ ok: false, code: 'storage' })
  render(<YangshipinNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  send()
  await screen.findByTitle('Yangshipin verification widget')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reconnect' }))
  await waitFor(() => { expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.onConnected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByRole('alert')
  expect(screen.getByText(/Saved account Existing owner/)).toBeTruthy()
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('requests authoritative account rechecks for uncertain storage outcomes without reporting revocation', async () => {
  const m = methods()
  const recheck = vi.fn()
  m.disconnect.mockResolvedValue({ ok: false, code: 'storage' })
  render(<YangshipinNativeLogin {...m} connection={{ account: 'Existing owner' }} onUncertain={recheck} />)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(recheck).toHaveBeenCalledTimes(1) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('fences duplicate submissions and cancels a late begin result after its owner unmounts', async () => {
  const m = methods()
  const late = Promise.withResolvers<Awaited<ReturnType<typeof m.begin>>>()
  m.begin.mockReturnValue(late.promise)
  const view = render(<YangshipinNativeLogin {...m} />)
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '13800000000' } })
  const form = screen.getByLabelText('Phone number').closest('form')
  if (!form) throw new Error('Missing SMS form')
  act(() => { fireEvent.submit(form); fireEvent.submit(form) })
  await waitFor(() => { expect(m.begin).toHaveBeenCalledTimes(1) })
  view.unmount()
  await act(async () => { late.resolve({ ok: true, value: sent }); await late.promise })
  await waitFor(() => { expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('keeps unsupported registration and additional verification separate from a connected account', async () => {
  const m = methods()
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'registration-required' } })
  render(<YangshipinNativeLogin {...m} />)
  send()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByRole('alert')
  expect(screen.getByRole('alert').textContent).toMatchSnapshot('registration remains incomplete')
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('reports additional verification separately from registration and never as a connected account', async () => {
  const m = methods()
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'verification-required' } })
  render(<YangshipinNativeLogin {...m} />)
  send()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText(en.yangshipinVerificationRequired)
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('disconnects a saved account, and reports a failure when cancelling a reconnect finds no pending attempt', async () => {
  const m = methods()
  render(<YangshipinNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => { expect(m.onConnected).toHaveBeenCalledExactlyOnceWith(null) })
  cleanup()
  const reconnecting = methods()
  reconnecting.cancel.mockResolvedValue({ ok: true, value: false })
  render(<YangshipinNativeLogin {...reconnecting} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  send()
  await screen.findByLabelText('SMS code')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reconnect' }))
  await screen.findByText(en.accountUnavailable)
})
