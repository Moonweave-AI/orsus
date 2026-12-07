/** Pure workload model: configuration, capacity ratios, member filter, and ordering. */

import type { SpaceViewOwnerProps } from '@moonweaveai/cantilune-client-ui-space/client'

/** Saved view passed to the renderer. */
export type WorkloadSourceView = SpaceViewOwnerProps['view']

/** Weeks counted for each `config.window` value when the host does not pass `windowWeeks`. */
export const WORKLOAD_DEFAULT_WEEKS = { week: 1, month: 4 } as const

/** Where capacity comes from: one fixed weekly figure, or the host-supplied per-person figure. */
export type WorkloadCapacity =
  | { readonly kind: 'fixed'; readonly hoursPerWeek: number }
  | { readonly kind: 'property' }

/** Which members the view includes. */
export type WorkloadMembers =
  | { readonly kind: 'all' }
  | { readonly kind: 'humans' }
  | { readonly kind: 'agents' }
  | { readonly kind: 'selected'; readonly memberIds: readonly string[] }

/** Settings read from a saved workload view. */
export interface WorkloadSettings {
  readonly capacity: WorkloadCapacity
  readonly window: 'week' | 'month'
  readonly members: WorkloadMembers
}

/** One human with planned hours in the window. */
export interface WorkloadPerson {
  /** Member id the `selected` filter matches. */
  readonly id: string
  readonly name: string
  /** Hours planned in the window. */
  readonly plannedHours: number
  /** Weekly capacity in hours. Used when `config.capacity` is `property`; a fixed capacity overrides it. Null or omitted means none. */
  readonly capacityHours?: number | null | undefined
}

/** One resident agent with its daily budget use and running tasks. */
export interface WorkloadAgent {
  /** Member id the `selected` filter matches. */
  readonly id: string
  readonly name: string
  /** Budget spent today, in the unit the host formats. */
  readonly budgetUsed: number
  /** Daily budget, or null when none is set. */
  readonly budgetLimit: number | null
  /** Tasks the agent is running now. */
  readonly running: number
  /** Concurrency limit, or null when none is set. */
  readonly maxConcurrency: number | null
  /** Text appended to budget numbers, such as ` USD`. Empty when omitted. */
  readonly unit?: string | undefined
}

/** One measured value. `ratio` is null when no limit is set, and Infinity when the limit is zero and `used` is above zero. */
export interface WorkloadMeasure {
  readonly used: number
  readonly limit: number | null
  readonly ratio: number | null
  readonly over: boolean
}

/** A person row of the view. */
export interface PersonRow {
  readonly id: string
  readonly name: string
  readonly hours: WorkloadMeasure
}

/** An agent row of the view. */
export interface AgentRow {
  readonly id: string
  readonly name: string
  readonly unit: string
  readonly budget: WorkloadMeasure
  readonly concurrency: WorkloadMeasure
  readonly over: boolean
}

/** Rows derived for one render. `problem` is `invalid` when the saved configuration cannot be read. */
export interface WorkloadModel {
  readonly problem: 'invalid' | null
  readonly window: 'week' | 'month'
  readonly showPeople: boolean
  readonly showAgents: boolean
  readonly people: readonly PersonRow[]
  readonly agents: readonly AgentRow[]
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null
}

function capacityOf(value: unknown): WorkloadCapacity | null {
  const source = record(value)
  if (source === null) return null
  if (source['kind'] === 'property') return { kind: 'property' }
  const hours = source['hoursPerWeek']
  return source['kind'] === 'fixed' && typeof hours === 'number' && Number.isFinite(hours) && hours > 0
    ? { kind: 'fixed', hoursPerWeek: hours }
    : null
}

function membersOf(value: unknown): WorkloadMembers | null {
  const source = record(value)
  if (source === null) return null
  const kind = source['kind']
  if (kind === 'all' || kind === 'humans' || kind === 'agents') return { kind }
  const ids = source['memberIds']
  if (kind !== 'selected' || !Array.isArray(ids)) return null
  return { kind, memberIds: ids.filter((id): id is string => typeof id === 'string') }
}

/**
 * Read the workload settings stored on a view.
 * @param view - saved view.
 * @returns the settings, or null when a field is missing or malformed.
 */
export function workloadSettings(view: WorkloadSourceView): WorkloadSettings | null {
  const config = record(view.config)
  if (config === null) return null
  const capacity = capacityOf(config['capacity'])
  const members = membersOf(config['members'])
  const window = config['window']
  if (capacity === null || members === null || (window !== 'week' && window !== 'month')) return null
  return { capacity, window, members }
}

function measure(used: number, limit: number | null): WorkloadMeasure {
  if (limit === null) return { used, limit, ratio: null, over: false }
  const ratio = limit <= 0 ? (used > 0 ? Infinity : 0) : used / limit
  return { used, limit, ratio, over: ratio > 1 }
}

/**
 * Convert a ratio to the integer percentage shown beside a meter.
 * @param ratio - used divided by limit.
 * @returns the rounded percentage.
 */
export function percent(ratio: number): number {
  return Math.round(ratio * 100)
}

/**
 * Format a quantity for display: integers as is, others rounded to two decimals.
 * @param value - hours, budget, or task count.
 * @returns the text without a unit.
 */
export function formatQuantity(value: number): string {
  return String(Math.round(value * 100) / 100)
}

function ranked<T extends { readonly id: string; readonly name: string }>(
  rows: readonly T[],
  ratio: (row: T) => number | null,
): T[] {
  return [...rows].sort((a, b) => {
    const left = ratio(a)
    const right = ratio(b)
    if (left !== right) {
      if (left === null) return 1
      if (right === null) return -1
      return right - left
    }
    if (a.name !== b.name) return a.name < b.name ? -1 : 1
    return a.id < b.id ? -1 : 1
  })
}

/**
 * Derive the rows of a workload view. Rows are ordered by use, highest first, then name and id; rows without a limit follow.
 * @param input - saved settings, host data, and the weeks the window spans.
 *   A `windowWeeks` that is not a finite number above zero falls back to the window default.
 * @returns the people and agent rows the member filter keeps.
 */
export function buildWorkload(input: {
  readonly settings: WorkloadSettings | null
  readonly people: readonly WorkloadPerson[]
  readonly agents: readonly WorkloadAgent[]
  readonly windowWeeks: number | undefined
}): WorkloadModel {
  const { settings } = input
  if (settings === null) {
    return { problem: 'invalid', window: 'week', showPeople: false, showAgents: false, people: [], agents: [] }
  }
  const { capacity, members } = settings
  const given = input.windowWeeks
  const weeks = given !== undefined && Number.isFinite(given) && given > 0 ? given : WORKLOAD_DEFAULT_WEEKS[settings.window]
  const showPeople = members.kind !== 'agents'
  const showAgents = members.kind !== 'humans'
  const keep = (id: string): boolean => members.kind !== 'selected' || members.memberIds.includes(id)
  const people = input.people.filter(person => showPeople && keep(person.id)).map((person): PersonRow => {
    const weekly = capacity.kind === 'fixed' ? capacity.hoursPerWeek : person.capacityHours ?? null
    return { id: person.id, name: person.name, hours: measure(person.plannedHours, weekly === null ? null : weekly * weeks) }
  })
  const agents = input.agents.filter(agent => showAgents && keep(agent.id)).map((agent): AgentRow => {
    const budget = measure(agent.budgetUsed, agent.budgetLimit)
    const concurrency = measure(agent.running, agent.maxConcurrency)
    return { id: agent.id, name: agent.name, unit: agent.unit ?? '', budget, concurrency, over: budget.over || concurrency.over }
  })
  return {
    problem: null,
    window: settings.window,
    showPeople,
    showAgents,
    people: ranked(people, row => row.hours.ratio),
    agents: ranked(agents, (row) => {
      const { ratio: spend } = row.budget
      const { ratio: load } = row.concurrency
      return spend === null ? load : load === null ? spend : Math.max(spend, load)
    }),
  }
}
