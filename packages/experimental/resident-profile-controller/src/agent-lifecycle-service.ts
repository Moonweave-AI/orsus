/**
 * Service Definition of `ctx.agentLifecycle`: agent lifecycle operations for an agent caller. The Service Provider is
 * the resident profile controller; the consumers are model tools such as `agent_create`.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/agent-lifecycle-service
 */

import type { CharterDraft, ResidentId, ResidentView } from '@moonweaveai/orsus-experimental-resident'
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
   * Create an agent from a model tool call such as `canti_team_apply create`. The calling Session decides whose
   * authority applies. A resident's Session creates as that agent: its own plugin permissions, autonomy, and
   * remaining cost limit bound the new agent and its creation count is limited, exactly as for `create`. A member's
   * own Session creates for the Space's accountable owner but never decides its own approval: the call posts an Inbox
   * request and refuses with `resident-profile/approval-required` until the owner decides it; repeating the call with
   * the same `requestId` then completes the creation.
   * @param spaceId - Space the agent belongs to.
   * @param request - creation request; repeat a failed or awaiting call with the same `requestId` and fields.
   * @returns the created agent.
   * @throws RemoteError `resident-profile/forbidden` when no Session is making the call.
   */
  createForOwner(spaceId: string, request: OwnerCreateAgentRequest): Promise<CreateAgentResult>
}

/** A signed-in human who manages agents. The caller derives it from an authenticated Space member, never from a request field. */
export interface AgentManager {
  /** Space principal of the member. */
  readonly principalId: string
  /** Space the member manages agents in. */
  readonly spaceId: string
}

/**
 * Lifecycle of agents on behalf of a human member who may manage them (the organization owner or an admin). The
 * Service Provider is the resident profile controller; the consumer is the workspace actions. Standing is checked at
 * every step like the Remote requests, and failures are the same typed refusals.
 */
export interface AgentManagementService {
  /**
   * Create an agent.
   * @param manager - member creating it.
   * @param request - creation request; repeat a failed call with the same `requestId` and fields.
   * @returns the created agent.
   */
  create(manager: AgentManager, request: CreateAgentRequest): Promise<CreateAgentResult>

  /**
   * Change an agent's name, model, system prompt, or plugin permissions at the revision the caller read.
   * @param manager - member changing it.
   * @param request - changed fields.
   * @returns the committed revision.
   */
  update(manager: AgentManager, request: UpdateAgentRequest): Promise<UpdateAgentResult>

  /**
   * Archive an agent and list what was revoked.
   * @param manager - member archiving it.
   * @param residentId - agent to archive.
   * @returns the archived agent and its revoked items.
   */
  archive(manager: AgentManager, residentId: string): Promise<ArchiveAgentResult>

  /**
   * Restore an archived agent and list what must be granted again.
   * @param manager - member restoring it.
   * @param residentId - agent to restore.
   * @returns the restored agent and its re-grant list.
   */
  restore(manager: AgentManager, residentId: string): Promise<RestoreAgentResult>

  /**
   * Amend a resident charter directly on behalf of an authenticated managing human member using a single-use
   * in-process grant (never a synthetic Human Inbox approval).
   * @param manager - managing human member.
   * @param residentId - target resident in the manager's Space.
   * @param expectedRevision - charter revision read by the caller.
   * @param amendment - charter patch fields to apply.
   * @returns updated resident view.
   */
  amendCharter?(
    manager: AgentManager,
    residentId: string,
    expectedRevision: number,
    amendment: Partial<CharterDraft>,
  ): Promise<ResidentView>
}
