/** Run one resident heartbeat tick whose learn agenda carries a literature digest, through the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createFakeClock } = await loadFixtureModule('packages/test-support/agent-loop-testkit/src/index.ts') as typeof import('@moonweaveai/orsus-agent-loop-testkit')
const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { Config: DutyConfig, createDutyPlugin } = await loadFixtureModule('packages/experimental/duty/src/index.ts') as typeof import('../../../packages/experimental/duty/src/index.ts')
const { Config: HeartbeatConfig, createHeartbeatPlugin } = await loadFixtureModule('packages/experimental/heartbeat/src/index.ts') as typeof import('../../../packages/experimental/heartbeat/src/index.ts')
const { Config: ResidentConfig, DutyId, ResidentId, apply: resident } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { acceptAllResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
const { createLiteraturePlugin } = await loadFixtureModule('packages/experimental/scholar/src/literature.ts') as typeof import('../../../packages/experimental/scholar/src/literature.ts')
const { ScholarFake, WebFake, interventionFake, scholarPapers, userModelFake } = await import('../../../packages/experimental/scholar/tests/support/literature-harness.ts') as typeof import('../../../packages/experimental/scholar/tests/support/literature-harness.ts')
/**
 * Run one heartbeat tick before the scenario Host exits.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) return
    started = true
    const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'literature-watch-digest-fixture' })
    await ctx.get('agentPresets')!.register({ id: 'literature-watch-digest-fixture', plugins: [] })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, ResidentConfig({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    await residents.provision({
      id: ResidentId('ada'),
      name: 'Ada',
      charter: {
        role: { title: 'Research assistant' }, purpose: 'Keep up with the sparse attention literature.', domains: [], accountabilities: [],
        duties: [{
          id: DutyId('heartbeat'), kind: 'routine', triggers: [{ kind: 'heartbeat', config: {} }],
          procedure: 'Run the heartbeat checklist.', output: 'memory-only', autonomy: 1,
          topicKey: { template: '{topicHint}' }, cooldownMs: 0, maxActivationsPerDay: 0,
        }],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyCostLimitUsd: 10 }, scopes: [], escalation: [], quietHours: [],
        heartbeat: { intervalMinutes: 30, jitterMinutes: 0, checklist: ['Read the literature digest'] },
        presetId: 'literature-watch-digest-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    await ctx.plugin(createHeartbeatPlugin({ clock, random: () => 0 }), HeartbeatConfig({}))
    // Recorded arXiv listing, interest-only scoring below the notify threshold: every paper lands in the digest.
    // Indexing is off, so the evidence ledger (whose tools would change the tool schemas) stays unmounted.
    ctx.provide('evidence', {} as never)
    const scholar = new ScholarFake()
    scholar.search$ = { arxiv: scholarPapers()['arxiv'] ?? [] }
    ctx.provide('scholar', scholar.service as never)
    ctx.provide('intervention', interventionFake() as never)
    ctx.provide('userModel', userModelFake({ 'interest.attention': 'sparse attention long context routing' }) as never)
    ctx.provide('workspaceDomain', {} as never)
    if (ctx.get('web') === undefined) ctx.provide('web', new WebFake().service as never)
    const plugin = createLiteraturePlugin({ clock })
    await ctx.plugin(plugin, plugin.Config({
      spaceId: 'research', owner: 'fixture-owner', notifyThreshold: 1, digestMinPapers: 1, indexNotified: false,
      watches: [{ resident: 'ada', kind: 'arxiv', categories: ['cs.LG'] }],
    }))
    const stopped = Promise.withResolvers<void>()
    const cancel = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const stop = ctx.on('session/event', (_session, event) => {
      if (event.type === 'heartbeat/tick') stopped.resolve()
    })
    try {
      await clock.advance(30 * 60_000)
      await stopped.promise
    } finally {
      stop()
      signal.removeEventListener('abort', cancel)
    }
  })
}
