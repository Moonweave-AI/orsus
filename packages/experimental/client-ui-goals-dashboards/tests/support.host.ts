/** Objective tree fixture served by the Host controller tests. */
import type { ObjectiveNode } from '@moonweaveai/cantilune-experimental-objectives'
import { KeyResultId, ObjectiveId } from '@moonweaveai/cantilune-experimental-objectives'

export function hostNode(): ObjectiveNode {
  const id = ObjectiveId('objective')
  const owner = { kind: 'human' as const, principal: 'owner' as never }
  return {
    objective: {
      id, title: 'Grow adoption', owner, state: 'active',
      period: { startsAt: 0, endsAt: 10 }, createdAt: 0, updatedAt: 0,
    },
    progress: 0.5,
    keyResults: [{
      id: KeyResultId('kr'), title: 'Adoption', target: { kind: 'number', start: 0, goal: 100, unit: 'people' },
      current: 50, state: 'ok', progress: 0.5, objectiveId: id, weight: 1, binding: { kind: 'manual' }, setBy: owner,
      history: [{ at: 1, value: 0, state: 'ok', by: 'binding' }, { at: 2, value: 50, state: 'ok', by: 'binding' }],
      createdAt: 0, updatedAt: 0, lastChange: { at: 2, by: 'binding' },
    }],
    children: [],
  }
}
