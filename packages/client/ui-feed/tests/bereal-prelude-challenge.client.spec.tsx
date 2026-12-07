// @vitest-environment jsdom
/** Prelude signals remain separate from the owner's explicit SMS request and private grant verification. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { BeRealNativeAuthorizationState } from '@moonweaveai/cantilune-feed-collector/types'
import { BeRealPreludeChallenge } from '../src/client/BeRealPreludeChallenge.tsx'
import { en } from '../src/client/locales.ts'

const state = brandString<BeRealNativeAuthorizationState>(`bereal.${'a'.repeat(43)}`)
const sdkKey = 'sdk_' + 'a'.repeat(36)
const validation = '1b29db95-03e7-4ad7-862a-29004da0a3c6'
const origin = 'cantilune-app://bereal-widget'
function methods() {
  return { state, sdkKey, disabled: false, onVerified: vi.fn(), onFailure: vi.fn(), t: makeTranslate(en) }
}
function currentFrame(): HTMLIFrameElement {
  const frame = screen.getByTitle('BeReal verification widget')
  if (!(frame instanceof HTMLIFrameElement)) throw new Error('Missing SDK document')
  return frame
}
function message(source: Window | null, kind: string, fields: Record<string, unknown> = {}) {
  window.dispatchEvent(new MessageEvent('message', { source, origin,
    data: { type: 'bereal-prelude', state, kind, ...fields } }))
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('binds configuration to the active separate-origin frame and requires an explicit SMS gesture after SDK signals', async () => {
  vi.stubGlobal('location', new URL('cantilune-app://app/'))
  const m = methods()
  const view = render(<BeRealPreludeChallenge {...m} />)
  const frame = currentFrame()
  const child = frame.contentWindow
  const post = vi.spyOn(child!, 'postMessage')
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin')
  expect(frame.getAttribute('src')).toBe(`${origin}/challenge?state=${state}`)
  expect(frame.hidden).toBe(true)
  expect(screen.queryByRole('button', { name: 'Send SMS code' })).toBeNull()
  await act(async () => {
    message(window, 'ready')
    message(child, 'ready', { state: 'old-attempt' })
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'null', data: { type: 'bereal-prelude', state, kind: 'ready' } }))
  })
  expect(post).not.toHaveBeenCalled()
  await act(async () => { message(child, 'ready') })
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: 'bereal-prelude-config', state, sdkKey }, origin)
  await act(async () => { message(child, 'signals', { validation }) })
  expect(screen.queryByTitle('BeReal verification widget')).toBeNull()
  expect(frame.isConnected).toBe(false)
  expect(m.onVerified).not.toHaveBeenCalled()
  expect(screen.queryByLabelText(/token|dispatch|sdk|validation/i)).toBeNull()
  expect(view.container.textContent).toMatchSnapshot('owner may request SMS after signals')
  const onVerified = vi.fn()
  view.rerender(<BeRealPreludeChallenge {...m} onVerified={onVerified} />)
  act(() => {
    fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }))
    message(child, 'signals', { validation })
  })
  expect(onVerified).toHaveBeenCalledExactlyOnceWith(validation)
  expect(m.onVerified).not.toHaveBeenCalled()
})

it('discards malformed output and removes the SDK document on a failure or owner unmount', async () => {
  vi.stubGlobal('location', new URL('cantilune-app://app/'))
  const m = methods()
  const view = render(<BeRealPreludeChallenge {...m} />)
  const frame = currentFrame()
  const child = frame.contentWindow
  await act(async () => { message(child, 'signals', { validation: 'arbitrary-token' }) })
  expect(m.onVerified).not.toHaveBeenCalled()
  expect(frame.isConnected).toBe(true)
  await act(async () => { message(child, 'failed') })
  expect(m.onFailure).toHaveBeenCalledTimes(1)
  expect(frame.isConnected).toBe(false)
  const nextState = brandString<BeRealNativeAuthorizationState>(`bereal.${'b'.repeat(43)}`)
  view.rerender(<BeRealPreludeChallenge {...m} state={nextState} />)
  const next = currentFrame()
  expect(next.getAttribute('src')).toContain(nextState)
  view.unmount()
  expect(next.isConnected).toBe(false)
  await act(async () => { message(child, 'signals', { validation }) })
  expect(m.onVerified).not.toHaveBeenCalled()
})

it('does not substitute a Web or publisher origin when the Desktop protocol is unavailable', () => {
  vi.stubGlobal('location', new URL('https://example.test/'))
  render(<BeRealPreludeChallenge {...methods()} />)
  expect(screen.getByRole('alert').textContent).toBe(en.beRealWidgetUnavailable)
  expect(screen.queryByTitle('BeReal verification widget')).toBeNull()
})
