/** Host plugin of the Goals, dashboard, signal radar, automation editor, and owner-only app center pages. */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { Config as dashboardsConfig, DashboardsController, inject as dashboardsInject } from './dashboards/controller.ts'
import type { DashboardsConfig } from './dashboards/controller.ts'
import { Config as goalsConfig, GoalsController, inject as goalsInject } from './goals/controller.ts'
import type { GoalsConfig } from './goals/controller.ts'
import { Config as automationsConfig } from './automations/config.ts'
import { AutomationsController, inject as automationsInject } from './automations/controller.ts'
import type { AutomationsControllerConfig } from './automations/controller.ts'
import { AppCenterController, inject as appCenterInject } from './app-center/controller.ts'
import { Config as appCenterConfig } from './app-center/schema.ts'
import type { AppCenterControllerConfig } from './app-center/schema.ts'
import { Config as signalsConfig, SignalsController, inject as signalsInject } from './signals/controller.ts'
import type { SignalsControllerConfig } from './signals/controller.ts'
import { bindLocalSpace, LOCAL_SPACE } from './local-space.ts'

export type * from './types.ts'
export { AutomationsController } from './automations/controller.ts'
export { DashboardsController } from './dashboards/controller.ts'
export { GoalsController } from './goals/controller.ts'
export { AppCenterController } from './app-center/controller.ts'
export { SignalsController } from './signals/controller.ts'
export type { AutomationsConfig, AutomationsControllerConfig, AutomationsHostConfig } from './automations/controller.ts'
export type { GoalsConfig } from './goals/controller.ts'
export type {
  SignalsConfig, SignalsControllerConfig, SignalsControllerConfigInput,
} from './signals/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-goals-dashboards'

/** Goals Space binding, dashboard limits, the signal radar, the editor under `automations`, and the owner-only app center. */
export type PluginConfig = GoalsConfig & DashboardsConfig & SignalsControllerConfig & AutomationsControllerConfig
  & AppCenterControllerConfig

/**
 * Copy one named field from an object schema. Spreading `dict` erases the field names.
 * @param dict - fields of an object schema.
 * @param key - field name.
 * @returns the child schema.
 * @throws when the field is absent.
 */
export function schemaField<V>(
  dict: { readonly [key: string]: V | null | undefined } | undefined, key: string,
): V {
  if (dict === undefined) throw new Error(`Missing config field ${key}.`)
  const field = dict[key]
  if (field === undefined || field === null) throw new Error(`Missing config field ${key}.`)
  return field
}

/**
 * Loader config validator. `spaceId` and `signals.spaceId` are required; other fields default.
 * One object, not an intersection: a volatile list cannot sit inside `z.intersect`.
 * Fields are copied by name: spreading `dict` erases those names.
 */
export const Config = z.object({
  spaceId: schemaField(goalsConfig.dict, 'spaceId'),
  maxCards: schemaField(dashboardsConfig.dict, 'maxCards'),
  maxTitleLength: schemaField(dashboardsConfig.dict, 'maxTitleLength'),
  maxSummaryLength: schemaField(dashboardsConfig.dict, 'maxSummaryLength'),
  maxSources: schemaField(dashboardsConfig.dict, 'maxSources'),
  taskSampleLimit: schemaField(dashboardsConfig.dict, 'taskSampleLimit'),
  storySampleLimit: schemaField(dashboardsConfig.dict, 'storySampleLimit'),
  signals: schemaField(signalsConfig.dict, 'signals'),
  automations: schemaField(automationsConfig.dict, 'automations'),
  appCenter: schemaField(appCenterConfig.dict, 'appCenter'),
})

/** Host services read by any controller. App center services attach only when they are mounted. */
export const inject = [...new Set([...goalsInject, ...dashboardsInject, ...signalsInject, ...automationsInject, ...appCenterInject])]

/**
 * Mount the Goals, dashboard, signal radar, automation editor, and app center controllers.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 * @returns once the current Space and radar preferences have opened, or the local profile awaits its first Space.
 */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  const automatic = config.spaceId === LOCAL_SPACE
  const automationSpace = config.automations.spaceId
  if (automatic !== (config.signals.spaceId === LOCAL_SPACE)
    || (automationSpace !== null && automatic !== (automationSpace === LOCAL_SPACE))) {
    throw new TypeError('Local organization pages require $local in both spaceId and signals.spaceId, with automations.spaceId omitted or also $local.')
  }
  ctx.plugin(AppCenterController, config)
  if (automatic) {
    await bindLocalSpace(ctx, (scope, spaceId) => mountSpacePages(scope, {
      ...config, spaceId, signals: { ...config.signals, spaceId }, automations: { ...config.automations, spaceId },
    }, true))
    return
  }
  await mountSpacePages(ctx, config, false)
}

async function mountSpacePages(ctx: Context, config: PluginConfig, local: boolean): Promise<void> {
  const scoped = local ? { ...config, localSpaceOnly: true as const } : config
  const goals = ctx.plugin(GoalsController, scoped)
  const dashboards = ctx.plugin(DashboardsController, scoped)
  const signals = ctx.plugin(SignalsController, scoped)
  const automations = ctx.plugin(AutomationsController, scoped)
  if (!local) {
    await signals.await()
    return
  }
  await Promise.all([goals.await(), dashboards.await(), signals.await(), automations.await()])
  if (!(ctx.get('goalsPage') instanceof GoalsController)
    || !(ctx.get('dashboardPage') instanceof DashboardsController)
    || !(ctx.get('signalsPage') instanceof SignalsController)
    || !(ctx.get('automationsPage') instanceof AutomationsController)) {
    throw new Error('The bound organization page controllers are unavailable.')
  }
  ctx.effect(() => ctx.provide('organizationPagesSpace', config.spaceId), 'organization pages: binding readiness')
}
