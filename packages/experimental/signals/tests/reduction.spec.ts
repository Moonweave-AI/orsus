import { afterEach, expect, it, vi } from 'vitest'
import recording from './fixtures/release-feed.json' with { type: 'json' }
import { boot, contexts, resident, watchDuty } from './harness.ts'

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

it('reduces delivered briefs on a recorded release feed including differently worded reports', async () => {
  const options = {
    config: { relevanceThreshold: 0.1 },
    residents: [resident({ id: 'ada', duties: [watchDuty('release', { entities: ['deepseek'] })] })],
  }
  const descriptions = [{
    id: 'release', kind: 'objective' as const,
    text: 'DeepSeek R1 open source reasoning models reinforcement learning release Llama Qwen code',
  }]
  const clustered = await boot(options)
  let baselineBriefs = 0
  const items = recording.items.map(item => ({ ...item, summary: item.summary.join(' ') }))
  for (const item of items) {
    const baseline = await boot(options)
    await baseline.signals.ingestFeed(item, { descriptions })
    expect(baseline.events).toHaveLength(1)
    baselineBriefs += baseline.events.length
    await clustered.signals.ingestFeed(item, { descriptions })
  }
  expect(new Set(items.map(item => item.summary)).size).toBeGreaterThan(2)
  expect(clustered.events.length).toBeGreaterThan(0)
  expect(clustered.events).toHaveLength(clustered.signals.stories().length)
  expect(1 - clustered.events.length / baselineBriefs).toBeGreaterThanOrEqual(0.7)
})
