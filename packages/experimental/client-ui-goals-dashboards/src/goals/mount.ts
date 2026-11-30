/** Source-safe Goals panel registration, owned by the plugin fiber. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { IconGoalOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-sidebar/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type { Source } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { memberPage } from '../client/member-page.ts'
import { Goals, type GoalsInjected, type GoalsView } from './Goals.tsx'
import { en, zh, NS, type GoalsKey } from './locales.ts'
import { outcomeOf, viewOf } from './outcome.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Goals page copy. */
    goals: GoalsKey
  }
}

/**
 * Display name of a person id until the people area serves a `person` kind.
 * @param person - person id.
 * @returns the id itself.
 */
export function personName(person: string): string {
  return person
}

/** Goals main-panel identity. */
export const PANEL_ID = 'goals' as MainPanelId

/** Browser services required before Goals is mounted. */
export const inject = ['slots', 'locale', 'workspaceStore', 'uiSpaceMemberAccess']

/**
 * Register Goals, its dictionaries, and its sidebar entry through reversible contributions.
 * @param ctx - browser context with the declared services.
 */
export function registerGoals(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-goals-dashboards: dictionaries')
  const t = ctx.locale.bind(NS)
  const store = ctx.workspaceStore
  const cache = store.select(state => state.kinds.goal)
  const memo = { of: cache.getSnapshot(), view: viewOf(cache.getSnapshot()) }
  const view: Source<GoalsView> = {
    getSnapshot: () => {
      const current = cache.getSnapshot()
      if (current !== memo.of) { memo.of = current; memo.view = viewOf(current) }
      return memo.view
    },
    subscribe: listener => cache.subscribe(listener),
  }
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Goals, () => t('error.unauthenticated'))
  const injected = (): GoalsInjected & { readonly hooks: { readonly view: typeof view } } => ({
    hooks: { view },
    run: async (action, input) => outcomeOf(await store.act(action, input)),
    reload: () => { void store.refetch('goal') },
    nameOf: personName,
    now: () => Date.now(),
  })
  ctx.effect(() => {
    void store.load('goal')
    return () => undefined
  }, 'client-ui-goals-dashboards: load goals')
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 10, locale: NS, label: () => t('panel'),
  }, IconGoalOutlineRegular))
}
