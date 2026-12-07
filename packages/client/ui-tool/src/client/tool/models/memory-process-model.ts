/**
 * Pure presentation model for the Memory Process Trace card. Reads only normalized tool metadata and JSON result
 * text — zero imports from experimental memory packages.
 * @module @moonweaveai/orsus-client-ui-tool/client/tool/models/memory-process-model
 */

import type { ToolCallBlock, ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'

/** Supported memory scope layers displayed as badges. */
export type MemoryTraceLayer = 'session' | 'agent' | 'project' | 'space' | 'global'

/** Supported memory record kinds displayed as badges. */
export type MemoryTraceKind = 'fact' | 'episode' | 'procedure' | 'preference'

/** Trust tier displayed on scored or written records. */
export type MemoryTraceTrust = 'verified' | 'internal' | 'untrusted'

/** One searched scope entry in a retrieval trace. */
export interface MemoryTraceScope {
  readonly layer: MemoryTraceLayer
  readonly id: string
}

/** Per-item scoring breakdown rendered as bars and pills. */
export interface MemoryTraceScoreItem {
  readonly factId: string
  readonly statement: string
  readonly scopeLayer: MemoryTraceLayer
  readonly scopeId: string
  readonly trust: MemoryTraceTrust
  readonly ppr: number
  readonly fts: number
  readonly vector: number
  readonly recency: number
  readonly entityBonus: number
  readonly trustWeight: number
  readonly total: number
}

/** Contradiction alert displayed inside recall or consolidation traces. */
export interface MemoryTraceContradiction {
  readonly entity: string
  readonly predicate: string
  readonly preferred: string
  readonly facts: readonly string[]
}

/** Newly written memory record summarized in a remember trace. */
export interface MemoryTraceWrittenRecord {
  readonly id: string
  readonly statement: string
  readonly entities: readonly string[]
  readonly trust: MemoryTraceTrust
  readonly scopeLayer?: MemoryTraceLayer | undefined
  readonly scopeId?: string | undefined
  readonly kind: MemoryTraceKind
}

/** Entity-relation triple summarized in a remember trace. */
export interface MemoryTraceRelation {
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
}

/** Discriminated card payload rendered by `MemoryProcessCard`. */
export type MemoryProcessCardModel =
  | {
    readonly operation: 'recall'
    readonly query: string
    readonly scopesSearched: readonly MemoryTraceScope[]
    readonly seedEntities: readonly string[]
    readonly pprHops: number
    readonly candidatesEvaluated: number
    readonly durationMs: number
    readonly count: number
    readonly episodeCount: number
    readonly procedureCount: number
    readonly omitted: number
    readonly trustFloor: MemoryTraceTrust
    readonly tokenBudgetUsed: number
    readonly tokenBudgetMax: number
    readonly scoreBreakdown: readonly MemoryTraceScoreItem[]
    readonly contradictions: readonly MemoryTraceContradiction[]
  }
  | {
    readonly operation: 'remember'
    readonly writtenRecords: readonly MemoryTraceWrittenRecord[]
    readonly relations: readonly MemoryTraceRelation[]
  }
  | {
    readonly operation: 'forget'
    readonly requestId: string
    readonly factId: string
    readonly reason: string
    readonly status: 'pending' | 'already-pending' | 'archived'
    readonly restorable: boolean
  }
  | {
    readonly operation: 'consolidate'
    readonly scopeLayer: MemoryTraceLayer
    readonly scopeId: string
    readonly promoted: number
    readonly merged: number
    readonly invalidatedCount: number
    readonly decayed: number
    readonly summary: string
    readonly contradictions: readonly MemoryTraceContradiction[]
  }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asLayer(value: unknown): MemoryTraceLayer {
  if (value === 'session' || value === 'agent' || value === 'project' || value === 'space' || value === 'global') {
    return value
  }
  return 'agent'
}

function asKind(value: unknown): MemoryTraceKind {
  if (value === 'fact' || value === 'episode' || value === 'procedure' || value === 'preference') return value
  return 'fact'
}

function asTrust(value: unknown): MemoryTraceTrust {
  if (value === 'verified' || value === 'internal' || value === 'untrusted') return value
  return 'internal'
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function parseScopes(value: unknown): MemoryTraceScope[] {
  if (!Array.isArray(value)) return []
  const out: MemoryTraceScope[] = []
  for (const item of value) {
    if (!isObject(item)) continue
    const id = asString(item['id'])
    if (id === '') continue
    out.push({ layer: asLayer(item['layer']), id })
  }
  return out
}

function parseContradictions(value: unknown): MemoryTraceContradiction[] {
  if (!Array.isArray(value)) return []
  const out: MemoryTraceContradiction[] = []
  for (const item of value) {
    if (!isObject(item)) continue
    const entity = asString(item['entity'])
    const predicate = asString(item['predicate'])
    const preferred = asString(item['preferred'])
    const facts = asStrings(item['facts'])
    if (entity !== '' && predicate !== '' && preferred !== '') {
      out.push({ entity, predicate, preferred, facts })
    }
  }
  return out
}

function parseBreakdown(value: unknown): MemoryTraceScoreItem[] {
  if (!Array.isArray(value)) return []
  const out: MemoryTraceScoreItem[] = []
  for (const item of value) {
    if (!isObject(item)) continue
    const factId = asString(item['factId'])
    const statement = asString(item['statement'])
    if (factId === '' && statement === '') continue
    out.push({
      factId,
      statement,
      scopeLayer: asLayer(item['scopeLayer']),
      scopeId: asString(item['scopeId'], 'default'),
      trust: asTrust(item['trust']),
      ppr: asNumber(item['ppr']),
      fts: asNumber(item['fts']),
      vector: asNumber(item['vector']),
      recency: asNumber(item['recency']),
      entityBonus: asNumber(item['entityBonus']),
      trustWeight: asNumber(item['trustWeight'], 1),
      total: asNumber(item['total']),
    })
  }
  return out
}

function parseResultJson(block: ToolResultNode): Record<string, unknown> | undefined {
  for (const part of block.content) {
    if (part.type !== 'text') continue
    try {
      const parsed: unknown = JSON.parse(part.text)
      if (isObject(parsed)) return parsed
    } catch (_parseErr: unknown) {
      // Non-JSON text blocks are skipped when looking for structured memory results.
    }
  }
  return undefined
}

function parseArgsJson(block: ToolResultNode): Record<string, unknown> | undefined {
  const raw = block.call?.argsRaw
  if (raw === undefined || raw === '') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isObject(parsed) ? parsed : undefined
  } catch (_parseErr: unknown) {
    // Malformed call args are ignored; result metadata takes precedence.
    return undefined
  }
}

/**
 * Derive a structured {@link MemoryProcessCardModel} for any settled memory tool call.
 * Returns `null` while preparing/running or on error so the standard row error fallback renders cleanly.
 * @param toolName - wire tool name.
 * @param block - current call stage block.
 * @returns structured trace model, or `null` when unavailable.
 */
export function memoryProcessCardModel(toolName: string, block: ToolCallBlock): MemoryProcessCardModel | null {
  if (!('kind' in block) || block.isError) return null
  const meta = isObject(block.meta) ? block.meta : undefined
  const payload = parseResultJson(block)
  const args = parseArgsJson(block)

  if (toolName === 'memory_recall') {
    const trace = isObject(meta?.['retrievalTrace'])
      ? meta['retrievalTrace']
      : isObject(payload?.['trace'])
        ? payload['trace']
        : undefined
    const query = asString(trace?.['query'], asString(args?.['query']))
    const count = asNumber(meta?.['count'], asNumber(payload?.['count'], 0))
    const tokens = asNumber(trace?.['tokenBudgetUsed'], asNumber(meta?.['tokens'], asNumber(payload?.['tokens'], 0)))
    const tokenBudgetMax = asNumber(trace?.['tokenBudgetMax'], asNumber(args?.['tokenBudget'], 1500))
    const contradictions = parseContradictions(meta?.['contradictions'] ?? payload?.['contradictions'])
    return {
      operation: 'recall',
      query,
      scopesSearched: parseScopes(trace?.['scopesSearched']),
      seedEntities: asStrings(trace?.['seedEntities']),
      pprHops: asNumber(trace?.['pprHops']),
      candidatesEvaluated: asNumber(trace?.['candidatesEvaluated'], count),
      durationMs: asNumber(trace?.['durationMs']),
      count,
      episodeCount: asNumber(meta?.['episodeCount'], Array.isArray(payload?.['episodes']) ? payload['episodes'].length : 0),
      procedureCount: asNumber(meta?.['procedureCount'], Array.isArray(payload?.['procedures']) ? payload['procedures'].length : 0),
      omitted: asNumber(meta?.['omitted'], asNumber(payload?.['omitted'], 0)),
      trustFloor: asTrust(meta?.['trustFloor'] ?? payload?.['trustFloor']),
      tokenBudgetUsed: tokens,
      tokenBudgetMax,
      scoreBreakdown: parseBreakdown(trace?.['scoreBreakdown']),
      contradictions,
    }
  }

  if (toolName === 'memory_remember') {
    const writtenRaw = Array.isArray(meta?.['writtenRecords']) ? meta['writtenRecords'] : undefined
    const writtenRecords: MemoryTraceWrittenRecord[] = []
    if (writtenRaw !== undefined) {
      for (const entry of writtenRaw) {
        if (!isObject(entry)) continue
        const scope = isObject(entry['scope']) ? entry['scope'] : undefined
        writtenRecords.push({
          id: asString(entry['id']),
          statement: asString(entry['statement']),
          entities: asStrings(entry['entities']),
          trust: asTrust(entry['trust']),
          ...(scope === undefined ? {} : { scopeLayer: asLayer(scope['layer']), scopeId: asString(scope['id']) }),
          kind: asKind(entry['kind']),
        })
      }
    } else if (payload !== undefined && typeof payload['id'] === 'string') {
      const scope = isObject(payload['scope']) ? payload['scope'] : undefined
      writtenRecords.push({
        id: payload['id'],
        statement: asString(args?.['statement']),
        entities: asStrings(payload['entities']),
        trust: asTrust(payload['trust']),
        ...(scope === undefined ? {} : { scopeLayer: asLayer(scope['layer']), scopeId: asString(scope['id']) }),
        kind: asKind(payload['kind']),
      })
    }
    const relRaw = Array.isArray(meta?.['relations'])
      ? meta['relations']
      : Array.isArray(args?.['relations'])
        ? args['relations']
        : []
    const relations: MemoryTraceRelation[] = []
    for (const rel of relRaw) {
      if (!isObject(rel)) continue
      const sourceEntity = asString(rel['sourceEntity'])
      const relation = asString(rel['relation'])
      const targetEntity = asString(rel['targetEntity'])
      if (sourceEntity !== '' && relation !== '' && targetEntity !== '') {
        relations.push({ sourceEntity, relation, targetEntity })
      }
    }
    if (writtenRecords.length === 0) return null
    return { operation: 'remember', writtenRecords, relations }
  }

  if (toolName === 'memory_request_forget') {
    const rawStatus = meta?.['status'] ?? payload?.['status']
    if (rawStatus !== 'pending' && rawStatus !== 'already-pending' && rawStatus !== 'archived') return null
    return {
      operation: 'forget',
      requestId: asString(meta?.['requestId'] ?? payload?.['requestId']),
      factId: asString(meta?.['factId'] ?? payload?.['factId'] ?? args?.['factId']),
      reason: asString(meta?.['reason'] ?? args?.['reason']),
      status: rawStatus,
      restorable: meta?.['restorable'] === true || payload?.['restorable'] === true || rawStatus === 'archived',
    }
  }

  if (toolName === 'memory_consolidate') {
    const report = isObject(meta?.['consolidationReport']) ? meta['consolidationReport'] : payload
    if (report === undefined) return null
    const scope = isObject(report['scope']) ? report['scope'] : undefined
    const invalidated = Array.isArray(report['invalidated']) ? report['invalidated'].length : asNumber(meta?.['invalidatedCount'])
    return {
      operation: 'consolidate',
      scopeLayer: asLayer(scope?.['layer']),
      scopeId: asString(scope?.['id'], 'default'),
      promoted: asNumber(report['promoted'], asNumber(meta?.['promoted'])),
      merged: asNumber(report['merged'], asNumber(meta?.['merged'])),
      invalidatedCount: invalidated,
      decayed: asNumber(report['decayed'], asNumber(meta?.['decayed'])),
      summary: asString(report['summary']),
      contradictions: parseContradictions(meta?.['contradictions'] ?? payload?.['contradictions']),
    }
  }

  return null
}
