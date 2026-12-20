// @vitest-environment jsdom
/** Owner gestures and provider acceptance control BeReal verification and account publication. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { brandString } from '@moonweaveai/orsus-brand'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { BeRealNativeAuthorization, BeRealNativeAuthorizationState, FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { FeedPage } from '../src/client/FeedPage.tsx'
import { BeRealNativeLogin } from '../src/client/BeRealNativeLogin.tsx'
import { en } from '../src/client/locales.ts'

beforeEach(() => { vi.stubGlobal('location', new URL('orsus-app://app/')) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const state = brandString<BeRealNativeAuthorizationState>('bereal.' + 'a'.repeat(43))
const challenge: BeRealNativeAuthorization = { state, expiresAt: '2099-11-07T00:00:00Z', status: 'challenge',
  challenge: { kind: 'prelude', sdkKey: 'sdk_' + 'a'.repeat(36) } }
const sent: BeRealNativeAuthorization = { state, expiresAt: challenge.expiresAt, status: 'otp-sent' }
function methods() {
  return {
    begin: vi.fn<ComponentProps<typeof BeRealNativeLogin>['begin']>().mockResolvedValue({ ok: true, value: challenge }),
    completeWidget: vi.fn<ComponentProps<typeof BeRealNativeLogin>['completeWidget']>().mockResolvedValue({ ok: true, value: sent }),
    finish: vi.fn<ComponentProps<typeof BeRealNativeLogin>['finish']>().mockResolvedValue({ ok: true,
      value: { kind: 'connected', connection: { account: 'BeReal owner' } } }),
    disconnect: vi.fn<ComponentProps<typeof BeRealNativeLogin>['disconnect']>().mockResolvedValue({ ok: true, value: true }),
    cancel: vi.fn<ComponentProps<typeof BeRealNativeLogin>['cancel']>().mockResolvedValue({ ok: true, value: true }),
    onConnected: vi.fn(), onUncertain: vi.fn(), t: makeTranslate(en), connection: null,
  }
}
function enterPhone() {
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '+33123456789' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue to verification' }))
}
function frame(): HTMLIFrameElement {
  const element = screen.getByTitle('BeReal verification widget')
  if (!(element instanceof HTMLIFrameElement)) throw new Error('Expected a verification iframe')
  return element
}
function signals(element: HTMLIFrameElement) {
  window.dispatchEvent(new MessageEvent('message', { source: element.contentWindow, origin: 'orsus-app://bereal-widget',
    data: { type: 'bereal-prelude', state, kind: 'signals', validation: '1b29db95-03e7-4ad7-862a-29004da0a3c6' } }))
}
async function requestCode(element: HTMLIFrameElement) {
  await act(async () => { signals(element) })
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
}

it('waits for SDK proof, an explicit SMS request and OTP acceptance before publishing the account', async () => {
  const m = methods()
  const rendered = render(<BeRealNativeLogin {...m} />)
  expect(rendered.container.textContent).toMatchSnapshot('international phone entry')
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  expect(m.begin).toHaveBeenCalledExactlyOnceWith('+33123456789', false)
  expect(frame().getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
  expect(frame().getAttribute('src')).toBe(`orsus-app://bereal-widget/challenge?state=${state}`)
  expect(frame().getAttribute('src')).not.toContain('+33123456789')
  expect(screen.queryByLabelText('SMS code')).toBeNull()
  expect(screen.queryByLabelText(/token|blob|validation/i)).toBeNull()
  await requestCode(frame())
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  expect(rendered.container.textContent).toMatchSnapshot('provider accepted SMS request')
  expect(m.completeWidget).toHaveBeenCalledExactlyOnceWith(state, '1b29db95-03e7-4ad7-862a-29004da0a3c6')
  expect(m.onConnected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => { expect(m.onConnected).toHaveBeenCalledExactlyOnceWith({ account: 'BeReal owner' }) })
  expect(m.finish).toHaveBeenCalledExactlyOnceWith(state, '123456')
})

it('rejects foreign source, wrong attempt, foreign origin and duplicate frame completion', async () => {
  const m = methods()
  const waiting = Promise.withResolvers<Awaited<ReturnType<typeof m.completeWidget>>>()
  m.completeWidget.mockReturnValue(waiting.promise)
  const rendered = render(<BeRealNativeLogin {...m} />)
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  const activeFrame = frame()
  const data = { type: 'bereal-prelude', state, kind: 'signals', validation: '1b29db95-03e7-4ad7-862a-29004da0a3c6' }
  await act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: window, origin: 'orsus-app://bereal-widget', data }))
    window.dispatchEvent(new MessageEvent('message', { source: activeFrame.contentWindow, origin: 'orsus-app://bereal-widget', data: { ...data, state: 'other' } }))
    window.dispatchEvent(new MessageEvent('message', { source: activeFrame.contentWindow, origin: 'https://bere.al', data }))
  })
  expect(m.completeWidget).not.toHaveBeenCalled()
  rendered.rerender(<BeRealNativeLogin {...m} onConnected={() => {}} />)
  await act(async () => { signals(activeFrame); signals(activeFrame) })
  expect(m.completeWidget).not.toHaveBeenCalled()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
  })
  expect(m.completeWidget).toHaveBeenCalledTimes(1)
  await act(async () => { waiting.resolve({ ok: true, value: sent }); await waiting.promise })
  await screen.findByLabelText('SMS code')
})

it('keeps browser signals separate from SMS and cancels an unused prepared attempt on unmount', async () => {
  const m = methods()
  const view = render(<BeRealNativeLogin {...m} />)
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  const sdk = frame()
  await act(async () => { signals(sdk) })
  expect(sdk.isConnected).toBe(false)
  expect(screen.getByRole('button', { name: 'Send SMS code' })).toBeTruthy()
  expect(m.completeWidget).not.toHaveBeenCalled()
  expect(m.finish).not.toHaveBeenCalled()
  view.unmount()
  await waitFor(() => { expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('preserves an existing grant when reconnect is cancelled and exposes registration and storage failures', async () => {
  const m = methods()
  render(<BeRealNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reconnect' }))
  await waitFor(() => { expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(screen.getByText(/Saved account Existing owner/)).toBeTruthy()
  expect(m.disconnect).not.toHaveBeenCalled()
  m.disconnect.mockResolvedValue({ ok: true, value: false })
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  await screen.findByRole('alert')
  expect(m.onUncertain).toHaveBeenCalledTimes(1)
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('does not publish registration-required as a connected account', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: sent })
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'registration-required' } })
  render(<BeRealNativeLogin {...m} />)
  enterPhone()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText('Complete account registration in the official BeReal app, then try signing in again.')
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('keeps a pending first-party identity verification separate from account connection', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: sent })
  m.finish.mockResolvedValue({ ok: true, value: { kind: 'verification-required' } })
  const rendered = render(<BeRealNativeLogin {...m} />)
  enterPhone()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText('Complete the pending identity verification in BeReal, then try signing in again.')
  expect(rendered.container.textContent).toMatchSnapshot('pending first-party identity verification')
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('deduplicates same-render submissions and cancels a late challenge after its owner unmounts', async () => {
  const m = methods()
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof m.begin>>>()
  m.begin.mockReturnValue(pending.promise)
  const rendered = render(<BeRealNativeLogin {...m} />)
  const input = screen.getByLabelText('Phone number')
  fireEvent.change(input, { target: { value: '+33123456789' } })
  const form = input.closest('form')!
  act(() => { fireEvent.submit(form); fireEvent.submit(form) })
  await waitFor(() => { expect(m.begin).toHaveBeenCalledTimes(1) })
  rendered.unmount()
  await act(async () => { pending.resolve({ ok: true, value: challenge }); await pending.promise })
  await waitFor(() => { expect(m.cancel).toHaveBeenCalledExactlyOnceWith(state) })
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('gates native Friends reads in the Feed page until the verified account is connected', async () => {
  const id = brandString<FeedSourceId>('bereal')
  const m = methods()
  const connection = vi.fn(async () => null)
  const read = vi.fn(async () => ({ status: 'ok' as const,
    items: [{ id: 'native-post-1', title: 'Current friend post' }], fetchedAt: '2026-11-07' }))
  render(<FeedPage t={m.t} catalog={async () => [{ id, name: 'BeReal', category: 'Social', flows: ['F2', 'F5'],
    accountFlows: ['F2', 'F5'], nativeBeRealFlows: ['F2', 'F5'], nativeAccount: 'bereal', available: [], input: 'channel', inputFlows: ['F5'] }]}
  read={read} readInput={read} mastodonConnection={async () => null} beginMastodon={async () => null}
  finishMastodon={async () => null} finishMastodonResult={async () => ({ ok: false, code: 'pending' })} disconnectMastodon={async () => true}
  beRealNativeConnection={connection} beginBeRealNative={m.begin} completeBeRealNativeChallenge={m.completeWidget}
  finishBeRealNative={m.finish} disconnectBeRealNative={m.disconnect} cancelBeRealNative={m.cancel} />)
  fireEvent.click(await screen.findByRole('button', { name: /BeReal/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('native Friends login in Feed')
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  await requestCode(frame())
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await screen.findByText(/Saved account BeReal owner/)
  expect(document.querySelector('[data-feed-page]')?.textContent).toMatchSnapshot('verified Friends account in Feed')
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Current friend post')
  expect(read).toHaveBeenCalledExactlyOnceWith(id, 'F2')
  fireEvent.click(screen.getByRole('button', { name: /^Creators/ }))
  const selected = screen.getByLabelText('Friend username')
  expect(screen.getByRole('button', { name: 'Read' }).hasAttribute('disabled')).toBe(true)
  fireEvent.change(selected, { target: { value: '@nativefriend' } })
  fireEvent.click(screen.getByRole('button', { name: 'Read' }))
  await screen.findByText('Current friend post')
  expect(read).toHaveBeenLastCalledWith(id, 'F5', '@nativefriend')
  m.finish.mockRejectedValue(new Error('lost after grant write'))
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  await requestCode(frame())
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => { expect(connection).toHaveBeenCalledTimes(2) })
  expect(screen.queryByText('Current friend post')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Read' })).toBeNull()
})

it('requests an authoritative connection check after a verification write has an unknown outcome', async () => {
  const m = methods()
  m.begin.mockResolvedValue({ ok: true, value: sent })
  m.finish.mockRejectedValue(new Error('transport lost after write'))
  render(<BeRealNativeLogin {...m} />)
  enterPhone()
  fireEvent.change(await screen.findByLabelText('SMS code'), { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify and sign in' }))
  await waitFor(() => { expect(m.onUncertain).toHaveBeenCalledTimes(1) })
  expect(m.onConnected).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeTruthy()
})

it('closes an expired local attempt and reloads connection state when Host cancellation reports no pending attempt', async () => {
  const m = methods()
  m.cancel.mockResolvedValue({ ok: true, value: false })
  render(<BeRealNativeLogin {...m} />)
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  fireEvent.click(screen.getByRole('button', { name: 'Close authorization' }))
  await waitFor(() => { expect(m.onUncertain).toHaveBeenCalledTimes(1) })
  expect(screen.queryByTitle('BeReal verification widget')).toBeNull()
  expect(screen.getByRole('button', { name: 'Continue to verification' })).toBeTruthy()
  expect(m.onConnected).not.toHaveBeenCalled()
})

it('reports an unknown account state when cancelling a reconnect finds no pending attempt', async () => {
  const m = methods()
  m.cancel.mockResolvedValue({ ok: true, value: false })
  render(<BeRealNativeLogin {...m} connection={{ account: 'Existing owner' }} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect account' }))
  enterPhone()
  await screen.findByTitle('BeReal verification widget')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel reconnect' }))
  await waitFor(() => { expect(m.onUncertain).toHaveBeenCalledTimes(1) })
  expect(screen.getByRole('alert').textContent).toBe(en.accountUnavailable)
  expect(m.onConnected).not.toHaveBeenCalled()
})
