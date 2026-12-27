/** Cold-safe Session list and search projection. */

import { performance } from 'node:perf_hooks'
import { scheduler } from 'node:timers/promises'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent-preset-registry'
import type { ImageAttachmentLimits } from '@moonweaveai/orsus-attachment'
import { SessionLogOffset, type Session, type SessionEvent, type SessionHeader, type SessionId } from '@moonweaveai/orsus-session'
import type { ProjectionSnapshot } from '@moonweaveai/orsus-session-projection'
import type {} from '@moonweaveai/orsus-session-projection-cache'
import { SessionQueryError, type SessionRecord, type SessionSearchCursor } from '@moonweaveai/orsus-session-query'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { z } from 'zod'
import { isOpaqueIdentifier } from './readable-names.ts'
import {
  SESSION_SEARCH_RESULT_LIMIT,
  SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS,
} from './types.ts'
import type {
  SessionListMetadata, SessionProjectionHints, SessionProjectionValues, SessionSearchItem,
  SessionSearchValue, SessionSummary,
} from './types.ts'

const SEARCH_PROVIDER_CALL_LIMIT = 100
const SESSION_SEARCH_QUERY_MAX_CHARS = 500
const COLD_INSPECT_CHUNK_SIZE = 64
const COLD_INSPECT_MAX_EVENTS = 512
/** Physical `.v4.jsonl.zstd` artifact size above which a cold `resident-*` log contains turn events beyond an empty header. */
const RESIDENT_NON_EMPTY_BYTES_THRESHOLD = 600
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])

interface CachedColdMetadata {
  readonly fingerprint: string
  readonly metadata: SessionListMetadata | undefined
}

const sessionListMetadataSchema: z.ZodType<SessionListMetadata> = z.object({
  blank: z.boolean(),
  lastPromptAt: z.number().nullable(),
})

const imageLimitsSchema = z.object({
  maxImageBytes: z.number().int().positive(),
  maxImagesPerMessage: z.number().int().positive(),
  maxMessageImageBytes: z.number().int().positive(),
  maxImagePixels: z.number().int().positive(),
  maxImageDimension: z.number().int().positive(),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<ImageAttachmentLimits>

/**
 * Advance the Session-list metadata projection by one committed event.
 * @param state - metadata before the event.
 * @param event - next committed Session event.
 * @returns the original or advanced metadata value.
 */
export function applySessionListMetadata(
  state: SessionListMetadata,
  event: SessionEvent,
): SessionListMetadata {
  // A member's accepted message ends blankness while it still waits for its Turn: the Session holds their text.
  const accepted = state.blank && event.type === 'agent/inbox/spliced'
    && event.data.inserted.some(message => message.source.kind === 'user')
  const blank = state.blank && !accepted && event.type !== 'turn/start'
  const lastPromptAt = accepted || (event.type === 'user/message' && event.data.source.kind === 'user')
    ? event.time
    : state.lastPromptAt
  return blank === state.blank && lastPromptAt === state.lastPromptAt
    ? state
    : { blank, lastPromptAt }
}

/**
 * Return the longest prefix containing at most `maximum` Unicode code points.
 * @param value - source text.
 * @param maximum - maximum number of Unicode code points.
 * @returns the source text or its longest allowed prefix.
 */
export function truncateUnicodeCodePoints(value: string, maximum: number): string {
  let count = 0
  let end = 0
  for (const codePoint of value) {
    if (count === maximum) return value.slice(0, end)
    count++
    end += codePoint.length
  }
  return value
}

/** Owns list projection registration, bounded cold summaries, and authorized search. */
export class ApiSessionList {
  private readonly coldMetadataCache = new Map<SessionId, CachedColdMetadata>()

  /**
   * @param ctx - Host context carrying Session, query, persistence, and projection services.
   * @param workSliceMs - Resolved positive integral list-work budget in milliseconds.
   */
  constructor(private readonly ctx: Context, private readonly workSliceMs: number) {
    ctx.sessionProjections.register<'sessionListMetadata', SessionListMetadata>({
      key: 'sessionListMetadata',
      stateSchema: sessionListMetadataSchema,
      init: () => ({ blank: true, lastPromptAt: null }),
      apply: applySessionListMetadata,
      wire: { viewSchema: sessionListMetadataSchema, view: state => state },
      stateVersion: 2,
    })
    ctx.inject(['attachments'], (attachmentCtx) => {
      ctx.sessionProjections.register<'imageLimits', null>({
        key: 'imageLimits',
        stateSchema: z.null(),
        init: () => null,
        apply: state => state,
        wire: {
          viewSchema: imageLimitsSchema,
          view: () => attachmentCtx.attachments.imageLimits,
        },
        stateVersion: 1,
      })
    })
  }

  /**
   * Build one current attached-Session summary.
   * @param session - attached Session to summarize.
   * @returns current list metadata and available projections.
   */
  summaryFor(session: Session): SessionSummary {
    const projections = this.projectionsFor(session.header, session)
    const metadata = projections?.values.sessionListMetadata
    return {
      sessionId: session.id,
      updatedAt: updatedAt(session.header, metadata),
      agentAvailable: this.ctx.agents.get(session.id)?.session === session,
      formatStatus: 'current',
      running: this.ctx.agents.get(session.id)?.status === 'running',
      blank: metadata?.blank ?? session.seq === 0,
      ...listFields(session.header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Read every visible attached and persisted Session without activating an Agent.
   * @param signal - optional cancellation for persistence reads and summary generation.
   * @returns visible Session summaries ordered by activity.
   */
  async list(signal?: AbortSignal): Promise<SessionSummary[]> {
    signal?.throwIfAborted()
    const records = await this.ctx.sessionQuery.listSessions(signal)
    signal?.throwIfAborted()
    const items: SessionSummary[] = []
    const cold: SessionRecord[] = []
    const listedColdIds = new Set<SessionId>()
    let yieldDeadline = performance.now() + this.workSliceMs
    for (const record of records) {
      signal?.throwIfAborted()
      const live = this.ctx.sessions.get(record.header.id)
      if (live !== undefined) {
        this.coldMetadataCache.delete(record.header.id)
        items.push(this.summaryFor(live))
      } else if (record.header.cwd !== undefined) {
        listedColdIds.add(record.header.id)
        cold.push(record)
      }
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
      }
    }
    for (const cachedId of this.coldMetadataCache.keys()) {
      if (!listedColdIds.has(cachedId)) this.coldMetadataCache.delete(cachedId)
    }
    const uncached: SessionRecord[] = []
    for (const record of cold) {
      signal?.throwIfAborted()
      const cached = this.summarizeColdCached(record)
      if (cached !== undefined) items.push(cached)
      else uncached.push(record)
      if (performance.now() >= yieldDeadline) {
        await scheduler.yield()
        signal?.throwIfAborted()
        yieldDeadline = performance.now() + this.workSliceMs
      }
    }
    if (uncached.length > 0) {
      const concurrency = Math.min(8, uncached.length)
      let cursor = 0
      const resolved = new Array<SessionSummary>(uncached.length)
      const workers = Array.from({ length: concurrency }, async () => {
        for (;;) {
          signal?.throwIfAborted()
          const index = cursor++
          if (index >= uncached.length) return
          const record = uncached[index]
          if (record === undefined) return
          resolved[index] = await this.summarizeColdUncached(record, signal)
        }
      })
      await Promise.all(workers)
      for (const summary of resolved) items.push(summary)
    }
    signal?.throwIfAborted()
    items.sort((left, right) => right.updatedAt - left.updatedAt)
    return items
  }

  private summarizeColdCached({ header, formatStatus }: SessionRecord): SessionSummary | undefined {
    const projections = this.projectionsFor(header, undefined)
    const metadata = projections?.values.sessionListMetadata
    const titleInputCount = cachedTitleInputCount(projections?.values)
    const isResident = header.id.startsWith('resident-')
    if (metadata !== undefined) {
      return {
        sessionId: header.id,
        updatedAt: updatedAt(header, metadata),
        agentAvailable: false,
        ...(formatStatus === undefined ? {} : { formatStatus }),
        running: false,
        // A pending prompt has no title input yet; its prompt time keeps the row from reading as blank.
        blank: titleInputCount === 0 && metadata.lastPromptAt === null ? true : metadata.blank,
        ...listFields(header),
        ...(projections === undefined ? {} : { projections }),
      }
    }
    if (titleInputCount === 0 && !isResident) {
      return {
        sessionId: header.id,
        updatedAt: header.createdAt,
        agentAvailable: false,
        ...(formatStatus === undefined ? {} : { formatStatus }),
        running: false,
        blank: true,
        ...listFields(header),
        ...(projections === undefined ? {} : { projections }),
      }
    }
    if (formatStatus === 'migration-required' && !isResident) {
      return {
        sessionId: header.id,
        updatedAt: header.createdAt,
        agentAvailable: false,
        formatStatus,
        running: false,
        blank: false,
        ...listFields(header),
        ...(projections === undefined ? {} : { projections }),
      }
    }
    if (projections?.values.title !== undefined && !isResident) {
      const titleValue = typeof projections.values.title === 'string' ? projections.values.title : ''
      const opaqueSeededTitle = titleValue.trim() === '' || isOpaqueIdentifier(titleValue)
      if (!opaqueSeededTitle || (titleInputCount !== undefined && titleInputCount > 0)) {
        return {
          sessionId: header.id,
          updatedAt: header.createdAt,
          agentAvailable: false,
          ...(formatStatus === undefined ? {} : { formatStatus }),
          running: false,
          blank: false,
          ...listFields(header),
          projections,
        }
      }
    }
    return undefined
  }

  private async summarizeColdUncached(
    { header, formatStatus }: SessionRecord,
    signal?: AbortSignal,
  ): Promise<SessionSummary> {
    const projections = this.projectionsFor(header, undefined)
    const inspected = header.id.startsWith('resident-')
      ? await this.inspectColdResidentMetadata(header, signal)
      : await this.inspectColdMetadata(header, signal)
    return {
      sessionId: header.id,
      updatedAt: updatedAt(header, inspected),
      agentAvailable: false,
      ...(formatStatus === undefined ? {} : { formatStatus }),
      running: false,
      blank: inspected?.blank ?? false,
      ...listFields(header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  private async inspectColdResidentMetadata(
    header: SessionHeader,
    signal?: AbortSignal,
  ): Promise<SessionListMetadata> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined || typeof persistence.stat !== 'function') {
      return { blank: true, lastPromptAt: null }
    }
    try {
      const snapshot = await persistence.stat(header.id, signal === undefined ? undefined : { signal })
      signal?.throwIfAborted()
      if (snapshot === undefined) return { blank: true, lastPromptAt: null }
      const fingerprint = coldArtifactFingerprint(snapshot)
      const cached = this.coldMetadataCache.get(header.id)
      if (cached !== undefined && cached.fingerprint === fingerprint && cached.metadata !== undefined) {
        return cached.metadata
      }
      const nonEmptyBySize = snapshot.sizeBytes !== undefined && snapshot.sizeBytes > RESIDENT_NON_EMPTY_BYTES_THRESHOLD
      const blank = snapshot.eventCount === 0 || snapshot.sizeBytes === 0 ? true : !nonEmptyBySize
      const metadata: SessionListMetadata = { blank, lastPromptAt: null }
      this.coldMetadataCache.set(header.id, { fingerprint, metadata })
      return metadata
    } catch (error) {
      if (signal?.aborted) throw error
      this.ctx.logger.warn(
        `api-session.list: cold resident stat for "${header.id}" failed; defaulting to blank: ${String(error)}`,
      )
      return { blank: true, lastPromptAt: null }
    }
  }

  private async inspectColdMetadata(
    header: SessionHeader,
    signal?: AbortSignal,
  ): Promise<SessionListMetadata | undefined> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return undefined
    try {
      let fingerprint: string | undefined
      if (typeof persistence.stat === 'function') {
        const snapshot = await persistence.stat(header.id, signal === undefined ? undefined : { signal })
        signal?.throwIfAborted()
        if (snapshot !== undefined) {
          fingerprint = coldArtifactFingerprint(snapshot)
          const cached = this.coldMetadataCache.get(header.id)
          if (cached !== undefined && cached.fingerprint === fingerprint) {
            return cached.metadata
          }
          if (snapshot.formatStatus === 'migration-required') {
            const metadata: SessionListMetadata = { blank: false, lastPromptAt: null }
            this.coldMetadataCache.set(header.id, { fingerprint, metadata })
            return metadata
          }
          if (snapshot.eventCount === 0 || snapshot.sizeBytes === 0) {
            const metadata: SessionListMetadata = { blank: true, lastPromptAt: null }
            this.coldMetadataCache.set(header.id, { fingerprint, metadata })
            return metadata
          }
        }
      }
      if (typeof persistence.open !== 'function') return undefined
      const handle = await persistence.open(header.id, 'read', signal === undefined ? undefined : { signal })
      let state: SessionListMetadata = { blank: true, lastPromptAt: null }
      try {
        let offset = 0
        while (offset < COLD_INSPECT_MAX_EVENTS) {
          signal?.throwIfAborted()
          const remaining = COLD_INSPECT_MAX_EVENTS - offset
          const limit = Math.min(COLD_INSPECT_CHUNK_SIZE, remaining)
          const page = await handle.read(
            SessionLogOffset(offset),
            limit,
            signal === undefined ? undefined : { signal },
          )
          signal?.throwIfAborted()
          for (const event of page.events) {
            state = applySessionListMetadata(state, event)
            if (state.blank && MESSAGE_TYPES.has(event.type)) {
              state = { blank: false, lastPromptAt: state.lastPromptAt }
            }
          }
          offset += page.events.length
          if (!state.blank) {
            if (fingerprint !== undefined) this.coldMetadataCache.set(header.id, { fingerprint, metadata: state })
            return state
          }
          if (page.events.length < limit) {
            if (fingerprint !== undefined) this.coldMetadataCache.set(header.id, { fingerprint, metadata: state })
            return state
          }
        }
        const bounded: SessionListMetadata = { blank: false, lastPromptAt: state.lastPromptAt }
        if (fingerprint !== undefined) this.coldMetadataCache.set(header.id, { fingerprint, metadata: bounded })
        return bounded
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (signal?.aborted) throw error
      this.ctx.logger.warn(
        `api-session.list: cold metadata inspection for "${header.id}" failed; leaving row visible: ${String(error)}`,
      )
      return undefined
    }
  }

  /**
   * Search current visible message content without activating any matching Session.
   * @param query - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  async search(query: string, signal: AbortSignal): Promise<SessionSearchValue> {
    const normalizedQuery = normalizeSearchQuery(query)
    signal.throwIfAborted()
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'session search is unavailable: this deployment does not mount @moonweaveai/orsus-session-query',
        {},
      )
    }
    try {
      const visible = await provider.listSessions(signal)
      signal.throwIfAborted()
      const visibleIds = new Set(visible
        .filter(record => record.header.cwd !== undefined)
        .map(record => record.header.id))
      if (visibleIds.size === 0) return { items: [], hasMore: false }
      const authorized: SessionSearchItem[] = []
      const acceptedIds = new Set<SessionId>()
      const seenCursors = new Set<SessionSearchCursor>()
      let cursor: SessionSearchCursor | undefined
      let providerCalls = 0
      let pageLimit = SESSION_SEARCH_RESULT_LIMIT
      let incomplete = false
      while (authorized.length <= SESSION_SEARCH_RESULT_LIMIT) {
        signal.throwIfAborted()
        if (providerCalls >= SEARCH_PROVIDER_CALL_LIMIT) {
          throw new Error(`session search provider exceeded the ${SEARCH_PROVIDER_CALL_LIMIT}-call work budget`)
        }
        providerCalls++
        const requestedCursor = cursor
        const requestedLimit = pageLimit
        let page
        try {
          page = await provider.searchSessions({
            query: normalizedQuery,
            eventFilters: [
              { kind: 'type', values: ['user/message', 'assistant/message'] },
              { kind: 'surface', values: ['current'] },
            ],
            limit: requestedLimit,
            ...(requestedCursor === undefined ? {} : { cursor: requestedCursor }),
          }, { signal })
          signal.throwIfAborted()
        } catch (error: unknown) {
          signal.throwIfAborted()
          if (requestedCursor === undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_INVALID_LIMIT'
            && requestedLimit > 1) {
            pageLimit = Math.max(1, Math.floor(requestedLimit / 2))
            continue
          }
          if (requestedCursor !== undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_STALE_CURSOR') {
            authorized.length = 0
            acceptedIds.clear()
            seenCursors.clear()
            cursor = undefined
            continue
          }
          throw error
        }
        if (page.items.length > requestedLimit) {
          throw new Error(`session search provider returned ${String(page.items.length)} items; maximum is ${String(requestedLimit)}`)
        }
        incomplete ||= page.incomplete === true
        for (const hit of page.items) {
          if (authorized.length > SESSION_SEARCH_RESULT_LIMIT) continue
          if (!visibleIds.has(hit.header.id)
            || hit.bestMatch.sessionId !== hit.header.id
            || hit.bestMatch.surface !== 'current'
            || !MESSAGE_TYPES.has(hit.bestMatch.type)
            || acceptedIds.has(hit.header.id)) continue
          acceptedIds.add(hit.header.id)
          authorized.push({
            sessionId: hit.header.id,
            snippet: truncateUnicodeCodePoints(hit.bestMatch.snippet, SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS),
          })
        }
        if (page.nextCursor !== undefined) {
          if (seenCursors.has(page.nextCursor)) {
            throw new Error('session search provider repeated a continuation cursor')
          }
          seenCursors.add(page.nextCursor)
        }
        if (authorized.length > SESSION_SEARCH_RESULT_LIMIT || page.nextCursor === undefined) break
        cursor = page.nextCursor
      }
      return {
        items: authorized.slice(0, SESSION_SEARCH_RESULT_LIMIT),
        hasMore: authorized.length > SESSION_SEARCH_RESULT_LIMIT,
        ...(incomplete ? { incomplete: true as const } : {}),
      }
    } catch (error: unknown) {
      signal.throwIfAborted()
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_ABORTED') {
        throw new RemoteError('gateway/cancelled', 'session search was aborted', {})
      }
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SEARCH_DISABLED') {
        throw new RemoteError('session/search-disabled', error.message, {})
      }
      throw new RemoteError('gateway/internal', `session search failed: ${String(error)}`, {})
    }
  }

  private projectionsFor(
    header: SessionHeader,
    session: Session | undefined,
  ): SessionProjectionHints | undefined {
    try {
      if (session !== undefined) {
        // The live registry computed the block for this Session: its watermark
        // shares the sequence space of the Session's baselines and frames.
        return hintsOf('sequenced', this.ctx.sessionProjections.cachedSnapshot(session))
      }
      // A cold row reads the persisted cache by header alone; the cache serves
      // seeded and unseeded lifecycles alike because a listing never seeds a
      // fold. The watermark is the stored record's own.
      const cache = this.ctx.get('sessionProjectionCache')
      return hintsOf('cached', cache?.cachedSnapshot(header) ?? cache?.cachedPredecessorTitle(header))
    } catch (error) {
      this.ctx.logger.warn(
        `api-session.list: projection column for "${header.id}" failed; serving the row without it: ${String(error)}`,
      )
      return undefined
    }
  }
}

/**
 * Wrap one projection block as Session-list hints of the named sequence space.
 * @param kind - which sequence space the block's watermark belongs to.
 * @param block - the block, or `undefined` when no source served one.
 * @returns the hints, or `undefined` when the block is absent or carries no value.
 */
function hintsOf(
  kind: SessionProjectionHints['kind'],
  block: ProjectionSnapshot | undefined,
): SessionProjectionHints | undefined {
  if (block === undefined || Object.keys(block.values).length === 0) return undefined
  // Listing hints contain every wire value the source currently holds but
  // remain partial: missing cells and cache rows are never materialized here.
  return { kind, asOfSeq: block.asOfSeq, values: block.values as SessionProjectionValues }
}

function normalizeSearchQuery(query: string): string {
  const normalized = query.trim()
  if (normalized.length === 0) {
    throw new RemoteError('gateway/bad-request', 'session search query must not be empty', {})
  }
  if (normalized.length > SESSION_SEARCH_QUERY_MAX_CHARS) {
    throw new RemoteError(
      'gateway/bad-request',
      `session search query must contain at most ${SESSION_SEARCH_QUERY_MAX_CHARS} UTF-16 code units`,
      {},
    )
  }
  if (normalized.includes('\0')) {
    throw new RemoteError('gateway/bad-request', 'session search query must not contain NUL', {})
  }
  return normalized
}

function coldArtifactFingerprint(snapshot: {
  readonly revision: string
  readonly sizeBytes?: number
  readonly eventCount?: number
  readonly formatStatus?: string
}): string {
  return `${snapshot.revision}:${String(snapshot.sizeBytes ?? -1)}:${String(snapshot.eventCount ?? -1)}:${snapshot.formatStatus ?? ''}`
}

function updatedAt(header: SessionHeader, metadata: SessionListMetadata | undefined): number {
  return Math.max(header.createdAt, metadata?.lastPromptAt ?? 0)
}

function cachedTitleInputCount(values: SessionProjectionValues | undefined): number | undefined {
  const raw = values?.titleInput
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const count = (raw as { readonly count?: unknown }).count
  return typeof count === 'number' && Number.isFinite(count) ? count : undefined
}

function listFields(header: SessionHeader): {
  readonly parentSessionId?: SessionId
  readonly origin?: 'subagent'
  readonly cwd?: string
} {
  return {
    ...(header.parentSession === undefined ? {} : { parentSessionId: header.parentSession }),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
  }
}
