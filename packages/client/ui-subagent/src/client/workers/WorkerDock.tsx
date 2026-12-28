/** Composer dock hook inserting requested `@CLI` mentions without rendering a floating pill above the message box. */
import { useEffect, useState } from 'react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from '../locales.ts'
import type { WorkerActions, WorkersState } from './store.ts'
import { cliReference } from './mentions.ts'

/** Injected into the dock. */
export type WorkerDockInjected = {
  readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> }
} & Pick<WorkerActions, 'clearMention'>

/**
 * Tick once per second while `active`.
 * @param active - whether a live duration is on screen.
 * @returns current timestamp in epoch milliseconds.
 */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [active])
  return now
}

/** Insert queued `@CLI` mentions into the active Session composer while rendering no visual pill. */
export function WorkerDock({
  sessionId, inputActions, useWorkers, clearMention,
}: PropsRuntime<'conversation.input.dock'> & InjectFace<WorkerDockInjected> & PropsLocale<typeof NS>): null {
  const mention = useWorkers(state => state.mention?.sessionId === sessionId ? state.mention.agent : undefined)
  useEffect(() => {
    if (mention === undefined) return
    inputActions.insertReference(cliReference(mention), inputActions.captureInsertion())
    clearMention()
  }, [mention, inputActions, clearMention])
  return null
}
