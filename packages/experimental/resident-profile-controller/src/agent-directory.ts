/**
 * Offer the organization's agents to Space as task assignees. The resident registry stays the only record of an agent;
 * Space reads these facts on each use and stores just the resident id.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/src/agent-directory
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type { SpaceDirectoryAgent } from '@moonweaveai/dsh-space'
import type { AgentStatus } from './types.ts'

/**
 * Register residents with the Space registry for the caller's lifetime and refresh a Space when one of its residents
 * changes. A resident belongs to the Space of its persona page.
 * @param ctx - Host context with `spaceRegistry` and `residents`; `residentControls` is read when mounted.
 * @param status - lifecycle status people see for a stored agent.
 */
export function registerAgentDirectory(ctx: Context, status: (resident: ResidentView) => AgentStatus): void {
  const assignment = (resident: ResidentView): SpaceDirectoryAgent['status'] => {
    if (resident.state === 'archived') return 'archived'
    // An unfinished creation, archive, or restore and a freeze all refuse the agent new work.
    return resident.state === 'active' && status(resident) === 'active'
      && ctx.get('residentControls')?.isResidentFrozen(resident.id) !== true ? 'active' : 'paused'
  }
  ctx.effect(() => ctx.spaceRegistry.registerAgentDirectory({
    list: spaceId => ctx.residents.list()
      .filter(resident => resident.charter.personaPage.spaceId === spaceId)
      .map(resident => ({ id: resident.id, name: resident.name, pageId: resident.charter.personaPage.pageId,
        status: assignment(resident) })),
  }), 'agents as Space task assignees')
  ctx.effect(() => ctx.residents.onChange((change) => {
    ctx.spaceRegistry.refreshAgentDirectory(change.resident.charter.personaPage.spaceId)
  }), 'Space refresh on agent changes')
}
