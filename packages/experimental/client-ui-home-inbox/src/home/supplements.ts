/** Optional authorized Home projections supplied by the owning page plugins. */
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** The objective fields needed for the Home progress summary. */
export interface HomeGoal {
  readonly id: string
  readonly title: string
  readonly progress: number
}

/** Read the authorized Goals summary. */
export interface HomeGoalsPort {
  /**
   * Read root objectives and their measured progress.
   * @param signal - abort when Home reloads or the member loses access.
   * @returns the currently visible roots or a failure.
   */
  getTree(signal?: AbortSignal): Promise<RemoteResult<{ readonly roots: readonly HomeGoal[] }>>
}

/** One rule as the Automations page's Remote lists it, limited to what Home shows. */
export interface HomeAutomationRule {
  readonly id: string
  readonly name: string
  readonly enabled: boolean
  readonly latest?: { readonly startedAt: number }
  readonly recentRuns?: readonly { readonly startedAt: number }[]
}

/** One scheduled task as the schedule catalog lists it, limited to what Home shows. */
export interface HomeSchedule {
  readonly id: string
  readonly title: string
  readonly status: 'active' | 'inactive'
  readonly paused?: true
  readonly reviewRequired?: true
  readonly scheduledAt: string
  readonly recentDeliveries?: readonly { readonly deliveredAt: string }[]
}

/** The automation sources mounted in this profile; either may be absent. */
export interface HomeAutomationsPort {
  /** Rule automations. */
  readonly rules?: {
    list(signal: AbortSignal): Promise<RemoteResult<{ readonly rules: readonly HomeAutomationRule[] }>>
  } | undefined
  /** Scheduled tasks. */
  readonly schedules?: { catalog(): Promise<RemoteResult<readonly HomeSchedule[]>> } | undefined
}

/** One automation row on Home. */
export interface HomeAutomationRow {
  readonly id: string
  readonly name: string
  /** Whether it will run again without a change. */
  readonly active: boolean
  /** `next` and `ran` carry an instant in `at`. */
  readonly state: 'next' | 'ran' | 'never' | 'off' | 'paused' | 'review'
  readonly at?: number
}

/** Rules and scheduled tasks counted together. */
export interface HomeAutomations {
  /** Active rows first. */
  readonly rows: readonly HomeAutomationRow[]
  readonly active: number
  /** Instants of the recorded recent runs and deliveries. */
  readonly runs: readonly number[]
}

function ruleRow(rule: HomeAutomationRule): HomeAutomationRow {
  const row = { id: `rule:${rule.id}`, name: rule.name, active: rule.enabled }
  if (!rule.enabled) return { ...row, state: 'off' }
  return rule.latest === undefined ? { ...row, state: 'never' } : { ...row, state: 'ran', at: rule.latest.startedAt }
}

function scheduleRow(task: HomeSchedule): HomeAutomationRow {
  const row = { id: `schedule:${task.id}`, name: task.title, active: false }
  if (task.reviewRequired === true) return { ...row, state: 'review' }
  if (task.status === 'inactive') return { ...row, state: 'off' }
  if (task.paused === true) return { ...row, state: 'paused' }
  return { ...row, active: true, state: 'next', at: Date.parse(task.scheduledAt) }
}

/**
 * Read every mounted automation source. A partial answer would show wrong totals, so one failed source yields none.
 * @param port - the mounted sources.
 * @param signal - aborts when Home reloads or the member loses access.
 * @returns the combined rows, or undefined when no source is mounted or one refused.
 */
export async function readAutomations(port: HomeAutomationsPort, signal: AbortSignal): Promise<HomeAutomations | undefined> {
  if (port.rules === undefined && port.schedules === undefined) return undefined
  const [rules, schedules] = await Promise.all([port.rules?.list(signal), port.schedules?.catalog()])
  if (rules?.ok === false || schedules?.ok === false) return undefined
  const listedRules = rules?.value.rules ?? []
  const listedSchedules = schedules?.value ?? []
  const rows = [...listedRules.map(ruleRow), ...listedSchedules.map(scheduleRow)]
    .toSorted((left, right) => Number(right.active) - Number(left.active))
  return {
    rows,
    active: rows.filter(row => row.active).length,
    runs: [
      ...listedRules.flatMap(rule => rule.recentRuns?.map(run => run.startedAt) ?? []),
      ...listedSchedules.flatMap(task => task.recentDeliveries?.map(run => Date.parse(run.deliveredAt)) ?? []),
    ],
  }
}
