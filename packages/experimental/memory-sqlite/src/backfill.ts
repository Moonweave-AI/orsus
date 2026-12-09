/**
 * Non-blocking, LLM-first watermarked multi-source semantic backfill engine.
 * Collects Space pages, Comms channels, Projects/Tasks/Goals, and persisted Sessions (including concatenated
 * multi-frame `.jsonl.zstd` logs), resolves opaque UUIDs to human display names, distills high-value atomic
 * memories via a lightweight `ctx.llm` model (`v3:llm:` watermarks), reconciles facts (`ADD | UPDATE | DELETE | NOOP`),
 * and synthesizes Zep-style entity narrative profiles.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/backfill
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { zstdDecompressSync } from 'node:zlib'
import type { Context } from '@moonweaveai/cordis'
import {
  FactId,
  ProcedureId,
  ResidentId,
  type MemoryBackfillOptions,
  type MemoryBackfillResult,
  type MemoryScope,
  type MemoryWrite,
  type MemoryRelationLink,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  isOpaqueIdentifier,
  sanitizeReadableText,
  type DocumentExtractionInput,
  type ExtractedEntityMention,
  type ExtractedFactCandidate,
  type ExtractedProcedureCandidate,
} from './extraction.ts'
import {
  extractDocumentWithLlm,
  isLlmExtractionCircuitOpen,
  resolveLightweightLlmRoute,
  synthesizeEntitySummaryWithLlm,
} from './llm-extraction.ts'
import type { LocalSemanticEmbedder } from './local-embedder.ts'
import type { MemoryStore, StoredVector } from './store.ts'

/** Minimal logger surface used during background ingestion. */
export interface BackfillLogger {
  warn(message: string): void
}

/** Dependencies passed to {@link backfillWorkspaceMemory}. */
export interface WorkspaceBackfillDeps {
  readonly store: MemoryStore
  readonly dshHome: string
  readonly embed: (text: string) => Promise<StoredVector | undefined>
  readonly localEmbedder: LocalSemanticEmbedder
  readonly now: () => Date
  readonly signal: AbortSignal
  readonly logger: BackfillLogger
  /** Host Cordis context exposing `ctx.llm` for lightweight semantic distillation. */
  readonly ctx?: Context | undefined
  /** Whether LLM semantic distillation is enabled (defaults to `true`). */
  readonly llmExtraction?: boolean | undefined
  /** Optional explicit `provider/model` override for distillation. */
  readonly llmExtractionModel?: string | undefined
  /** Per-call LLM distillation timeout in milliseconds. */
  readonly llmExtractionTimeoutMs?: number | undefined
  /** Bounded worker concurrency for parallel LLM distillation calls. */
  readonly llmConcurrency?: number | undefined
  /** Maximum un-watermarked sources sent to the LLM per backfill pass. */
  readonly llmMaxSources?: number | undefined
  /** Maximum entities receiving LLM narrative profile synthesis per pass. */
  readonly llmEntitySynthesisLimit?: number | undefined
  /** Optional explicit path to the workspace `orsus.sqlite` database (primarily for tests). */
  readonly workspaceDbPath?: string | undefined
  /** Optional explicit sessions root directory (defaults to `<dshHome>/sessions`). */
  readonly sessionsDir?: string | undefined
  /** Optional live `spaceRegistry` snapshot reader used when pages live in memory or JSON storage. */
  readonly liveSpaceReader?: LiveSpaceBackfillReader | undefined
}

/** Optional live Space snapshot reader for non-SQLite Space backends. */
export interface LiveSpaceBackfillReader {
  readonly listSpaces?: () => readonly { readonly id: string; readonly title?: string | undefined }[]
  readonly listPages?: (spaceId: string) => readonly {
    readonly id: string
    readonly spaceId: string
    readonly title: string
    readonly kind?: string | undefined
    readonly lifecycle?: string | undefined
    readonly headRevisionId?: string | undefined
    readonly updatedAt?: string | undefined
  }[]
  readonly getRevisionText?: (pageId: string, revisionId?: string) => string | undefined
}

const YIELD_BATCH_SIZE = 8
const DEFAULT_MAX_ITEMS_PER_SOURCE = 200
const DEFAULT_LLM_CONCURRENCY = 4
const DEFAULT_LLM_MAX_SOURCES = 60
const DEFAULT_ENTITY_SYNTHESIS_LIMIT = 20
const DEFAULT_CLIENT_ID = 'backfill'
const WATERMARK_PREFIX = 'v3:llm:'

interface WorkspaceNameResolver {
  readonly people: ReadonlyMap<string, string>
  readonly projects: ReadonlyMap<string, string>
  readonly tasks: ReadonlyMap<string, string>
  readonly pages: ReadonlyMap<string, string>
  readonly channels: ReadonlyMap<string, string>
  resolvePerson(raw: string | undefined): string | undefined
  resolveProject(raw: string | undefined): string | undefined
  resolveTask(raw: string | undefined): string | undefined
  resolveChannel(raw: string | undefined): string | undefined
  replaceKnownIds(text: string): string
}

interface PendingBackfillSource {
  readonly watermarkKind: string
  readonly watermarkId: string
  readonly revisionStamp: string
  readonly ownerId: ResidentId
  readonly defaultScope: MemoryScope
  readonly readScopes: readonly MemoryScope[]
  readonly spaceId: string
  readonly principalId: string
  readonly sourceSession: SessionId
  readonly sourceSeq: number
  readonly validFrom: Date
  readonly metadata: Readonly<Record<string, string | number | boolean>>
  readonly extractionInput: DocumentExtractionInput
  readonly episodePrefix?: string | undefined
}

interface TouchedEntity {
  readonly scopeId: string
  readonly entityName: string
  readonly entityType?: string | undefined
}

function buildWorkspaceNameResolver(wsDb: DatabaseSync | undefined): WorkspaceNameResolver {
  const people = new Map<string, string>()
  const projects = new Map<string, string>()
  const tasks = new Map<string, string>()
  const pages = new Map<string, string>()
  const channels = new Map<string, string>()

  const registerPerson = (id: string | undefined, name: string | undefined): void => {
    if (id === undefined || name === undefined || isOpaqueIdentifier(name)) return
    people.set(id, name)
    if (id.startsWith('account-')) people.set(id.slice('account-'.length), name)
  }

  if (wsDb !== undefined) {
    if (tableExists(wsDb, 'u_resident_residents')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_resident_residents').all()) {
        const rec = parseJsonRecord(row['value'])
        const name = readString(rec, 'name')
        registerPerson(readString(rec, 'id') ?? String(row['key']), name)
      }
    }
    if (tableExists(wsDb, 'u_space_principals')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_space_principals').all()) {
        const rec = parseJsonRecord(row['value'])
        const name = readString(rec, 'displayName') ?? readString(rec, 'name')
        registerPerson(String(row['key']), name)
        registerPerson(readString(rec, 'accountId'), name)
      }
    }
    if (tableExists(wsDb, 'u_workspace_work_project')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_workspace_work_project').all()) {
        const rec = parseJsonRecord(row['value'])
        const id = readString(rec, 'id') ?? String(row['key'])
        const name = readString(rec, 'name')
        if (name !== undefined && !isOpaqueIdentifier(name)) projects.set(id, name)
      }
    }
    if (tableExists(wsDb, 'u_workspace_work_task')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_workspace_work_task').all()) {
        const rec = parseJsonRecord(row['value'])
        const id = readString(rec, 'id') ?? String(row['key'])
        const title = readString(rec, 'title')
        if (title !== undefined && !isOpaqueIdentifier(title)) tasks.set(id, title)
      }
    }
    if (tableExists(wsDb, 'u_space_pages')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_space_pages').all()) {
        const rec = parseJsonRecord(row['value'])
        const title = readString(rec, 'title')
        if (title !== undefined && !isOpaqueIdentifier(title)) pages.set(String(row['key']), title)
      }
    }
    if (tableExists(wsDb, 'u_chat_channel_channel')) {
      for (const row of wsDb.prepare('SELECT key, value FROM u_chat_channel_channel').all()) {
        const rec = parseJsonRecord(row['value'])
        if (rec === undefined) continue
        const chId = readString(rec, 'id') ?? String(row['key'])
        const groupObj = rec['group'] as Record<string, unknown> | undefined
        const scopeObj = rec['scope'] as Record<string, unknown> | undefined
        const explicitName = readString(groupObj, 'name') ?? readString(rec, 'topic')
        if (explicitName !== undefined && !isOpaqueIdentifier(explicitName)) {
          channels.set(chId, explicitName)
          continue
        }
        const scopeKind = readString(scopeObj, 'kind')
        const scopeRef = readString(scopeObj, 'ref')
        if (scopeKind === 'dm' && scopeRef !== undefined) {
          const peer = people.get(scopeRef)
          channels.set(chId, peer !== undefined ? `DM · ${peer}` : 'Direct message')
          continue
        }
        const rawMembers = Array.isArray(rec['members']) ? rec['members'] : []
        const memberNames = rawMembers
          .map(m => people.get(formatOwnerRef(m) ?? ''))
          .filter((n): n is string => n !== undefined && !isOpaqueIdentifier(n))
        const uniq = [...new Set(memberNames)]
        if (uniq.length > 0) {
          channels.set(chId, uniq.slice(0, 3).join(' · '))
        } else if (scopeRef !== undefined && !isOpaqueIdentifier(scopeRef)) {
          channels.set(chId, scopeRef)
        }
      }
    }
  }

  const resolvePerson = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed.length === 0) return undefined
    const direct = people.get(trimmed)
    if (direct !== undefined) return direct
    if (trimmed.startsWith('account-')) {
      const stripped = people.get(trimmed.slice('account-'.length))
      if (stripped !== undefined) return stripped
    }
    return isOpaqueIdentifier(trimmed) ? undefined : trimmed
  }

  const resolveProject = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed.length === 0) return undefined
    return projects.get(trimmed) ?? (isOpaqueIdentifier(trimmed) ? undefined : trimmed)
  }

  const resolveTask = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed.length === 0) return undefined
    return tasks.get(trimmed) ?? (isOpaqueIdentifier(trimmed) ? undefined : trimmed)
  }

  const resolveChannel = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined
    const trimmed = raw.trim()
    if (trimmed.length === 0) return undefined
    return channels.get(trimmed) ?? (isOpaqueIdentifier(trimmed) ? undefined : trimmed)
  }

  const replaceKnownIds = (text: string): string => {
    if (text.length === 0) return text
    return text.replace(
      /\b(?:(?:account|channel|group|session|local-owner)[-_])?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu,
      (token) => {
        const hit = people.get(token)
          ?? projects.get(token)
          ?? tasks.get(token)
          ?? pages.get(token)
          ?? channels.get(token)
        return hit ?? ''
      },
    )
  }

  return {
    people,
    projects,
    tasks,
    pages,
    channels,
    resolvePerson,
    resolveProject,
    resolveTask,
    resolveChannel,
    replaceKnownIds,
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

function parseJsonRecord(raw: SQLOutputValue | undefined): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

function readString(obj: Record<string, unknown> | undefined, key: string): string | undefined {
  const val = obj?.[key]
  if (typeof val !== 'string') return undefined
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readNumber(obj: Record<string, unknown> | undefined, key: string): number | undefined {
  const val = obj?.[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined
}

function readStringArray(obj: Record<string, unknown> | undefined, key: string): string[] {
  const val = obj?.[key]
  if (!Array.isArray(val)) return []
  return val.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map(s => s.trim())
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName)
  return row !== undefined
}

function resolveWorkspaceSqlitePath(dshHome: string, override?: string): string | undefined {
  if (override !== undefined) return existsSync(override) ? override : undefined
  const primary = join(dshHome, 'storages', 'orsus.sqlite')
  if (existsSync(primary)) return primary
  const legacy = join(dshHome, 'storages', 'cantilune.sqlite')
  if (existsSync(legacy)) return legacy
  return undefined
}

function extractBlocksText(blocksRaw: unknown): string {
  if (!Array.isArray(blocksRaw)) return ''
  const parts: string[] = []
  for (const block of blocksRaw) {
    if (typeof block !== 'object' || block === null) continue
    const rec = block as Record<string, unknown>
    const text = readString(rec, 'text') ?? readString(rec, 'content') ?? readString(rec, 'markdown')
    if (text !== undefined) parts.push(text)
  }
  return parts.join('\n')
}

function formatOwnerRef(raw: unknown): string | undefined {
  if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as Record<string, unknown>
  return readString(rec, 'principal') ?? readString(rec, 'resident') ?? readString(rec, 'circle') ?? readString(rec, 'id')
}

function parseTimestamp(raw: unknown, fallback: Date): Date {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const dt = new Date(raw)
    if (!Number.isNaN(dt.getTime())) return dt
  }
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return new Date(parsed)
  }
  return fallback
}

interface BackfillAccumulator {
  processedSources: number
  ingestedFacts: number
  ingestedEdges: number
  ingestedEpisodes: number
  updatedEntities: number
  skippedWatermarks: number
  opsSinceYield: number
}

async function maybeYield(acc: BackfillAccumulator, signal: AbortSignal): Promise<void> {
  acc.opsSinceYield += 1
  if (acc.opsSinceYield >= YIELD_BATCH_SIZE) {
    acc.opsSinceYield = 0
    await yieldToEventLoop()
  }
  signal.throwIfAborted()
}

async function persistExtractedCandidates(
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  touchedEntities: Map<string, TouchedEntity>,
  params: {
    readonly ownerId: ResidentId
    readonly watermarkKind: string
    readonly watermarkId: string
    readonly revision: string
    readonly defaultScope: MemoryScope
    readonly spaceId: string
    readonly principalId: string
    readonly sourceSession: SessionId
    readonly sourceSeq: number
    readonly validFrom: Date
    readonly facts: readonly ExtractedFactCandidate[]
    readonly procedures?: readonly ExtractedProcedureCandidate[] | undefined
    readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
    readonly episodeSummary?: string | undefined
    readonly entityMentions?: readonly ExtractedEntityMention[] | undefined
  },
): Promise<void> {
  const nowMs = deps.now().getTime()
  const nowIso = new Date(nowMs).toISOString()

  const recordTouched = (scopeId: string, name: string, type?: string): void => {
    if (isOpaqueIdentifier(name)) return
    const key = `${scopeId}\0${name.toLowerCase()}`
    const existing = touchedEntities.get(key)
    if (existing === undefined || (existing.entityType === 'concept' && type !== undefined && type !== 'concept')) {
      touchedEntities.set(key, { scopeId, entityName: name, ...(type === undefined ? {} : { entityType: type }) })
    }
  }

  const stampedMetadata: Readonly<Record<string, string | number | boolean>> = {
    ...(params.metadata ?? {}),
    distiller: 'llm',
  }

  const prepared: Array<{
    readonly write: MemoryWrite & { readonly scope: MemoryScope; readonly relations: readonly MemoryRelationLink[] }
    readonly vector: StoredVector | undefined
  }> = []
  for (const candidate of params.facts) {
    deps.signal.throwIfAborted()
    const cleanStatement = sanitizeReadableText(candidate.statement)
    if (cleanStatement.length < 4 || isOpaqueIdentifier(cleanStatement)) continue
    const targetScope: MemoryScope = candidate.suggestedLayer === undefined
      ? params.defaultScope
      : candidate.suggestedLayer === 'global'
        ? { layer: 'global', id: params.principalId }
        : candidate.suggestedLayer === 'space'
          ? { layer: 'space', id: params.spaceId }
          : candidate.suggestedLayer === 'project'
            ? { layer: 'project', id: params.spaceId }
            : params.defaultScope

    const cleanEntity = candidate.entity !== undefined && !isOpaqueIdentifier(candidate.entity)
      ? candidate.entity
      : undefined
    const cleanEntities = candidate.entities.filter(e => !isOpaqueIdentifier(e))
    const cleanRelations = candidate.relations.filter(
      rel => !isOpaqueIdentifier(rel.sourceEntity) && !isOpaqueIdentifier(rel.targetEntity),
    )

    const parsedValidFrom = candidate.validFromIso !== undefined ? new Date(candidate.validFromIso) : params.validFrom
    const effectiveValidFrom = Number.isNaN(parsedValidFrom.getTime()) ? params.validFrom : parsedValidFrom

    const writePayload: MemoryWrite & { readonly scope: MemoryScope; readonly relations: readonly MemoryRelationLink[] } = {
      resident: params.ownerId,
      scope: targetScope,
      kind: candidate.kind,
      statement: cleanStatement,
      entities: cleanEntities,
      ...(cleanEntity === undefined ? {} : { entity: cleanEntity }),
      ...(candidate.predicate === undefined ? {} : { predicate: candidate.predicate }),
      validFrom: effectiveValidFrom,
      source: { session: params.sourceSession, seq: params.sourceSeq },
      trust: 'internal',
      relations: cleanRelations,
      metadata: stampedMetadata,
      clientId: DEFAULT_CLIENT_ID,
      spaceId: params.spaceId,
      ...(candidate.retract === true ? { retract: true } : {}),
      ...(candidate.targetFactId === undefined ? {} : { supersedes: FactId(candidate.targetFactId) }),
    }

    const vector = candidate.retract === true ? undefined : await deps.embed(cleanStatement)
    prepared.push({ write: writePayload, vector })
  }

  deps.signal.throwIfAborted()
  deps.store.commitWorkspaceSource({
    resident: params.ownerId, session: params.sourceSession,
    watermarkKind: params.watermarkKind, watermarkId: params.watermarkId,
    revision: params.revision, ingestedAt: nowIso,
  }, () => {
    for (const { write, vector } of prepared) {
      const hasStructuredSlot = write.entity !== undefined && write.predicate !== undefined
      if (!hasStructuredSlot && write.retract !== true && write.supersedes === undefined
        && deps.store.hasSimilarFactInScope(write.scope, write.statement, deps.localEmbedder)) continue
      const outcome = deps.store.reconcileFact(FactId(randomUUID()), write, nowMs, vector, deps.localEmbedder)
      if (outcome.operation === 'ADD' || outcome.operation === 'UPDATE') {
        acc.ingestedFacts += 1
        acc.ingestedEdges += write.relations.length
        for (const entity of write.entities) recordTouched(write.scope.id, entity)
        for (const rel of write.relations) {
          recordTouched(write.scope.id, rel.sourceEntity)
          recordTouched(write.scope.id, rel.targetEntity)
        }
      }
    }

    for (const proc of params.procedures ?? []) {
      const existing = deps.store.listProcedures(params.ownerId, { limit: 100 })
      if (existing.some(item => item.name.toLowerCase() === proc.name.toLowerCase())) continue
      deps.store.insertProcedure(ProcedureId(randomUUID()), {
        resident: params.ownerId,
        scope: params.defaultScope,
        name: proc.name,
        skill: proc.skill,
        description: proc.description,
        source: { session: params.sourceSession, seq: params.sourceSeq },
        trust: 'internal',
      }, nowMs)
    }

    if (params.episodeSummary !== undefined) {
      const cleanSummary = sanitizeReadableText(params.episodeSummary)
      if (cleanSummary.length > 0) {
        deps.store.upsertWorkspaceEpisode(randomUUID(), {
          resident: params.ownerId,
          scope: params.defaultScope,
          session: params.sourceSession,
          fromSeq: params.sourceSeq,
          toSeq: params.sourceSeq,
          summary: cleanSummary,
          commitments: [],
          trust: 'internal',
        }, nowMs)
        acc.ingestedEpisodes += 1
      }
    }

    for (const mention of params.entityMentions ?? []) {
      if (isOpaqueIdentifier(mention.name)) continue
      const cleanContext = sanitizeReadableText(mention.context)
      if (cleanContext.length === 0) continue
      deps.store.upsertEntitySummary(params.spaceId, mention.name, mention.type, cleanContext, nowIso)
      recordTouched(params.spaceId, mention.name, mention.type)
      acc.updatedEntities += 1
    }
  })
}

async function collectSpacePagesFromDb(
  wsDb: DatabaseSync,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  if (!tableExists(wsDb, 'u_space_pages')) return []
  const hasRevisions = tableExists(wsDb, 'u_space_revisions')
  const readRevision = hasRevisions
    ? wsDb.prepare('SELECT value FROM u_space_revisions WHERE key = ?')
    : undefined

  const pending: PendingBackfillSource[] = []
  const pageRows = wsDb.prepare('SELECT key, value FROM u_space_pages ORDER BY key DESC LIMIT ?').all(maxItems)
  for (const row of pageRows) {
    await maybeYield(acc, deps.signal)
    const pageId = String(row['key'])
    const page = parseJsonRecord(row['value'])
    if (page === undefined || readString(page, 'lifecycle') !== 'active') continue

    const spaceId = readString(page, 'spaceId') ?? fallbackSpaceId
    const headRevId = readString(page, 'headRevisionId')
    const updatedAt = readString(page, 'updatedAt') ?? headRevId ?? 'v1'
    const revisionStamp = `${WATERMARK_PREFIX}${headRevId ?? 'none'}:${updatedAt}`

    if (!force && deps.store.getWatermark('space_page', pageId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const rawTitle = readString(page, 'title')
    const title = rawTitle !== undefined && !isOpaqueIdentifier(rawTitle) ? rawTitle : 'Untitled page'
    const revRow = headRevId === undefined || readRevision === undefined ? undefined : readRevision.get(headRevId)
    const rev = revRow === undefined ? undefined : parseJsonRecord(revRow['value'])
    const rawText = resolver.replaceKnownIds(readString(rev, 'text') ?? extractBlocksText(rev?.['blocks']))
    if (rawText.trim().length < 10 && title === 'Untitled page') continue

    const tags = readStringArray(page, 'tags').filter(tag => !isOpaqueIdentifier(tag))
    const defaultScope: MemoryScope = { layer: 'space', id: spaceId }
    pending.push({
      watermarkKind: 'space_page',
      watermarkId: pageId,
      revisionStamp,
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'project', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(`page:${pageId}`),
      sourceSeq: 0,
      validFrom: parseTimestamp(updatedAt, deps.now()),
      metadata: { refKind: 'page', refId: pageId, refLabel: title },
      extractionInput: {
        sourceKind: 'page',
        title,
        body: rawText.length > 0 ? rawText : title,
        sourceId: pageId,
        defaultLayer: 'space',
        extraEntities: tags,
      },
    })
  }
  return pending
}

async function collectLiveSpacePages(
  reader: LiveSpaceBackfillReader,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
  seenPageIds: ReadonlySet<string>,
): Promise<PendingBackfillSource[]> {
  if (reader.listSpaces === undefined || reader.listPages === undefined) return []
  const pending: PendingBackfillSource[] = []
  let count = 0
  for (const space of reader.listSpaces()) {
    const spaceId = space.id || fallbackSpaceId
    for (const page of reader.listPages(spaceId)) {
      if (count >= maxItems) return pending
      count += 1
      await maybeYield(acc, deps.signal)
      if (seenPageIds.has(page.id)) continue
      if (page.lifecycle !== undefined && page.lifecycle !== 'active') continue
      const revisionStamp = `${WATERMARK_PREFIX}${page.headRevisionId ?? 'live'}:${page.updatedAt ?? 'v1'}`
      if (!force && deps.store.getWatermark('space_page', page.id)?.revision === revisionStamp) {
        acc.skippedWatermarks += 1
        continue
      }
      const body = resolver.replaceKnownIds(reader.getRevisionText?.(page.id, page.headRevisionId) ?? '')
      if (body.trim().length < 10) continue
      const title = page.title && !isOpaqueIdentifier(page.title) ? page.title : 'Untitled page'
      const defaultScope: MemoryScope = { layer: 'space', id: spaceId }
      pending.push({
        watermarkKind: 'space_page',
        watermarkId: page.id,
        revisionStamp,
        ownerId: ResidentId(`space:${spaceId}`),
        defaultScope,
        readScopes: [defaultScope, { layer: 'project', id: spaceId }, { layer: 'global', id: principalId }],
        spaceId,
        principalId,
        sourceSession: SessionId(`page:${page.id}`),
        sourceSeq: 0,
        validFrom: parseTimestamp(page.updatedAt, deps.now()),
        metadata: { refKind: 'page', refId: page.id, refLabel: title },
        extractionInput: {
          sourceKind: 'page',
          title,
          body,
          sourceId: page.id,
          defaultLayer: 'space',
        },
      })
    }
  }
  return pending
}

async function collectCommsFromDb(
  wsDb: DatabaseSync,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  if (!tableExists(wsDb, 'u_chat_message_message')) return []

  const channelMeta = new Map<string, { readonly name: string; readonly spaceId: string }>()
  if (tableExists(wsDb, 'u_chat_channel_channel')) {
    const chRows = wsDb.prepare('SELECT key, value FROM u_chat_channel_channel').all()
    for (const row of chRows) {
      const ch = parseJsonRecord(row['value'])
      if (ch === undefined || ch['deletedAt'] !== undefined) continue
      const chId = String(row['key'])
      const scopeObj = ch['scope'] as Record<string, unknown> | undefined
      const name = resolver.resolveChannel(chId) ?? 'Conversation'
      const scopeRef = readString(scopeObj, 'ref')
      const spaceId = readString(scopeObj, 'kind') === 'space' && scopeRef !== undefined ? scopeRef : fallbackSpaceId
      channelMeta.set(chId, { name, spaceId })
    }
  }

  const msgRows = wsDb.prepare('SELECT key, value FROM u_chat_message_message ORDER BY key DESC LIMIT ?').all(maxItems * 4)
  type ChannelMsg = { readonly id: string; readonly author: string; readonly content: string; readonly createdAt: number }
  const byChannel = new Map<string, ChannelMsg[]>()
  for (const row of msgRows) {
    const msg = parseJsonRecord(row['value'])
    if (msg === undefined || msg['deleted'] !== undefined) continue
    const channelId = readString(msg, 'channelId')
    const rawContent = readString(msg, 'content')
    if (channelId === undefined || rawContent === undefined || rawContent.length < 6) continue
    const content = resolver.replaceKnownIds(rawContent)
    const rawAuthor = formatOwnerRef(msg['author'])
    const author = resolver.resolvePerson(rawAuthor) ?? 'Member'
    const createdAt = readNumber(msg, 'createdAt') ?? deps.now().getTime()
    const list = byChannel.get(channelId) ?? []
    list.push({ id: String(row['key']), author, content, createdAt })
    byChannel.set(channelId, list)
  }

  const pending: PendingBackfillSource[] = []
  let processedChannels = 0
  for (const [channelId, messages] of byChannel) {
    if (processedChannels >= maxItems) break
    processedChannels += 1
    await maybeYield(acc, deps.signal)

    messages.sort((a, b) => a.createdAt - b.createdAt)
    const latestTs = messages.at(-1)?.createdAt ?? 0
    const revisionStamp = `${WATERMARK_PREFIX}${messages.length}:${latestTs}`
    if (!force && deps.store.getWatermark('comms_channel', channelId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const meta = channelMeta.get(channelId)
    const channelName = meta?.name ?? resolver.resolveChannel(channelId) ?? 'Conversation'
    const spaceId = meta?.spaceId ?? fallbackSpaceId
    const recent = messages.slice(-30)
    const transcript = recent.map(m => `${m.author}: ${m.content}`).join('\n')
    const authors = [...new Set(recent.map(m => m.author).filter(a => a !== 'Member' && !isOpaqueIdentifier(a)))]
    const defaultScope: MemoryScope = { layer: 'space', id: spaceId }

    pending.push({
      watermarkKind: 'comms_channel',
      watermarkId: channelId,
      revisionStamp,
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'project', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(`comms:${channelId}`),
      sourceSeq: messages.length,
      validFrom: new Date(latestTs || deps.now().getTime()),
      metadata: { refKind: 'comms', refId: channelId, refLabel: channelName },
      extractionInput: {
        sourceKind: 'comms',
        title: channelName,
        body: transcript,
        sourceId: channelId,
        defaultLayer: 'space',
        extraEntities: authors,
      },
    })
  }
  return pending
}

async function collectProjectsFromDb(
  wsDb: DatabaseSync,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  if (!tableExists(wsDb, 'u_workspace_work_project')) return []
  const pending: PendingBackfillSource[] = []
  const projectRows = wsDb.prepare('SELECT key, value FROM u_workspace_work_project ORDER BY key DESC LIMIT ?').all(maxItems)
  for (const row of projectRows) {
    await maybeYield(acc, deps.signal)
    const rec = parseJsonRecord(row['value'])
    if (rec === undefined || readString(rec, 'status') === 'trashed') continue
    const projId = readString(rec, 'id') ?? String(row['key'])
    const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
    const rev = String(readNumber(rec, 'rev') ?? 1)
    const revisionStamp = `${WATERMARK_PREFIX}${rev}`
    const watermarkId = `${spaceId}:${projId}`
    if (!force && deps.store.getWatermark('work_project', watermarkId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }
    const rawName = readString(rec, 'name')
    const name = rawName !== undefined && !isOpaqueIdentifier(rawName) ? rawName : resolver.resolveProject(projId)
    if (name === undefined) continue
    const lead = resolver.resolvePerson(readString(rec, 'lead'))
    const desc = resolver.replaceKnownIds(readString(rec, 'description') ?? '')
    const goal = readString(rec, 'goal')
    const health = readString(rec, 'health') ?? 'on'
    const status = readString(rec, 'status') ?? 'active'

    const structuredFields: Record<string, string | readonly string[]> = {
      projectName: name,
      status,
      health,
      ...(lead === undefined ? {} : { lead }),
      ...(goal === undefined ? {} : { goal }),
    }
    const defaultScope: MemoryScope = { layer: 'project', id: spaceId }
    pending.push({
      watermarkKind: 'work_project',
      watermarkId,
      revisionStamp,
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'space', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(`project:${projId}`),
      sourceSeq: Number(rev) || 1,
      validFrom: deps.now(),
      metadata: { refKind: 'project', refId: projId, refLabel: name },
      extractionInput: {
        sourceKind: 'project',
        title: name,
        body: desc,
        sourceId: projId,
        defaultLayer: 'project',
        extraEntities: lead !== undefined ? [name, lead] : [name],
        structuredFields,
      },
    })
  }
  return pending
}

async function collectTasksFromDb(
  wsDb: DatabaseSync,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  if (!tableExists(wsDb, 'u_workspace_work_task')) return []
  const pending: PendingBackfillSource[] = []
  const taskRows = wsDb.prepare('SELECT key, value FROM u_workspace_work_task ORDER BY key DESC LIMIT ?').all(maxItems)
  for (const row of taskRows) {
    await maybeYield(acc, deps.signal)
    const rec = parseJsonRecord(row['value'])
    if (rec === undefined || rec['trashed'] === true) continue
    const taskId = readString(rec, 'id') ?? String(row['key'])
    const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
    const rev = String(readNumber(rec, 'rev') ?? 1)
    const revisionStamp = `${WATERMARK_PREFIX}${rev}`
    const watermarkId = `${spaceId}:${taskId}`
    if (!force && deps.store.getWatermark('work_task', watermarkId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }
    const rawTitle = readString(rec, 'title')
    const title = rawTitle !== undefined && !isOpaqueIdentifier(rawTitle) ? rawTitle : resolver.resolveTask(taskId)
    if (title === undefined) continue
    const status = readString(rec, 'status') ?? 'todo'
    const assignee = resolver.resolvePerson(readString(rec, 'assignee'))
    const project = resolver.resolveProject(readString(rec, 'project'))
    const desc = resolver.replaceKnownIds(readString(rec, 'desc') ?? '')
    const blockedByNames = readStringArray(rec, 'blockedBy')
      .map(id => resolver.resolveTask(id))
      .filter((name): name is string => name !== undefined)
    const labels = readStringArray(rec, 'labels').filter(l => !isOpaqueIdentifier(l))

    const structuredFields: Record<string, string | readonly string[]> = {
      taskTitle: title,
      status,
      ...(assignee === undefined ? {} : { assignee }),
      ...(project === undefined ? {} : { project }),
      ...(blockedByNames.length === 0 ? {} : { blockedBy: blockedByNames }),
      ...(labels.length === 0 ? {} : { labels }),
    }
    const defaultScope: MemoryScope = { layer: 'project', id: spaceId }
    pending.push({
      watermarkKind: 'work_task',
      watermarkId,
      revisionStamp,
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'space', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(`task:${taskId}`),
      sourceSeq: Number(rev) || 1,
      validFrom: deps.now(),
      metadata: {
        refKind: 'task',
        refId: taskId,
        refLabel: title,
        ...(project !== undefined ? { projectLabel: project } : {}),
        ...(assignee !== undefined ? { assigneeLabel: assignee } : {}),
      },
      extractionInput: {
        sourceKind: 'task',
        title,
        body: desc,
        sourceId: taskId,
        defaultLayer: 'project',
        extraEntities: [
          title,
          ...(assignee !== undefined ? [assignee] : []),
          ...(project !== undefined ? [project] : []),
          ...blockedByNames,
          ...labels,
        ],
        structuredFields,
      },
    })
  }
  return pending
}

async function collectObjectivesFromDb(
  wsDb: DatabaseSync,
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  if (!tableExists(wsDb, 'u_objective_objectives')) return []
  const krsByObjective = new Map<string, string[]>()
  if (tableExists(wsDb, 'u_objective_key_results')) {
    for (const row of wsDb.prepare('SELECT value FROM u_objective_key_results').all()) {
      const kr = parseJsonRecord(row['value'])
      const objId = readString(kr, 'objectiveId')
      const krTitle = readString(kr, 'title')
      if (objId !== undefined && krTitle !== undefined) {
        const list = krsByObjective.get(objId) ?? []
        list.push(`${krTitle} (${readString(kr, 'state') ?? 'active'}, ${String(readNumber(kr, 'current') ?? 0)})`)
        krsByObjective.set(objId, list)
      }
    }
  }

  const pending: PendingBackfillSource[] = []
  const objRows = wsDb.prepare('SELECT key, value FROM u_objective_objectives ORDER BY key DESC LIMIT ?').all(maxItems)
  for (const row of objRows) {
    await maybeYield(acc, deps.signal)
    const rec = parseJsonRecord(row['value'])
    if (rec === undefined || rec['trashedAt'] !== undefined) continue
    const objId = readString(rec, 'id') ?? String(row['key'])
    const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
    const revisionStamp = `${WATERMARK_PREFIX}${String(readNumber(rec, 'updatedAt') ?? 1)}`
    if (!force && deps.store.getWatermark('objective', objId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }
    const rawTitle = readString(rec, 'title')
    const title = rawTitle !== undefined && !isOpaqueIdentifier(rawTitle) ? rawTitle : 'Goal'
    const desc = resolver.replaceKnownIds(readString(rec, 'description') ?? '')
    const state = readString(rec, 'state') ?? 'active'
    const confidence = readString(rec, 'confidence')
    const ownerName = resolver.resolvePerson(formatOwnerRef(rec['owner']))
    const krs = krsByObjective.get(objId) ?? []

    const structuredFields: Record<string, string | readonly string[]> = {
      goalTitle: title,
      state,
      ...(confidence === undefined ? {} : { confidence }),
      ...(ownerName === undefined ? {} : { owner: ownerName }),
      ...(krs.length === 0 ? {} : { keyResults: krs }),
    }
    const defaultScope: MemoryScope = { layer: 'space', id: spaceId }
    pending.push({
      watermarkKind: 'objective',
      watermarkId: objId,
      revisionStamp,
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'project', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(`goal:${objId}`),
      sourceSeq: 0,
      validFrom: parseTimestamp(readNumber(rec, 'updatedAt'), deps.now()),
      metadata: { refKind: 'goal', refId: objId, refLabel: title },
      extractionInput: {
        sourceKind: 'goal',
        title,
        body: desc,
        sourceId: objId,
        defaultLayer: 'space',
        extraEntities: ownerName !== undefined ? [title, ownerName] : [title],
        structuredFields,
      },
    })
  }
  return pending
}

function extractTextFromSessionContent(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (typeof part === 'object' && part !== null) {
      const rec = part as Record<string, unknown>
      if (rec['type'] === 'text' && typeof rec['text'] === 'string') {
        parts.push(rec['text'])
      }
    }
  }
  return parts.join('\n').trim()
}

async function collectSessionJsonlFiles(dir: string, limit: number): Promise<string[]> {
  if (!existsSync(dir)) return []
  const candidates: Array<{ readonly path: string; readonly mtimeMs: number }> = []
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 5 || candidates.length >= limit * 2) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (candidates.length >= limit * 2) break
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && (entry.name.endsWith('.jsonl.zstd') || entry.name.endsWith('.jsonl'))) {
        try {
          const info = await stat(full)
          candidates.push({ path: full, mtimeMs: info.mtimeMs })
        } catch {
          candidates.push({ path: full, mtimeMs: 0 })
        }
      }
    }
  }
  await walk(dir, 0)
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates.slice(0, limit).map(c => c.path)
}

const ZSTD_FRAME_MAGIC = 0xFD2FB528

function decompressConcatenatedZstd(buffer: Buffer): string {
  const chunks: Buffer[] = []
  let offset = 0
  while (offset + 4 <= buffer.length) {
    const start = offset
    if (buffer.readUInt32LE(offset) !== ZSTD_FRAME_MAGIC) break
    offset += 4
    if (offset >= buffer.length) break
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) break
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) break
    offset += remainingHeaderBytes
    let complete = false
    for (;;) {
      if (buffer.length - offset < 3) break
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) break
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) break
      offset += payloadBytes
      if (lastBlock) {
        complete = true
        break
      }
    }
    if (!complete) break
    if (checksum) {
      if (buffer.length - offset < 4) break
      offset += 4
    }
    chunks.push(zstdDecompressSync(buffer.subarray(start, offset)))
  }
  return chunks.length > 0
    ? Buffer.concat(chunks).toString('utf8')
    : zstdDecompressSync(buffer).toString('utf8')
}

async function readSessionLogText(filePath: string): Promise<string> {
  if (filePath.endsWith('.jsonl.zstd')) {
    const compressed = await readFile(filePath)
    return decompressConcatenatedZstd(compressed)
  }
  return readFile(filePath, 'utf8')
}

async function collectPersistedSessions(
  resolver: WorkspaceNameResolver,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<PendingBackfillSource[]> {
  const sessionsRoot = deps.sessionsDir ?? join(deps.dshHome, 'sessions')
  const files = await collectSessionJsonlFiles(sessionsRoot, maxItems)
  const pending: PendingBackfillSource[] = []

  for (const filePath of files) {
    await maybeYield(acc, deps.signal)
    let raw: string
    try {
      raw = await readSessionLogText(filePath)
    } catch (error: unknown) {
      deps.logger.warn(`memory-sqlite: backfill skipped unreadable session file "${filePath}": ${String(error)}`)
      continue
    }
    const lines = raw.split('\n').filter(line => line.trim().length > 0)
    if (lines.length < 2) continue

    const header = parseJsonRecord(lines[0])
    const sessionIdStr = readString(header, 'id') ?? filePath
    const revisionStamp = `${WATERMARK_PREFIX}${lines.length}:${raw.length}`
    if (!force && deps.store.getWatermark('session', sessionIdStr)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const metaObj = header?.['meta'] as Record<string, unknown> | undefined
    const spaceId = readString(metaObj, 'spaceId') ?? fallbackSpaceId

    let pendingUserText = ''
    let lastSeq = 0
    let sessionTitle: string | undefined
    const turns: Array<{ readonly user: string; readonly assistant: string; readonly seq: number; readonly at: Date }> = []

    for (let i = 1; i < lines.length; i += 1) {
      const ev = parseJsonRecord(lines[i])
      if (ev === undefined) continue
      const type = readString(ev, 'type')
      const data = ev['data'] as Record<string, unknown> | undefined
      const seq = readNumber(ev, 'seq') ?? i
      if (type === 'session/title') {
        const nextTitle = readString(data, 'title')
        if (nextTitle !== undefined && !isOpaqueIdentifier(nextTitle)) sessionTitle = nextTitle
      } else if (type === 'user/message') {
        const source = data?.['source'] as Record<string, unknown> | undefined
        const sourceKind = readString(source, 'kind')
        if (sourceKind === 'runtime-context' || sourceKind === 'resident-consolidation' || sourceKind === 'resident-extraction') {
          continue
        }
        pendingUserText = resolver.replaceKnownIds(extractTextFromSessionContent(data?.['content']))
        lastSeq = seq
      } else if (type === 'assistant/message') {
        const message = data?.['message'] as Record<string, unknown> | undefined
        const assistantText = resolver.replaceKnownIds(extractTextFromSessionContent(message?.['content'] ?? data?.['content']))
        if (pendingUserText !== '' || assistantText !== '') {
          turns.push({
            user: pendingUserText,
            assistant: assistantText,
            seq: seq || lastSeq,
            at: parseTimestamp(ev['timestamp'] ?? ev['ts'] ?? ev['time'], deps.now()),
          })
          pendingUserText = ''
        }
      }
    }

    const recentTurns = turns.slice(-6)
    const transcript = recentTurns
      .map((turn, idx) => [
        `--- Turn ${idx + 1} (${turn.at.toISOString()}) ---`,
        ...(turn.user.length > 0 ? [`User: ${turn.user.slice(0, 800)}`] : []),
        ...(turn.assistant.length > 0 ? [`Assistant: ${turn.assistant.slice(0, 800)}`] : []),
      ].join('\n'))
      .join('\n\n')
    const latestTurn = recentTurns.at(-1)
    if (transcript.trim().length < 20 || latestTurn === undefined) {
      deps.store.upsertWatermark('session', sessionIdStr, revisionStamp, deps.now().toISOString())
      continue
    }

    const defaultScope: MemoryScope = { layer: 'session', id: sessionIdStr }
    pending.push({
      watermarkKind: 'session',
      watermarkId: sessionIdStr,
      revisionStamp,
      ownerId: ResidentId(`session:${sessionIdStr}`),
      defaultScope,
      readScopes: [defaultScope, { layer: 'project', id: spaceId }, { layer: 'space', id: spaceId }, { layer: 'global', id: principalId }],
      spaceId,
      principalId,
      sourceSession: SessionId(sessionIdStr),
      sourceSeq: latestTurn.seq,
      validFrom: latestTurn.at,
      metadata: {
        refKind: 'session',
        refId: sessionIdStr,
        ...(sessionTitle === undefined ? {} : { refLabel: sessionTitle }),
      },
      extractionInput: {
        sourceKind: 'session',
        title: sessionTitle ?? 'Session conversation',
        body: transcript,
        sourceId: sessionIdStr,
        defaultLayer: 'session',
      },
      episodePrefix: sessionTitle !== undefined ? `${sessionTitle} — ` : undefined,
    })
  }

  return pending
}

function interleaveBuckets(buckets: readonly (readonly PendingBackfillSource[])[], maxTotal: number): PendingBackfillSource[] {
  const queues = buckets.map(bucket => [...bucket]).filter(q => q.length > 0)
  const selected: PendingBackfillSource[] = []
  while (selected.length < maxTotal && queues.length > 0) {
    for (let i = 0; i < queues.length && selected.length < maxTotal;) {
      const next = queues[i]?.shift()
      if (next !== undefined) selected.push(next)
      if ((queues[i]?.length ?? 0) === 0) queues.splice(i, 1)
      else i += 1
    }
  }
  return selected
}

function detectPrimarySpaceId(wsDb: DatabaseSync | undefined, explicit?: string): string {
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim()
  if (wsDb !== undefined && tableExists(wsDb, 'u_space_spaces')) {
    const rows = wsDb.prepare('SELECT key, value FROM u_space_spaces').all()
    for (const row of rows) {
      const rec = parseJsonRecord(row['value'])
      if (rec !== undefined && rec['archived'] !== true && rec['deleted'] == null) {
        return String(row['key'])
      }
    }
    const first = rows[0]
    if (first !== undefined) return String(first['key'])
  }
  return 'default'
}

async function runWithConcurrency<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const poolSize = Math.max(1, Math.min(concurrency, items.length))
  let cursor = 0
  const runners = Array.from({ length: poolSize }, async () => {
    for (;;) {
      if (signal.aborted) return
      const index = cursor
      cursor += 1
      const item = items[index]
      if (item === undefined) return
      await worker(item)
    }
  })
  await Promise.all(runners)
}

/**
 * Execute one incremental, LLM-first multi-source semantic backfill pass across Space pages, Comms channels,
 * Projects/Tasks/Goals, and persisted Sessions using `v3:llm:` watermarks.
 * When no callable `ctx.llm` route is configured, skips cleanly without fabricating regex memories or stamping
 * watermarks. Each successfully distilled source prepares vectors before atomically replacing its unprotected
 * pre-LLM facts and watermark; failed or unprocessed sources retain their records. Shared entity summaries
 * remain, and successful writes can feed subsequent narrative synthesis.
 * @param deps - SQLite memory store, embedder, host `ctx`, home path, and optional readers/limits.
 * @param options - optional force flag, primary Space id, principal id, and per-source batch cap.
 * @returns metrics summarizing processed sources, ingested records, updated entities, and skipped watermarks.
 */
export async function backfillWorkspaceMemory(
  deps: WorkspaceBackfillDeps,
  options: MemoryBackfillOptions = {},
): Promise<MemoryBackfillResult> {
  const force = options.force === true
  const maxItems = options.maxItemsPerSource ?? DEFAULT_MAX_ITEMS_PER_SOURCE
  const maxLlmSources = deps.llmMaxSources ?? DEFAULT_LLM_MAX_SOURCES
  const concurrency = deps.llmConcurrency ?? DEFAULT_LLM_CONCURRENCY
  const synthesisLimit = deps.llmEntitySynthesisLimit ?? DEFAULT_ENTITY_SYNTHESIS_LIMIT
  const principalId = options.principalId?.trim() || 'default'
  const acc: BackfillAccumulator = {
    processedSources: 0,
    ingestedFacts: 0,
    ingestedEdges: 0,
    ingestedEpisodes: 0,
    updatedEntities: 0,
    skippedWatermarks: 0,
    opsSinceYield: 0,
  }

  if (deps.llmExtraction === false || deps.ctx === undefined) {
    return {
      processedSources: 0,
      ingestedFacts: 0,
      ingestedEdges: 0,
      ingestedEpisodes: 0,
      updatedEntities: 0,
      skippedWatermarks: 0,
    }
  }

  if (isLlmExtractionCircuitOpen(deps.ctx)) {
    return {
      processedSources: 0,
      ingestedFacts: 0,
      ingestedEdges: 0,
      ingestedEpisodes: 0,
      updatedEntities: 0,
      skippedWatermarks: 0,
    }
  }

  const route = await resolveLightweightLlmRoute(deps.ctx, deps.llmExtractionModel)
  if (route === undefined) {
    deps.logger.warn('memory-sqlite: skipping LLM workspace backfill until a callable LLM route is configured')
    return {
      processedSources: 0,
      ingestedFacts: 0,
      ingestedEdges: 0,
      ingestedEpisodes: 0,
      updatedEntities: 0,
      skippedWatermarks: 0,
    }
  }

  const llmCtx = deps.ctx
  let primarySpaceId = options.spaceId?.trim() || undefined
  let resolver: WorkspaceNameResolver = buildWorkspaceNameResolver(undefined)

  const pageBucket: PendingBackfillSource[] = []
  const projectBucket: PendingBackfillSource[] = []
  const goalBucket: PendingBackfillSource[] = []
  const commsBucket: PendingBackfillSource[] = []
  const taskBucket: PendingBackfillSource[] = []
  const sessionBucket: PendingBackfillSource[] = []

  const wsPath = resolveWorkspaceSqlitePath(deps.dshHome, deps.workspaceDbPath)
  if (wsPath !== undefined) {
    let wsDb: DatabaseSync | undefined
    try {
      wsDb = new DatabaseSync(wsPath, { readOnly: true })
      primarySpaceId = detectPrimarySpaceId(wsDb, primarySpaceId)
      resolver = buildWorkspaceNameResolver(wsDb)
      pageBucket.push(...await collectSpacePagesFromDb(wsDb, resolver, deps, acc, primarySpaceId, principalId, force, maxItems))
      projectBucket.push(...await collectProjectsFromDb(wsDb, resolver, deps, acc, primarySpaceId, principalId, force, maxItems))
      goalBucket.push(...await collectObjectivesFromDb(wsDb, resolver, deps, acc, primarySpaceId, principalId, force, maxItems))
      commsBucket.push(...await collectCommsFromDb(wsDb, resolver, deps, acc, primarySpaceId, principalId, force, maxItems))
      taskBucket.push(...await collectTasksFromDb(wsDb, resolver, deps, acc, primarySpaceId, principalId, force, maxItems))
    } catch (error: unknown) {
      if (deps.signal.aborted) throw error
      deps.logger.warn(`memory-sqlite: workspace SQLite backfill scan failed (${wsPath}): ${String(error)}`)
    } finally {
      try {
        wsDb?.close()
      } catch (closeErr: unknown) {
        deps.logger.warn(`memory-sqlite: failed to close workspace SQLite handle: ${String(closeErr)}`)
      }
    }
  }

  const effectiveSpaceId = primarySpaceId
    ?? deps.liveSpaceReader?.listSpaces?.()[0]?.id
    ?? 'default'

  if (deps.liveSpaceReader !== undefined) {
    try {
      const seenPageIds = new Set(pageBucket.map(item => item.watermarkId))
      pageBucket.push(
        ...await collectLiveSpacePages(
          deps.liveSpaceReader,
          resolver,
          deps,
          acc,
          effectiveSpaceId,
          principalId,
          force,
          maxItems,
          seenPageIds,
        ),
      )
    } catch (error: unknown) {
      if (deps.signal.aborted) throw error
      deps.logger.warn(`memory-sqlite: live Space backfill scan failed: ${String(error)}`)
    }
  }

  try {
    sessionBucket.push(...await collectPersistedSessions(resolver, deps, acc, effectiveSpaceId, principalId, force, maxItems))
  } catch (error: unknown) {
    if (deps.signal.aborted) throw error
    deps.logger.warn(`memory-sqlite: persisted session backfill scan failed: ${String(error)}`)
  }

  const selected = interleaveBuckets(
    [pageBucket, projectBucket, goalBucket, commsBucket, taskBucket, sessionBucket],
    maxLlmSources,
  )

  if (selected.length === 0) {
    return {
      processedSources: acc.processedSources,
      ingestedFacts: acc.ingestedFacts,
      ingestedEdges: acc.ingestedEdges,
      ingestedEpisodes: acc.ingestedEpisodes,
      updatedEntities: acc.updatedEntities,
      skippedWatermarks: acc.skippedWatermarks,
    }
  }

  const touchedEntities = new Map<string, TouchedEntity>()

  const isLegacySyntheticBackfillFact = (fact: {
    readonly pinned?: boolean | undefined
    readonly trust: string
    readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
    readonly source: { readonly session: string }
  }): boolean => {
    if (fact.pinned === true || fact.trust === 'verified') return false
    if (fact.metadata?.['distiller'] === 'llm') return false
    const sess = fact.source.session
    return sess.startsWith('page:')
      || sess.startsWith('comms:')
      || sess.startsWith('project:')
      || sess.startsWith('task:')
      || sess.startsWith('goal:')
  }

  const distillOne = async (item: PendingBackfillSource): Promise<boolean> => {
    if (deps.signal.aborted || isLlmExtractionCircuitOpen(llmCtx)) return false
    const nowMs = deps.now().getTime()
    const existingFacts = deps.store.listFacts(
      { resident: item.ownerId, scopes: item.readScopes, includeArchived: false, limit: 25 },
      nowMs,
    ).facts
      .filter(f => !isLegacySyntheticBackfillFact(f))
      .slice(0, 15)
      .map(f => ({ id: f.id, statement: f.statement, entities: f.entities }))

    const signals = await extractDocumentWithLlm(llmCtx, {
      ...item.extractionInput,
      nowIso: item.validFrom.toISOString(),
      existingFacts,
      model: deps.llmExtractionModel,
      timeoutMs: deps.llmExtractionTimeoutMs,
      signal: deps.signal,
      logger: deps.logger,
    })
    if (signals === undefined) return false

    const episodeSummary = signals.episodeSummary !== undefined
      ? `${item.episodePrefix ?? ''}${signals.episodeSummary}`
      : undefined

    const staged: BackfillAccumulator = { ...acc, ingestedFacts: 0, ingestedEdges: 0, ingestedEpisodes: 0, updatedEntities: 0 }
    const stagedEntities = new Map<string, TouchedEntity>()
    await persistExtractedCandidates(deps, staged, stagedEntities, {
      ownerId: item.ownerId,
      watermarkKind: item.watermarkKind,
      watermarkId: item.watermarkId,
      revision: item.revisionStamp,
      defaultScope: item.defaultScope,
      spaceId: item.spaceId,
      principalId: item.principalId,
      sourceSession: item.sourceSession,
      sourceSeq: item.sourceSeq,
      validFrom: item.validFrom,
      facts: signals.facts,
      procedures: signals.procedures,
      metadata: item.metadata,
      episodeSummary,
      entityMentions: signals.entityMentions,
    })

    acc.ingestedFacts += staged.ingestedFacts
    acc.ingestedEdges += staged.ingestedEdges
    acc.ingestedEpisodes += staged.ingestedEpisodes
    acc.updatedEntities += staged.updatedEntities
    for (const [key, entity] of stagedEntities) {
      const previous = touchedEntities.get(key)
      if (previous === undefined || (previous.entityType === 'concept' && entity.entityType !== undefined)) {
        touchedEntities.set(key, entity)
      }
    }
    acc.processedSources += 1
    return true
  }

  // Probe the first source before fanning out parallel calls.
  const first = selected[0]
  if (first === undefined) {
    return {
      processedSources: acc.processedSources,
      ingestedFacts: acc.ingestedFacts,
      ingestedEdges: acc.ingestedEdges,
      ingestedEpisodes: acc.ingestedEpisodes,
      updatedEntities: acc.updatedEntities,
      skippedWatermarks: acc.skippedWatermarks,
    }
  }
  const probeOk = await distillOne(first)
  if (!probeOk) {
    return {
      processedSources: acc.processedSources,
      ingestedFacts: acc.ingestedFacts,
      ingestedEdges: acc.ingestedEdges,
      ingestedEpisodes: acc.ingestedEpisodes,
      updatedEntities: acc.updatedEntities,
      skippedWatermarks: acc.skippedWatermarks,
    }
  }

  const remaining = selected.slice(1)
  if (remaining.length > 0 && !deps.signal.aborted && !isLlmExtractionCircuitOpen(llmCtx)) {
    await runWithConcurrency(remaining, concurrency, deps.signal, async (item) => {
      await distillOne(item)
    })
  }

  // Synthesize crisp 1-2 sentence Zep narrative profiles for updated entities backed by multiple active facts.
  if (synthesisLimit > 0 && touchedEntities.size > 0 && !deps.signal.aborted && !isLlmExtractionCircuitOpen(llmCtx)) {
    const synthesisTargets = [...touchedEntities.values()]
      .map(entity => ({
        ...entity,
        statements: deps.store.getEntityActiveStatements(entity.scopeId, entity.entityName, 12),
      }))
      .filter(target => target.statements.length >= 2)
      .slice(0, synthesisLimit)

    if (synthesisTargets.length > 0) {
      await runWithConcurrency(synthesisTargets, concurrency, deps.signal, async (target) => {
        if (deps.signal.aborted || isLlmExtractionCircuitOpen(llmCtx)) return
        const profile = await synthesizeEntitySummaryWithLlm(llmCtx, target.entityName, target.statements, {
          model: deps.llmExtractionModel,
          timeoutMs: deps.llmExtractionTimeoutMs,
          signal: deps.signal,
          logger: deps.logger,
        })
        if (profile !== undefined) {
          deps.store.setSynthesizedEntitySummary(
            target.scopeId,
            target.entityName,
            target.entityType,
            profile,
            deps.now().toISOString(),
          )
        }
      })
    }
  }

  return {
    processedSources: acc.processedSources,
    ingestedFacts: acc.ingestedFacts,
    ingestedEdges: acc.ingestedEdges,
    ingestedEpisodes: acc.ingestedEpisodes,
    updatedEntities: acc.updatedEntities,
    skippedWatermarks: acc.skippedWatermarks,
  }
}
