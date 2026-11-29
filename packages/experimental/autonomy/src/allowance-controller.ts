/**
 * Host RPC namespace `autonomyAllowance`: members who own or administer a Space list and revoke the stored
 * allowances of its agents.
 * @module @moonweaveai/dsh-experimental-autonomy/allowance-controller
 */

import type { Context } from '@moonweaveai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import { verifiedSpaceMember, type VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { AllowanceId, type AllowanceRecord, type AllowanceView, type ListAllowancesRequest, type RevokeAllowanceRequest } from './allowance-types.ts'
import { AllowanceNotFound } from './errors.ts'

/** Host services the controller reads. */
export const allowanceControllerInject = ['autonomyAllowances', 'residents', 'spaceRegistry'] as const

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a valid Space-authenticated Peer. */
    'autonomy-allowance/unauthenticated': { readonly reason: string }
    /** The caller is not an active human owner or administrator of the agent's Space. */
    'autonomy-allowance/forbidden': { readonly reason: string }
    /** No allowance of the caller's Space has that id. */
    'autonomy-allowance/not-found': { readonly id: string }
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    autonomyAllowanceController: AllowanceController
  }
}

/** Controller of the `autonomyAllowance` namespace. */
export class AllowanceController extends TypertRemoteService {
  static readonly inject = allowanceControllerInject

  /** @param ctx - Host context carrying the services in {@link allowanceControllerInject}. */
  constructor(ctx: Context) {
    super(ctx, 'autonomyAllowanceController', { namespace: 'autonomyAllowance' })
  }

  /**
   * List the allowances of the caller's Space, newest first.
   * @param request - optional agent and ended-allowance selection.
   * @param signal - cancels the call.
   * @returns the allowances of agents whose persona page is in the caller's Space.
   */
  @Remote('list')
  async list(request: ListAllowancesRequest, signal: AbortSignal): Promise<readonly AllowanceView[]> {
    signal.throwIfAborted()
    const member = this.authorize()
    const resident = request.residentId === undefined ? undefined : ResidentId(request.residentId)
    return this.ctx.autonomyAllowances.list({ residentId: resident, includeEnded: request.includeEnded })
      .flatMap(record => this.view(record, member))
  }

  /**
   * Revoke one allowance of the caller's Space. Revoking an already revoked allowance returns it unchanged.
   * @param request - the allowance id.
   * @param signal - cancels the call before the revocation starts.
   * @returns the revoked allowance.
   * @throws RemoteError `autonomy-allowance/not-found` when no allowance of the caller's Space has that id.
   */
  @Remote('revoke')
  async revoke(request: RevokeAllowanceRequest, signal: AbortSignal): Promise<AllowanceView> {
    signal.throwIfAborted()
    const member = this.authorize()
    const id = AllowanceId(request.id)
    const stored = this.ctx.autonomyAllowances.get(id)
    const [visible] = stored === undefined ? [] : this.view(stored, member)
    if (visible === undefined) throw notFound(request.id)
    // The standing that authorized the call must still hold when the write is admitted.
    this.reauthorize(member)
    try {
      const revoked = await this.ctx.autonomyAllowances.revoke(id, member.principalId)
      return { ...revoked, status: this.ctx.autonomyAllowances.statusOf(revoked), agentName: visible.agentName }
    } catch (error) {
      if (error instanceof AllowanceNotFound) throw notFound(request.id)
      throw error
    }
  }

  private view(record: AllowanceRecord, member: VerifiedSpaceMember): AllowanceView[] {
    const resident = this.ctx.residents.get(record.residentId)
    if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) return []
    return [{ ...record, status: this.ctx.autonomyAllowances.statusOf(record), agentName: resident.name }]
  }

  private authorize(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    this.assertManager(member)
    return member
  }

  private reauthorize(member: VerifiedSpaceMember): void {
    const current = this.ctx.invocation === undefined ? undefined : verifiedSpaceMember(this.ctx.invocation.peer)
    if (current?.principalId !== member.principalId || current.spaceId !== member.spaceId) {
      throw unauthenticated('authenticated Space member peer changed')
    }
    this.assertManager(current)
  }

  /** Only an active human who owns or administers the Space may read or revoke its agents' allowances. */
  private assertManager(member: VerifiedSpaceMember): void {
    const registry = this.ctx.spaceRegistry
    const row = registry.listMembers(member.spaceId).find(item => item.principalId === member.principalId && item.status === 'active')
    if (row === undefined) throw forbidden('caller is not an active member of this Space')
    const principal = registry.getPrincipal(member.principalId)
    if (principal === undefined || !['local-user', 'account'].includes(principal.kind)) throw forbidden('caller is not a human member')
    if (row.role !== 'owner' && row.role !== 'admin') throw forbidden('only an owner or administrator manages allowances')
  }
}

function unauthenticated(reason: string): RemoteError<'autonomy-allowance/unauthenticated'> {
  return new RemoteError('autonomy-allowance/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function forbidden(reason: string): RemoteError<'autonomy-allowance/forbidden'> {
  return new RemoteError('autonomy-allowance/forbidden', `Allowance access forbidden: ${reason}`, { reason })
}

function notFound(id: string): RemoteError<'autonomy-allowance/not-found'> {
  return new RemoteError('autonomy-allowance/not-found', `No allowance '${id}' in this Space`, { id })
}
