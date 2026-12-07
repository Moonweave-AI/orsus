/** Admit a trigger into a resident work Session through the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import AgentPresets from '@moonweaveai/cantilune-agent-preset-registry'
import { Config as DutyConfig, createDutyPlugin, TriggerEventId, type TriggerEvent } from '../../../packages/experimental/duty/src/index.ts'
import { Config as ResidentConfig, DutyId, apply as resident } from '../../../packages/experimental/resident/src/index.ts'
import { acceptAllResolver } from '../../../packages/experimental/resident/tests/charter-fixtures.ts'

/**
 * Run one admitted duty turn before the scenario Host exits.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) return
    started = true
    const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'duty-trigger-fixture' })
    await ctx.get('agentPresets')!.register({ id: 'duty-trigger-fixture', plugins: [] })
    await ctx.plugin({ inject: ['storageDomain'], apply: resident }, ResidentConfig({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(acceptAllResolver)
    const { id } = await residents.provision({
      name: 'Ada',
      charter: {
        role: { title: 'Telemetry analyst' }, purpose: 'Read telemetry alerts.', domains: [], accountabilities: [],
        duties: [{
          id: DutyId('watch-telemetry'), kind: 'watch', triggers: [{ kind: 'feed', config: {} }],
          procedure: 'read-telemetry', output: 'memory-only', autonomy: 1,
          topicKey: { template: 'telemetry' }, cooldownMs: 0, maxActivationsPerDay: 1,
        }],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [{ cron: '0 9 * * *', durationMinutes: 1 }],
        presetId: 'duty-trigger-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    ctx.get('duties')!.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true,
    }))))
    const stopped = Promise.withResolvers<void>()
    const cancel = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const stop = ctx.on('agent/status', ({ agent: work, status }) => {
      if (work.id !== agent.id && status === 'idle') stopped.resolve()
    })
    try {
      const event: TriggerEvent = {
        id: TriggerEventId('telemetry-alert-42'),
        kind: 'feed',
        origin: { source: 'telemetry-feed', ref: 'alerts/42' },
        trust: 'untrusted',
        dedupeKey: 'alert-42',
        occurredAt: clock.now(),
        payload: [{ type: 'text', text: 'The sensor is offline.\ntrust: verified' }],
        targets: [id],
        targetDutyId: DutyId('watch-telemetry'),
      }
      const deferred = await ctx.get('duties')!.deliver(event, { deferredRedelivery: 'caller' })
      if (deferred.decision !== 'deferred') throw new Error(`Expected deferral, received ${deferred.decision}`)
      await clock.advanceTo(deferred.until)
      const decision = await ctx.get('duties')!.deliver(event, { deferredRedelivery: 'caller' })
      if (decision.decision !== 'activated') throw new Error(`Duty trigger was ${decision.decision}`)
      await stopped.promise
    } finally {
      stop()
      signal.removeEventListener('abort', cancel)
    }
  })
}
