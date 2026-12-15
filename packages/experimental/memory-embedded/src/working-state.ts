/** Observation-backed working state reduction shared by SQLite and the in-memory adapter. */

import type { AtomicIngestCommitInput, ObservationRecord, WorkingState } from './types.ts'

/**
 * Remove revoked working-state entries and resolve recent observations from authoritative rows.
 * @param state - Stored projection with optional legacy source IDs.
 * @param source - Resolves a live observation in the projection's tenant, namespace and session.
 * @returns Projection with only source-backed fields.
 */
export function pruneWorkingState(
  state: WorkingState,
  source: (id: string) => ObservationRecord | undefined,
): WorkingState {
  const activeGoalId = state.active_goal_observation_id
  const activeGoal = activeGoalId != null && source(activeGoalId) !== undefined ? state.active_goal : null
  const questions = state.unresolved_questions.flatMap((text, index) => {
    const id = state.unresolved_question_observation_ids?.[index]
    return id !== undefined && source(id) !== undefined ? [{ text, id }] : []
  })
  return {
    ...state,
    active_goal: activeGoal,
    active_goal_observation_id: activeGoal === null ? null : activeGoalId,
    constraints: state.constraints.filter(entry => source(entry.observation_id) !== undefined),
    pending_actions: state.pending_actions.flatMap((entry) => {
      if (source(entry.observation_id) === undefined) return []
      if (entry.status === 'pending'
        || (entry.result_observation_id !== undefined && source(entry.result_observation_id) !== undefined)) return [entry]
      return [{ ...entry, status: 'pending', result_observation_id: undefined }]
    }),
    unresolved_questions: questions.map(entry => entry.text),
    unresolved_question_observation_ids: questions.map(entry => entry.id),
    recent_observations: state.recent_observations.flatMap((entry) => {
      const current = source(entry.observation_id)
      return current === undefined ? [] : [current]
    }),
  }
}

/**
 * Apply the configured reducer or direct observation contributions to the current committed projection.
 * @param previous - The current, source-checked projection in the write transaction.
 * @param observation - The newly sequenced observation.
 * @param input - Optional reducer or explicit contributions.
 * @returns Working state with storage-owned identity, timestamp and version.
 */
export function commitWorkingState(
  previous: WorkingState | null,
  observation: ObservationRecord,
  input: Pick<AtomicIngestCommitInput, 'reduce_working_state' | 'working_state'>,
): WorkingState {
  const direct = input.working_state
  const directQuestions = direct?.unresolved_questions ?? []
  const directGoal = direct?.active_goal
  const committedId = observation.observation_id
  const next = input.reduce_working_state?.(previous, observation) ?? {
    active_goal: directGoal ?? previous?.active_goal ?? null,
    active_goal_observation_id: directGoal != null ? committedId : previous?.active_goal_observation_id ?? null,
    constraints: [
      ...(previous?.constraints ?? []),
      ...(direct?.constraints.filter(entry => entry.observation_id === committedId) ?? []),
    ],
    pending_actions: [
      ...(previous?.pending_actions ?? []),
      ...(direct?.pending_actions.filter(entry => entry.observation_id === committedId) ?? []),
    ],
    unresolved_questions: [...(previous?.unresolved_questions ?? []), ...directQuestions],
    unresolved_question_observation_ids: [
      ...(previous?.unresolved_question_observation_ids ?? []),
      ...directQuestions.map(() => committedId),
    ],
    recent_observations: [...(previous?.recent_observations ?? []), observation].slice(-32),
  }
  return {
    ...next,
    tenant_id: observation.tenant_id,
    namespace: observation.namespace,
    session_id: observation.session_id,
    updated_at: observation.received_at,
    version: (previous?.version ?? 0) + 1,
  }
}
