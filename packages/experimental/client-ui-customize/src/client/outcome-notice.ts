/**
 * Shared outcome-notice state hook for Customize and Automations pages.
 *
 * @module @moonweaveai/cantilune-experimental-client-ui-customize/src/client/outcome-notice.ts
 */

import { useState, type Dispatch, type SetStateAction } from 'react'
import type { Outcome } from './controller.ts'
import type { CustomizeT } from './locales.ts'

/** Toast notice state produced by Customize and Automations commands. */
export interface OutcomeNotice {
  readonly text: string
  readonly tone?: 'success' | 'danger' | undefined
  readonly undo?: (() => Promise<Outcome>) | undefined
}

/**
 * Manage toast notice state and command outcome reporting for a Customize surface.
 * @param t - Translator bound to the `customize` locale namespace.
 * @returns Notice state, setter, synchronous reporter, and async command runner.
 */
export function useOutcomeNotice(t: CustomizeT): {
  readonly notice: OutcomeNotice | null
  readonly setNotice: Dispatch<SetStateAction<OutcomeNotice | null>>
  readonly report: (outcome: Outcome, done: string) => Outcome
  readonly run: (work: Promise<Outcome>, done: string) => Promise<Outcome>
} {
  const [notice, setNotice] = useState<OutcomeNotice | null>(null)
  const report = (outcome: Outcome, done: string): Outcome => {
    if (outcome.ok) setNotice({ text: done, tone: 'success', undo: outcome.undo })
    else setNotice({ text: t(outcome.key), tone: 'danger' })
    return outcome
  }
  const run = (work: Promise<Outcome>, done: string): Promise<Outcome> => work.then(outcome => report(outcome, done))
  return { notice, setNotice, report, run }
}
