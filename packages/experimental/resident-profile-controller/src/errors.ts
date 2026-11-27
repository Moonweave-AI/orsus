/**
 * Structured remote error helpers for resident profile controller operations.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/errors
 */

import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { FactId } from '@moonweaveai/dsh-experimental-memory'
import type { ResidentId } from '@moonweaveai/dsh-experimental-resident'
import type { AgentCapabilityName, AgentLifecycleRefusal } from './types.ts'

/**
 * Build an unauthenticated remote error for an absent or expired Space peer.
 * @param reason - human diagnostic describing the failure.
 * @returns a typed remote error with stable code.
 */
export function unauthenticated(reason: string): RemoteError<'resident-profile/unauthenticated'> {
  return new RemoteError('resident-profile/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

/**
 * Build a forbidden remote error for a denied grant or mismatched persona Space.
 * @param reason - explanation of the permission or grant violation.
 * @returns a typed remote error with stable code.
 */
export function forbidden(reason: string): RemoteError<'resident-profile/forbidden'> {
  return new RemoteError('resident-profile/forbidden', `Resident profile access forbidden: ${reason}`, { reason })
}

/**
 * Build a not-found remote error for an unknown resident.
 * @param residentId - the requested resident id that does not exist.
 * @returns a typed remote error with stable code.
 */
export function residentNotFound(residentId: ResidentId): RemoteError<'resident-profile/not-found'> {
  return new RemoteError('resident-profile/not-found', `No resident found with id '${residentId}'`, { residentId })
}

/**
 * Build a fact-not-found remote error for an absent, foreign, or inactive fact.
 * @param residentId - resident scoping the correction.
 * @param factId - fact identifier that was not found, foreign, or inactive.
 * @returns a typed remote error with stable code.
 */
export function factNotFound(residentId: ResidentId, factId: FactId): RemoteError<'resident-profile/fact-not-found'> {
  return new RemoteError('resident-profile/fact-not-found', `Fact '${factId}' was not found, inactive, or belongs to another resident`, {
    residentId,
    factId,
  })
}

/**
 * Build a revision conflict remote error when staging a charter draft over a stale revision.
 * @param residentId - resident whose charter was proposed.
 * @param expectedRevision - base revision supplied by the caller.
 * @param currentRevision - stored applied revision.
 * @returns a typed remote error with stable code.
 */
export function revisionConflict(
  residentId: ResidentId,
  expectedRevision: number,
  currentRevision: number,
): RemoteError<'resident-profile/revision-conflict'> {
  return new RemoteError(
    'resident-profile/revision-conflict',
    `Charter revision conflict for resident '${residentId}': expected ${expectedRevision}, current is ${currentRevision}`,
    { residentId, expectedRevision, currentRevision },
  )
}

/**
 * Build a refusal for an operation whose Host service is not mounted or not ready.
 * @param capability - the missing service group.
 * @returns a typed remote error with stable code.
 */
export function agentUnavailable(capability: AgentCapabilityName): RemoteError<'resident-profile/agent-unavailable'> {
  return new RemoteError('resident-profile/agent-unavailable', `This Host cannot manage agents: ${capability} is unavailable`, { capability })
}

/**
 * Build a refusal for one agent configuration field.
 * @param field - refused field.
 * @param message - what must change.
 * @param pluginId - refused plugin, for a `pluginPermissions` refusal.
 * @returns a typed remote error with stable code.
 */
export function invalidAgent(
  field: 'name' | 'model' | 'systemPrompt' | 'pluginPermissions' | 'charter', message: string, pluginId?: string,
): RemoteError<'resident-profile/invalid-agent'> {
  return new RemoteError('resident-profile/invalid-agent', message, { field, ...pluginId === undefined ? {} : { pluginId } })
}

/**
 * Build a refusal for a reused creation request id.
 * @param requestId - the reused id.
 * @returns a typed remote error with stable code.
 */
export function requestConflict(requestId: string): RemoteError<'resident-profile/request-conflict'> {
  return new RemoteError('resident-profile/request-conflict', 'This request id already identifies a different agent creation', { requestId })
}

/**
 * Build a refusal for a role that cannot take the new agent.
 * @param roleId - requested role.
 * @param reason - why it cannot.
 * @param residentId - the stored, still refused agent of this creation, if any.
 * @returns a typed remote error with stable code.
 */
export function roleUnavailable(
  roleId: string, reason: 'not-found' | 'occupied', residentId?: ResidentId,
): RemoteError<'resident-profile/role-unavailable'> {
  return new RemoteError('resident-profile/role-unavailable', `Role '${roleId}' is ${reason}`,
    { roleId, reason, ...residentId === undefined ? {} : { residentId } })
}

/**
 * Build a refusal for an operation the agent's lifecycle does not allow.
 * @param residentId - agent.
 * @param reason - the refusing state.
 * @returns a typed remote error with stable code.
 */
export function lifecycleConflict(
  residentId: ResidentId, reason: AgentLifecycleRefusal,
): RemoteError<'resident-profile/lifecycle-conflict'> {
  return new RemoteError('resident-profile/lifecycle-conflict', `Agent '${residentId}' refuses this operation: ${reason}`,
    { residentId, reason })
}

/**
 * Build a refusal for the deployment's agent limit.
 * @param limit - configured maximum of unarchived agents.
 * @returns a typed remote error with stable code.
 */
export function agentLimit(limit: number): RemoteError<'resident-profile/agent-limit'> {
  return new RemoteError('resident-profile/agent-limit', `The deployment already has ${limit} unarchived agents`, { limit })
}
