/**
 * Host controller for resident profiles, memory corrections, and charter drafts.
 * Authenticates callers through Space member peer bindings and verifies persona page grants.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller
 */

import { Context } from '@moonweaveai/cordis'
import { FactId, MemoryError, type MemoryActor, type MemoryFact } from '@moonweaveai/dsh-experimental-memory'
import { CharterRevisionConflict, type CharterPatch, ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type SpaceRegistry from '@moonweaveai/dsh-space'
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
  ResidentFactPage,
  ResidentFactView,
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
  // oxlint-disable-next-line typescript/require-await -- async turns synchronous authorization failures into rejections
  async getProfile(request: GetProfileRequest, signal?: AbortSignal): Promise<ResidentProfileView> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId'])
    const resident = this.resolve(member, request.residentId, 'read')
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
   * @param request - Paged facts query; `limit` defaults to {@link DEFAULT_FACT_PAGE_SIZE} and may not exceed {@link MAX_FACT_PAGE_SIZE}.
   * @param signal - Optional cancellation signal.
   * @returns Paged memory facts.
   */
  @Remote
  async listFacts(request: ListFactsRequest, signal?: AbortSignal): Promise<ResidentFactPage> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'limit', 'after'])
    const limit: unknown = request.limit === undefined ? DEFAULT_FACT_PAGE_SIZE : request.limit
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_FACT_PAGE_SIZE) {
      throw badRequest(`limit must be an integer from 1 to ${MAX_FACT_PAGE_SIZE}`)
    }
    if (request.after !== undefined) assertString(request.after, 'after')
    const resident = this.resolve(member, request.residentId, 'read')
    try {
      const page = await this.ctx.memory.listCurrent(
        resident.id,
        request.after === undefined ? { limit } : { limit, after: FactId(request.after) },
      )
      return page.next === undefined
        ? { items: page.items.map(factView) }
        : { items: page.items.map(factView), next: page.next }
    } catch (error: unknown) {
      if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
        throw badRequest('after names no current fact of this resident')
      }
      throw error
    }
  }

  /**
   * Mark a flawed or outdated fact invalid with human attribution and Host timestamp.
   * @param request - Fact invalidation parameters; `reason` is non-empty and at most {@link MAX_REASON_LENGTH} characters.
   * @param signal - Optional cancellation signal.
   * @returns Invalidation confirmation.
   */
  @Remote
  async correctFact(request: CorrectFactRequest, signal?: AbortSignal): Promise<CorrectFactResult> {
    signal?.throwIfAborted()
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'factId', 'reason'])
    assertString(request.factId, 'factId')
    assertReason(request.reason)
    const resident = this.resolve(member, request.residentId, 'write')
    const hostTime = new Date()
    const actor: MemoryActor = { kind: 'human', principal: member.principalId }
    try {
      await this.ctx.memory.correctFact(resident.id, FactId(request.factId), hostTime, request.reason, actor)
    } catch (error: unknown) {
      if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
        throw factNotFound(resident.id, FactId(request.factId))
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
    const member = this.authenticate()
    assertKeys(request, ['residentId', 'baseRevision', 'patch', 'reason'])
    if (!Number.isSafeInteger(request.baseRevision) || request.baseRevision < 0) {
      throw badRequest('baseRevision must be a non-negative safe integer')
    }
    const patch: unknown = request.patch
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw badRequest('patch must be an object')
    }
    assertReason(request.reason)
    const resident = this.resolve(member, request.residentId, 'write')
    const proposer = { kind: 'human' as const, principal: member.principalId }
    try {
      const proposalId = await this.ctx.residentCharters.draftCharter(
        resident.id,
        {
          baseRevision: request.baseRevision,
          patch: request.patch as CharterPatch,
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

  private authenticate(): VerifiedSpaceMember {
    const invocation = this.ctx.invocation
    if (invocation === undefined) {
      throw unauthenticated('invocation context is missing')
    }
    const member = verifiedSpaceMember(invocation.peer)
    if (member === undefined) {
      throw unauthenticated('authenticated Space member peer is required')
    }
    return member
  }

  /**
   * Resolve the resident and check the caller's current standing. An unknown resident and a resident whose persona
   * page is in another Space are indistinguishable, so callers cannot probe resident ids of other Spaces.
   */
  private resolve(member: VerifiedSpaceMember, residentId: string, action: 'read' | 'write'): ResidentView {
    assertString(residentId, 'residentId')
    const resident = this.ctx.residents.get(ResidentId(residentId))
    if (resident === undefined || resident.charter.personaPage.spaceId !== member.spaceId) {
      throw residentNotFound(ResidentId(residentId))
    }
    const personaPage = resident.charter.personaPage

    const registry: SpaceRegistry = this.ctx.spaceRegistry
    const activeMember = registry.listMembers(member.spaceId)
      .find(item => item.principalId === member.principalId && item.status === 'active')
    if (activeMember === undefined) {
      throw forbidden('caller is not an active member of this Space')
    }

    const principal = registry.getPrincipal(member.principalId)
    if (principal === undefined || !['local-user', 'account'].includes(principal.kind)) {
      throw forbidden('caller is not an active human Space principal')
    }

    try {
      registry.assertPageAction(personaPage.pageId, member.principalId, action)
    } catch (error: unknown) {
      throw forbidden(error instanceof Error ? error.message : 'persona page access denied')
    }

    return resident
  }
}

/** Page size used when a `listFacts` request omits `limit`. */
export const DEFAULT_FACT_PAGE_SIZE = 20

/** Largest `limit` a `listFacts` request may ask for. */
export const MAX_FACT_PAGE_SIZE = 100

/** Longest accepted `reason` for fact corrections and charter drafts, in UTF-16 code units. */
export const MAX_REASON_LENGTH = 500

function badRequest(message: string): RemoteError<'gateway/bad-request'> {
  return new RemoteError('gateway/bad-request', message, {})
}

function assertString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw badRequest(`${name} must be a string`)
}

function assertReason(value: unknown): asserts value is string {
  assertString(value, 'reason')
  if (value.trim() === '' || value.length > MAX_REASON_LENGTH) {
    throw badRequest(`reason must be non-empty and at most ${MAX_REASON_LENGTH} characters`)
  }
}

/** Accept exactly the listed request keys; identity keys such as `actor` are never accepted. */
function assertKeys(request: unknown, allowed: readonly string[]): void {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw badRequest('request must be an object')
  }
  for (const key of Object.keys(request)) {
    if (!allowed.includes(key)) throw badRequest(`unexpected request field '${key}'`)
  }
}

function factView(fact: MemoryFact): ResidentFactView {
  const view = {
    id: fact.id,
    statement: fact.statement,
    entities: [...fact.entities],
    validFrom: fact.validFrom.getTime(),
    source: { session: fact.source.session, seq: fact.source.seq },
    trust: fact.trust,
  }
  return fact.invalidAt === undefined ? view : { ...view, invalidAt: fact.invalidAt.getTime() }
}

export default ResidentProfileController
