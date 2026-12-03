/** Host plugin of the Goals page and the shared work metrics service. */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { goalsDomainInject, GoalsDomain, type GoalsDomainConfig } from './goals/domain.ts'
import { Config as metricsConfig, WorkMetricsService, inject as metricsInject } from './goals/metrics.ts'
import type { WorkMetricsConfig } from './goals/metrics.ts'
import { LOCAL_SPACE } from './local-space.ts'

export type * from './types.ts'
export { WorkMetricsService, goalMetrics } from './goals/metrics.ts'
export { GoalsDomain } from './goals/domain.ts'
export * from './goals/entity.ts'
export type { GoalsDomainConfig } from './goals/domain.ts'
export type { WorkMetricsConfig } from './goals/metrics.ts'

/** Cordis plugin name. */
export const name = 'client-ui-goals-dashboards'

/** Goals Space binding and the work metrics due window. */
export type PluginConfig = GoalsDomainConfig & WorkMetricsConfig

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

/** Loader config validator. `spaceId` defaults to multi-Space local mode; other fields default. */
export const Config = z.object({
  spaceId: z.string().pattern(/^\S+$/).default(LOCAL_SPACE),
  workMetrics: schemaField(metricsConfig.dict, 'workMetrics'),
})

/** Host services read by the Goals domain and work metrics service. */
export const inject = [...new Set([...goalsDomainInject, ...metricsInject])]

/**
 * Mount the multi-Space Goals domain and work metrics service.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 * @returns once both controllers are mounted.
 */
export async function apply(ctx: Context, config: PluginConfig): Promise<void> {
  const goals = ctx.plugin(GoalsDomain, config)
  const metrics = ctx.plugin(WorkMetricsService, config)
  await Promise.all([goals.await(), metrics.await()])
}
