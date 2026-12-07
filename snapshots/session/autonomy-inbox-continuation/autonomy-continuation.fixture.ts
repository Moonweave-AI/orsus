/** Suspend a sensitive call of an unattended activation, approve it in the inbox, and run it exactly once. */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/cantilune-tools'
import * as humanInbox from '../../../packages/experimental/human-inbox/src/index.ts'
import * as autonomy from '../../../packages/experimental/autonomy/src/index.ts'
import {
  DutyId, ResidentId, ResidentToolPolicySeat, type Charter, type ResidentBindingService, type ResidentCharterService,
  type ResidentControlService, type ResidentService,
} from '../../../packages/experimental/resident/src/index.ts'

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
  ctx.provide('residentBindings', bindings)
  ctx.provide('residentCharters', charters as ResidentCharterService)
  ctx.provide('residents', residents as ResidentService)
  ctx.provide('residentControls', controls as ResidentControlService)
  const seat = new ResidentToolPolicySeat(bindings, id => ctx.sessions.get(id))
  ctx.effect(function* () {
    yield ctx.tools.guardBody(seat.guard)
    yield seat.activate()
  })
  ctx.provide('residentToolPolicy', seat)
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
  ctx.on('agent/pre-step', ({ agent }, next) => {
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    if (token !== undefined && !bound) {
      bound = true
      service?.noteInput(agent.session, token, 'internal')
      service?.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    }
    return next()
  })
}
