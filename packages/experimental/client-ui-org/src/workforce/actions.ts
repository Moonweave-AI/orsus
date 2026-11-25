/** One-at-a-time Remote action state shared by the Workforce forms. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { failureKey, transportFailureKey } from './model.ts'
import type { WorkforceKey } from './locales.ts'

/** State and runner of one action. */
export interface Action {
  /** Whether a call is in flight. */
  readonly busy: boolean
  /** Dictionary key of the last failure, cleared when the next call starts. */
  readonly failure: WorkforceKey | undefined
  /**
   * Run one call; a second call while one is in flight is ignored.
   * @param call - the Remote call.
   * @param onOk - receives the value of a successful call, unless the page was left meanwhile.
   * @param onSettled - runs after either outcome while the page is still mounted.
   */
  run<T>(call: () => Promise<RemoteResult<T>>, onOk: (value: T) => void, onSettled?: () => void): void
}

/**
 * Track one Remote action: busy flag, last failure, and no state update after the component unmounts.
 * @returns the action state and its runner.
 */
export function useAction(): Action {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<WorkforceKey>()
  const alive = useRef(true)
  const flying = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const run = useCallback(<T>(call: () => Promise<RemoteResult<T>>, onOk: (value: T) => void, onSettled?: () => void): void => {
    if (flying.current) return
    flying.current = true
    setBusy(true)
    setFailure(undefined)
    void call().then((result) => {
      flying.current = false
      if (!alive.current) return
      setBusy(false)
      if (result.ok) onOk(result.value)
      else setFailure(failureKey(result.error))
      onSettled?.()
    }, (error: unknown) => {
      flying.current = false
      if (!alive.current) return
      setBusy(false)
      setFailure(transportFailureKey(error))
      onSettled?.()
    })
  }, [])
  return { busy, failure, run }
}
