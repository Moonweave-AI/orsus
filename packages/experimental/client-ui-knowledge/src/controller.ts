/** Knowledge questions for one verified Space member. Retrieval stays off the model-visible surface. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { MemoryItem } from '@moonweaveai/dsh-experimental-memory'
import type {} from '@moonweaveai/dsh-experimental-memory'
import type { ResidentView } from '@moonweaveai/dsh-experimental-resident'
import type {} from '@moonweaveai/dsh-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import type {} from '@moonweaveai/dsh-experimental-space-peer-auth'
import { appendPluginRecord, SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-session'
import type { SessionSearchHit } from '@moonweaveai/dsh-session-query'
import type {} from '@moonweaveai/dsh-session-query'
import { SpaceStateError } from '@moonweaveai/dsh-space'
import type {} from '@moonweaveai/dsh-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import z from '@moonweaveai/schemastery'
import type {
  KnowledgeAnswer, KnowledgeAskRequest, KnowledgeCitation, KnowledgeConfig, KnowledgeContextRecord,
  KnowledgeThreadRequest, KnowledgeWriteResult,
} from './types.ts'

/** Positive integer limits. Omitted fields use the defaults. */
export const Config = z.object({
  maxQuestionChars: z.number().step(1).min(1).default(4000),
  maxPageHits: z.number().step(1).min(1).default(5),
  maxSessionHits: z.number().step(1).min(1).default(5),
  maxFactHits: z.number().step(1).min(1).default(5),
  excerptChars: z.number().step(1).min(1).default(2000),
})

/** Host services read on every question. */
export const inject = ['residents', 'spaceRegistry', 'verifiedSpaceMember', 'sessionQuery', 'memory', 'sessions']

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Knowledge questions for the caller's verified Space membership. */
    knowledgePage: KnowledgeController
  }
}

declare module '@moonweaveai/dsh-session/types' {
  interface PluginRecordMap {
    /**
     * Pages, Sessions, and facts the asker could read when the question was answered.
     * `appendPluginRecord` stores this as an ignorable log-only event.
     */
    'plugin:client-ui-knowledge/context': KnowledgeContextRecord
  }
}

type StoredCitation =
  | Extract<KnowledgeCitation, { kind: 'page' | 'session' }>
  | { readonly kind: 'fact'; readonly factId: string; readonly excerpt: string; readonly sourceSessionId: string }

interface StoredThread {
  readonly spaceId: string
  readonly principalId: string
  readonly question: string
  readonly citations: readonly StoredCitation[]
}

/** Remote `knowledgePage` controller. */
export class KnowledgeController extends TypertRemoteService {
  static readonly inject = inject
  private readonly threads = new Map<string, StoredThread>()

  /**
   * @param ctx - Host with residents, Space, sessions, session query, and memory.
   * @param config - validated question limits.
   */
  constructor(ctx: Context, private readonly config: KnowledgeConfig) {
    super(ctx, 'knowledgePage')
    ctx.effect(() => () => { this.threads.clear() }, 'client-ui-knowledge: forget question threads')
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
    let stored: StoredCitation[]
    try {
      signal.throwIfAborted()
      stored = [
        ...this.pageCitations(asker, resident, question),
        ...await this.sessionCitations(asker, question, signal),
        ...await this.factCitations(asker, resident, question, signal),
      ]
    } catch (error) {
      if (isAbort(error) || error instanceof RemoteError) throw error
      throw unavailable()
    }
    signal.throwIfAborted()
    this.authenticate()
    try {
      return this.remember(asker, question, this.recheck(asker, stored))
    } catch (error) {
      if (isAbort(error) || error instanceof RemoteError) throw error
      throw unavailable()
    }
  }

  /**
   * Create a content page from citations that are still readable.
   * @param request - a single `threadId` field.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when authentication, the thread, or page creation fails.
   */
  @Remote
  saveAsPage(request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write('content', request, signal)
  }

  /**
   * Create a draft task page from citations that are still readable.
   * @param request - a single `threadId` field.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when authentication, the thread, or page creation fails.
   */
  @Remote
  makeTask(request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write('task', request, signal)
  }

  private authenticate(): VerifiedSpaceMember {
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
    if (!members.some(item => item.principalId === member.principalId)) throw unauthenticated()
    return member
  }

  private assistant(spaceId: string): ResidentView {
    const matches = this.ctx.residents.list().filter(resident => safeAssistant(resident, spaceId))
    if (matches.length !== 1) throw unavailable()
    const match = matches[0]
    /* v8 ignore next -- a one-element list has that resident */
    if (match === undefined) throw unavailable()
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
        kind: 'page', pageId: hit.pageId, revisionId: revision.id,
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

  private async sessionCitations(asker: VerifiedSpaceMember, question: string, signal: AbortSignal): Promise<StoredCitation[]> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    const page = await this.ctx.sessionQuery.searchSessions({
      query: question,
      sessionFilters: [{ kind: 'id', values: [...allowed].map(id => SessionId(id)) }],
      limit: this.config.maxSessionHits,
    }, { signal })
    signal.throwIfAborted()
    const citations: StoredCitation[] = []
    for (const hit of page.items) {
      if (citations.length >= this.config.maxSessionHits) break
      const citation = sessionCitation(hit, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private async factCitations(
    asker: VerifiedSpaceMember, resident: ResidentView, question: string, signal: AbortSignal,
  ): Promise<StoredCitation[]> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    const items = await this.ctx.memory.recall({ resident: resident.id, text: question, limit: this.config.maxFactHits })
    signal.throwIfAborted()
    const citations: StoredCitation[] = []
    for (const item of items) {
      if (citations.length >= this.config.maxFactHits) break
      const citation = factCitation(item, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private remember(asker: VerifiedSpaceMember, question: string, stored: readonly StoredCitation[]): KnowledgeAnswer {
    const citations = stored.map(present)
    const threadId = randomUUID()
    const session = this.ctx.sessions.create()
    const record: KnowledgeContextRecord = { spaceId: asker.spaceId, principalId: asker.principalId, question, citations }
    appendPluginRecord(session, 'plugin:client-ui-knowledge/context', record)
    this.threads.set(threadId, { spaceId: asker.spaceId, principalId: asker.principalId, question, citations: stored })
    return { threadId, question, answer: citations.map(item => item.excerpt).join('\n\n'), citations }
  }

  private async write(kind: 'content' | 'task', request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const threadId = requireThreadId(request)
    const thread = this.threads.get(threadId)
    if (thread === undefined) throw notFound()
    if (thread.principalId !== asker.principalId) throw notFound()
    if (thread.spaceId !== asker.spaceId) throw notFound()
    signal.throwIfAborted()
    let citations: StoredCitation[]
    try {
      citations = this.recheck(asker, thread.citations)
    } catch (error) {
      if (isAbort(error) || error instanceof RemoteError) throw error
      throw unavailable()
    }
    this.authenticate()
    signal.throwIfAborted()
    try {
      const created = await this.ctx.spaceRegistry.createPage({
        spaceId: asker.spaceId,
        title: thread.question.slice(0, 80),
        kind,
        bodyKind: 'prose',
        mediaType: 'text/markdown',
        text: pageBody(thread.question, citations.map(present)),
        actorId: asker.principalId,
        ...(kind === 'task' ? { status: 'draft' as const } : {}),
      }, () => {
        this.authenticate()
        if (!sameCitations(citations, this.recheck(asker, citations))) throw sourceChanged()
      })
      await this.restrictToAsker(created.page.id, asker.principalId)
      return { pageId: created.page.id }
    } catch (error) {
      if (isAbort(error) || error instanceof RemoteError) throw error
      if (error instanceof SpaceStateError && error.code === 'page/forbidden') throw forbidden()
      throw unavailable()
    }
  }

  /**
   * Hide the saved copy from every other member. Cited excerpts may come from sources only the asker can read.
   * The page exists with Space-wide visibility until this call completes, so a failure deletes it.
   */
  private async restrictToAsker(pageId: string, principalId: string): Promise<void> {
    const space = this.ctx.spaceRegistry
    try {
      await space.setAudience(pageId, 'private', principalId)
    } catch (error) {
      try {
        await space.deletePage(pageId)
      } catch (deleteError) {
        throw new AggregateError([error, deleteError], 'knowledge page could not be restricted or removed')
      }
      throw error
    }
  }

  private recheck(asker: VerifiedSpaceMember, stored: readonly StoredCitation[]): StoredCitation[] {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    const citations: StoredCitation[] = []
    for (const citation of stored) {
      if (citation.kind === 'page') {
        const text = this.pinnedText(citation.pageId, asker.principalId, citation.revisionId)
        if (text === undefined) continue
        citations.push({
          kind: 'page', pageId: citation.pageId, revisionId: citation.revisionId,
          excerpt: text.slice(0, this.config.excerptChars),
        })
        continue
      }
      const sessionId = citation.kind === 'session' ? citation.sessionId : citation.sourceSessionId
      if (allowed.has(sessionId)) citations.push(citation)
    }
    return citations
  }

  private pinnedText(pageId: string, principalId: string, revisionId: string): string | undefined {
    const space = this.ctx.spaceRegistry
    try {
      space.assertPageAction(pageId, principalId, 'read', revisionId)
    } catch (error) {
      if (error instanceof SpaceStateError) return undefined
      throw error
    }
    const revision = space.resolveReadableRevision(pageId, principalId, revisionId)
    if (revision === undefined || revision.text === null || revision.text.length === 0) return undefined
    return revision.text
  }
}

function safeAssistant(resident: ResidentView, spaceId: string): boolean {
  if (resident.state !== 'active') return false
  if (resident.charter.role.title !== 'knowledge-assistant') return false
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

interface BindingSource {
  sessionBindings(actorId: string): readonly { readonly sessionId: string; readonly spaceId: string }[]
}

function allowedSessions(space: BindingSource, principalId: string, spaceId: string): ReadonlySet<string> {
  const allowed = new Set<string>()
  for (const binding of space.sessionBindings(principalId)) {
    if (binding.spaceId === spaceId) allowed.add(binding.sessionId)
  }
  return allowed
}

function sessionCitation(hit: SessionSearchHit, allowed: ReadonlySet<string>, excerptChars: number): StoredCitation | undefined {
  const id = hit.header?.id
  if (typeof id !== 'string' || !allowed.has(id)) return undefined
  const match = hit.bestMatch
  if (match == null) return undefined
  const { snippet, seq } = match
  if (typeof snippet !== 'string' || snippet.trim().length === 0) return undefined
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
  return { kind: 'session', sessionId: id, seq, excerpt: snippet.slice(0, excerptChars) }
}

function factCitation(item: MemoryItem, allowed: ReadonlySet<string>, excerptChars: number): StoredCitation | undefined {
  const session = item.source?.session
  if (typeof session !== 'string' || !allowed.has(session)) return undefined
  if (item.statement.trim().length === 0 || item.id.length === 0) return undefined
  return { kind: 'fact', factId: item.id, sourceSessionId: session, excerpt: item.statement.slice(0, excerptChars) }
}

function sameCitations(a: readonly StoredCitation[], b: readonly StoredCitation[]): boolean {
  return a.length === b.length && a.every((item, index) => JSON.stringify(item) === JSON.stringify(b[index]))
}

function present(citation: StoredCitation): KnowledgeCitation {
  if (citation.kind === 'fact') return { kind: 'fact', factId: citation.factId, excerpt: citation.excerpt }
  return citation
}

function pageBody(question: string, citations: readonly KnowledgeCitation[]): string {
  const parts = [question]
  for (const citation of citations) {
    const label = citation.kind === 'page'
      ? `${citation.pageId} ${citation.revisionId}`
      : citation.kind === 'session'
        ? `${citation.sessionId} ${String(citation.seq)}`
        : citation.factId
    parts.push(`${label}\n${citation.excerpt}`)
  }
  return parts.join('\n\n')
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

function unavailable(): RemoteError<'knowledge/unavailable'> {
  return new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', {})
}

function forbidden(): RemoteError<'knowledge/forbidden'> {
  return new RemoteError('knowledge/forbidden', 'The page cannot be created.', {})
}

function sourceChanged(): RemoteError<'knowledge/unavailable'> {
  return new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', {})
}

function notFound(): RemoteError<'knowledge/not-found'> {
  return new RemoteError('knowledge/not-found', 'The question thread is unavailable.', {})
}
