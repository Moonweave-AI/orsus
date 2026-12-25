/** Register the Goals page contribution and polymorphic `goal` entity adapter. */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { inject as goalsInject, PANEL_ID, registerGoals } from '../goals/mount.ts'
import { NS } from '../goals/locales.ts'
import { registerGoalEntityAdapter } from './entity-adapter.tsx'

/** Required browser services of the Goals page. */
export const pagesInject = [...goalsInject]

/**
 * Register the Goals page, its sidebar entry, and its polymorphic entity adapter.
 * @param ctx - browser context with slots, locale, and the workspace store.
 */
export function registerPages(ctx: Context): void {
  registerGoals(ctx)
  const t = ctx.locale.bind(NS)
  const openGoalsPanel = (goalId?: string): void => {
    if (goalId !== undefined && goalId !== '') ctx.get('uiGoalsOpenGoal')?.(goalId)
    ctx.get('layout')?.selectPanel(PANEL_ID)
  }
  ctx.inject(['entityRegistry'], (scope) => {
    scope.effect(
      () => registerGoalEntityAdapter(scope.entityRegistry, {
        store: ctx.workspaceStore,
        t,
        openGoalsPanel,
      }),
      'client-ui-goals-dashboards: entity adapter',
    )
  })
}
