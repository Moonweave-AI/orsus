/** Deterministic 2,000-record Space database shared by the benchmark harness page and its Node orchestration. */

import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'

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
