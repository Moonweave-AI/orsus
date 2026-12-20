/** Run one work turn and its automatic maintenance turn before the headless fixture exits. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { createUserMessage } = await loadFixtureModule('packages/llm/llm/src/index.ts') as typeof import('@moonweaveai/orsus-llm')
const { Config, TopicKey, apply: resident } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { extractionJobSchema } = await loadFixtureModule('packages/experimental/resident/src/episodes-schema.ts') as typeof import('../../../packages/experimental/resident/src/episodes-schema.ts')
const { acceptAllResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
const { createEmbeddedMemoryTestPlugin } = await import('../../../packages/experimental/resident/tests/memory-fixture.ts') as typeof import('../../../packages/experimental/resident/tests/memory-fixture.ts')
const FixtureMemory = createEmbeddedMemoryTestPlugin()

/**
 * Drive the production resident and SQLite plugins through the fixture's headless Host.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) return
    started = true
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'episode-fixture' })
    const presets = ctx.get('agentPresets')!
    await ctx.plugin(FixtureMemory, { path: ':memory:' })
    await presets.register({ id: 'episode-fixture', plugins: [] })
    const config = Config({
      episodeExtraction: { provider: agent.options.provider!, model: agent.options.model!, turnMinChars: 1 },
    })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, config)
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    const { id } = await residents.provision({
      name: 'Ada',
      charter: {
        role: { title: 'Research analyst' }, purpose: 'Track completed work.', domains: [], accountabilities: [],
        duties: [], autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [],
        presetId: 'episode-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: new Date('2026-11-08T08:00:00Z'), requestId: 'fixture-provision' })
    const work = await residents.openThread(id, TopicKey('episode-fixture'))
    const result = Promise.withResolvers<void>()
    const cancel = () => result.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const stop = ctx.on('domain/changed', ({ domain, table, operation, value }) => {
      if (domain !== 'resident' || table !== 'episode_extraction_jobs' || operation !== 'put') return
      const job = extractionJobSchema.parse(value)
      if (job.state === 'complete') result.resolve()
      if (job.state === 'failed') result.reject(new Error(`Episode extraction failed: ${job.code}`))
    })
    try {
      const source = { kind: 'user' as const, rpcId: 'fixture-owner-entry', ownerEntry: true }
      work.followup(createUserMessage({
        source, content: [{ type: 'text', text: 'Record the sample for Ada.' }],
      }))
      await result.promise
      const { items } = await ctx.get('memory')!.listCurrent(id, { limit: 10 })
      const fact = items[0]
      if (fact?.statement !== 'Ada recorded the sample.' || fact.entity !== 'Ada' || fact.predicate !== 'sample-status') {
        throw new Error('The source-backed episode fact is missing.')
      }
      const { sourceObservations } = await ctx.get('memoryEngine')!.getBitemporalHistory(id, fact.id)
      const original = sourceObservations[0]
      if (sourceObservations.length !== 1 || original?.sessionId !== work.id || original.speakerRole !== 'user'
        || original.content !== 'Record the sample for Ada.') {
        throw new Error('The source-backed episode fact did not cite the original work event.')
      }
    } finally {
      stop()
      signal.removeEventListener('abort', cancel)
    }
  })
}
