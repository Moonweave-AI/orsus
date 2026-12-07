/**
 * Admission checks stage of the duty admission pipeline: paused states,
 * daily token limits, and concurrency limits.
 * @module @moonweaveai/cantilune-experimental-duty/admission
 */

import type { Charter, ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'

/** Result of admission check evaluation. */
export type AdmissionCheckResult =
  | { readonly outcome: 'pass' }
  | { readonly outcome: 'drop'; readonly reason: 'paused' | 'token-cap' | 'concurrency-limit'; readonly message?: string | undefined }

/**
 * Perform admission checks before triggering an agent thread.
 *
 * @param residentId - target resident id.
 * @param charter - resident charter.
 * @param isPaused - predicate indicating if the target or deployment is paused.
 * @param residents - resident service to inspect active threads.
 * @param maxConcurrentThreads - maximum concurrent open work threads allowed per resident.
 * @param tokensUsedToday - token count consumed by this resident today.
 * @param work - prospective work topic and other work topics being opened for this resident.
 * @param triggerBudget - optional token ceiling from the trigger. Zero allows no spend; a positive ceiling is enforced while the work runs.
 * @returns admission check result.
 */
export function evaluateAdmissionCheck(
  residentId: ResidentId,
  charter: Charter,
  isPaused: (id: ResidentId) => boolean,
  residents: ResidentService,
  maxConcurrentThreads: number,
  tokensUsedToday = 0,
  work?: { readonly topicKey: TopicKey; readonly pendingTopics: Iterable<TopicKey> },
  triggerBudget?: number,
): AdmissionCheckResult {
  // 1. Paused check
  if (isPaused(residentId)) {
    return { outcome: 'drop', reason: 'paused', message: `Resident '${residentId}' or deployment is paused` }
  }

  if (triggerBudget !== undefined && !(triggerBudget > 0)) {
    return {
      outcome: 'drop',
      reason: 'token-cap',
      message: `the trigger budget cap of ${triggerBudget} allows no spend`,
    }
  }

  // 2. Token budget check
  if (charter.budget.dailyTokenLimit !== undefined && charter.budget.dailyTokenLimit > 0) {
    if (tokensUsedToday >= charter.budget.dailyTokenLimit) {
      return {
        outcome: 'drop',
        reason: 'token-cap',
        message: `Resident '${residentId}' exceeded daily token limit of ${charter.budget.dailyTokenLimit}`,
      }
    }
  }

  // 3. Concurrency check (open work threads)
  const openTopics = new Set(work?.pendingTopics)
  for (const thread of residents.threads(residentId)) {
    if (thread.state === 'open' && thread.kind === 'work') openTopics.add(thread.topicKey)
  }
  const addsThread = work === undefined || !openTopics.has(work.topicKey)
  if (addsThread && maxConcurrentThreads > 0 && openTopics.size >= maxConcurrentThreads) {
    return {
      outcome: 'drop',
      reason: 'concurrency-limit',
      message: `Resident '${residentId}' reached maximum concurrent work threads (${maxConcurrentThreads})`,
    }
  }

  return { outcome: 'pass' }
}
