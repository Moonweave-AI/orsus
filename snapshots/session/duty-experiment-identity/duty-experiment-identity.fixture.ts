/** Alternate two charter versions across queued duty triggers through the shipped headless Host. */

import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import AgentPresets from '@moonweaveai/dsh-agent-preset-registry'
import { Config as DutyConfig, createDutyPlugin, TriggerEventId, type TriggerEvent } from '../../../packages/experimental/duty/src/index.ts'
import { Config as ResidentConfig, DutyId, apply as resident, residentIdentityFields } from '../../../packages/experimental/resident/src/index.ts'
import { TopicKey } from '../../../packages/experimental/resident/src/types.ts'
import { acceptAllResolver } from '../../../packages/experimental/resident/tests/charter-fixtures.ts'
import { experimentAdmissionHook } from '../../../packages/experimental/workforce/src/experiments-admission.ts'

const VERSIONS = [
  { variant: 'a', purpose: 'Triage telemetry alerts first.' },
  { variant: 'b', purpose: 'Summarize telemetry alerts first.' },
] as const

/**
 * Admit three duty triggers back to back. The trial hook amends the charter to the next version before each
 * trigger is queued, so a queued message must render its own version rather than the live charter.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) return
    started = true
    const clock = createFakeClock(new Date('2026-11-08T09:00:00Z'))
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: 'duty-experiment-fixture' })
    await ctx.get('agentPresets')!.register({ id: 'duty-experiment-fixture', plugins: [] })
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
          topicKey: { template: 'telemetry' }, cooldownMs: 0, maxActivationsPerDay: 10,
        }],
        autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: { dailyTokenLimit: 1000 }, scopes: [], escalation: [], quietHours: [{ cron: '0 3 * * *', durationMinutes: 1 }],
        presetId: 'duty-experiment-fixture', personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, { kind: 'human', principal: 'fixture-owner', at: clock.now(), requestId: 'fixture-provision' })
    await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: `${agent.options.provider!}/${agent.options.model!}` }))
    const duties = ctx.get('duties')!
    duties.setTriageHandler(candidates => Promise.resolve(candidates.map(({ event, dutyId }) => ({
      eventId: event.id, dutyId, act: true,
    }))))
    const assigned = new Set<string>()
    duties.beforeDelivery(experimentAdmissionHook({
      async noteTrigger(trigger) {
        const version = VERSIONS[assigned.size % 2]!
        assigned.add(trigger.triggerId)
        const current = residents.get(trigger.residentId)!
        const amended = await residents.amendCharter(
          trigger.residentId, { purpose: version.purpose }, current.charter.revision,
        )
        const now = clock.now().getTime()
        return {
          triggerId: trigger.triggerId, variant: version.variant, at: now, appliedAt: now,
          identity: residentIdentityFields(amended),
        }
      },
    }))
    const stopped = Promise.withResolvers<void>()
    const cancel = () => stopped.reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    const worker = await residents.openThread(id, TopicKey('telemetry'))
    let released = false
    const stop = ctx.on('agent/status', ({ agent: work, status }) => {
      if (work.id === worker.id && status === 'idle' && released && !work.inbox.hasPending) stopped.resolve()
    })
    try {
      // Holding the thread in maintenance queues all three triggers before any turn claims one.
      const hold = Promise.withResolvers<void>()
      const maintenance = worker.runMaintenance(() => hold.promise)
      for (const suffix of ['1', '2', '3']) {
        const event: TriggerEvent = {
          id: TriggerEventId(`telemetry-alert-${suffix}`),
          kind: 'feed',
          origin: { source: 'telemetry-feed', ref: `alerts/${suffix}` },
          trust: 'verified',
          dedupeKey: `alert-${suffix}`,
          occurredAt: clock.now(),
          payload: [{ type: 'text', text: `Sensor ${suffix} is offline.` }],
          targets: [id],
          targetDutyId: DutyId('watch-telemetry'),
        }
        const decision = await duties.deliver(event)
        if (decision.decision !== 'activated') throw new Error(`Duty trigger ${suffix} was ${decision.decision}`)
      }
      released = true
      hold.resolve()
      await maintenance
      await stopped.promise
    } finally {
      stop()
      signal.removeEventListener('abort', cancel)
    }
  })
}
