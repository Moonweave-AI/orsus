/** Source-safe resident profile browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-settings-general/client'
import type { UiWorkspace } from '@moonweaveai/dsh-client-ui-workspace/client'
import { AgentDrafts } from '../agent/drafts.ts'
import { ResidentProfile, type ResidentProfileInjected } from '../profile/ResidentProfile.tsx'
import { en, NS, zh, type ResidentProfileKey } from './locales.ts'
import { loadModels } from './models.ts'
import type { AllowancePort, ResidentProfilePort, ResidentRolePort } from './port.ts'
import { inject as surfaceInject, registerAgentSurfaces } from './surfaces.tsx'
import './slots.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Resident profile page copy. */
    'resident-profile': ResidentProfileKey
  }
}

/** Required browser services: slots, localized copy, and the mounted `residentProfile` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.residentProfile']

/**
 * Register the dictionaries, the profile occupants for each owning panel, and, where the frame offers a side
 * peek and Space access, the agent drawers and the `uiResidentAgents` service.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerResidentProfile(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-resident: dictionaries')
  const port = ctx.get('remote.residentProfile') as ResidentProfilePort
  const drafts = new AgentDrafts()
  const models = () => loadModels(ctx)
  const resolveText: ResidentProfileInjected['resolveText'] = text => ctx.locale.resolveText(text)
  const openModelSettings = (): void => { ctx.get('settingsNavigation')?.openSection('models') }
  const chart = () => ctx.get('remote.orgChart') as ResidentRolePort | undefined
  const roles: ResidentRolePort = {
    getChart: signal => (chart() as ResidentRolePort).getChart(signal),
    assign: (input, signal) => (chart() as ResidentRolePort).assign(input, signal),
    endAssignment: (input, signal) => (chart() as ResidentRolePort).endAssignment(input, signal),
  }
  const allowancePort = () => ctx.get('remote.autonomyAllowance') as AllowancePort | undefined
  const allowances: AllowancePort = {
    list: (request, signal) => (allowancePort() as AllowancePort).list(request, signal),
    revoke: (request, signal) => (allowancePort() as AllowancePort).revoke(request, signal),
  }
  const openSession = (id: string): void => {
    const workspace = ctx.get('uiWorkspace')
    workspace?.openSession(id as Parameters<UiWorkspace['openSession']>[0])
  }
  // Every function and object here keeps its identity, because views reread when a service changes.
  const shared = (): ResidentProfileInjected => ({
    port, drafts, loadModels: models, resolveText,
    openModelSettings: ctx.get('settingsNavigation') === undefined ? undefined : openModelSettings,
    roles: chart() === undefined ? undefined : roles,
    allowances: allowancePort() === undefined ? undefined : allowances,
    workspaceSession: ctx.get('uiWorkspace') === undefined ? undefined : openSession,
  })
  for (const name of ['resident.profile', 'resident.profile.directory'] as const) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, locale: NS, inject: shared }, ResidentProfile))
  }
  ctx.inject(surfaceInject, (surfaces) => { registerAgentSurfaces(surfaces, shared) })
}
