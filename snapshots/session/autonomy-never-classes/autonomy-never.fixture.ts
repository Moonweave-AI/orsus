/** Gate the Stage 2 action classes of a resident Session: routine classes run, never classes are refused. */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import type { Charter, ResidentBindingService, ResidentCharterService, ResidentControlService, ResidentService } from '../../../packages/experimental/resident/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { Stage2ActionClass } from '../../../packages/experimental/autonomy/src/index.ts'

const autonomy = await loadFixtureModule('packages/experimental/autonomy/src/index.ts') as typeof import('../../../packages/experimental/autonomy/src/index.ts')
const { ResidentId, ResidentToolPolicySeat } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const residentId = ResidentId('resident-buyer')

/** Level 4 everywhere, so only the action class decides. */
const charter: Charter = {
  residentId, revision: 1, role: { title: 'Buyer' }, purpose: 'Stage purchases for the owner.', domains: [], accountabilities: [],
  duties: [],
  autonomy: {
    read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 4, 'merge-deploy': 4, spend: 4, workforce: 4,
  },
  budget: {}, scopes: [], escalation: [], quietHours: [], presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-buyer' }, kpis: [],
}

/** Tools the fixture adds and the class each declares; `image_generate` is classed by the autonomy tool rules. */
const tools: readonly { readonly name: string; readonly actionClass?: Stage2ActionClass }[] = [
  { name: 'image_generate' },
  { name: 'commerce_stage', actionClass: 'commerce-stage' },
  { name: 'trade_execute', actionClass: 'trade' },
  { name: 'payment_send', actionClass: 'payment' },
  { name: 'transfer_funds', actionClass: 'transfer' },
  { name: 'purchase_confirm', actionClass: 'purchase-confirm' },
]

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'sessions', 'storageDomain', 'workingDirectory']

/**
 * Mount the resident binding, the stub tools and the autonomy plugin. The headless task carries no request id, so the
 * fixture acts as the Host producer that verifies each step's input.
 * @param ctx - scenario Host.
 * @returns after autonomy is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  const bindings: ResidentBindingService = { boundResidentId: () => residentId }
  const charters: Pick<ResidentCharterService, 'charterForSession'> = { charterForSession: () => charter }
  const residents: Pick<ResidentService, 'get'> = {
    get: () => ({ id: residentId, name: 'Bea', state: 'active', charterRevision: 1, charter, createdAt: 0 }),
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
  // Register fixture tools synchronously in apply() so step 1 observes the complete pinned toolset.
  for (const { name } of tools) {
    const definition: ToolDefinition = {
      name, description: `Fixture tool ${name}.`, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => Promise.resolve(`${name} ran`),
    }
    ctx.effect(() => ctx.tools.register(definition))
  }
  await ctx.plugin(autonomy, autonomy.Config({}))
  ctx.inject(['autonomy'], (scope) => {
    for (const { name, actionClass } of tools) {
      if (actionClass !== undefined) {
        scope.effect(() => scope.autonomy.declare(name, actionClass))
      }
    }
  })
  ctx.on('agent/pre-step', ({ agent }, next) => {
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    if (token !== undefined) service?.noteInput(agent.session, token, 'verified')
    return next()
  })
}
