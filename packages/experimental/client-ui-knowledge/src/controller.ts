/** Knowledge questions for one verified Space member. Retrieval stays off the model-visible surface. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { FactId, type MemoryItem } from '@moonweaveai/cantilune-experimental-memory'
import type {} from '@moonweaveai/cantilune-experimental-memory'
import type { ResidentView } from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/cantilune-experimental-space-peer-auth'
import type {} from '@moonweaveai/cantilune-experimental-space-peer-auth'
import type {} from '@moonweaveai/cantilune-experimental-workforce'
import { SessionId } from '@moonweaveai/cantilune-session'
import type {} from '@moonweaveai/cantilune-session'
import { SessionQueryError, type SessionSearchHit } from '@moonweaveai/cantilune-session-query'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import type {} from '@moonweaveai/cantilune-space'
import { contentReferenceLink } from '@moonweaveai/cantilune-space/references'
import { Remote, RemoteError, TypertRemoteService, type PeerScope, type RemoteErrorDetailsMap } from '@moonweaveai/cantilune-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { Domain } from '@moonweaveai/cantilune-storage-domain'
import { knowledgeDomain } from './storage.ts'
import type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig,
  KnowledgeTaskRequest, KnowledgeThreadRequest, KnowledgeWriteResult,
} from './types.ts'
import { publicationTitles, type KnowledgePublicationLanguage } from './publication-locales.ts'

/** Positive integer limits. Omitted fields use the defaults. */
export const Config = z.object({
  maxQuestionChars: z.number().step(1).min(1).default(4000),
  maxPageHits: z.number().step(1).min(1).default(5),
  maxSessionHits: z.number().step(1).min(1).default(5),
  maxFactHits: z.number().step(1).min(1).default(5),
  maxThreads: z.number().step(1).min(1).default(200),
  excerptChars: z.number().step(1).min(1).default(2000),
})

/** Host services read on every question. */
export const inject = ['residents', 'spaceRegistry', 'verifiedSpaceMember', 'sessionQuery', 'memory', 'storageDomain']

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Knowledge questions for the caller's verified Space membership. */
    knowledgePage: KnowledgeController
  }
}

type Asker = VerifiedSpaceMember & { readonly peer: PeerScope }

type StoredCitation =
  | Extract<KnowledgeCitation, { kind: 'page' | 'session' }>
  | { readonly kind: 'fact'; readonly factId: string; readonly excerpt: string; readonly sourceSessionId: string }

/** Remote `knowledgePage` controller. */
export class KnowledgeController extends TypertRemoteService {
  /** @param ctx - Host services.
   * @param config - validated question limits.
   * @param domain - package-owned evidence store.
   */
  constructor(
    ctx: Context,
    private readonly config: KnowledgeConfig,
    private readonly domain: Domain<typeof knowledgeDomain>,
  ) {
    super(ctx, 'knowledgePage')
  }

  /**
   * Answer from pages, Sessions, and facts the caller can read now.
   * @param request - a single `question` field.
   * @param signal - cancellation for this call.
   * @returns the thread id, trimmed question, joined excerpts, and citations.
   * @throws RemoteError when the caller is unsigned, the question is malformed, or no safe assistant is available.
   */
  @Remote
  async ask(request: KnowledgeAskRequest, signal: AbortSignal): Promise<KnowledgeAnswer> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const question = requireQuestion(request, this.config.maxQuestionChars)
    const resident = this.assistant(asker.spaceId)
    let stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'] = 'session-search'
    try {
      const sessions = await this.sessionCitations(asker, question, signal)
      stage = 'memory-search'
      const facts = await this.factCitations(asker, resident, question, signal)
      const currentFacts = await Promise.all(facts.map(async citation => ({
        citation,
        current: await this.ctx.memory.hasCurrentFact(resident.id, FactId(citation.factId)),
      })))
      const collect = (): StoredCitation[] => {
        signal.throwIfAborted()
        this.assertAsker(asker)
        const currentAssistant = this.assistant(asker.spaceId)
        if (currentAssistant.id !== resident.id || currentAssistant.charter.revision !== resident.charter.revision) throw unavailable('evidence')
        const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
        return [
          ...this.pageCitations(asker, currentAssistant, question),
          ...(sessions ?? []).filter(citation => allowed.has(citation.sessionId)),
          ...currentFacts.filter(item => item.current && allowed.has(item.citation.sourceSessionId)).map(item => item.citation),
        ]
      }
      stage = 'evidence'
      const threadId = randomUUID()
      const stored = await this.domain.transaction((tx) => {
        const accepted = collect()
        const sources = accepted.map(storeCitation)
        const threads = tx.table('threads')
        const ordered = [...threads.entries()].sort(([, left], [, right]) => left.createdAt - right.createdAt)
        const remove = threads.size - this.config.maxThreads + 1
        for (const [key] of ordered.slice(0, Math.max(0, remove))) threads.delete(key)
        threads.put(threadId, { spaceId: asker.spaceId, principalId: asker.principalId, residentId: resident.id,
          createdAt: Date.now(), sources })
        return accepted
      })
      await Promise.all(currentFacts.map(async (item) => {
        if (item.current) item.current = await this.ctx.memory.hasCurrentFact(resident.id, FactId(item.citation.factId))
      }))
      const published = new Set(collect().map(citation => JSON.stringify(citation)))
      const citations = stored.filter(citation => published.has(JSON.stringify(citation))).map(present)
      return {
        spaceId: asker.spaceId, threadId, question, answer: citations.map(item => item.excerpt).join('\n\n'), citations,
        ...(sessions === null ? { sessionSearchDisabled: true as const } : {}),
      }
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted()
      if (isAbort(error) || error instanceof RemoteError) throw error
      throw unavailable(stage)
    }
  }

  /**
   * Create a private content page with readable references from the retained thread.
   * @param request - a single `threadId` field.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
   */
  @Remote
  saveAsPage(request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write(request, signal, 'content')
  }

  /**
   * Create an unassigned private Inbox draft with readable references from the retained thread.
   * @param request - thread identity and optional publication language.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
   */
  @Remote
  makeTask(request: KnowledgeTaskRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write(request, signal, 'task')
  }

  private authenticate(): Asker {
    const invocation = this.ctx.invocation
    if (invocation === undefined || invocation.peer.signal.aborted) throw unauthenticated()
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated()
    let members
    try {
      members = this.ctx.spaceRegistry.listMembers(member.spaceId)
    } catch (error) {
      if (isAbort(error)) throw error
      throw unauthenticated()
    }
    if (!members.some(item => item.principalId === member.principalId && item.status === 'active')) throw unauthenticated()
    return { ...member, peer: invocation.peer }
  }

  private assertAsker(expected: Asker): void {
    const current = this.authenticate()
    if (current.peer !== expected.peer || current.spaceId !== expected.spaceId || current.principalId !== expected.principalId) {
      throw unauthenticated()
    }
  }

  private assistant(spaceId: string): ResidentView {
    const admission = this.ctx.get('workforceAdmission')
    const [match, another] = this.ctx.residents.list().filter((resident) => {
      return safeAssistant(resident, spaceId) && admission?.refusal(resident.id, 'assignment') === undefined
    })
    if (match === undefined || another !== undefined) throw unavailable('assistant')
    return match
  }

  private pageCitations(asker: VerifiedSpaceMember, resident: ResidentView, question: string): StoredCitation[] {
    const space = this.ctx.spaceRegistry
    const charter = charterPageIds(resident)
    const ordinary = new Set(space.ordinaryNavigationPageIds(asker.spaceId, asker.principalId))
    const citations: StoredCitation[] = []
    for (const hit of space.search(asker.spaceId, question, asker.principalId)) {
      if (citations.length >= this.config.maxPageHits) break
      if (!charter.has(hit.pageId) || !ordinary.has(hit.pageId)) continue
      const page = space.getPage(hit.pageId)
      if (page === undefined || page.spaceId !== asker.spaceId) continue
      const revision = this.readablePage(hit.pageId, asker.principalId)
      if (revision === undefined) continue
      citations.push({
        kind: 'page', pageId: hit.pageId, revisionId: revision.id, title: hit.title,
        excerpt: revision.text.slice(0, this.config.excerptChars),
      })
    }
    return citations
  }

  private readablePage(pageId: string, principalId: string): { readonly id: string; readonly text: string } | undefined {
    const space = this.ctx.spaceRegistry
    const current = space.resolveReadableRevision(pageId, principalId)
    if (current === undefined || current.text === null || current.text.length === 0) return undefined
    try {
      space.assertPageAction(pageId, principalId, 'read', current.id)
    } catch (error) {
      if (error instanceof SpaceStateError) return undefined
      throw error
    }
    const pinned = space.resolveReadableRevision(pageId, principalId, current.id)
    if (pinned === undefined || pinned.text === null || pinned.text.length === 0) return undefined
    return { id: pinned.id, text: pinned.text }
  }

  private async sessionCitations(asker: VerifiedSpaceMember, question: string, signal: AbortSignal):
  Promise<Extract<StoredCitation, { kind: 'session' }>[] | null> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    let page
    try {
      page = await this.ctx.sessionQuery.searchSessions({
        query: question,
        sessionFilters: [{ kind: 'id', values: [...allowed].map(id => SessionId(id)) }],
        limit: this.config.maxSessionHits,
      }, { signal })
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SEARCH_DISABLED') return null
      throw error
    }
    signal.throwIfAborted()
    const citations: Extract<StoredCitation, { kind: 'session' }>[] = []
    for (const hit of page.items) {
      if (citations.length >= this.config.maxSessionHits) break
      const citation = sessionCitation(hit, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private async factCitations(
    asker: VerifiedSpaceMember, resident: ResidentView, question: string, signal: AbortSignal,
  ): Promise<Extract<StoredCitation, { kind: 'fact' }>[]> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    const items = await this.ctx.memory.recall({ resident: resident.id, text: question, limit: this.config.maxFactHits, minTrust: 'internal' })
    signal.throwIfAborted()
    const citations: Extract<StoredCitation, { kind: 'fact' }>[] = []
    for (const item of items) {
      if (citations.length >= this.config.maxFactHits) break
      const citation = factCitation(item, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private async write(
    request: KnowledgeThreadRequest, signal: AbortSignal, kind: 'content' | 'task',
  ): Promise<KnowledgeWriteResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const task = kind === 'task' ? requireTaskRequest(request) : undefined
    const threadId = task?.threadId ?? requireThreadId(request)
    const thread = this.domain.table('threads').get(threadId)
    if (thread?.principalId !== asker.principalId || thread.spaceId !== asker.spaceId) throw notFound()

    try {
      const space = this.ctx.spaceRegistry
      const assistant = this.assistant(asker.spaceId)
      if (assistant.id !== thread.residentId) throw unavailable()
      const charter = charterPageIds(assistant)
      const approved = thread.sources.flatMap((source) => {
        if (source.kind !== 'page' || !charter.has(source.pageId)) return []
        return this.sharedRevision(asker, source.pageId, source.revisionId) ? [source] : []
      })
      if (approved.length === 0) throw forbidden()
      const authorize = (): void => {
        signal.throwIfAborted()
        this.assertAsker(asker)
        const current = this.assistant(asker.spaceId)
        if (current.id !== assistant.id || current.charter.revision !== assistant.charter.revision) throw unavailable()
        if (approved.some(source => !this.sharedRevision(asker, source.pageId, source.revisionId))) throw forbidden()
      }
      const text = approved.map((source) => {
        const link = contentReferenceLink({ type: 'page', spaceId: asker.spaceId, pageId: source.pageId, revisionId: source.revisionId })
        return `- [Source](${link})`
      }).join('\n')
      const identity = { spaceId: asker.spaceId, actorId: asker.principalId, requestId: `knowledge:${kind}:${threadId}`, text }
      const titles = task === undefined ? undefined : publicationTitles[task.language]
      const created = titles !== undefined
        ? await space.createInboxDraft({
          ...identity, title: titles.taskTitle, inboxProjectTitle: titles.inboxTitle,
          retryTitles: Object.values(publicationTitles).map(item => item.taskTitle),
        }, authorize)
        : await space.createPage({
          ...identity, kind, title: 'Knowledge references', bodyKind: 'prose', mediaType: 'text/markdown', audience: 'private',
        }, authorize)
      return { pageId: created.page.id }
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted()
      if (isAbort(error) || error instanceof RemoteError) throw error
      if (error instanceof SpaceStateError) throw forbidden()
      throw unavailable()
    }
  }

  private sharedRevision(asker: VerifiedSpaceMember, pageId: string, revisionId: string): boolean {
    const space = this.ctx.spaceRegistry
    const page = space.getPage(pageId)
    if (page === undefined || page.spaceId !== asker.spaceId) return false
    const members = space.listMembers(asker.spaceId).filter(member => member.status === 'active')
    const readers = new Set(['owner', asker.principalId, ...members.map(member => member.principalId)])
    return [...readers].every((reader) => {
      try {
        space.assertPageAction(pageId, reader, 'read', revisionId)
        return space.resolveReadableRevision(pageId, reader, revisionId) !== undefined
      } catch (error) {
        if (error instanceof SpaceStateError) return false
        throw error
      }
    })
  }
}

function safeAssistant(resident: ResidentView, spaceId: string): boolean {
  if (resident.state !== 'active') return false
  const role = resident.charter.role?.title.trim().toLowerCase()
  if (role !== 'knowledge-assistant' && role !== 'knowledge assistant') return false
  if (resident.charter.personaPage.spaceId !== spaceId) return false
  if (resident.charter.scopes.some(grant => grant.access !== 'read')) return false
  return !Object.values(resident.charter.autonomy).some(level => level > 1)
}

function charterPageIds(resident: ResidentView): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const grant of resident.charter.scopes) {
    if (grant.scope.kind === 'space-page') ids.add(grant.scope.id)
  }
  return ids
}

function allowedSessions(
  space: Pick<Context['spaceRegistry'], 'sessionBindings'>, principalId: string, spaceId: string,
): ReadonlySet<string> {
  const allowed = new Set<string>()
  for (const binding of space.sessionBindings(principalId)) {
    if (binding.spaceId === spaceId) allowed.add(binding.sessionId)
  }
  return allowed
}

function sessionCitation(hit: SessionSearchHit, allowed: ReadonlySet<string>, excerptChars: number): Extract<StoredCitation, { kind: 'session' }> | undefined {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  const id = hit.header?.id
  if (typeof id !== 'string' || !allowed.has(id)) return undefined
  const match = hit.bestMatch
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  if (match == null) return undefined
  const { snippet, seq } = match
  if (typeof snippet !== 'string' || snippet.trim().length === 0) return undefined
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
  return { kind: 'session', sessionId: id, seq, excerpt: snippet.slice(0, excerptChars) }
}

function factCitation(item: MemoryItem, allowed: ReadonlySet<string>, excerptChars: number): Extract<StoredCitation, { kind: 'fact' }> | undefined {
  if (item.untrustedMarker) return undefined
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  const session = item.source?.session
  if (typeof session !== 'string' || !allowed.has(session)) return undefined
  if (item.statement.trim().length === 0 || item.id.length === 0) return undefined
  return { kind: 'fact', factId: item.id, sourceSessionId: session, excerpt: item.statement.slice(0, excerptChars) }
}

function storeCitation(citation: StoredCitation) {
  if (citation.kind === 'page') return { kind: citation.kind, pageId: citation.pageId, revisionId: citation.revisionId }
  const { excerpt: _excerpt, ...reference } = citation
  return reference
}

function present(citation: StoredCitation): KnowledgeCitation {
  if (citation.kind === 'fact') return { kind: 'fact', factId: citation.factId, excerpt: citation.excerpt }
  return citation
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function requireQuestion(value: unknown, maxChars: number): string {
  if (!plain(value) || !exactKeys(value, ['question'])) throw badQuestion()
  const question = value.question
  if (typeof question !== 'string' || question.length > maxChars || question.includes('\0')) throw badQuestion()
  const trimmed = question.trim()
  if (trimmed.length === 0) throw badQuestion()
  return trimmed
}

function requireThreadId(value: unknown): string {
  if (!plain(value) || !exactKeys(value, ['threadId'])) throw badRequest()
  const threadId = value.threadId
  if (typeof threadId !== 'string' || threadId.length === 0 || threadId.length > 128 || threadId.includes('\0') || threadId.trim() !== threadId) {
    throw badRequest()
  }
  return threadId
}

function requireTaskRequest(value: unknown): { threadId: string; language: KnowledgePublicationLanguage } {
  if (!plain(value)) throw badRequest()
  if (exactKeys(value, ['threadId'])) return { threadId: requireThreadId(value), language: 'en' }
  if (!exactKeys(value, ['threadId', 'language']) || (value.language !== 'en' && value.language !== 'zh')) throw badRequest()
  return { threadId: requireThreadId({ threadId: value.threadId }), language: value.language }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function unauthenticated(): RemoteError<'knowledge/unauthenticated'> {
  return new RemoteError('knowledge/unauthenticated', 'Sign in as a Space member.', {})
}

function badQuestion(): RemoteError<'knowledge/bad-question'> {
  return new RemoteError('knowledge/bad-question', 'The question is not valid.', {})
}

function badRequest(): RemoteError<'knowledge/bad-request'> {
  return new RemoteError('knowledge/bad-request', 'The request is not valid.', {})
}

function unavailable(stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'] = 'publication'): RemoteError<'knowledge/unavailable'> {
  return new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', { stage })
}

function forbidden(): RemoteError<'knowledge/forbidden'> {
  return new RemoteError('knowledge/forbidden', 'The page cannot be created.', {})
}

function notFound(): RemoteError<'knowledge/not-found'> {
  return new RemoteError('knowledge/not-found', 'The question thread is unavailable.', {})
}
