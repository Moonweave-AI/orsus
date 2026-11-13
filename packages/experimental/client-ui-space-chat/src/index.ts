/**
 * Host half of the chat page. The browser half is `./client`.
 * @module @moonweaveai/dsh-experimental-client-ui-space-chat
 */

import type { Context } from '@moonweaveai/cordis'
import {
  Config as chatConfig, SpaceChatController, type SpaceChatControllerConfig,
} from './chat/controller.ts'

export * from './chat/types.ts'
export { SpaceChatController, inject } from './chat/controller.ts'
export type {
  SpaceChatClientConfig, SpaceChatControllerConfig, SpaceChatControllerConfigInput,
} from './chat/controller.ts'

/** Cordis plugin name. */
export const name = 'client-ui-space-chat'

/** Chat page tunables. */
export type PluginConfig = SpaceChatControllerConfig

/** Loader config validator. */
export const Config = chatConfig

/**
 * Mount the chat controller under the `chatPage` Remote namespace.
 * @param ctx - Host context.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  ctx.plugin(SpaceChatController, config)
}
