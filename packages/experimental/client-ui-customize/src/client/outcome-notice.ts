/**
 * Shared outcome-notice state hook for Customize and Automations pages.
 *
 * @module @moonweaveai/orsus-experimental-client-ui-customize/src/client/outcome-notice.ts
 */

import { useState, type Dispatch, type SetStateAction } from 'react'
import type { Outcome } from './controller.ts'
import type { CustomizeT } from './locales.ts'

/** Toast notice state produced by Customize and Automations commands. */
export interface OutcomeNotice {
  readonly text: string
  readonly tone?: 'success' | 'danger' | undefined
  readonly undo?: (() => Promise<Outcome>) | undefined
  readonly draftId?: string | undefined
  readonly openInbox?: boolean | undefined
  readonly rollback?: (() => Promise<Outcome>) | undefined
}

/** Whether a plugin action answered that its saved change waits for the next start. */
function waitsForRestart(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'restart' in value && typeof value.restart === 'string'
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
    if (outcome.ok) {
      setNotice({ text: waitsForRestart(outcome.value) ? t('restartToApply', { done }) : done, tone: 'success', undo: outcome.undo })
    } else {
      const base = t(outcome.key)
      const text = outcome.draftId === undefined ? base : `${base} (${t('pendingDraftRef', { id: outcome.draftId })})`
      const openInbox = outcome.key === 'reason.CAPABILITY_APPROVAL_REQUIRED' || outcome.key === 'reason.pending'
      setNotice({
        text,
        tone: 'danger',
        ...(outcome.draftId === undefined ? {} : { draftId: outcome.draftId }),
        ...(openInbox ? { openInbox: true } : {}),
        ...(outcome.rollback === undefined ? {} : { rollback: outcome.rollback }),
      })
    }
    return outcome
  }
  const run = (work: Promise<Outcome>, done: string): Promise<Outcome> => {
    // The notice on screen undoes the action before this one; the Host refuses that once this one is stored.
    setNotice(null)
    return work.then(outcome => report(outcome, done))
  }
  return { notice, setNotice, report, run }
}
