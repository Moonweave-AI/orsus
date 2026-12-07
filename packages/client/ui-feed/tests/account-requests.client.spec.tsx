// @vitest-environment jsdom
/** Account request hooks: one request at a time, failure mapping, and late results from a superseded request. */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FeedAccountFailureCode, FeedAccountResult } from '@moonweaveai/cantilune-feed-collector/types'
import { useCancellableAccountRequest, usePhoneSignIn } from '../src/client/account-requests.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const failed = (code: FeedAccountFailureCode): FeedAccountResult<string> => ({ ok: false, code })
/** A stable canceller: the hook cancels the shown attempt whenever this function changes. */
const stable = (): Promise<void> => Promise.resolve()
const succeeded = (value: string): FeedAccountResult<string> => ({ ok: true, value })
const settle = async (): Promise<void> => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

it.each([
  ['invalid-input', 'accountInvalid', false],
  ['expired', 'accountExpired', false],
  ['denied', 'accountDenied', false],
  ['storage', 'accountStorage', true],
  ['unavailable', 'accountUnavailable', true],
  ['busy', 'accountUnavailable', false],
] as const)('maps the %s phone sign-in failure to %s and reports uncertainty only for stored-account failures',
  async (code, key, uncertain) => {
    const onUncertain = vi.fn()
    const { result } = renderHook(() => usePhoneSignIn(stable, 'Test', onUncertain))
    act(() => { result.current.perform(() => Promise.resolve(failed(code)), () => { throw new Error('unexpected accept') }) })
    await settle()
    expect(result.current.error).toBe(key)
    expect(result.current.busy).toBe(false)
    expect(onUncertain).toHaveBeenCalledTimes(uncertain ? 1 : 0)
  })

it('runs one phone sign-in request at a time and reports a rejected request as unavailable', async () => {
  const onUncertain = vi.fn()
  const { result } = renderHook(() => usePhoneSignIn(stable, 'Test', onUncertain))
  const first = Promise.withResolvers<FeedAccountResult<string>>()
  const second = vi.fn(() => Promise.resolve(succeeded('second')))
  act(() => {
    result.current.perform(() => first.promise, () => {})
    result.current.perform(second, () => {})
  })
  expect(second).not.toHaveBeenCalled()
  await act(async () => { first.reject(new Error('network')); await Promise.resolve() })
  await settle()
  expect(result.current.error).toBe('accountUnavailable')
  expect(onUncertain).toHaveBeenCalledOnce()
})

it('hands a reply that arrives after unmounting to the abandoned callback and ignores a late failure or rejection', async () => {
  const onUncertain = vi.fn()
  const cancel = vi.fn(() => Promise.resolve())
  const { result, unmount } = renderHook(() => usePhoneSignIn(cancel, 'Test', onUncertain))
  const abandoned = vi.fn()
  const accepted = vi.fn()
  const ok = Promise.withResolvers<FeedAccountResult<string>>()
  act(() => { result.current.perform(() => ok.promise, accepted, abandoned) })
  unmount()
  await act(async () => { ok.resolve(succeeded('late')); await Promise.resolve() })
  await settle()
  expect(abandoned).toHaveBeenCalledExactlyOnceWith('late')
  expect(accepted).not.toHaveBeenCalled()

  const second = renderHook(() => usePhoneSignIn(cancel, 'Test', onUncertain))
  const bad = Promise.withResolvers<FeedAccountResult<string>>()
  act(() => { second.result.current.perform(() => bad.promise, accepted, abandoned) })
  second.unmount()
  await act(async () => { bad.reject(new Error('late failure')); await Promise.resolve() })
  await settle()
  expect(onUncertain).not.toHaveBeenCalled()
  expect(abandoned).toHaveBeenCalledOnce()
})

it('warns when cancelling the shown attempt fails on unmount and keeps the challenge version moving', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const cancel = vi.fn(() => Promise.reject(new Error('gone')))
  const { result, unmount } = renderHook(() => usePhoneSignIn<{ state: string; status: string }>(cancel, 'Test'))
  act(() => { result.current.view({ state: 'attempt-1', status: 'challenge' }) })
  expect(result.current.challengeVersion).toBe(1)
  unmount()
  await settle()
  expect(cancel).toHaveBeenCalledWith('attempt-1')
  expect(warn).toHaveBeenCalledWith('Could not cancel Test sign-in attempt')
})

it('ignores a second cancellable request while one is pending and reports a rejection as unavailable', async () => {
  const onUncertain = vi.fn()
  const { result } = renderHook(() => useCancellableAccountRequest(onUncertain, false))
  const first = Promise.withResolvers<FeedAccountResult<string>>()
  const second = vi.fn(() => Promise.resolve(succeeded('second')))
  act(() => {
    result.current.run(() => first.promise, () => {})
    result.current.run(second, () => {})
  })
  expect(second).not.toHaveBeenCalled()
  await act(async () => { first.reject(new Error('network')); await Promise.resolve() })
  await settle()
  expect(result.current.error).toBe('accountUnavailable')
  expect(onUncertain).toHaveBeenCalledOnce()
  expect(result.current.busy).toBe(false)
})

it('does not start an already cancelled request or report its rejection when cancelled requests are skipped', async () => {
  const onUncertain = vi.fn()
  const { result } = renderHook(() => useCancellableAccountRequest(onUncertain, true))
  const controller = new AbortController()
  controller.abort()
  const operation = vi.fn(() => Promise.resolve(succeeded('never')))
  act(() => { result.current.run(operation, () => {}, controller) })
  await settle()
  expect(operation).not.toHaveBeenCalled()
  expect(result.current.error).toBeUndefined()
  expect(onUncertain).toHaveBeenCalledOnce()
})

it('discards the result of a cancellable request superseded by unmounting', async () => {
  const onUncertain = vi.fn()
  const accept = vi.fn()
  const { result, unmount } = renderHook(() => useCancellableAccountRequest(onUncertain, false))
  const pending = Promise.withResolvers<FeedAccountResult<string>>()
  act(() => { result.current.run(() => pending.promise, accept, new AbortController()) })
  unmount()
  await act(async () => { pending.resolve(succeeded('late')); await Promise.resolve() })
  await settle()
  expect(accept).not.toHaveBeenCalled()
  expect(onUncertain).not.toHaveBeenCalled()
})
