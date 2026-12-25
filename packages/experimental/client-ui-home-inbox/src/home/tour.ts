/** Step definitions and shared status for the on-demand Space tour. */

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
  /** Number of non-trashed docs in the active Space. */
  readonly docsCount: number
  /** Number of active resident agents in the active Space. */
  readonly agentsCount: number
  /** Number of active projects in the active Space. */
  readonly projectsCount: number
  /** Number of active tasks in the active Space. */
  readonly tasksCount: number
  /** True when the catalog or Home checklist confirms a connected provider. */
  readonly modelsConfigured: boolean
  /** Number of routable models, or undefined while the catalog cannot confirm it. */
  readonly modelCount: number | undefined
}

/** Open tour and current step shared by the sidebar and the shell overlay. */
export interface TourState {
  readonly open: boolean
  readonly step: number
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
