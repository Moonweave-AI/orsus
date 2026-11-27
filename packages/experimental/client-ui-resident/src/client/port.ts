/**
 * Remote namespaces used by the agent pages.
 * The Host controller `residentProfile` serves agent reads and writes; every method resolves to a Remote result
 * instead of throwing. Role bindings use the organization chart's `orgChart` namespace when it is mounted.
 */

import type {
  AgentRoster,
  ArchiveAgentRequest,
  ArchiveAgentResult,
  CapabilityInventory,
  CreateAgentRequest,
  CreateAgentResult,
  GetProfileRequest,
  OpenResidentThreadRequest,
  OpenResidentThreadResult,
  PluginCatalog,
  ResidentProfileView,
  RestoreAgentRequest,
  RestoreAgentResult,
  SetResidentPausedRequest,
  SetResidentPausedResult,
  UpdateAgentRequest,
  UpdateAgentResult,
} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'

/** Client-side view of the `residentProfile` Remote namespace. */
export interface ResidentProfilePort {
  /**
   * Read an agent's status, roles, configuration, and threads.
   * @param request - the agent to read.
   * @param signal - cancels the call when the page unmounts or switches agent.
   * @returns the profile, or the failure the controller reported.
   */
  getProfile(request: GetProfileRequest, signal?: AbortSignal): Promise<RemoteResult<ResidentProfileView>>
  /**
   * Read the plugins that can be granted and those that cannot.
   * @param signal - cancels the call.
   * @returns the catalog, or the failure the controller reported.
   */
  pluginCatalog(signal?: AbortSignal): Promise<RemoteResult<PluginCatalog>>
  /**
   * Read the members of the organization and whether the viewer manages agents.
   * @param signal - cancels the call.
   * @returns the roster, or the failure the controller reported.
   */
  listRoster(signal?: AbortSignal): Promise<RemoteResult<AgentRoster>>
  /**
   * Create an agent, or resume the creation the request id started.
   * @param request - creation request; a retry sends it unchanged.
   * @param signal - cancels before the operation starts.
   * @returns the created agent, or the failure the controller reported.
   */
  createAgent(request: CreateAgentRequest, signal?: AbortSignal): Promise<RemoteResult<CreateAgentResult>>
  /**
   * Change an agent's configuration at the revision the editor read.
   * @param request - changed fields.
   * @param signal - cancels before the operation starts.
   * @returns the committed revision, or the failure the controller reported.
   */
  updateAgent(request: UpdateAgentRequest, signal?: AbortSignal): Promise<RemoteResult<UpdateAgentResult>>
  /**
   * Archive an agent, or finish an unfinished archive.
   * @param request - agent to archive.
   * @param signal - cancels before the operation starts.
   * @returns the archived agent, or the failure the controller reported.
   */
  archiveAgent(request: ArchiveAgentRequest, signal?: AbortSignal): Promise<RemoteResult<ArchiveAgentResult>>
  /**
   * Restore an archived agent, or finish an unfinished restore.
   * @param request - agent to restore.
   * @param signal - cancels before the operation starts.
   * @returns the restored agent, or the failure the controller reported.
   */
  restoreAgent(request: RestoreAgentRequest, signal?: AbortSignal): Promise<RemoteResult<RestoreAgentResult>>
  /**
   * Pause or resume the agent's duty admission.
   * @param request - agent and desired pause.
   * @param signal - cancellation before admission changes.
   * @returns the effective admission pause or the controller's refusal.
   */
  setPaused(request: SetResidentPausedRequest, signal?: AbortSignal): Promise<RemoteResult<SetResidentPausedResult>>
  /**
   * Resolve or create the agent's main native Session.
   * @param request - agent to open.
   * @param signal - cancels the call before opening.
   * @returns the native Session id or the controller's refusal.
   */
  openThread(request: OpenResidentThreadRequest, signal?: AbortSignal): Promise<RemoteResult<OpenResidentThreadResult>>
  /**
   * Read the Host's skills and MCP servers. The organization requisition editor calls it; these pages do not.
   * @param signal - cancels the call.
   * @returns selectable skills and MCP servers.
   */
  capabilityInventory?(signal?: AbortSignal): Promise<RemoteResult<CapabilityInventory>>
}

/** One role of the organization chart, as far as the role binding needs it. */
export interface BindableCircle {
  readonly name: string
  readonly archivedAt?: number
  readonly roles: readonly { readonly id: string; readonly name: string; readonly filled: boolean }[]
}

/** The `orgChart` calls that bind and unbind an agent. */
export interface ResidentRolePort {
  /**
   * Read the visible circles and their roles.
   * @param signal - cancels the call.
   * @returns the chart, or the failure the controller reported.
   */
  getChart(signal?: AbortSignal): Promise<RemoteResult<{ readonly circles: readonly BindableCircle[] }>>
  /**
   * Assign a member to a role. The Host ends an open assignment of that role.
   * @param input - role and agent.
   * @param signal - cancels the queued write.
   * @returns the assignment result.
   */
  assign(
    input: { readonly roleId: string; readonly member: { readonly kind: 'agent'; readonly id: string } }, signal?: AbortSignal,
  ): Promise<RemoteResult<unknown>>
  /**
   * End the open assignment of a role.
   * @param input - role to vacate.
   * @param signal - cancels the queued write.
   * @returns the closed assignment result.
   */
  endAssignment(input: { readonly roleId: string }, signal?: AbortSignal): Promise<RemoteResult<unknown>>
}

/** A model a Host provider offers, addressed as `provider/model`. */
export interface ModelChoice {
  readonly id: string
  readonly label: string
}

/** The Host's model catalog as the agent editor uses it. */
export interface ModelChoices {
  /** The Host default route, offered first to a new agent. */
  readonly default: string
  readonly options: readonly ModelChoice[]
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Resident profile namespace, present when the Host mounts the resident profile controller. */
    residentProfile: ResidentProfilePort
  }
}
