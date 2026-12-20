/** Run one classification in the production daily Resident triage Session. */

import type { Context } from '@moonweaveai/cordis'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createFakeClock } = await loadFixtureModule('packages/test-support/agent-loop-testkit/src/index.ts') as typeof import('@moonweaveai/orsus-agent-loop-testkit')
const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { Config: DutyConfig, createDutyPlugin, TriggerEventId } = await loadFixtureModule('packages/experimental/duty/src/index.ts') as typeof import('../../../packages/experimental/duty/src/index.ts')
const { Config: ResidentConfig, DutyId, apply: resident } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { acceptAllResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
/**
 * Deliver the fixture event through Duty while the headless turn stops.
 * @param ctx - the scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent }) => {
    if (started) return
    started = true
    const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'default' })
    await ctx.get('agentPresets')!.register({ id: 'default', plugins: [] })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, ResidentConfig({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    const { id } = await residents.provision({
      name: 'Ada',
      charter: {
        role: { title: 'Telemetry analyst' }, purpose: 'Read telemetry alerts.', domains: [], accountabilities: [],
        duties: [{
          id: DutyId('watch-telemetry'), kind: 'watch', triggers: [{ kind: 'feed', config: {} }],
          procedure: 'Read telemetry alerts.', output: 'memory-only', autonomy: 1,
          topicKey: { template: 'telemetry' }, cooldownMs: 0, maxActivationsPerDay: 1,
        }],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [], kpis: [],
        presetId: 'default', personaPage: { spaceId: 'research', pageId: 'persona-ada' },
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    const duties = ctx.get('duties')!
    const outcome = await duties.deliver({
      id: TriggerEventId('telemetry-alert-42'), kind: 'feed',
      origin: { source: 'telemetry-feed' }, trust: 'untrusted', dedupeKey: 'alert-42', occurredAt: clock.now(),
      payload: [{ type: 'text', text: 'A duplicate reading arrived.' }], targets: [id],
    })
    const [ledger] = await duties.ledger(id)
    if (outcome.decision !== 'dropped' || outcome.reason !== 'triage-noop' || ledger?.triageRef === undefined) {
      throw new Error('The daily triage Session did not classify and log the fixture event.')
    }
  })
}
