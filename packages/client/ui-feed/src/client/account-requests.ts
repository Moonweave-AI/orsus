/** Request state shared by the native account sign-in forms: one request at a time, ignored once superseded. */
import { useEffect, useRef, useState } from 'react'
import type { FeedAccountFailureCode, FeedAccountResult } from '@moonweaveai/dsh-feed-collector/types'
import type { FeedKey } from './locales.ts'

const failures: Record<FeedAccountFailureCode, FeedKey> = {
  'invalid-input': 'accountInvalid', 'already-connected': 'accountAlreadyConnected', busy: 'accountBusy',
  expired: 'accountExpired', pending: 'accountPending', 'reconnect-required': 'accountReconnectRequired',
  unavailable: 'accountUnavailable', denied: 'accountDenied', protocol: 'accountProtocol',
  'rate-limited': 'accountRateLimited', storage: 'accountStorage',
}

/**
 * Own the multi-step phone sign-in attempt of one form. Unmounting, or a new `cancel` operation, cancels the
 * shown attempt and discards late results.
 * @param cancel - cancels one attempt by its state value.
 * @param platform - platform name used in the cancellation warning.
 * @param onUncertain - called when a failure leaves the stored account unknown.
 * @returns the shown attempt, request state, and the operations that change them.
 */
export function usePhoneSignIn<A extends { readonly state: unknown; readonly status: string }>(
  cancel: (state: A['state']) => Promise<unknown>, platform: string, onUncertain?: () => void,
) {
  const [attempt, setAttempt] = useState<A>()
  const [challengeVersion, setChallengeVersion] = useState(0)
  const [error, setError] = useState<FeedKey>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const generation = useRef(0)
  const active = useRef<A>()
  const view = (value: A | undefined) => {
    active.current = value
    setAttempt(() => value)
    if (value?.status === 'challenge') setChallengeVersion(version => version + 1)
  }
  const discard = (value: A) => {
    void cancel(value.state).catch((error: unknown) => { void error; console.warn(`Could not cancel ${platform} sign-in attempt`) })
  }
  useEffect(() => () => {
    generation.current++
    if (active.current) discard(active.current)
  }, [cancel])
  function perform<T>(operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, abandoned?: (value: T) => void) {
    if (pending.current) return
    pending.current = true
    const current = ++generation.current
    setBusy(true)
    setError(undefined)
    void Promise.resolve().then(operation).then((result) => {
      if (current !== generation.current) { if (result.ok) abandoned?.(result.value); return }
      if (result.ok) accept(result.value)
      else {
        setError(result.code === 'invalid-input' ? 'accountInvalid' : result.code === 'expired' ? 'accountExpired'
          : result.code === 'denied' ? 'accountDenied' : result.code === 'storage' ? 'accountStorage' : 'accountUnavailable')
        if (result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
      }
    }, () => { if (current === generation.current) { setError('accountUnavailable'); onUncertain?.() } })
      .finally(() => { pending.current = false; if (current === generation.current) setBusy(false) })
  }
  return { attempt, challengeVersion, view, discard, perform, busy, error, setError }
}

/**
 * Own one cancellable account request at a time. Unmounting aborts the running request and discards its result.
 * @param onUncertain - called when a failure, or a cancelled request, leaves the stored account unknown.
 * @param skipCancelled - when true, do not start an operation that is already cancelled and do not report its rejection.
 * @returns request state, `run` to start a request, and `abort` to cancel the running one.
 */
export function useCancellableAccountRequest(onUncertain: (() => void) | undefined, skipCancelled: boolean) {
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState<FeedKey>()
  const pending = useRef(false)
  const active = useRef<AbortController>()
  const generation = useRef(0)
  useEffect(() => () => { generation.current++; active.current?.abort() }, [])

  function run<T>(operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, controller?: AbortController) {
    if (pending.current) return
    pending.current = true
    active.current = controller
    const current = ++generation.current
    setBusy(true)
    setClosing(false)
    setError(undefined)
    void Promise.resolve().then(() => {
      if (skipCancelled) controller?.signal.throwIfAborted()
      return operation()
    }).then((result) => {
      if (current !== generation.current) return
      if (controller?.signal.aborted) {
        if (result.ok || result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
        return
      }
      if (result.ok) accept(result.value)
      else {
        if (result.code === 'storage' || result.code === 'unavailable') onUncertain?.()
        setError(failures[result.code])
      }
    }, () => {
      if (current !== generation.current) return
      onUncertain?.()
      if (!skipCancelled || !controller?.signal.aborted) setError('accountUnavailable')
    }).finally(() => {
      if (current !== generation.current) return
      active.current = undefined
      pending.current = false
      setBusy(false)
      setClosing(false)
    })
  }
  const abort = () => {
    active.current?.abort()
    setClosing(true)
  }
  return { busy, closing, error, setError, pending, active, run, abort }
}
