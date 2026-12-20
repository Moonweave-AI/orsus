/** Gate the sensitive Stage 2 action classes of a resident Session: each call waits for a human decision in the inbox. */

import type { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import type { Charter, ResidentBindingService, ResidentCharterService, ResidentControlService, ResidentService } from '../../../packages/experimental/resident/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { Stage2ActionClass } from '../../../packages/experimental/autonomy/src/index.ts'

const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const humanInbox = await loadFixtureModule('packages/experimental/human-inbox/src/index.ts') as typeof import('../../../packages/experimental/human-inbox/src/index.ts')
const autonomy = await loadFixtureModule('packages/experimental/autonomy/src/index.ts') as typeof import('../../../packages/experimental/autonomy/src/index.ts')
const { ResidentId, ResidentToolPolicySeat } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const residentId = ResidentId('resident-operator')
const owner = 'fixture-owner'

/** Level 4 everywhere, so only the action class asks. */
const charter: Charter = {
  residentId, revision: 1, role: { title: 'Operator' }, purpose: 'Operate the owner\'s environments.', domains: [],
  accountabilities: [], duties: [],
  autonomy: {
    read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 4,
    'external-send': 4, 'merge-deploy': 4, spend: 4, workforce: 4,
  },
  budget: {}, scopes: [], escalation: [{ kind: 'human', principal: owner }], quietHours: [], presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-operator' }, kpis: [],
}

/** Fixture tools; `environment` and `capability_request` and `campaign` are classed by the autonomy tool rules. */
const tools: readonly { readonly name: string; readonly actionClass?: Stage2ActionClass }[] = [
  { name: 'environment' },
  { name: 'environment_destroy', actionClass: 'environment-destroy' },
  { name: 'egress_policy', actionClass: 'egress-widen' },
  { name: 'capability_request' },
  { name: 'calendar_accept', actionClass: 'calendar-accept' },
  { name: 'campaign' },
  { name: 'deploy_release', actionClass: 'deploy' },
  { name: 'hardware_flash', actionClass: 'hardware-flash' },
  { name: 'external_send', actionClass: 'external-send' },
  { name: 'image_generate' },
]

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'sessions', 'storageDomain', 'workingDirectory', 'approval']

/**
 * Mount the resident binding, the stub tools, the inbox and the autonomy plugin; the owner approves every ask.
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
  // Register fixture tools synchronously in apply() so step 1 observes the complete pinned toolset.
  for (const { name } of tools) {
    const definition: ToolDefinition = {
      name, description: `Fixture tool ${name}.`, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value as string }] },
      execute: () => Promise.resolve(`${name} ran`),
    }
    ctx.effect(() => ctx.tools.register(definition))
  }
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
      if (actionClass !== undefined) {
        scope.effect(() => scope.autonomy.declare(name, actionClass))
      }
    }
  })
  let asking = false
  ctx.on('agent/pre-step', ({ agent }, next) => {
    // The headless profile never asks; this Session lets the owner answer through the inbox.
    if (!asking) {
      asking = true
      setApprovalPolicy(agent.session, 'ask')
    }
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    if (token !== undefined) service?.noteInput(agent.session, token, 'verified')
    return next()
  })
}
