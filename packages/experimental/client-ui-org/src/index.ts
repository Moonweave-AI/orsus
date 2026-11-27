/**
 * Host half of the organization page. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-org
 */

import type { Context } from '@moonweaveai/cordis'
import { OrgChartController, type OrgChartControllerConfig } from './chart/controller.ts'
import { OrgGovernanceController } from './governance/controller.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote controller for organization Bus operations when the Bus provider is available. */
    orgGovernance: OrgGovernanceController
  }
}

export * from './chart/types.ts'
export type * from './governance/types.ts'
export { OrgGovernanceController } from './governance/controller.ts'
export { Config, OrgChartController, inject } from './chart/controller.ts'
export type { OrgChartControllerConfig } from './chart/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-org'

/**
 * Mount the organization structure controller and, when the Bus is available, the governance controller.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: OrgChartControllerConfig): void {
  ctx.plugin(OrgChartController, config)
  ctx.plugin(OrgGovernanceController, config)
}
