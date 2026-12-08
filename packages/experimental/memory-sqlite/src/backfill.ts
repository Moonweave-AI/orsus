/**
 * Non-blocking, event-loop-yielding (`setImmediate`-batched) watermarked multi-source episodic backfill engine.
 * Automatically ingests Space pages, Comms threads, Projects/Tasks/Goals, and persisted Sessions into
 * `memory.sqlite`, reconciling facts via `ADD | UPDATE | DELETE | NOOP`, recording bi-temporal edges and episodes,
 * and incrementally maintaining Zep-style entity narrative summaries.
 * @module @moonweaveai/orsus-experimental-memory-sqlite/src/backfill
 */

import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import {
  FactId,
  ResidentId,
  type MemoryBackfillOptions,
  type MemoryBackfillResult,
  type MemoryRelationLink,
  type MemoryScope,
  type MemoryWrite,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  extractDocumentSignals,
  extractTurnSignals,
  type ExtractedFactCandidate,
} from './extraction.ts'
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
const DEFAULT_CLIENT_ID = 'backfill'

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
  params: {
    readonly ownerId: ResidentId
    readonly defaultScope: MemoryScope
    readonly spaceId: string
    readonly principalId: string
    readonly sourceSession: SessionId
    readonly sourceSeq: number
    readonly validFrom: Date
    readonly facts: readonly ExtractedFactCandidate[]
    readonly episodeSummary?: string | undefined
    readonly entityMentions?: readonly { readonly name: string; readonly type: string; readonly context: string }[]
  },
): Promise<void> {
  const nowMs = deps.now().getTime()
  const nowIso = new Date(nowMs).toISOString()

  for (const candidate of params.facts) {
    deps.signal.throwIfAborted()
    const targetScope: MemoryScope = candidate.suggestedLayer === undefined
      ? params.defaultScope
      : candidate.suggestedLayer === 'global'
        ? { layer: 'global', id: params.principalId }
        : candidate.suggestedLayer === 'space'
          ? { layer: 'space', id: params.spaceId }
          : candidate.suggestedLayer === 'project'
            ? { layer: 'project', id: params.spaceId }
            : params.defaultScope

    const hasStructuredSlot = candidate.entity !== undefined && candidate.predicate !== undefined
    if (
      !hasStructuredSlot
      && candidate.retract !== true
      && deps.store.hasSimilarFactInScope(targetScope, candidate.statement, deps.localEmbedder)
    ) {
      continue
    }

    const writePayload: MemoryWrite = {
      resident: params.ownerId,
      scope: targetScope,
      kind: candidate.kind,
      statement: candidate.statement,
      entities: candidate.entities,
      ...(candidate.entity === undefined ? {} : { entity: candidate.entity }),
      ...(candidate.predicate === undefined ? {} : { predicate: candidate.predicate }),
      validFrom: params.validFrom,
      source: { session: params.sourceSession, seq: params.sourceSeq },
      trust: 'internal',
      relations: candidate.relations,
      clientId: DEFAULT_CLIENT_ID,
      spaceId: params.spaceId,
      ...(candidate.retract === true ? { retract: true } : {}),
    }

    const vector = candidate.retract === true ? undefined : await deps.embed(candidate.statement)
    const outcome = deps.store.reconcileFact(FactId(randomUUID()), writePayload, nowMs, vector)
    if (outcome.operation === 'ADD' || outcome.operation === 'UPDATE') {
      acc.ingestedFacts += 1
      acc.ingestedEdges += candidate.relations.length
    }
  }

  if (params.episodeSummary !== undefined && params.episodeSummary.trim().length > 0) {
    deps.store.insertEpisode(randomUUID(), {
      resident: params.ownerId,
      scope: params.defaultScope,
      session: params.sourceSession,
      fromSeq: params.sourceSeq,
      toSeq: params.sourceSeq,
      summary: params.episodeSummary,
      commitments: [],
      trust: 'internal',
    }, nowMs)
    acc.ingestedEpisodes += 1
  }

  for (const mention of params.entityMentions ?? []) {
    deps.store.upsertEntitySummary(params.spaceId, mention.name, mention.type, mention.context, nowIso)
    acc.updatedEntities += 1
  }
}

async function ingestSpacePagesFromDb(
  wsDb: DatabaseSync,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<void> {
  if (!tableExists(wsDb, 'u_space_pages')) return
  const hasRevisions = tableExists(wsDb, 'u_space_revisions')
  const revisionById = new Map<string, Record<string, unknown>>()
  if (hasRevisions) {
    const revRows = wsDb.prepare('SELECT key, value FROM u_space_revisions').all()
    for (const row of revRows) {
      const rec = parseJsonRecord(row['value'])
      if (rec !== undefined) revisionById.set(String(row['key']), rec)
    }
  }

  const pageRows = wsDb.prepare('SELECT key, value FROM u_space_pages LIMIT ?').all(maxItems)
  for (const row of pageRows) {
    await maybeYield(acc, deps.signal)
    const pageId = String(row['key'])
    const page = parseJsonRecord(row['value'])
    if (page === undefined) continue
    if (readString(page, 'lifecycle') !== 'active') continue

    const spaceId = readString(page, 'spaceId') ?? fallbackSpaceId
    const headRevId = readString(page, 'headRevisionId')
    const updatedAt = readString(page, 'updatedAt') ?? headRevId ?? 'v1'
    const revisionStamp = `${headRevId ?? 'none'}:${updatedAt}`

    if (!force && deps.store.getWatermark('space_page', pageId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const title = readString(page, 'title') ?? `Page ${pageId.slice(0, 8)}`
    const rev = headRevId === undefined ? undefined : revisionById.get(headRevId)
    const rawText = readString(rev, 'text') ?? extractBlocksText(rev?.['blocks'])
    if (rawText.trim().length < 10 && title.length < 4) continue

    const tags = readStringArray(page, 'tags')
    const signals = extractDocumentSignals({
      sourceKind: 'page',
      title,
      body: rawText.length > 0 ? rawText : title,
      sourceId: pageId,
      defaultLayer: 'space',
      extraEntities: tags,
    })

    const ownerId = ResidentId(`space:${spaceId}`)
    await persistExtractedCandidates(deps, acc, {
      ownerId,
      defaultScope: { layer: 'space', id: spaceId },
      spaceId,
      principalId,
      sourceSession: SessionId(`page:${pageId}`),
      sourceSeq: 0,
      validFrom: parseTimestamp(updatedAt, deps.now()),
      facts: signals.facts,
      episodeSummary: signals.episodeSummary,
      entityMentions: signals.entityMentions,
    })

    deps.store.upsertWatermark('space_page', pageId, revisionStamp, deps.now().toISOString())
    acc.processedSources += 1
  }
}

async function ingestLiveSpacePages(
  reader: LiveSpaceBackfillReader,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<void> {
  if (reader.listSpaces === undefined || reader.listPages === undefined) return
  const spaces = reader.listSpaces()
  let count = 0
  for (const space of spaces) {
    const spaceId = space.id || fallbackSpaceId
    const pages = reader.listPages(spaceId)
    for (const page of pages) {
      if (count >= maxItems) return
      count += 1
      await maybeYield(acc, deps.signal)
      if (page.lifecycle !== undefined && page.lifecycle !== 'active') continue
      const revisionStamp = `${page.headRevisionId ?? 'live'}:${page.updatedAt ?? 'v1'}`
      if (!force && deps.store.getWatermark('space_page', page.id)?.revision === revisionStamp) {
        acc.skippedWatermarks += 1
        continue
      }
      const body = reader.getRevisionText?.(page.id, page.headRevisionId) ?? ''
      if (body.trim().length < 10) continue
      const signals = extractDocumentSignals({
        sourceKind: 'page',
        title: page.title || `Page ${page.id.slice(0, 8)}`,
        body,
        sourceId: page.id,
        defaultLayer: 'space',
      })
      await persistExtractedCandidates(deps, acc, {
        ownerId: ResidentId(`space:${spaceId}`),
        defaultScope: { layer: 'space', id: spaceId },
        spaceId,
        principalId,
        sourceSession: SessionId(`page:${page.id}`),
        sourceSeq: 0,
        validFrom: parseTimestamp(page.updatedAt, deps.now()),
        facts: signals.facts,
        episodeSummary: signals.episodeSummary,
        entityMentions: signals.entityMentions,
      })
      deps.store.upsertWatermark('space_page', page.id, revisionStamp, deps.now().toISOString())
      acc.processedSources += 1
    }
  }
}

async function ingestCommsFromDb(
  wsDb: DatabaseSync,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<void> {
  if (!tableExists(wsDb, 'u_chat_message_message')) return

  const channelMeta = new Map<string, { readonly name: string; readonly spaceId: string }>()
  if (tableExists(wsDb, 'u_chat_channel_channel')) {
    const chRows = wsDb.prepare('SELECT key, value FROM u_chat_channel_channel').all()
    for (const row of chRows) {
      const ch = parseJsonRecord(row['value'])
      if (ch === undefined || ch['deletedAt'] !== undefined) continue
      const scopeObj = ch['scope'] as Record<string, unknown> | undefined
      const groupObj = ch['group'] as Record<string, unknown> | undefined
      const name = readString(groupObj, 'name') ?? readString(ch, 'topic') ?? String(row['key'])
      const scopeRef = readString(scopeObj, 'ref')
      const spaceId = readString(scopeObj, 'kind') === 'space' && scopeRef !== undefined ? scopeRef : fallbackSpaceId
      channelMeta.set(String(row['key']), { name, spaceId })
    }
  }

  const msgRows = wsDb.prepare('SELECT key, value FROM u_chat_message_message LIMIT ?').all(maxItems * 4)
  type ChannelMsg = { readonly id: string; readonly author: string; readonly content: string; readonly createdAt: number }
  const byChannel = new Map<string, ChannelMsg[]>()
  for (const row of msgRows) {
    const msg = parseJsonRecord(row['value'])
    if (msg === undefined || msg['deleted'] !== undefined) continue
    const channelId = readString(msg, 'channelId')
    const content = readString(msg, 'content')
    if (channelId === undefined || content === undefined || content.length < 6) continue
    const author = formatOwnerRef(msg['author']) ?? 'member'
    const createdAt = readNumber(msg, 'createdAt') ?? deps.now().getTime()
    const list = byChannel.get(channelId) ?? []
    list.push({ id: String(row['key']), author, content, createdAt })
    byChannel.set(channelId, list)
  }

  let processedChannels = 0
  for (const [channelId, messages] of byChannel) {
    if (processedChannels >= maxItems) break
    processedChannels += 1
    await maybeYield(acc, deps.signal)

    messages.sort((a, b) => a.createdAt - b.createdAt)
    const latestTs = messages.at(-1)?.createdAt ?? 0
    const revisionStamp = `${messages.length}:${latestTs}`
    if (!force && deps.store.getWatermark('comms_channel', channelId)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const meta = channelMeta.get(channelId)
    const channelName = meta?.name ?? `Channel ${channelId.slice(0, 8)}`
    const spaceId = meta?.spaceId ?? fallbackSpaceId
    const recent = messages.slice(-30)
    const transcript = recent.map(m => `${m.author}: ${m.content}`).join('\n')
    const authors = [...new Set(recent.map(m => m.author))]

    const signals = extractDocumentSignals({
      sourceKind: 'comms',
      title: channelName,
      body: transcript,
      sourceId: channelId,
      defaultLayer: 'space',
      extraEntities: authors,
    })

    await persistExtractedCandidates(deps, acc, {
      ownerId: ResidentId(`space:${spaceId}`),
      defaultScope: { layer: 'space', id: spaceId },
      spaceId,
      principalId,
      sourceSession: SessionId(`comms:${channelId}`),
      sourceSeq: messages.length,
      validFrom: new Date(latestTs || deps.now().getTime()),
      facts: signals.facts,
      episodeSummary: signals.episodeSummary,
      entityMentions: signals.entityMentions,
    })

    deps.store.upsertWatermark('comms_channel', channelId, revisionStamp, deps.now().toISOString())
    acc.processedSources += 1
  }
}

async function ingestWorkItemsAndObjectivesFromDb(
  wsDb: DatabaseSync,
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<void> {
  // 1. Projects
  if (tableExists(wsDb, 'u_workspace_work_project')) {
    const projectRows = wsDb.prepare('SELECT key, value FROM u_workspace_work_project LIMIT ?').all(maxItems)
    for (const row of projectRows) {
      await maybeYield(acc, deps.signal)
      const rec = parseJsonRecord(row['value'])
      if (rec === undefined || readString(rec, 'status') === 'trashed') continue
      const projId = readString(rec, 'id') ?? String(row['key'])
      const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
      const rev = String(readNumber(rec, 'rev') ?? 1)
      const watermarkId = `${spaceId}:${projId}`
      if (!force && deps.store.getWatermark('work_project', watermarkId)?.revision === rev) {
        acc.skippedWatermarks += 1
        continue
      }
      const name = readString(rec, 'name') ?? projId
      const lead = readString(rec, 'lead')
      const desc = readString(rec, 'description') ?? ''
      const goal = readString(rec, 'goal')
      const health = readString(rec, 'health') ?? 'on'
      const bodyLines = [
        `Project: ${name} (health: ${health})`,
        ...(lead !== undefined ? [`Owner: ${lead}`] : []),
        ...(goal !== undefined ? [`Goal: ${goal}`] : []),
        ...(desc.length > 0 ? [desc] : []),
      ]
      const signals = extractDocumentSignals({
        sourceKind: 'project',
        title: name,
        body: bodyLines.join('\n'),
        sourceId: projId,
        defaultLayer: 'project',
        extraEntities: lead !== undefined ? [lead] : [],
      })
      const extraFacts: ExtractedFactCandidate[] = [...signals.facts]
      if (lead !== undefined) {
        const rel: MemoryRelationLink = { sourceEntity: lead, relation: 'owns', targetEntity: name, weight: 1 }
        extraFacts.unshift({
          statement: `${lead} leads project ${name} (status: ${readString(rec, 'status') ?? 'active'}, health: ${health}).`,
          kind: 'fact',
          entities: [lead, name],
          entity: name,
          predicate: 'lead',
          relations: [rel],
          suggestedLayer: 'project',
        })
      }
      await persistExtractedCandidates(deps, acc, {
        ownerId: ResidentId(`space:${spaceId}`),
        defaultScope: { layer: 'project', id: spaceId },
        spaceId,
        principalId,
        sourceSession: SessionId(`project:${projId}`),
        sourceSeq: Number(rev) || 1,
        validFrom: deps.now(),
        facts: extraFacts.slice(0, 8),
        episodeSummary: signals.episodeSummary,
        entityMentions: signals.entityMentions,
      })
      deps.store.upsertWatermark('work_project', watermarkId, rev, deps.now().toISOString())
      acc.processedSources += 1
    }
  }

  // 2. Tasks
  if (tableExists(wsDb, 'u_workspace_work_task')) {
    const taskRows = wsDb.prepare('SELECT key, value FROM u_workspace_work_task LIMIT ?').all(maxItems)
    for (const row of taskRows) {
      await maybeYield(acc, deps.signal)
      const rec = parseJsonRecord(row['value'])
      if (rec === undefined || rec['trashed'] === true) continue
      const taskId = readString(rec, 'id') ?? String(row['key'])
      const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
      const rev = String(readNumber(rec, 'rev') ?? 1)
      const watermarkId = `${spaceId}:${taskId}`
      if (!force && deps.store.getWatermark('work_task', watermarkId)?.revision === rev) {
        acc.skippedWatermarks += 1
        continue
      }
      const title = readString(rec, 'title') ?? taskId
      const status = readString(rec, 'status') ?? 'todo'
      const assignee = readString(rec, 'assignee')
      const project = readString(rec, 'project')
      const desc = readString(rec, 'desc') ?? ''
      const blockedBy = readStringArray(rec, 'blockedBy')
      const labels = readStringArray(rec, 'labels')

      const relations: MemoryRelationLink[] = []
      if (assignee !== undefined) relations.push({ sourceEntity: taskId, relation: 'assigned_to', targetEntity: assignee, weight: 1 })
      if (project !== undefined) relations.push({ sourceEntity: taskId, relation: 'belongs_to', targetEntity: project, weight: 0.9 })
      for (const blocker of blockedBy) {
        relations.push({ sourceEntity: taskId, relation: 'blocked_by', targetEntity: blocker, weight: 1 })
      }

      const taskEntities = [
        taskId,
        title,
        ...(assignee !== undefined ? [assignee] : []),
        ...(project !== undefined ? [project] : []),
        ...labels,
      ]
      const statusFact: ExtractedFactCandidate = {
        statement: `Task ${taskId} "${title}" is currently ${status}${assignee !== undefined ? `, assigned to ${assignee}` : ''}${blockedBy.length > 0 ? `, blocked by ${blockedBy.join(', ')}` : ''}.`,
        kind: 'fact',
        entities: [...new Set(taskEntities)],
        entity: taskId,
        predicate: 'task_status',
        relations,
        suggestedLayer: 'project',
      }

      const signals = extractDocumentSignals({
        sourceKind: 'task',
        title: `${taskId} ${title}`,
        body: desc.length > 0 ? `${statusFact.statement}\n${desc}` : statusFact.statement,
        sourceId: taskId,
        defaultLayer: 'project',
        extraEntities: [taskId, ...(assignee !== undefined ? [assignee] : []), ...(project !== undefined ? [project] : [])],
      })

      await persistExtractedCandidates(deps, acc, {
        ownerId: ResidentId(`space:${spaceId}`),
        defaultScope: { layer: 'project', id: spaceId },
        spaceId,
        principalId,
        sourceSession: SessionId(`task:${taskId}`),
        sourceSeq: Number(rev) || 1,
        validFrom: deps.now(),
        facts: [statusFact, ...signals.facts].slice(0, 6),
        episodeSummary: signals.episodeSummary,
        entityMentions: signals.entityMentions,
      })

      deps.store.upsertWatermark('work_task', watermarkId, rev, deps.now().toISOString())
      acc.processedSources += 1
    }
  }

  // 3. Objectives & Key Results
  if (tableExists(wsDb, 'u_objective_objectives')) {
    const krsByObjective = new Map<string, string[]>()
    if (tableExists(wsDb, 'u_objective_key_results')) {
      for (const row of wsDb.prepare('SELECT value FROM u_objective_key_results').all()) {
        const kr = parseJsonRecord(row['value'])
        const objId = readString(kr, 'objectiveId')
        const krTitle = readString(kr, 'title')
        if (objId !== undefined && krTitle !== undefined) {
          const list = krsByObjective.get(objId) ?? []
          list.push(`${krTitle} (state: ${readString(kr, 'state') ?? 'active'}, current: ${String(readNumber(kr, 'current') ?? 0)})`)
          krsByObjective.set(objId, list)
        }
      }
    }

    const objRows = wsDb.prepare('SELECT key, value FROM u_objective_objectives LIMIT ?').all(maxItems)
    for (const row of objRows) {
      await maybeYield(acc, deps.signal)
      const rec = parseJsonRecord(row['value'])
      if (rec === undefined || rec['trashedAt'] !== undefined) continue
      const objId = readString(rec, 'id') ?? String(row['key'])
      const spaceId = readString(rec, 'spaceId') ?? fallbackSpaceId
      const updatedAt = String(readNumber(rec, 'updatedAt') ?? 1)
      if (!force && deps.store.getWatermark('objective', objId)?.revision === updatedAt) {
        acc.skippedWatermarks += 1
        continue
      }
      const title = readString(rec, 'title') ?? objId
      const desc = readString(rec, 'description') ?? ''
      const state = readString(rec, 'state') ?? 'active'
      const confidence = readString(rec, 'confidence')
      const ownerName = formatOwnerRef(rec['owner'])
      const krs = krsByObjective.get(objId) ?? []

      const summaryFact: ExtractedFactCandidate = {
        statement: `Goal "${title}" is ${state}${confidence !== undefined ? ` (confidence: ${confidence})` : ''}${ownerName !== undefined ? `, owned by ${ownerName}` : ''}.${krs.length > 0 ? ` Key results: ${krs.join('; ')}.` : ''}`,
        kind: 'fact',
        entities: [...new Set([title, ...(ownerName !== undefined ? [ownerName] : [])])],
        entity: title,
        predicate: 'objective_state',
        relations: ownerName !== undefined ? [{ sourceEntity: ownerName, relation: 'owns', targetEntity: title, weight: 1 }] : [],
        suggestedLayer: 'space',
      }
      const signals = extractDocumentSignals({
        sourceKind: 'goal',
        title,
        body: [summaryFact.statement, desc, ...krs.map(k => `- Key Result: ${k}`)].filter(Boolean).join('\n'),
        sourceId: objId,
        defaultLayer: 'space',
        extraEntities: ownerName !== undefined ? [ownerName] : [],
      })

      await persistExtractedCandidates(deps, acc, {
        ownerId: ResidentId(`space:${spaceId}`),
        defaultScope: { layer: 'space', id: spaceId },
        spaceId,
        principalId,
        sourceSession: SessionId(`goal:${objId}`),
        sourceSeq: 0,
        validFrom: parseTimestamp(readNumber(rec, 'updatedAt'), deps.now()),
        facts: [summaryFact, ...signals.facts].slice(0, 6),
        episodeSummary: signals.episodeSummary,
        entityMentions: signals.entityMentions,
      })

      deps.store.upsertWatermark('objective', objId, updatedAt, deps.now().toISOString())
      acc.processedSources += 1
    }
  }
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
  const files: string[] = []
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 4 || files.length >= limit) return
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= limit) break
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(full, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        files.push(full)
      }
    }
  }
  await walk(dir, 0)
  return files
}

async function ingestPersistedSessions(
  deps: WorkspaceBackfillDeps,
  acc: BackfillAccumulator,
  fallbackSpaceId: string,
  principalId: string,
  force: boolean,
  maxItems: number,
): Promise<void> {
  const sessionsRoot = deps.sessionsDir ?? join(deps.dshHome, 'sessions')
  const files = await collectSessionJsonlFiles(sessionsRoot, maxItems)
  for (const filePath of files) {
    await maybeYield(acc, deps.signal)
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (error: unknown) {
      deps.logger.warn(`memory-sqlite: backfill skipped unreadable session file "${filePath}": ${String(error)}`)
      continue
    }
    const lines = raw.split('\n').filter(line => line.trim().length > 0)
    if (lines.length < 2) continue

    const header = parseJsonRecord(lines[0])
    const sessionIdStr = readString(header, 'id') ?? filePath
    const revisionStamp = `${lines.length}:${raw.length}`
    if (!force && deps.store.getWatermark('session', sessionIdStr)?.revision === revisionStamp) {
      acc.skippedWatermarks += 1
      continue
    }

    const metaObj = header?.['meta'] as Record<string, unknown> | undefined
    const spaceId = readString(metaObj, 'spaceId') ?? fallbackSpaceId

    let pendingUserText = ''
    let lastSeq = 0
    let ingestedAnyTurn = false
    const turns: Array<{ readonly user: string; readonly assistant: string; readonly seq: number; readonly at: Date }> = []

    for (let i = 1; i < lines.length; i += 1) {
      const ev = parseJsonRecord(lines[i])
      if (ev === undefined) continue
      const type = readString(ev, 'type')
      const data = ev['data'] as Record<string, unknown> | undefined
      const seq = readNumber(ev, 'seq') ?? i
      if (type === 'user/message') {
        const source = data?.['source'] as Record<string, unknown> | undefined
        const sourceKind = readString(source, 'kind')
        if (sourceKind === 'runtime-context' || sourceKind === 'resident-consolidation' || sourceKind === 'resident-extraction') {
          continue
        }
        pendingUserText = extractTextFromSessionContent(data?.['content'])
        lastSeq = seq
      } else if (type === 'assistant/message') {
        const message = data?.['message'] as Record<string, unknown> | undefined
        const assistantText = extractTextFromSessionContent(message?.['content'] ?? data?.['content'])
        if (pendingUserText !== '' || assistantText !== '') {
          turns.push({
            user: pendingUserText,
            assistant: assistantText,
            seq: seq || lastSeq,
            at: parseTimestamp(ev['timestamp'] ?? ev['ts'], deps.now()),
          })
          pendingUserText = ''
        }
      }
    }

    // Ingest the most recent substantive turns per session so large transcripts remain fast and high-signal.
    for (const turn of turns.slice(-8)) {
      const signals = extractTurnSignals(turn.user, turn.assistant)
      if (signals.facts.length === 0 && signals.episodeSummary === undefined) continue
      const taggedEpisode = signals.episodeSummary !== undefined
        ? `[会话] ${signals.episodeSummary}`
        : undefined
      await persistExtractedCandidates(deps, acc, {
        ownerId: ResidentId(`session:${sessionIdStr}`),
        defaultScope: { layer: 'session', id: sessionIdStr },
        spaceId,
        principalId,
        sourceSession: SessionId(sessionIdStr),
        sourceSeq: turn.seq,
        validFrom: turn.at,
        facts: signals.facts,
        episodeSummary: taggedEpisode,
        entityMentions: signals.entityMentions,
      })
      ingestedAnyTurn = true
    }

    if (ingestedAnyTurn) {
      deps.store.upsertWatermark('session', sessionIdStr, revisionStamp, deps.now().toISOString())
      acc.processedSources += 1
    } else {
      // Mark watermark even when a trivial session yielded no facts so we don't rescan it every open.
      deps.store.upsertWatermark('session', sessionIdStr, revisionStamp, deps.now().toISOString())
    }
  }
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

/**
 * Execute one incremental, event-loop-yielding multi-source backfill pass across Space pages, Comms channels,
 * Projects/Tasks/Goals, and persisted Sessions using `memory_ingestion_watermarks`.
 * @param deps - SQLite memory store, embedder, home path, and optional workspace/session readers.
 * @param options - optional force flag, primary Space id, principal id, and per-source batch cap.
 * @returns metrics summarizing processed sources, ingested records, updated entities, and skipped watermarks.
 */
export async function backfillWorkspaceMemory(
  deps: WorkspaceBackfillDeps,
  options: MemoryBackfillOptions = {},
): Promise<MemoryBackfillResult> {
  const force = options.force === true
  const maxItems = options.maxItemsPerSource ?? DEFAULT_MAX_ITEMS_PER_SOURCE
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

  let primarySpaceId = options.spaceId?.trim() || undefined
  const wsPath = resolveWorkspaceSqlitePath(deps.dshHome, deps.workspaceDbPath)
  if (wsPath !== undefined) {
    let wsDb: DatabaseSync | undefined
    try {
      wsDb = new DatabaseSync(wsPath, { readOnly: true })
      primarySpaceId = detectPrimarySpaceId(wsDb, primarySpaceId)
      await ingestSpacePagesFromDb(wsDb, deps, acc, primarySpaceId, principalId, force, maxItems)
      await ingestCommsFromDb(wsDb, deps, acc, primarySpaceId, principalId, force, maxItems)
      await ingestWorkItemsAndObjectivesFromDb(wsDb, deps, acc, primarySpaceId, principalId, force, maxItems)
    } catch (error: unknown) {
      if (deps.signal.aborted) throw error
      deps.logger.warn(`memory-sqlite: workspace SQLite backfill failed (${wsPath}): ${String(error)}`)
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
      await ingestLiveSpacePages(deps.liveSpaceReader, deps, acc, effectiveSpaceId, principalId, force, maxItems)
    } catch (error: unknown) {
      if (deps.signal.aborted) throw error
      deps.logger.warn(`memory-sqlite: live Space backfill failed: ${String(error)}`)
    }
  }

  try {
    await ingestPersistedSessions(deps, acc, effectiveSpaceId, principalId, force, maxItems)
  } catch (error: unknown) {
    if (deps.signal.aborted) throw error
    deps.logger.warn(`memory-sqlite: persisted session backfill failed: ${String(error)}`)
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
