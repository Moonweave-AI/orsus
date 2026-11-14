/** Host plugin for Space form submission. View renderers live in the browser export. */

import type { Context } from '@moonweaveai/cordis'
import { FormController, type FormConfig } from './form/controller.ts'

export { Config, FormController, inject } from './form/controller.ts'
export type { FormConfig } from './form/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-space-views'

/**
 * Mount the form controller on `form`.
 * @param ctx - Host context.
 * @param config - validated submission limits.
 */
export function apply(ctx: Context, config: FormConfig): void {
  ctx.plugin(FormController, config)
}
