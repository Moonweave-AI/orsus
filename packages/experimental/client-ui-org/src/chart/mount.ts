/** Source-safe organization-chart browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-resident/client'
import { PANEL_ID as WORKFORCE_PANEL_ID, RESIDENTS_PANEL_ID } from '../workforce/mount.ts'
import { loadCapabilityOptions } from '../workforce/capability-options.ts'
import { NS as WORKFORCE_NS } from '../workforce/locales.ts'
import type { WorkforcePort } from '../workforce/port.ts'
import { RequisitionForm } from '../workforce/RequisitionsTab.tsx'
import { OrgSpaceLinks } from './OrgSpaceLinks.tsx'
import type { OrgChartPort } from './port.ts'
import type { OrgChartInjected } from './OrgChart.tsx'
import { createElement } from 'react'
import { MemberChart } from './member-chart.ts'
import { OrgChartIcon } from './OrgChartIcon.tsx'
import type { OrgRoleReveal } from './navigation.ts'
import { en, NS, zh, type OrgChartKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Organization chart copy. */
    'org-chart': OrgChartKey
  }
  interface SlotMap {
    /** Organization governance summaries shown below the topology. */
    'org.governance': {
      kind: 'single'
      scope: 'root'
      owner: { readonly circleId?: string | undefined }
    }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /**
     * Select the organization chart and reveal a visible assignment.
     * @param target - role id or resident whose assignment should open.
     */
    uiRevealOrgRole(target: OrgRoleReveal): void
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
  let revealTarget: OrgRoleReveal | undefined
  const restoreProfile = () => {
    const id = restoreResidentId
    restoreResidentId = undefined
    return id
  }
  const restoreRole = () => {
    const target = revealTarget
    revealTarget = undefined
    return target
  }
  ctx.effect(() => ctx.provide('uiRevealOrgRole', (target) => {
    const layout = ctx.get('layout')
    if (layout === undefined) return
    revealTarget = target
    layout.selectPanel(PANEL_ID)
  }), 'client-ui-org: reveal organization assignment')
  const injected = () => {
    const layout = ctx.get('layout')
    const workspace = ctx.get('uiWorkspace')
    const workforce = ctx.get('remote.workforcePage') as WorkforcePort | undefined
    const fromResident = (residentId: string) => layout === undefined ? undefined : {
      id: `${PANEL_ID}:${residentId}`,
      label: t('panel'),
      restore: () => { restoreResidentId = residentId; layout.selectPanel(PANEL_ID) },
    }
    return {
      port: ctx.get('remote.orgChart') as OrgChartPort,
      restoreProfile,
      restoreRole,
      memberAccess: ctx.uiSpaceMemberAccess,
      openRequisitions: layout === undefined ? undefined : (role: Parameters<ClientContext['uiHireAgent']>[0]) => {
        if (ctx.get('uiHireAgent')?.(role) !== true) layout.selectPanel(WORKFORCE_PANEL_ID)
      },
      renderQuickSetup: workforce === undefined ? undefined : ((
        circles, close,
      ) => createElement(RequisitionForm, {
        port: workforce, t: ctx.locale.bind(WORKFORCE_NS), circles, onCancel: close,
        loadCapabilities: signal => loadCapabilityOptions(ctx, signal),
        onDone: () => { close(); layout?.selectPanel(WORKFORCE_PANEL_ID) },
        openConversation: workspace === undefined ? undefined : () => {
          if (ctx.get('uiHireAgent')?.() === true) close()
        },
      })) satisfies NonNullable<OrgChartInjected['renderQuickSetup']>,
      openSession: workspace === undefined ? undefined : (id: string, residentId: string) => {
        const source = fromResident(residentId)
        workspace.openSession(id as Parameters<typeof workspace.openSession>[0], source === undefined ? undefined : { source })
      },
      openDraft: workspace === undefined ? undefined : (prompt: string, presetId: string, residentId: string) => {
        const source = fromResident(residentId)
        ctx.get('uiOpenResidentCharterDraft')?.({ prompt, presetId, residentId, source })
      },
    }
  }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: injected,
    children: {
      'resident.profile': { kind: 'single', scope: 'root' },
      'org.governance': { kind: 'single', scope: 'root' },
      'org.templates': { kind: 'single', scope: 'root' },
    },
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
