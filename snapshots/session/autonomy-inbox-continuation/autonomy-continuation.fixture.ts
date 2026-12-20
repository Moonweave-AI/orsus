/** Suspend a sensitive call of an unattended activation, approve it in the inbox, and run it exactly once. */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import type { Charter, ResidentBindingService, ResidentCharterService, ResidentControlService, ResidentService } from '../../../packages/experimental/resident/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const humanInbox = await loadFixtureModule('packages/experimental/human-inbox/src/index.ts') as typeof import('../../../packages/experimental/human-inbox/src/index.ts')
const autonomy = await loadFixtureModule('packages/experimental/autonomy/src/index.ts') as typeof import('../../../packages/experimental/autonomy/src/index.ts')
const { DutyId, ResidentId, ResidentToolPolicySeat } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const residentId = ResidentId('resident-ops')
const owner = 'fixture-owner'

/** Level 4 everywhere, so the unattended cap and the action class decide. */
const charter: Charter = {
  residentId, revision: 1, role: { title: 'Operator' }, purpose: 'Keep the owner\'s environment sized right.', domains: [],
  accountabilities: [], duties: [],
  autonomy: {
    read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 4, 'merge-deploy': 4, spend: 4, workforce: 4,
  },
  budget: {}, scopes: [], escalation: [{ kind: 'human', principal: owner }], quietHours: [], presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-ops' }, kpis: [],
}

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'sessions', 'storageDomain', 'workingDirectory', 'approval']

/**
 * Mount the resident binding, the `environment` stub tool, the inbox and the autonomy plugin. The Session runs as a
 * heartbeat activation, and the owner approves only the first item the activation holds.
 * @param ctx - scenario Host.
 * @returns after autonomy is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  const bindings: ResidentBindingService = { boundResidentId: () => residentId }
  const charters: Pick<ResidentCharterService, 'charterForSession'> = { charterForSession: () => charter }
  const residents: Pick<ResidentService, 'get'> = {
    get: () => ({ id: residentId, name: 'Oli', state: 'active', charterRevision: 1, charter, createdAt: 0 }),
  }
  const controls: Pick<ResidentControlService, 'verifyEditor'> = {
    verifyEditor: () => Promise.reject(new Error('This fixture has no persona editors.')),
  }
  // Provide the resident stubs in an active child fiber so `autonomy` sees them as ACTIVE and finishes mounting
  // before this fixture's `apply()` returns (Cordis hides services provided by a LOADING fiber).
  await ctx.plugin({
    name: 'autonomy-continuation-stubs',
    inject: ['tools', 'sessions'],
    apply(stubCtx: Context) {
      stubCtx.provide('residentBindings', bindings)
      stubCtx.provide('residentCharters', charters as ResidentCharterService)
      stubCtx.provide('residents', residents as ResidentService)
      stubCtx.provide('residentControls', controls as ResidentControlService)
      const seat = new ResidentToolPolicySeat(bindings, id => stubCtx.sessions.get(id))
      stubCtx.effect(function* () {
        yield stubCtx.tools.guardBody(seat.guard)
        yield seat.activate()
      })
      stubCtx.provide('residentToolPolicy', seat)
    },
  })
  await ctx.plugin(humanInbox, humanInbox.Config({}))
  await ctx.plugin(autonomy, autonomy.Config({}))
  ctx.inject(['humanInbox'], (scope) => {
    let approved = false
    scope.effect(function* () {
      yield scope.humanInbox.onChange((change) => {
        if (change.type !== 'posted' || change.item.kind !== 'approval' || approved) return
        approved = true
        void scope.humanInbox.decide(change.item.id, 'approved', { kind: 'human', principal: owner })
      })
    })
  })
  const definition: ToolDefinition = {
    name: 'environment', description: 'Fixture environment tool.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
    execute: () => Promise.resolve('environment changed'),
  }
  ctx.effect(function* () { yield ctx.tools.register(definition) })
  let bound = false
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    let markDutyTrigger = false
    if (token !== undefined && !bound) {
      bound = true
      markDutyTrigger = true
      service?.noteInput(agent.session, token, 'internal')
      service?.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    }
    const decision = await next()
    if (!markDutyTrigger || decision.kind !== 'enter') return decision
    // Mark the simulated heartbeat prompt as a duty-trigger message so isUnattendedActivation recognizes it.
    return {
      ...decision,
      messages: decision.messages.map(message =>
        message.source.kind === 'user'
          ? {
            ...message,
            source: { kind: 'duty-trigger', dutyId: DutyId('heartbeat'), eventId: 'heartbeat-1', source: 'heartbeat', trust: 'internal' },
          }
          : message),
    }
  })
}
