/** Source-safe Goals panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconGoalOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import { memberPage } from '../client/member-page.ts'
import { Goals, type GoalsInjected } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import type {} from '@moonweaveai/dsh-experimental-client-ui-goals-dashboards/remote'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Goals page copy. */
    goals: GoalsKey
  }
}

/**
 * Map a product locale id to the BCP 47 tag used for date formatting.
 * @param active - active product locale id.
 * @returns the formatting tag.
 */
export function formatTag(active: string): string {
  return active === 'zh' ? 'zh-CN' : active
}

/** Goals main-panel identity. */
export const PANEL_ID = 'goals' as MainPanelId

/** Browser services required before Goals is mounted. */
export const inject = ['slots', 'locale', 'remote.goalsPage', 'uiSpaceMemberAccess']

/**
 * Register Goals, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerGoals(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dictionaries')
  const t = ctx.locale.bind(NS)
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Goals, () => t('error.unauthenticated'))
  const port = ctx.get('remote.goalsPage') as NonNullable<Context['remote']['goalsPage']>
  const injected = (): GoalsInjected => ({ port, locale: formatTag(ctx.locale.getLocale().active) })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 10, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))
}
