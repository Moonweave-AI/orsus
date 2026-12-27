/**
 * Host RPC namespace `autonomyAllowance`: members who own or administer a Space list and revoke the stored
 * allowances of its agents, and its owner also the answers given in ordinary Sessions of this computer.
 * @module @moonweaveai/orsus-experimental-autonomy/allowance-controller
 */

import type { Context } from '@moonweaveai/cordis'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import { verifiedSpaceMember, type VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-space'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  AllowanceId, type AllowanceRecord, type AllowanceView, type LastingAnswerView, type ListAllowancesRequest,
  type RevokeAllowanceRequest, type WithdrawAnswerRequest,
} from './allowance-types.ts'
import { AllowanceNotFound } from './errors.ts'
import { similarTextOf } from './similar.ts'
import type { WorkAllowanceRecord, WorkAllowanceStore } from './smart-policy-storage.ts'

/** Host services the controller reads. */
export const allowanceControllerInject = ['autonomyAllowances', 'residents', 'spaceRegistry'] as const

declare module '@moonweaveai/cordis' {
  interface Context {
    autonomyAllowanceController: AllowanceController
  }
}

/** What the owning plugin passes to the controller. */
export interface AllowanceControllerOptions {
  /** Answers given in ordinary Sessions; absent when the host keeps none. */
  readonly workAnswers?: Pick<WorkAllowanceStore, 'listDurable' | 'revokeDurable'> | undefined
}

const WORKSPACE_SCOPE = 'workspace:'

/** Controller of the `autonomyAllowance` namespace. */
export class AllowanceController extends TypertRemoteService {
  static readonly inject = allowanceControllerInject

  /**
   * @param ctx - Host context carrying the services in {@link allowanceControllerInject}.
   * @param options - stores that are not Context services.
   */
  constructor(ctx: Context, private readonly options: AllowanceControllerOptions = {}) {
    super(ctx, 'autonomyAllowanceController', { namespace: 'autonomyAllowance' })
  }

  /* oxlint-disable typescript/require-await -- async turns synchronous authorization failures into rejections */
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
   * List the "from now on" answers that still cover calls, newest first.
   * @param signal - cancels the call.
   * @returns the answers for agents of the caller's Space, and for its owner those of ordinary Sessions by folder.
   */
  @Remote('listAnswers')
  async listAnswers(signal: AbortSignal): Promise<readonly LastingAnswerView[]> {
    signal.throwIfAborted()
    const member = this.authorize()
    const agents = this.ctx.autonomyAllowances.list().flatMap(record => this.view(record, member))
      .filter(record => record.scope === 'always')
      .map((record): LastingAnswerView => ({
        id: record.id, kind: 'agent', place: record.agentName, createdAt: record.createdAt,
        text: similarTextOf(record.matcher.kind === 'similar' ? record.matcher.keys : [`tool:${record.toolName}`]),
      }))
    const folders = this.folderAnswers(member).map((record): LastingAnswerView => ({
      id: record.id, kind: 'folder', place: record.scopeKey.slice(WORKSPACE_SCOPE.length), createdAt: record.createdAt,
      text: similarTextOf([record.pattern ?? `tool:${record.toolName}`]),
    }))
    return [...agents, ...folders].sort((left, right) => right.createdAt - left.createdAt)
  }
  /* oxlint-enable typescript/require-await */

  /**
   * Take back one "from now on" answer; the next call that it covered asks again. An answer already taken back is
   * accepted, so two open windows do not disagree.
   * @param request - kind and id of the answer.
   * @param signal - cancels the call before the change starts.
   * @throws RemoteError `autonomy-allowance/not-found` when the caller cannot see an answer with that id.
   */
  @Remote('withdrawAnswer')
  async withdrawAnswer(request: WithdrawAnswerRequest, signal: AbortSignal): Promise<void> {
    if (request.kind === 'agent') {
      await this.revoke({ id: request.id }, signal)
      return
    }
    signal.throwIfAborted()
    const member = this.authorize()
    if (this.roleOf(member) !== 'owner') throw notFound(request.id)
    this.reauthorize(member)
    await this.options.workAnswers?.revokeDurable(request.id)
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

  /** Answers of ordinary Sessions name folders of this computer, so only the owner sees them. */
  private folderAnswers(member: VerifiedSpaceMember): readonly WorkAllowanceRecord[] {
    if (this.roleOf(member) !== 'owner') return []
    return (this.options.workAnswers?.listDurable() ?? []).filter(record => record.scopeKey.startsWith(WORKSPACE_SCOPE))
  }

  private roleOf(member: VerifiedSpaceMember): string | undefined {
    return this.ctx.spaceRegistry.listMembers(member.spaceId)
      .find(item => item.principalId === member.principalId && item.status === 'active')?.role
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
