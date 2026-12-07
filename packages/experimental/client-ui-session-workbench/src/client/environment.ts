/**
 * Reads which environment the Session's Agent is bound to, for the Files tab and the Terminal context line.
 * @module @moonweaveai/cantilune-experimental-client-ui-session-workbench/client/environment
 */

import { useEffect, useState } from 'react'
import type { WorkbenchEnvironment } from '../types.ts'
import { fetchEnvironment, type WorkbenchFetch } from './api.ts'

/** Resolution state of a Session's environment lookup. */
export type SessionEnvironmentState =
  | { readonly status: 'loading' }
  | { readonly status: 'host' }
  | { readonly status: 'environment'; readonly environment: WorkbenchEnvironment }
  | { readonly status: 'not-running' }
  | { readonly status: 'error'; readonly message: string }

/**
 * Follow the environment of one Session. The lookup repeats whenever `refreshKey` changes, which the
 * callers tie to tab visibility and manual refresh so a rebinding at a turn boundary becomes visible.
 * @param sessionId - Session shown by the tab.
 * @param refreshKey - value that triggers a new lookup when it changes.
 * @param fetcher - HTTP carrier override for tests.
 * @returns the latest resolution; `loading` until the first answer for the current inputs.
 */
export function useSessionEnvironment(sessionId: string, refreshKey: unknown, fetcher?: WorkbenchFetch): SessionEnvironmentState {
  const [state, setState] = useState<SessionEnvironmentState>({ status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    fetchEnvironment(sessionId, controller.signal, fetcher)
      .then((response) => {
        if (controller.signal.aborted) return
        if (!response.ok) setState(response.code === 'environment-not-running' ? { status: 'not-running' } : { status: 'error', message: response.error })
        else setState(response.environment === null ? { status: 'host' } : { status: 'environment', environment: response.environment })
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setState({ status: 'error', message: cause instanceof Error ? cause.message : '' })
      })
    return () => { controller.abort() }
  }, [sessionId, refreshKey, fetcher])
  return state
}
