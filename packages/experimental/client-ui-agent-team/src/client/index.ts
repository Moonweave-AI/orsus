/** Browser entry registering the Agent Teams conversation-panel host. */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import { registerAgentTeamUi } from './mount.ts'

export { inject } from './mount.ts'
export type { TeamPanelInjected, TeamPanelProps } from './TeamPanel.tsx'
export type { TeamKey } from './locales.ts'

/**
 * Register the Team locale dictionaries and panel host on the Client Context.
 * @param ctx - Client Context with the declared `inject` services available.
 */
export function apply(ctx: ClientContext): void {
  registerAgentTeamUi(ctx)
}
