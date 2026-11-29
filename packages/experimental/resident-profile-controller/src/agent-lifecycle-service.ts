/**
 * Service Definition of `ctx.agentLifecycle`: agent lifecycle operations for an agent caller. The Service Provider is
 * the resident profile controller; the consumers are model tools such as `agent_create`.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/src/agent-lifecycle-service
 */

import type { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type {
  ArchiveAgentResult, CreateAgentRequest, CreateAgentResult, RestoreAgentResult, UpdateAgentRequest,
  UpdateAgentResult,
} from './types.ts'

/** Creation request of the Space's accountable owner; the preset selects the plugin permissions. */
export interface OwnerCreateAgentRequest extends Omit<CreateAgentRequest, 'roleId' | 'pluginPermissions'> {
  /** Id of a permission preset in the plugin catalog (`careful`, `balanced`, or `hands-off`) that the new agent starts with. */
  readonly permissionPreset: string
}

/**
 * Lifecycle of agents on behalf of an agent. The caller's workforce autonomy decides whether a member approves the
 * call first; the service itself keeps every result inside the caller's own permissions and authorizes the charter
 * change with a brief to the accountable owner. Failures are the same typed refusals the human Remotes raise.
 */
export interface AgentLifecycleService {
  /**
   * Create an agent whose plugin permissions are within the creator's own. The request carries no role, autonomy, or
   * budget: the new agent takes deployment defaults.
   * @param creator - agent making the call, resolved from its Session binding.
   * @param request - creation request; repeat a failed call with the same `requestId` and fields.
   * @returns the created agent.
   */
  create(creator: ResidentId, request: Omit<CreateAgentRequest, 'roleId'>): Promise<CreateAgentResult>

  /**
   * Change an agent's name, model, system prompt, or plugin permissions at the revision the caller read.
   * @param creator - agent making the call.
   * @param request - changed fields; new permissions stay within the creator's own.
   * @returns the committed revision.
   */
  configure(creator: ResidentId, request: UpdateAgentRequest): Promise<UpdateAgentResult>

  /**
   * Archive another agent and list what was revoked.
   * @param creator - agent making the call; it cannot archive itself.
   * @param residentId - agent to archive, whose permissions are within the creator's own.
   * @returns the archived agent and its revoked items.
   */
  retire(creator: ResidentId, residentId: string): Promise<ArchiveAgentResult>

  /**
   * Restore an archived agent and list what must be granted again.
   * @param creator - agent making the call.
   * @param residentId - agent to restore, whose permissions are within the creator's own.
   * @returns the restored agent and its re-grant list.
   */
  restore(creator: ResidentId, residentId: string): Promise<RestoreAgentResult>

  /**
   * Create an agent for the accountable owner of a Space, from a conversation the owner is holding. The owner's own
   * management authority applies, exactly as for the `createAgent` Remote; the call needs no peer.
   * @param spaceId - Space whose accountable owner creates the agent.
   * @param request - creation request; repeat a failed call with the same `requestId` and fields.
   * @returns the created agent.
   */
  createForOwner(spaceId: string, request: OwnerCreateAgentRequest): Promise<CreateAgentResult>
}
