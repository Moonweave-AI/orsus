/** Cancellable reads whose last good value survives a failed reread. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { failureMessage, TRANSPORT_FAILURE, type FailureMessage } from '../profile/model.ts'

/** The last successful value, and the failure of the latest attempt. */
export interface ReadState<T> {
  readonly value?: T | undefined
  readonly failure?: FailureMessage | undefined
  readonly loading: boolean
}

/** Refusals after which a previously read value must not stay on screen. */
const WITHDRAWING = new Set([
  'resident-profile/unauthenticated', 'resident-profile/forbidden', 'resident-profile/not-found',
  'autonomy-allowance/unauthenticated', 'autonomy-allowance/forbidden',
])

/**
 * Read through a Remote until unmount or until the access signal ends.
 * @param read - the call; pass a stable function, a new one rereads from nothing.
 * @param accessSignal - Space access lifetime, when the owner has one.
 * @returns the state and a command that rereads while keeping the shown value.
 */
export function useRead<T>(
  read: ((signal: AbortSignal) => Promise<RemoteResult<T>>) | undefined, accessSignal: AbortSignal | undefined,
): ReadState<T> & { readonly reload: () => void } {
  const [state, setState] = useState<ReadState<T> & { readonly source: unknown }>({ loading: true, source: read })
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const access = useRef(accessSignal)
  access.current = accessSignal
  useEffect(() => {
    if (read === undefined) return
    const controller = new AbortController()
    const signal = access.current === undefined ? controller.signal : AbortSignal.any([access.current, controller.signal])
    if (signal.aborted) return
    setState(previous => previous.source === read ? { ...previous, loading: true } : { loading: true, source: read })
    const fail = (failure: FailureMessage, withdraw: boolean): void => {
      setState(previous => ({ source: read, loading: false, failure, value: withdraw ? undefined : previous.value }))
    }
    void read(signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) setState({ source: read, loading: false, value: result.value })
      else fail(failureMessage(result.error), WITHDRAWING.has(result.error.code))
    }, () => {
      if (!signal.aborted) fail(TRANSPORT_FAILURE, false)
    })
    return () => { controller.abort() }
  }, [read, attempt, accessSignal])
  // A value read for a previous source is never drawn under the new one.
  return state.source === read ? { ...state, reload } : { loading: true, reload }
}
