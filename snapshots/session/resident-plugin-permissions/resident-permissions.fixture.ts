/** Bind the replayed Session to a read-only resident under the real autonomy policy and shipped file tools. */

import type { Context } from '@moonweaveai/cordis'
import type { Charter, ResidentBindingService, ResidentCharterService, ResidentControlService, ResidentService } from '../../../packages/experimental/resident/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const autonomy = await loadFixtureModule('packages/experimental/autonomy/src/index.ts') as typeof import('../../../packages/experimental/autonomy/src/index.ts')
const { ResidentId, ResidentToolPolicySeat } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const residentId = ResidentId('resident-reader')

/** A charter stored without a plugin permission map, so every plugin is read-only. */
const charter: Charter = {
  residentId, revision: 1, role: { title: 'Report reader' }, purpose: 'Check reports.', domains: [], accountabilities: [],
  duties: [],
  autonomy: {
    read: 4, 'write-domain': 4, task: 4, 'message-agent': 2, 'message-human': 1,
    'external-send': 2, 'merge-deploy': 0, spend: 0, workforce: 0,
  },
  budget: {}, scopes: [], escalation: [], quietHours: [], presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-reader' }, kpis: [],
}

/** Services supplied by the shipped headless profile. */
export const inject = ['tools', 'sessions', 'storageDomain', 'workingDirectory']

/**
 * Mount fixed resident ownership and authority, then the autonomy plugin. The headless task carries no
 * request id, so the fixture acts as the Host producer that verifies each step's input.
 * @param ctx - scenario Host.
 * @returns after autonomy is mounted.
 */
export async function apply(ctx: Context): Promise<void> {
  const bindings: ResidentBindingService = { boundResidentId: () => residentId }
  const charters: Pick<ResidentCharterService, 'charterForSession'> = { charterForSession: () => charter }
  const residents: Pick<ResidentService, 'get'> = {
    get: () => ({ id: residentId, name: 'Rae', state: 'active', charterRevision: 1, charter, createdAt: 0 }),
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
  await ctx.plugin(autonomy, autonomy.Config({}))
  ctx.on('agent/pre-step', ({ agent }, next) => {
    const service = ctx.get('autonomy')
    const token = service?.turnToken(agent.session)
    if (token !== undefined) service?.noteInput(agent.session, token, 'verified')
    return next()
  })
}
