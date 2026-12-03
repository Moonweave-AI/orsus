/** Pure state, step definitions, emptiness detection, and localStorage persistence for the first-run guided tour. */
import type { HomeFields } from './entity.ts'

/** Storage key prefix recording that a Space's guided tour has already been shown or dismissed. */
export const TOUR_SEEN_PREFIX = 'cantilune.guidedTour.seen.'

/** Ordered step identifiers of the 5-step interactive guided tour. */
export type TourStepId = 'home' | 'docs' | 'agents' | 'projects' | 'customize'

/** Static metadata for one guided tour step. */
export interface TourStepMeta {
  readonly id: TourStepId
  /** Main panel key navigated into the background when this step is active. */
  readonly panel: string
}

/** The 5 interactive guided tour steps in presentation order. */
export const TOUR_STEPS: readonly TourStepMeta[] = [
  { id: 'home', panel: 'home' },
  { id: 'docs', panel: 'docs' },
  { id: 'agents', panel: 'org-chart' },
  { id: 'projects', panel: 'work-projects' },
  { id: 'customize', panel: 'customize' },
]

/** Live Space counts and model readiness observed by the guided tour. */
export interface TourSpaceStatus {
  /** Active Space identifier used to scope first-run persistence. */
  readonly spaceId?: string | undefined
  /** True once the `doc` workspace kind has settled to `ready`. */
  readonly docsReady: boolean
  /** Number of non-trashed docs in the active Space. */
  readonly docsCount: number
  /** Number of active resident agents in the active Space. */
  readonly agentsCount: number
  /** Number of active projects in the active Space. */
  readonly projectsCount: number
  /** Number of active tasks in the active Space. */
  readonly tasksCount: number
  /** True when at least one model provider is configured. */
  readonly modelsConfigured: boolean
  /** Number of configured models reported by the Host model catalog, or 0 when unavailable. */
  readonly modelCount: number
}

/** Reactive open/step state shared between Home, OnboardingPill, and the shell overlay. */
export interface TourState {
  readonly open: boolean
  readonly step: number
}

/**
 * Compute the `localStorage` key for a Space's seen flag.
 * @param spaceId - active Space identifier.
 * @returns storage key string.
 */
export function tourSeenKey(spaceId: string): string {
  return `${TOUR_SEEN_PREFIX}${spaceId}`
}

/**
 * Check whether the guided tour has already been seen or dismissed for a Space.
 * @param spaceId - active Space identifier; returns true when absent so auto-open stays suppressed.
 * @returns true when the flag is present or storage is unavailable.
 */
export function isTourSeen(spaceId: string | undefined): boolean {
  if (typeof window === 'undefined' || spaceId === undefined || spaceId === '') return true
  try {
    return window.localStorage.getItem(tourSeenKey(spaceId)) !== null
  } catch (_error) {
    // Blocked or unavailable storage should not crash rendering; suppress auto-open safely.
    return true
  }
}

/**
 * Persist that the guided tour was seen or dismissed for a Space.
 * @param spaceId - active Space identifier; no-op when absent or outside a browser.
 */
export function markTourSeen(spaceId: string | undefined): void {
  if (typeof window === 'undefined' || spaceId === undefined || spaceId === '') return
  try {
    window.localStorage.setItem(tourSeenKey(spaceId), '1')
  } catch (_error) {
    // Ignore quota or privacy-mode storage failures; in-memory guard still prevents re-opening in this session.
  }
}

/**
 * Determine whether the active Space is fresh (0 docs, 0 projects, 0 tasks) and onboarding is not dismissed.
 * @param home - current Home aggregate fields.
 * @param status - live Space counts and doc readiness.
 * @returns true when the Space has no docs, projects, or tasks yet.
 */
export function isSpaceEmptyForTour(home: HomeFields | undefined, status: TourSpaceStatus): boolean {
  if (home === undefined || home.onboarding.dismissed) return false
  if (!status.docsReady) return false
  if (status.docsCount > 0 || status.projectsCount > 0 || status.tasksCount > 0) return false
  const projectStepDone = home.onboarding.steps.some(step => step.id === 'project' && step.done)
  const taskStepDone = home.onboarding.steps.some(step => step.id === 'task' && step.done)
  if (projectStepDone || taskStepDone) return false
  const hasHomeTasks = home.openTitles.length > 0
    || home.today.some(row => row.type === 'task')
    || home.later.length > 0
  return home.choices.projects.length === 0 && !hasHomeTasks
}

/**
 * Decide whether the guided tour should auto-open once for the current Space.
 * @param home - current Home aggregate fields.
 * @param status - live Space counts, spaceId, and readiness.
 * @returns true only in a browser with a known fresh Space whose seen flag is absent.
 */
export function shouldAutoOpenTour(home: HomeFields | undefined, status: TourSpaceStatus): boolean {
  if (typeof window === 'undefined') return false
  if (status.spaceId === undefined || status.spaceId === '') return false
  if (!isSpaceEmptyForTour(home, status)) return false
  return !isTourSeen(status.spaceId)
}

/**
 * Extract the created entity id returned by a workspace action (`string` or `{ id: string }`).
 * @param value - raw `outcome.value` returned from `store.act`.
 * @returns non-empty created entity id, or undefined.
 */
export function extractCreatedId(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value
  if (value !== null && typeof value === 'object' && 'id' in value) {
    const candidate = (value as { readonly id?: unknown }).id
    if (typeof candidate === 'string' && candidate !== '') return candidate
  }
  return undefined
}
