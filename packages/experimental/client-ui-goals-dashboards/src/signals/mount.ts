/** Source-safe signal radar browser registration. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { memberPage } from '../client/member-page.ts'
import { Signals, type SignalsInjected } from './Signals.tsx'
import { SignalsIcon } from './SignalsIcon.tsx'
import { en, NS, zh, type SignalsKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Signal radar copy. */
    signals: SignalsKey
  }
}

/** Main panel id of the signal radar. */
export const PANEL_ID = 'signals' as MainPanelId

/** Required browser services: slots, localized copy, and the mounted `signalsPage` Remote namespace. */
export const inject = ['slots', 'locale', 'remote.signalsPage', 'uiSpaceMemberAccess']

/**
 * Register the dictionary, the radar main panel, and its sidebar entry.
 * @param ctx - Client Context carrying the injected services.
 */
export function registerSignals(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'client-ui-goals-dashboards: signal radar dictionaries')
  const t = ctx.locale.bind(NS)
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Signals, () => t('error.unauthenticated'))
  const port = ctx.get('remote.signalsPage') as NonNullable<ClientContext['remote']['signalsPage']>
  const subscribeDispatches: NonNullable<SignalsInjected['subscribeDispatches']> = refresh =>
    ctx.remote.$on('space/changed', ({ reason }) => {
      if (reason === 'team-dispatch' || reason === 'run-phase' || reason === 'run-submitted') refresh()
    })
  const injected = (): SignalsInjected => ({
    port,
    subscribeDispatches,
    openTask: async (task, label, signal) => {
      const open = ctx.get('uiSpaceOpenPage')
      if (open === undefined) return false
      const { spaceId, pageId } = task
      await open(spaceId, pageId, signal)
      const layout = ctx.get('layout')
      const trail = ctx.get('navigationTrail')
      if (layout !== undefined && trail !== undefined) {
        trail.visit({ id: PANEL_ID, label: t('panel'), restore: () => { layout.selectPanel(PANEL_ID) } })
        trail.visit({ id: `space:${spaceId}:task:${pageId}`, label, restore: () => open(spaceId, pageId) })
      }
      return true
    },
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 12, locale: NS, label: () => t('panel'),
  }, SignalsIcon))
}
