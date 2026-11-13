/** Browser entry of the chat page. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { inject as chatInject, registerSpaceChat } from '../chat/mount.ts'

export type { SpaceChatKey } from '../chat/locales.ts'
export type { SpaceChatPort } from '../chat/port.ts'
export { SpaceChat, type SpaceChatInjected, type SpaceChatProps } from '../chat/SpaceChat.tsx'

/** Required browser services. */
export const inject = chatInject

/**
 * Register the chat page on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerSpaceChat(ctx)
}
