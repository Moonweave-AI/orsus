/** Run one resident heartbeat tick in its thread through the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import AgentPresets from '@moonweaveai/cantilune-agent-preset-registry'
import { Config as DutyConfig, createDutyPlugin } from '../../../packages/experimental/duty/src/index.ts'
import { Config as HeartbeatConfig, createHeartbeatPlugin } from '../../../packages/experimental/heartbeat/src/index.ts'
import { Config as ResidentConfig, DutyId, ResidentId, apply as resident } from '../../../packages/experimental/resident/src/index.ts'
import { acceptAllResolver } from '../../../packages/experimental/resident/tests/charter-fixtures.ts'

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
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'heartbeat-tick-fixture' })
    await ctx.get('agentPresets')!.register({ id: 'heartbeat-tick-fixture', plugins: [] })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, ResidentConfig({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    await residents.provision({
      id: ResidentId('ada'),
      name: 'Ada',
      charter: {
        role: { title: 'Release writer' }, purpose: 'Keep release notes current.', domains: [], accountabilities: [],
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
        heartbeat: { intervalMinutes: 30, jitterMinutes: 0, checklist: ['Look for urgent mail'] },
        presetId: 'heartbeat-tick-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    await ctx.plugin(createHeartbeatPlugin({ clock, random: () => 0 }), HeartbeatConfig({}))
    ctx.get('heartbeat')!.registerAgenda('check', {
      name: 'inbox',
      collect: () => Promise.resolve([{ kind: 'mail', summary: '2 unread mails', ref: 'inbox:ada' }]),
    })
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
