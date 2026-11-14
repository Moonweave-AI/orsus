/** Shared Goals measurements used by Host and browser behavior tests. */
import { vi } from 'vitest'
import { KeyResultId, ObjectiveId } from '@moonweaveai/dsh-experimental-objectives'
import type { GoalsKeyResult, GoalsNode, GoalsView } from '../src/goals/types.ts'
import type { GoalsPort } from '../src/goals/port.ts'

export function result(patch: Partial<GoalsKeyResult> = {}): GoalsKeyResult {
  return {
    id: KeyResultId('kr'), title: 'Adoption', target: { kind: 'number', start: 0, goal: 100, unit: 'people' },
    current: 50, state: 'ok', progress: 0.5,
    history: [{ at: 1, value: 0, state: 'ok' }, { at: 2, value: 50, state: 'ok' }], ...patch,
  }
}

export function node(patch: Partial<GoalsNode> = {}): GoalsNode {
  return {
    id: ObjectiveId('objective'), title: 'Grow adoption', owner: { kind: 'human', principal: 'owner' as never },
    state: 'active', progress: 0.5, keyResults: [result()], children: [], ...patch,
  }
}

export function view(patch: Partial<GoalsView> = {}): GoalsView {
  return { roots: [node()], northStar: { title: 'Useful work', statement: 'Help people ship.' }, ...patch }
}

export function port() {
  return { getTree: vi.fn<GoalsPort['getTree']>(async () => ({ ok: true, value: view() })) }
}
