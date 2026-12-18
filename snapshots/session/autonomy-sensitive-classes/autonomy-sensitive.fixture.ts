/** Gate the sensitive Stage 2 action classes of a resident Session: each call waits for a human decision in the inbox. */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import * as humanInbox from '../../../packages/experimental/human-inbox/src/index.ts'
import * as autonomy from '../../../packages/experimental/autonomy/src/index.ts'
import type { Stage2ActionClass } from '../../../packages/experimental/autonomy/src/index.ts'
import {
  AUTONOMY_VECTORS, ResidentId, ResidentToolPolicySeat, type Charter, type ResidentBindingService, type ResidentCharterService,
  type ResidentControlService, type ResidentService,
} from '../../../packages/experimental/resident/src/index.ts'

const residentId = ResidentId('resident-operator')
const owner = 'fixture-owner'

/** Auto autonomy ("Approve for me"): Full access would run every sensitive class without asking. */
const charter: Charter = {
  residentId, revision: 1, role: { title: 'Operator' }, purpose: 'Operate the owner\'s environments.', domains: [],
  accountabilities: [], duties: [],
  autonomy: { ...AUTONOMY_VECTORS.auto },
  budget: {}, scopes: [], escalation: [{ kind: 'human', principal: owner }], quietHours: [], presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-operator' }, kpis: [],
}

/**
 * Fixture tools; `environment` and `capability_request` and `campaign` are classed by the autonomy tool rules.
 * `image_generate` attests a write like the shipped media tool; its routine `media-generate` class counts as spend,
 * which Auto autonomy holds at level 2, so it asks as well.
 */
const tools: readonly { readonly name: string; readonly actionClass?: Stage2ActionClass; readonly attested?: true }[] = [
  { name: 'environment' },
  { name: 'environment_destroy', actionClass: 'environment-destroy' },
  { name: 'egress_policy', actionClass: 'egress-widen' },
  { name: 'capability_request' },
  { name: 'calendar_accept', actionClass: 'calendar-accept' },
  { name: 'campaign' },
  { name: 'deploy_release', actionClass: 'deploy' },
  { name: 'hardware_flash', actionClass: 'hardware-flash' },
  { name: 'external_send', actionClass: 'external-send' },
  { name: 'image_generate', attested: true },
]

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'sessions', 'storageDomain', 'workingDirectory', 'approval']

/**
 * Mount the resident binding, the stub tools, the inbox and the autonomy plugin; the owner approves every ask.
 * The snapshot runs under the workspace-write preset, whose approval policy lets the owner answer through the inbox.
 * @param ctx - scenario Host.
 * @returns after autonomy is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  // Registered before the plugins mount, so the first model request already lists every fixture tool.
  for (const { name, attested } of tools) {
    const definition: ToolDefinition = {
      name, description: `Fixture tool ${name}.`, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => Promise.resolve(`${name} ran`),
    }
    ctx.effect(function* () {
      yield ctx.tools.register(definition)
      if (attested === true) yield ctx.tools.attestEffect(definition, { plugin: 'autonomy-sensitive-fixture', effect: 'write' })
    })
  }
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
  ctx.inject(['autonomy', 'humanInbox'], (scope) => {
    scope.effect(function* () {
      yield scope.humanInbox.onChange((change) => {
        if (change.type === 'posted' && change.item.kind === 'approval') {
          void scope.humanInbox.decide(change.item.id, 'approved', { kind: 'human', principal: owner })
        }
      })
    })
    for (const { name, actionClass } of tools) {
      if (actionClass !== undefined) scope.effect(function* () { yield scope.autonomy.declare(name, actionClass) })
    }
  })
  ctx.on('agent/pre-step', ({ agent }, next) => {
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    if (token !== undefined) service?.noteInput(agent.session, token, 'verified')
    return next()
  })
}
