// @vitest-environment jsdom
/** Save outcome holder and its overlay toast. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { AppCenterToast } from '../src/app-center/AppCenterToast.tsx'
import { en } from '../src/app-center/locales.ts'
import { createAppCenterNotices } from '../src/app-center/notices.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('app center notices', () => {
  it('numbers each notice, notifies subscribers, and ignores a dismiss with nothing showing', () => {
    const notices = createAppCenterNotices()
    const listener = vi.fn()
    const stop = notices.subscribe(listener)
    notices.dismiss()
    expect(listener).not.toHaveBeenCalled()
    notices.publish('saved', 'success')
    notices.publish('saved', 'success')
    expect(notices.get()).toEqual({ key: 'saved', tone: 'success', seq: 2 })
    notices.dismiss()
    expect(notices.get()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(3)
    stop()
    notices.publish('error.generic', 'failure')
    expect(listener).toHaveBeenCalledTimes(3)
  })
})

describe('app center toast', () => {
  it('shows a success and a failure outside the card, then clears itself after the hold', () => {
    vi.useFakeTimers()
    const notices = createAppCenterNotices()
    render(<AppCenterToast notices={notices} t={makeTranslate(en)} />)
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => { notices.publish('saved', 'success') })
    expect(screen.getByRole('alert').textContent).toBe(en['saved'])
    act(() => { notices.publish('error.conflict', 'failure') })
    expect(screen.getByRole('alert').textContent).toBe(en['error.conflict'])
    act(() => { vi.advanceTimersByTime(20_000) })
    expect(notices.get()).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
