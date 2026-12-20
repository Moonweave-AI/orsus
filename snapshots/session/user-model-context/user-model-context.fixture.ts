/** Inject the owner's verified user model items into the first request of the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createFakeClock } = await loadFixtureModule('packages/test-support/agent-loop-testkit/src/index.ts') as typeof import('@moonweaveai/orsus-agent-loop-testkit')
const { ResidentId } = await loadFixtureModule('packages/experimental/memory/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-memory')
const { InMemoryMemory } = await import('../../../packages/experimental/memory/tests/in-memory-memory.ts') as typeof import('../../../packages/experimental/memory/tests/in-memory-memory.ts')
const UserModel = await loadFixtureModule('packages/experimental/user-model/src/index.ts') as typeof import('../../../packages/experimental/user-model/src/index.ts')
const NOW = new Date('2026-12-04T09:00:00Z')
const ada = ResidentId('ada')

/** Memory provider on the fixture clock. */
class FixtureMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => NOW)
  }
}

/**
 * Store stated and inferred items, confirm one routine, and queue the context before the first prompt wakes the agent.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/created', async ({ agent }) => {
    if (started) return
    started = true
    await ctx.plugin(FixtureMemory)
    await ctx.plugin(UserModel.createUserModelPlugin({ clock: createFakeClock(NOW) }), UserModel.Config({}))
    const model = ctx.get('userModel')!
    const owner = { kind: 'human', principal: 'fixture-owner' } as const
    const source = { session: agent.session.id, seq: 0 }
    await model.setPreference({ resident: ada, key: 'language', value: 'Reply in Chinese.', statedBy: owner, source })
    await model.setBoundary({
      resident: ada, key: 'quiet-night', rule: { kind: 'hours', windows: [{ start: '22:00', end: '07:00' }], timeZone: 'Asia/Shanghai' },
      reason: 'sleep', statedBy: owner, source,
    })
    await model.setBoundary({ resident: ada, key: 'private-topics', rule: { kind: 'topics', topics: ['finance', 'health'] }, statedBy: owner, source })
    const run = await model.inferRoutine({ resident: ada, key: 'morning-run', category: 'exercise', origin: 'activity', description: 'Runs at 06:30.', source })
    await model.confirm({ resident: ada, item: run.id, actor: owner })
    await model.inferRoutine({ resident: ada, key: 'late-lunch', category: 'meals', origin: 'calendar', description: 'Lunch after 14:00.', source })
    await model.inject(agent, { resident: ada, stage: 'planning' })
  })
}
