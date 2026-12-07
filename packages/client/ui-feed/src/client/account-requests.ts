/** Request state shared by the native account sign-in forms: one request at a time, ignored once superseded. */
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { FeedAccountFailureCode, FeedAccountResult } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedKey } from './locales.ts'

const failures: Record<FeedAccountFailureCode, FeedKey> = {
  'invalid-input': 'accountInvalid', 'already-connected': 'accountAlreadyConnected', busy: 'accountBusy',
  expired: 'accountExpired', pending: 'accountPending', 'reconnect-required': 'accountReconnectRequired',
  unavailable: 'accountUnavailable', denied: 'accountDenied', protocol: 'accountProtocol',
  'rate-limited': 'accountRateLimited', storage: 'accountStorage',
}

interface PhoneAttempt<State> { readonly state: State; readonly status: string }

/** The shown phone sign-in attempt, its request state, and the operations that change them. */
export interface PhoneSignIn<A> {
  readonly attempt: A | undefined
  /** Increments whenever a challenge view is shown, so a provider widget can be remounted. */
  readonly challengeVersion: number
  readonly view: (value: A | undefined) => void
  readonly discard: (value: A) => void
  /** Run one request unless another is pending; `abandoned` receives a successful reply that arrives after it was superseded. */
  readonly perform: <T>(
    operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, abandoned?: (value: T) => void,
  ) => void
  readonly busy: boolean
  readonly error: FeedKey | undefined
  readonly setError: Dispatch<SetStateAction<FeedKey | undefined>>
}

/** A phone sign-in that can replace a connected account, with the entered phone number and SMS code. */
export interface ReplaceablePhoneSignIn<A> extends PhoneSignIn<A> {
  readonly phone: string
  readonly setPhone: Dispatch<SetStateAction<string>>
  readonly code: string
  readonly setCode: Dispatch<SetStateAction<string>>
  readonly reconnect: boolean
  readonly setReconnect: Dispatch<SetStateAction<boolean>>
  /** Remove the shown attempt, the entered code, and the error. */
  readonly clear: () => void
  /** Call {@link clear}, then open or close the replacement sign-in. */
  readonly toggleReconnect: () => void
}

/** State of one cancellable account request at a time. */
export interface CancellableAccountRequest {
  readonly busy: boolean
  readonly closing: boolean
  readonly error: FeedKey | undefined
  readonly setError: Dispatch<SetStateAction<FeedKey | undefined>>
  readonly pending: MutableRefObject<boolean>
  readonly active: MutableRefObject<AbortController | undefined>
  readonly run: <T>(
    operation: () => Promise<FeedAccountResult<T>>, accept: (value: T) => void, controller?: AbortController,
  ) => void
  readonly abort: () => void
}

/**
 * Own the multi-step phone sign-in attempt of one form. Unmounting, or a new `cancel` operation, cancels the
 * shown attempt and discards late results.
 * @param cancel - cancels one attempt by its state value.
 * @param platform - platform name used in the cancellation warning.
 * @param onUncertain - called when a failure leaves the stored account unknown.
 * @returns the shown attempt, request state, and the operations that change them.
 */
export function usePhoneSignIn<A extends PhoneAttempt<unknown>>(
  cancel: (state: A['state']) => Promise<unknown>, platform: string, onUncertain?: () => void,
): PhoneSignIn<A> {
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
 * Own a phone sign-in whose connected account can be replaced.
 * @param cancel - cancels one attempt by its state value.
 * @param platform - platform name used in the cancellation warning.
 * @param onUncertain - called when a failure leaves the stored account unknown.
 * @returns the state of {@link usePhoneSignIn} with the form fields and the replacement toggle.
 */
export function useReplaceablePhoneSignIn<A extends PhoneAttempt<unknown>>(
  cancel: (state: A['state']) => Promise<unknown>, platform: string, onUncertain?: () => void,
): ReplaceablePhoneSignIn<A> {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const signIn = usePhoneSignIn<A>(cancel, platform, onUncertain)
  const clear = () => { signIn.view(undefined); setCode(''); signIn.setError(undefined) }
  const toggleReconnect = () => { clear(); setReconnect(value => !value) }
  return { ...signIn, phone, setPhone, code, setCode, reconnect, setReconnect, clear, toggleReconnect }
}

/**
 * Own one cancellable account request at a time. Unmounting aborts the running request and discards its result.
 * @param onUncertain - called when a failure, or a cancelled request, leaves the stored account unknown.
 * @param skipCancelled - when true, do not start an operation that is already cancelled and do not report its rejection.
 * @returns request state, `run` to start a request, and `abort` to cancel the running one.
 */
export function useCancellableAccountRequest(
  onUncertain: (() => void) | undefined, skipCancelled: boolean,
): CancellableAccountRequest {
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
