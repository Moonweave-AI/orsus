/** Deterministic 2,000-record Space database shared by the benchmark harness page and its Node orchestration. */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/cantilune-client-ui-space/client'

/** Number of rows (top-level records plus subtasks) every sample renders. */
export const RECORD_COUNT = 2000
/** Every fifth record is a subtask of the preceding top-level record. */
export const SUBTASK_EVERY = 5
/** Board columns, in display order, as values of the `stage` select property. */
export const STAGES = ['Backlog', 'Ready', 'In progress', 'Blocked', 'Review', 'Done'] as const
/** Property id of the select property the board columns derive from. */
export const STAGE_PROPERTY = 'stage'

const WORDS = [
  'Draft', 'Review', 'Migrate', 'Index', 'Refactor', 'Document', 'Triage', 'Estimate', 'Prototype', 'Verify',
  'Reconcile', 'Archive', 'Publish', 'Profile', 'Stabilize', 'Schedule',
] as const
const AREAS = ['billing export', 'onboarding flow', 'search index', 'agent roster', 'weekly digest', 'permission audit', 'release notes', 'import wizard'] as const

/** Seeded generator (mulberry32) so every sample and every machine builds identical records. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

/** Props both view renderers receive, minus the translator and callbacks the harness owns. */
export type SyntheticData = Pick<SpaceViewOwnerProps, 'properties' | 'rows' | 'values'>

/**
 * Build the fixed database: titles of varied length, six stages with a skewed distribution, and a quarter of the
 * workflow status values set, as an active team database looks.
 * @returns properties, rows in tree order, and stored cell values.
 */
export function syntheticData(): SyntheticData {
  const random = seeded(20261109)
  const rows: SpaceViewRow[] = []
  const values: SyntheticData['values'] = []
  let parent = ''
  for (let index = 0; index < RECORD_COUNT; index += 1) {
    const subtask = index % SUBTASK_EVERY !== 0
    const id = `p${String(index).padStart(4, '0')}`
    if (!subtask) parent = id
    const title = `${WORDS[Math.floor(random() * WORDS.length)]} ${AREAS[Math.floor(random() * AREAS.length)]} ${index}`
    rows.push({
      id, spaceId: 's', parentId: subtask ? parent : 'db', title: subtask ? `Subtask ${title}` : title,
      status: random() < 0.25 ? 'running' : null, assigneeAgentId: null, createdBy: null,
      createdAt: '', updatedAt: '', lifecycle: 'active',
    } as SpaceViewRow)
    const weight = random()
    const stage = STAGES[weight < 0.3 ? 0 : weight < 0.5 ? 1 : weight < 0.7 ? 2 : weight < 0.78 ? 3 : weight < 0.9 ? 4 : 5]
    values.push({ id: `v${index}`, pageId: id, propertyId: STAGE_PROPERTY, text: stage } as SyntheticData['values'][number])
    values.push({ id: `n${index}`, pageId: id, propertyId: 'notes', text: `note ${Math.floor(random() * 1000)}` } as SyntheticData['values'][number])
  }
  return {
    properties: [
      { id: STAGE_PROPERTY, name: 'Stage', type: 'select' },
      { id: 'notes', name: 'Notes', type: 'text' },
    ],
    rows,
    values,
  }
}

/** Property ids of the Gantt benchmark database. */
export const GANTT_PROPERTIES = { start: 'start', due: 'due', dependencies: 'deps' } as const
/** Calendar day of the first Gantt bar, as `YYYY-MM-DD`. */
const GANTT_FIRST_DAY = Date.UTC(2026, 0, 1) / 86_400_000

function dayText(day: number): string {
  const date = new Date(day * 86_400_000)
  return `${String(date.getUTCFullYear())}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

/**
 * Build the fixed Gantt database: 2,000 dated rows spread over about eight months with durations of two to ten days,
 * and a finish-to-start dependency on the previous row for two of every three rows, plus a dependency on an arbitrary
 * earlier row for every third row so that links cross the viewport.
 * @returns properties, rows, and stored date and dependency cells. Dependencies only point at earlier rows, so the graph has no cycle.
 */
export function syntheticGanttData(): SyntheticData {
  const rows: SpaceViewRow[] = []
  const values: SyntheticData['values'] = []
  for (let index = 0; index < RECORD_COUNT; index += 1) {
    const id = `g${String(index).padStart(4, '0')}`
    rows.push({
      id, spaceId: 's', parentId: 'db', title: `Task ${String(index)}`, status: null, assigneeAgentId: null, createdBy: null,
      createdAt: '', updatedAt: '', lifecycle: 'active',
    } as SpaceViewRow)
    const start = GANTT_FIRST_DAY + (index * 7) % 240
    const due = start + 1 + (index % 9)
    const blocker = index % 3 === 0 ? (index * 37) % Math.max(index, 1) : index - 1
    values.push({ id: `s${index}`, pageId: id, propertyId: GANTT_PROPERTIES.start, text: dayText(start) } as SyntheticData['values'][number])
    values.push({ id: `d${index}`, pageId: id, propertyId: GANTT_PROPERTIES.due, text: dayText(due) } as SyntheticData['values'][number])
    if (index > 0) values.push({ id: `b${index}`, pageId: id, propertyId: GANTT_PROPERTIES.dependencies, text: `g${String(blocker).padStart(4, '0')}` } as SyntheticData['values'][number])
  }
  return {
    properties: [
      { id: GANTT_PROPERTIES.start, name: 'Start', type: 'date' },
      { id: GANTT_PROPERTIES.due, name: 'Due', type: 'date' },
      { id: GANTT_PROPERTIES.dependencies, name: 'Blocked by', type: 'relation' },
    ],
    rows,
    values,
  }
}
