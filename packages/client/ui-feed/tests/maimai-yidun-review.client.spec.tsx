// @vitest-environment jsdom
/** A completed iframe proof remains consumed when its parent updates callbacks. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/cantilune-brand'
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import type { MaimaiNativeAuthorizationState } from '@moonweaveai/cantilune-feed-collector/types'
import { MaimaiYidunChallenge } from '../src/client/MaimaiYidunChallenge.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

it('consumes a proof once across same-attempt parent callback rerenders', () => {
  const state = brandString<MaimaiNativeAuthorizationState>('maimai.' + 'a'.repeat(43))
  const verified = vi.fn()
  const props = { state, captchaId: 'provider-captcha-id', t: makeTranslate(en) }
  const view = render(<MaimaiYidunChallenge {...props} onVerified={(value) => { verified(value) }} onFailure={() => {}} />)
  const frame = view.getByTitle('Maimai verification widget') as HTMLIFrameElement
  const data = { type: 'maimai-yidun', state, kind: 'verified', validation: 'same-widget-proof' }
  const send = () => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })) }
  act(send)
  expect(verified).toHaveBeenCalledExactlyOnceWith('same-widget-proof')
  view.rerender(<MaimaiYidunChallenge {...props} onVerified={(value) => { verified(value) }} onFailure={() => {}} />)
  expect(view.getByTitle('Maimai verification widget')).toBe(frame)
  act(send)
  expect(verified).toHaveBeenCalledTimes(1)
})
