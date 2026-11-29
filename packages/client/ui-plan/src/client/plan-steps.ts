/** Step status shown beside a plan, derived from the agent's logged `todo_write` list. */

/** One `todo_write` entry; structurally the todo domain's `TodoItem`, so the UI needs no todo dependency. */
export interface PlanTodoEntry {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

/** Display state of one plan step: finished, being worked now, or not started. */
export type PlanStepStatus = 'done' | 'running' | 'pending'

/** One plan step in list order. */
export interface PlanStep {
  readonly content: string
  readonly status: PlanStepStatus
}

/** The ordered steps with their completion counts. */
export interface PlanProgress {
  readonly steps: readonly PlanStep[]
  /** Steps whose status is `done`. */
  readonly done: number
  /** Steps whose status is `running`. */
  readonly running: number
  /** Every step, whatever its status. */
  readonly total: number
}

const STATUS_BY_TODO: Readonly<Record<PlanTodoEntry['status'], PlanStepStatus>> = {
  pending: 'pending',
  in_progress: 'running',
  completed: 'done',
}

/**
 * Project the `todos` Session projection onto plan steps.
 * @param todos - the current whole `todo_write` list, or null/undefined before the first write or after a new turn begins.
 * @returns the steps in list order with counts; empty when no list exists.
 */
export function planProgress(todos: readonly PlanTodoEntry[] | null | undefined): PlanProgress {
  const steps = (todos ?? []).map((todo): PlanStep => ({ content: todo.content, status: STATUS_BY_TODO[todo.status] }))
  return {
    steps,
    done: steps.filter(step => step.status === 'done').length,
    running: steps.filter(step => step.status === 'running').length,
    total: steps.length,
  }
}
