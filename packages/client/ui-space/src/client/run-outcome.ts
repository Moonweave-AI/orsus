/** Shared execution labels distinguish durable acceptance from the last reported stage. */
import type { SpaceSnapshot } from '@moonweaveai/cantilune-api-space-controller/types'
import type { SpaceKey } from './locales.ts'

/**
 * Resolve a run's persisted outcome before considering its active progress label.
 * @param run - the execution attempt displayed by either task or agent history.
 * @param acceptances - authorized acceptance records from the same snapshot.
 * @param t - localized execution labels.
 * @returns the accepted or terminal outcome, or the current active stage.
 */
export function spaceRunLabel(run: SpaceSnapshot['runs'][number], acceptances: SpaceSnapshot['acceptances'],
  t: (key: SpaceKey) => string): string {
  if (acceptances.some(item => item.runId === run.id)) return t('run.accepted')
  if (run.phase === 'submitted' && run.endedAt !== null) return t('run.closedWithoutAcceptance')
  if (run.phase === 'submitted' || run.phase === 'failed' || run.phase === 'cancelled') {
    return t(`agent.workspace.phase.${run.phase}`)
  }
  return run.stageLabel || t(`agent.workspace.phase.${run.phase}`)
}
