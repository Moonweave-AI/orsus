/** Tests for ObjectivesService.onChange firing on create, update (including linked projects), and remove. */

import { afterEach, describe, expect, it } from 'vitest'
import { LinkedProjectId, type ObjectiveChange } from '../src/index.ts'
import { ada, boot, contexts, PERIOD } from './harness.ts'

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

describe('ObjectivesService.onChange', () => {
  it('emits created, updated (with previous/next projects), and removed events and stops after unsubscribe', async () => {
    const h = await boot()
    const events: ObjectiveChange[] = []
    const stop = h.objectives.onChange((change) => { events.push(change) })

    const projA = LinkedProjectId('proj-alpha')
    const projB = LinkedProjectId('proj-beta')

    const created = await h.objectives.createObjective({
      title: 'Launch v2',
      owner: ada,
      period: PERIOD,
      projects: [projA],
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'created',
      objective: { id: created.id, projects: [projA] },
    })

    await h.objectives.updateObjective(created.id, { projects: [projB] })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({
      type: 'updated',
      before: { id: created.id, projects: [projA] },
      after: { id: created.id, projects: [projB] },
    })

    await h.objectives.removeObjective(created.id)
    expect(events).toHaveLength(3)
    expect(events[2]).toMatchObject({
      type: 'removed',
      objective: { id: created.id, projects: [projB] },
    })

    stop()
    await h.objectives.createObjective({ title: 'After Stop', owner: ada, period: PERIOD })
    expect(events).toHaveLength(3)
  })
})
