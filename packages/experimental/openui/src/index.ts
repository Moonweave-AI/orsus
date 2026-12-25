/**
 * Host entry: one system-prompt section that tells the model which interface parts an answer may draw.
 * @module @moonweaveai/orsus-experimental-openui
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-system-prompt'
import { interfacePrompt } from './prompt.ts'

export { interfacePrompt } from './prompt.ts'

/** Plugin name in diagnostics. */
export const name = 'openui'

/** Services the plugin waits for. */
export const inject = ['systemPrompt']

/** Name of the system-prompt section. */
export const SECTION_NAME = 'openui:interface-parts'

/** Configuration of the plugin. */
export interface Config {
  /** Whether the model is told about the interface parts. Stored blocks keep drawing when this is off. */
  enabled: boolean
}

/** Schema of {@link Config}. */
export const Config: z<Config> = z.object({ enabled: z.boolean().default(true) })

/**
 * Register the prompt section.
 * @param ctx - Host plugin context.
 * @param config - validated configuration.
 */
export function apply(ctx: Context, config: Config): void {
  if (!config.enabled) return
  const text = interfacePrompt()
  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: ctx.systemPrompt.getSectionOrder('RICH_LAYOUT_GUIDANCE'),
    interpolate: false,
    text,
  }), SECTION_NAME)
}
