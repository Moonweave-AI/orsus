/**
 * Host controller for resident profiles, memory corrections, and charter drafts.
 * Authenticates callers through Space member peer bindings and verifies persona page grants.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller
 */

import { Context } from '@moonweaveai/cordis'
import { MemoryError, type MemoryActor, type MemoryFact, type MemoryPage } from '@moonweaveai/dsh-experimental-memory'
import { CharterRevisionConflict, type ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import { verifiedSpaceMember, type VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import {
  factNotFound,
  forbidden,
  residentNotFound,
  revisionConflict,
  unauthenticated,
} from './errors.ts'
import type {
  CorrectFactRequest,
  CorrectFactResult,
  DraftCharterRequest,
  DraftCharterResult,
  GetProfileRequest,
  ListFactsRequest,
  ResidentProfileView,
} from './types.ts'

export * from './types.ts'
export * from './errors.ts'

/** The services required by {@link ResidentProfileController}. */
export const inject = ['spaceRegistry', 'residents', 'memory', 'residentCharters']

/**
 * Controller exposing Typert Remote RPC endpoints for resident profile, memory facts,
 * and charter revision drafts under the `residentProfile` namespace.
 */
export class ResidentProfileController extends TypertRemoteService {
  static readonly inject = inject

  /**
   * Initialize the resident profile controller.
   * @param ctx - Host context containing the required services.
   */
  constructor(ctx: Context) {
    super(ctx, 'residentProfile')
  }

  /**
   * Retrieve a resident's profile including charter, duties, autonomy matrix, and current threads.
   * @param request - Profile request containing the resident identifier.
   * @param signal - Optional cancellation signal.
   * @returns Complete resident profile view.
   */
  @Remote
  async getProfile(request: GetProfileRequest, signal?: AbortSignal): Promise<ResidentProfileView> {
    signal?.throwIfAborted()
    const { resident } = this.authorize(request, 'read')
    await Promise.resolve()
    return {
      residentId: resident.id,
      name: resident.name,
      state: resident.state,
      revision: resident.charterRevision,
      charter: resident.charter,
      duties: resident.charter.duties,
      autonomy: resident.charter.autonomy,
      threads: this.ctx.residents.threads(resident.id),
    }
  }

  /**
   * List current facts for a resident.
   * @param request - Paged facts query for the resident.
   * @param signal - Optional cancellation signal.
   * @returns Paged memory facts.
   */
  @Remote
  async listFacts(request: ListFactsRequest, signal?: AbortSignal): Promise<MemoryPage<MemoryFact>> {
    signal?.throwIfAborted()
    const { resident } = this.authorize(request, 'read')
    const limit = typeof request.limit === 'number' && Number.isSafeInteger(request.limit) && request.limit > 0
      ? request.limit
      : 20
    return await this.ctx.memory.listCurrent(resident.id, { limit, after: request.after })
  }

  /**
   * Mark a flawed or outdated fact invalid with human attribution and Host timestamp.
   * @param request - Fact invalidation parameters.
   * @param signal - Optional cancellation signal.
   * @returns Invalidation confirmation.
   */
  @Remote
  async correctFact(request: CorrectFactRequest, signal?: AbortSignal): Promise<CorrectFactResult> {
    signal?.throwIfAborted()
    if (typeof request.factId !== 'string' || typeof request.reason !== 'string') {
      throw new RemoteError('gateway/bad-request', 'factId and reason are required', {})
    }
    const { member, resident } = this.authorize(request, 'write')
    const hostTime = new Date()
    const actor: MemoryActor = { kind: 'human', principal: member.principalId }
    try {
      await this.ctx.memory.correctFact(resident.id, request.factId, hostTime, request.reason, actor)
    } catch (error: unknown) {
      if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
        throw factNotFound(resident.id, request.factId)
      }
      throw error
    }
    return { ok: true }
  }

  /**
   * Create a draft charter revision without applying it.
   * @param request - Draft revision request including base revision and patch.
   * @param signal - Optional cancellation signal.
   * @returns Staged charter proposal result.
   */
  @Remote
  async draftCharter(request: DraftCharterRequest, signal?: AbortSignal): Promise<DraftCharterResult> {
    signal?.throwIfAborted()
    if (
      typeof request.baseRevision !== 'number'
      || typeof request.patch !== 'object'
      || typeof request.reason !== 'string'
    ) {
      throw new RemoteError('gateway/bad-request', 'baseRevision, patch, and reason are required', {})
    }
    const { member, resident } = this.authorize(request, 'write')
    const proposer = { kind: 'human' as const, principal: member.principalId }
    try {
      const proposalId = await this.ctx.residentCharters.draftCharter(
        resident.id,
        {
          baseRevision: request.baseRevision,
          patch: request.patch,
          reason: request.reason,
        },
        proposer,
        signal,
      )
      return { proposalId, state: 'draft' }
    } catch (error: unknown) {
      if (error instanceof CharterRevisionConflict) {
        throw revisionConflict(resident.id, error.expected, error.current)
      }
      throw error
    }
  }

  private authorize(
    request: { readonly residentId: ResidentId },
    action: 'read' | 'write',
  ): { readonly member: VerifiedSpaceMember; readonly resident: ResidentView } {
    if (typeof request.residentId !== 'string') {
      throw new RemoteError('gateway/bad-request', 'residentId is required', {})
    }

    const invocation = this.ctx.invocation
    if (invocation === undefined) {
      throw unauthenticated('invocation context is missing')
    }

    const member = verifiedSpaceMember(invocation.peer)
    if (member === undefined) {
      throw unauthenticated('authenticated Space member peer is required')
    }

    assertNotForgedActor(request, member.principalId)

    const resident = this.ctx.residents.get(request.residentId)
    if (resident === undefined) {
      throw residentNotFound(request.residentId)
    }

    const personaPage = resident.charter.personaPage
    if (personaPage.spaceId !== member.spaceId) {
      throw forbidden('resident persona page does not belong to the authenticated Space')
    }

    const activeMember = this.ctx.spaceRegistry.listMembers(member.spaceId)
      .find(item => item.principalId === member.principalId && item.status === 'active')
    if (activeMember === undefined) {
      throw forbidden('caller is not an active member of this Space')
    }

    const principal = this.ctx.spaceRegistry.getPrincipal(member.principalId)
    if (principal === undefined || !['local-user', 'account'].includes(principal.kind)) {
      throw forbidden('caller is not an active human Space principal')
    }

    try {
      this.ctx.spaceRegistry.assertPageAction(personaPage.pageId, member.principalId, action)
    } catch (error: unknown) {
      throw forbidden(error instanceof Error ? error.message : 'persona page access denied')
    }

    return { member, resident }
  }
}

function assertNotForgedActor(request: object, principalId: string): void {
  const record = request as Record<string, unknown>
  for (const key of ['actor', 'principal', 'proposer', 'actorId', 'principalId']) {
    if (key in record && record[key] !== undefined) {
      const val = record[key]
      const actual = typeof val === 'object' && val !== null && 'principal' in val
        ? val.principal
        : val
      if (actual !== principalId) {
        throw forbidden('forged actor input is forbidden')
      }
    }
  }
}

export default ResidentProfileController
