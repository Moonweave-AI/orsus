/** Browser entry of the chat page. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-api-remotes/client'
import remote from '@moonweaveai/dsh-experimental-client-ui-space-chat/remote'
import { inject as chatInject, registerSpaceChat } from '../chat/mount.ts'

export type { SpaceChatKey } from '../chat/locales.ts'
export type { SpaceChatPort } from '../chat/port.ts'
export { SpaceChat, type SpaceChatInjected, type SpaceChatProps } from '../chat/SpaceChat.tsx'

/** Services used to mount the generated methods and register the page. */
export const inject = ['remote', 'slots', 'locale']

/**
 * Mount the generated `chatPage` Remote contribution, then register the chat page on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export async function apply(ctx: ClientContext): Promise<void> {
  await ctx.remote.$mount(remote)
  await ctx.inject(chatInject, registerSpaceChat)
}
