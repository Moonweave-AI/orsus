/** Source-safe organization-chart browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { PANEL_ID as WORKFORCE_PANEL_ID, RESIDENTS_PANEL_ID } from '../workforce/mount.ts'
import { OrgSpaceLinks } from './OrgSpaceLinks.tsx'
import type { OrgChartPort } from './port.ts'
import { MemberChart } from './member-chart.ts'
import { OrgChartIcon } from './OrgChartIcon.tsx'
import { en, NS, zh, type OrgChartKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Organization chart copy. */
    'org-chart': OrgChartKey
  }
}

/** Main panel id of the organization chart. */
export const PANEL_ID = 'org-chart' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `orgChart` Remote namespace. */
export const inject = ['slots', 'locale', 'uiSpaceMemberAccess', 'remote.orgChart']

/**
 * Register the dictionary, the organization-chart main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerOrgChart(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-org: dictionaries')
  const t = ctx.locale.bind(NS)
  let restoreResidentId: string | undefined
  const restoreProfile = () => {
    const id = restoreResidentId
    restoreResidentId = undefined
    return id
  }
  const injected = () => {
    const layout = ctx.get('layout')
    const workspace = ctx.get('uiWorkspace')
    const fromResident = (residentId: string) => layout === undefined ? undefined : {
      id: `${PANEL_ID}:${residentId}`,
      label: t('panel'),
      restore: () => { restoreResidentId = residentId; layout.selectPanel(PANEL_ID) },
    }
    return {
      port: ctx.get('remote.orgChart') as OrgChartPort,
      restoreProfile,
      memberAccess: ctx.uiSpaceMemberAccess,
      openRequisitions: layout === undefined ? undefined : () => { layout.selectPanel(WORKFORCE_PANEL_ID) },
      openSession: workspace === undefined ? undefined : (id: string, residentId: string) => {
        const source = fromResident(residentId)
        workspace.openSession(id as Parameters<typeof workspace.openSession>[0], source === undefined ? undefined : { source })
      },
      openDraft: workspace === undefined ? undefined : (prompt: string, presetId: string, residentId: string) => {
        const source = fromResident(residentId)
        workspace.startSession(undefined, { prompt, agentPreset: presetId, ...(source === undefined ? {} : { source }) })
      },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: injected,
    children: { 'resident.profile': { kind: 'single', scope: 'root' } },
  }, MemberChart))
  ctx.inject(['slots', 'layout'], scope => scope.slots.inject('space.sidebar.children', () => scope.slots.register({
    name: 'space.sidebar.children', id: 'organization', order: 20, locale: NS,
    inject: () => ({
      openResidents: () => { scope.layout.selectPanel(RESIDENTS_PANEL_ID) },
      openChat: () => { scope.layout.selectPanel('space-chat' as MainPanelId) },
      hooks: { hasChat: {
        getSnapshot: () => scope.slots.entriesOfSlot('sidebar.panellist').some(entry => entry.options.id === 'space-chat'),
        subscribe: (listener: () => void) => scope.slots.subscribe('sidebar.panellist', listener),
      } },
    }),
  }, OrgSpaceLinks)))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 8, locale: NS, label: () => t('nav'),
  }, OrgChartIcon))
}
