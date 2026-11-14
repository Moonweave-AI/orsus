/** Host-only, one-question threads with permission-filtered extractive answers; never invokes a model or tools. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Branded } from '@moonweaveai/dsh-brand'
import z from '@moonweaveai/schemastery'
import type { PeerScope } from '@moonweaveai/dsh-typert-protocol'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-space'
import type { FactId } from '@moonweaveai/dsh-experimental-memory'
import type { SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import type { ResidentId } from '../types.ts'
import { ResidentError } from '../errors.ts'
import { knowledgeAssistantCharter } from './knowledge.ts'

/** Identity of one non-resumable, in-memory question thread. */
export type KnowledgeThreadId = Branded<'KnowledgeThreadId'>

/** Deployment limits; all fields are validated before serving questions. */
export const KnowledgeConfig = z.object({
  maxQuestionChars: z.number().step(1).min(1).default(4000),
  maxCitations: z.number().step(1).min(1).default(5),
  excerptChars: z.number().step(1).min(1).default(2000),
})

/** Resolved question limits. */
export interface KnowledgeConfig {
  readonly maxQuestionChars: number
  readonly maxCitations: number
  readonly excerptChars: number
}

/** Non-page sources have no retrieval implementation in the shipped provider. */
export type KnowledgeProtectedSource =
  | { readonly kind: 'session-event'; readonly session: SessionId; readonly seq: SessionSeq }
  | { readonly kind: 'memory-fact'; readonly fact: FactId }

/** Owner-supplied authorization port; absence always denies, and authorization alone never retrieves data. */
export interface KnowledgeAuthorizationAdapter {
  /**
   * Check current authority for an exact source, without reading its content.
   * @param asker - live identity derived from the Host Peer.
   * @param source - exact event or fact under consideration.
   * @returns whether a future owning retrieval adapter may read this source.
   */
  allows(asker: VerifiedSpaceMember, source: KnowledgeProtectedSource): boolean
}

/** One authorized immutable revision excerpt; no uncited generated answer text is returned. */
export interface KnowledgeCitation {
  readonly pageId: Branded<'SpacePageId'>
  readonly revisionId: Branded<'SpaceRevisionId'>
  readonly excerpt: string
}

/** A completed short thread owned by exactly one authenticated asker. */
export interface KnowledgeAnswer {
  readonly threadId: KnowledgeThreadId
  readonly asker: VerifiedSpaceMember
  readonly question: string
  readonly citations: readonly KnowledgeCitation[]
}

/** Refused knowledge operation; no Session, page, task, or memory mutation occurred. */
export class KnowledgeQuestionError extends ResidentError {
  /** @param code - stable reason for refusal; callers own localized presentation and safe next actions. */
  constructor(readonly code: 'knowledge/unauthenticated' | 'knowledge/bad-question' | 'knowledge/unavailable') {
    super('Knowledge question refused; reconnect, check the assistant configuration, or revise the question.')
  }
}

/** Authenticated Host question provider. No request may supply a principal or reuse another question's thread. */
export class KnowledgeQuestionProvider {
  private readonly config: KnowledgeConfig

  /**
   * @param ctx - Host context with live verified-member, Space, and resident services.
   * @param residentId - provisioned knowledge assistant whose exact page scopes cap retrieval.
   * @param config - deployment limits validated here even for same-process construction.
   * @param authorization - optional owner-supplied policy; no permissive policy is shipped.
   */
  constructor(
    private readonly ctx: Context,
    private readonly residentId: ResidentId,
    config: Partial<KnowledgeConfig> = {},
    private readonly authorization?: KnowledgeAuthorizationAdapter,
  ) {
    this.config = KnowledgeConfig(config)
  }

  /**
   * Complete a fresh, isolated short thread synchronously, rechecking exact revisions before returning.
   * @param peer - actual verified Host Peer, never a wire argument.
   * @param request - question only; identity and thread fields are rejected.
   * @returns bounded revision excerpts, or an empty citation list if no sources are permitted.
   * @throws KnowledgeQuestionError on missing authentication, malformed input, or an unavailable/unsafe resident.
   */
  ask(peer: PeerScope, request: { readonly question: string }): KnowledgeAnswer {
    const asker = this.authenticate(peer)
    if (request === null || typeof request !== 'object' || Object.keys(request).length !== 1
      || typeof request.question !== 'string' || request.question.trim().length === 0
      || request.question.length > this.config.maxQuestionChars || request.question.includes('\0')) {
      throw new KnowledgeQuestionError('knowledge/bad-question')
    }
    const resident = this.ctx.residents.get(this.residentId)
    if (resident === undefined || resident.state !== 'active' || resident.charter.personaPage.spaceId !== asker.spaceId
      || resident.charter.role.title !== 'knowledge-assistant' || resident.charter.scopes.some(scope => scope.access !== 'read')
      || Object.values(resident.charter.autonomy).some(level => level > 1)) {
      throw new KnowledgeQuestionError('knowledge/unavailable')
    }
    const template = knowledgeAssistantCharter({
      presetId: resident.charter.presetId,
      personaPage: resident.charter.personaPage,
      pages: resident.charter.scopes.map(grant => grant.scope),
    })
    const pages = new Set(template.scopes.filter(grant => grant.scope.kind === 'space-page').map(grant => grant.scope.id))
    const space = this.ctx.spaceRegistry
    const ordinary = new Set(space.ordinaryNavigationPageIds(asker.spaceId, asker.principalId))
    const citations: KnowledgeCitation[] = []
    for (const hit of space.search(asker.spaceId, request.question.trim(), asker.principalId)) {
      if (!pages.has(hit.pageId) || !ordinary.has(hit.pageId) || space.getPage(hit.pageId)?.spaceId !== asker.spaceId) continue
      const revision = space.resolveReadableRevision(hit.pageId, asker.principalId)
      if (revision === undefined || revision.text === null) continue
      citations.push({
        pageId: hit.pageId as KnowledgeCitation['pageId'],
        revisionId: revision.id as KnowledgeCitation['revisionId'],
        excerpt: revision.text.slice(0, this.config.excerptChars),
      })
      if (citations.length === this.config.maxCitations) break
    }
    this.authenticate(peer)
    return {
      threadId: randomUUID() as KnowledgeThreadId,
      asker: { ...asker },
      question: request.question.trim(),
      citations: citations.filter(citation =>
        space.resolveReadableRevision(citation.pageId, asker.principalId, citation.revisionId) !== undefined),
    }
  }

  /**
   * Authorize a future non-page retrieval implementation; this operation reads no source content.
   * @param peer - actual Host Peer.
   * @param source - exact protected source.
   * @returns false unless a live authenticated asker and an explicit adapter both permit it.
   */
  allowsProtectedSource(peer: PeerScope, source: KnowledgeProtectedSource): boolean {
    const asker = this.ctx.verifiedSpaceMember(peer)
    return !peer.signal.aborted && asker !== undefined && this.authorization?.allows(asker, source) === true
  }

  private authenticate(peer: PeerScope): VerifiedSpaceMember {
    const asker = this.ctx.verifiedSpaceMember(peer)
    if (peer.signal.aborted || asker === undefined) throw new KnowledgeQuestionError('knowledge/unauthenticated')
    return asker
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Opt-in Host-only knowledge questions; no public RPC route is installed. */
    knowledgeQuestions: KnowledgeQuestionProvider
  }
}

/** Cordis plugin object that provides {@link KnowledgeQuestionProvider} as `ctx.knowledgeQuestions`. */
export interface KnowledgeQuestionPlugin {
  readonly name: string
  readonly inject: string[]
  readonly Config: typeof KnowledgeConfig
  apply(ctx: Context, config: KnowledgeConfig): void
}

/**
 * Compose the opt-in Host provider for an already provisioned resident.
 * Import it from `@moonweaveai/dsh-experimental-resident/src/templates/knowledge-provider.ts`.
 * @param residentId - approved knowledge-assistant resident.
 * @param authorization - optional non-page authorization policy; omission denies all non-page sources.
 * @returns a Cordis plugin; the provider disappears when its plugin scope is disposed.
 */
export function createKnowledgeQuestionPlugin(
  residentId: ResidentId,
  authorization?: KnowledgeAuthorizationAdapter,
): KnowledgeQuestionPlugin {
  return {
    name: 'resident-knowledge-questions',
    inject: ['residents', 'spaceRegistry', 'verifiedSpaceMember'],
    Config: KnowledgeConfig,
    apply(ctx: Context, config: KnowledgeConfig): void {
      ctx.provide('knowledgeQuestions', new KnowledgeQuestionProvider(ctx, residentId, config, authorization))
    },
  }
}
