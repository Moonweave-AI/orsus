/**
 * Offer the organization's agents to Space as task assignees and execute the runs a person starts for them. The
 * resident registry stays the only record of an agent; Space reads these facts on each use and stores just the resident
 * id.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/agent-directory
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-duty'
import { ResidentId, TopicKey, type ResidentView } from '@moonweaveai/orsus-experimental-resident'
import { SessionId } from '@moonweaveai/orsus-session'
import type { SpaceDirectoryAgent, SpaceDirectoryAgentRequest, SpaceDirectoryRunHost } from '@moonweaveai/orsus-space'
import type { AgentStatus } from './types.ts'

/**
 * Execute a Space run in a resident thread keyed by the run, so the resident's charter, budget, tool policy, read
 * isolation, and admission checks apply unchanged and no other thread of the resident is touched.
 */
function runHost(ctx: Context): SpaceDirectoryRunHost {
  return {
    openSession: async (agentId, runId) =>
      String((await ctx.residents.openThread(ResidentId(agentId), TopicKey(`space-run:${runId}`))).id),
    canWork: (agentId) => {
      const policy = ctx.get('residentToolPolicy')
      return policy === undefined
        || policy.permits(ResidentId(agentId), 'read') && policy.permits(ResidentId(agentId), 'write')
    },
    grantTools: (grant) => {
      // A composition without a resident tool policy filters no resident tool, so there is nothing to admit past.
      const policy = ctx.get('residentToolPolicy')
      if (policy === undefined) return { withdraw: () => {}, refusal: () => undefined }
      const sessionId = SessionId(grant.sessionId)
      const withdraw = policy.admit({ sessionId, residentId: ResidentId(grant.agentId),
        plugin: '@moonweaveai/orsus-api-space-controller', tools: grant.tools, open: grant.open })
      return {
        withdraw,
        refusal: (tool) => {
          const agent = ctx.get('agents')?.get(sessionId)
          const definition = grant.tools.find(item => item.definition === tool)
          const registered = agent === undefined || definition === undefined
            ? undefined : ctx.get('tools')?.get(tool.name, agent)
          return agent === undefined || registered === undefined || registered !== tool
            ? 'The task run tool is no longer available in this Session.' : policy.recheck(agent, registered)
        },
      }
    },
  }
}

/** Agent created by the lifecycle: its identity, persona page, and charter revision. */
interface CreatedAgent { residentId: string; personaPageId: string; revision: number }

/**
 * Register residents with the Space registry for the caller's lifetime and refresh a Space when one of its residents
 * changes. A resident belongs to the Space of its persona page.
 * @param ctx - Host context with `spaceRegistry` and `residents`; `residentControls`, `duties`, and
 *   `residentToolPolicy` are read when mounted.
 * @param status - lifecycle status people see for a stored agent.
 * @param create - creates an agent for the accountable owner of a Space.
 */
export function registerAgentDirectory(ctx: Context, status: (resident: ResidentView) => AgentStatus,
  create: (spaceId: string, request: SpaceDirectoryAgentRequest) => Promise<CreatedAgent>): void {
  const assignment = (resident: ResidentView): SpaceDirectoryAgent['status'] => {
    if (resident.state === 'archived') return 'archived'
    // An unfinished creation, archive, or restore, a freeze, and a duty pause all refuse the agent new work.
    return resident.state === 'active' && status(resident) === 'active'
      && ctx.get('residentControls')?.isResidentFrozen(resident.id) !== true
      && ctx.get('duties')?.isPaused(resident.id) !== true ? 'active' : 'paused'
  }
  const listed = (resident: ResidentView): SpaceDirectoryAgent => ({
    id: resident.id, name: resident.name, pageId: resident.charter.personaPage.pageId, status: assignment(resident),
  })
  ctx.effect(() => ctx.spaceRegistry.registerAgentDirectory({
    list: spaceId => ctx.residents.list()
      .filter(resident => resident.charter.personaPage.spaceId === spaceId)
      .map(listed),
    get: (spaceId, agentId) => {
      const resident = ctx.residents.get(ResidentId(agentId))
      return resident === undefined || resident.charter.personaPage.spaceId !== spaceId ? undefined : listed(resident)
    },
    runs: runHost(ctx),
    create: async (spaceId, request) => {
      const created = await create(spaceId, request)
      return { id: created.residentId, pageId: created.personaPageId, revision: created.revision }
    },
  }), 'agents as Space task assignees')
  ctx.effect(() => ctx.residents.onChange((change) => {
    ctx.spaceRegistry.refreshAgentDirectory(change.resident.charter.personaPage.spaceId)
  }), 'Space refresh on agent changes')
}
