/**
 * Pure presentation model for quiet inline Memory chips in chat (`memory_recall` and `memory_remember`).
 * Reads only persisted tool result metadata and call arguments — zero ephemeral host state and zero imports
 * from experimental memory packages.
 * @module @moonweaveai/orsus-client-ui-tool/client/tool/models/memory-chip-model
 */

import type { ToolCallBlock } from '@moonweaveai/orsus-client-ui-chat/client'
import type { MemoryChipNavigationTarget } from '../../contract/slots.ts'

export type { MemoryChipNavigationTarget } from '../../contract/slots.ts'

/** DOM event dispatched when a user clicks a quiet Memory chip to deep-link into Memory Studio. */
export const MEMORY_NAVIGATE_EVENT = 'orsus:memory:navigate' as const

/** Panel identifier owned by Memory Studio (`client-ui-knowledge`) used as decoupled layout fallback. */
export const MEMORY_PANEL_ID = 'memory-explorer' as const

/** Discriminated quiet chip model rendered below settled `memory_recall` and `memory_remember` tool rows. */
export type MemoryChipModel =
  | {
    readonly kind: 'recall'
    readonly count: number
    readonly factIds: readonly string[]
    readonly primaryFactId?: string | undefined
  }
  | {
    readonly kind: 'remember'
    readonly factId?: string | undefined
    readonly factIds: readonly string[]
    readonly shortText: string
  }

const SHORT_TEXT_LIMIT = 60

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const text = readNonEmptyString(item)
    if (text === undefined || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

function readPositiveCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function parseArgsObject(argsRaw: string | undefined): Record<string, unknown> | undefined {
  if (argsRaw === undefined || argsRaw === '') return undefined
  try {
    const parsed: unknown = JSON.parse(argsRaw)
    return isRecord(parsed) ? parsed : undefined
  } catch (error) {
    // Malformed argument JSON falls back to persisted result metadata.
    void error
    return undefined
  }
}

function truncateSingleLine(text: string): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim()
  if (collapsed.length <= SHORT_TEXT_LIMIT) return collapsed
  return `${collapsed.slice(0, SHORT_TEXT_LIMIT - 1).trimEnd()}…`
}

function collectRecalledFactIds(meta: Record<string, unknown>): string[] {
  const fromIds = readStringArray(meta['recalledFactIds'])
  if (fromIds.length > 0) return fromIds

  const seen = new Set<string>()
  const out: string[] = []
  const pushId = (candidate: unknown): void => {
    const id = readNonEmptyString(candidate)
    if (id === undefined || seen.has(id)) return
    seen.add(id)
    out.push(id)
  }

  const recalledFacts = meta['recalledFacts']
  if (Array.isArray(recalledFacts)) {
    for (const entry of recalledFacts) {
      if (isRecord(entry)) pushId(entry['id'] ?? entry['factId'])
    }
  }
  const trace = isRecord(meta['retrievalTrace']) ? meta['retrievalTrace'] : undefined
  const breakdown = trace?.['scoreBreakdown']
  if (Array.isArray(breakdown)) {
    for (const entry of breakdown) {
      if (isRecord(entry)) pushId(entry['factId'] ?? entry['id'])
    }
  }
  return out
}

/**
 * Derive a quiet inline Memory chip model from persisted `ToolResultNode.meta` and call arguments.
 * Returns `null` while running, on error, when 0 facts were recalled, or for other tools.
 * @param toolName - Wire tool name.
 * @param block - Current tool call block.
 * @returns Quiet chip model, or `null` when no chip should be rendered.
 */
export function memoryChipModel(toolName: string, block: ToolCallBlock): MemoryChipModel | null {
  if (!('kind' in block) || block.isError) return null
  const meta = isRecord(block.meta) ? block.meta : undefined

  if (toolName === 'memory_recall') {
    if (meta === undefined) return null
    const factIds = collectRecalledFactIds(meta)
    const metaCount = readPositiveCount(meta['count'])
    const count = metaCount !== undefined && metaCount > 0 ? metaCount : factIds.length
    if (count <= 0) return null
    return {
      kind: 'recall',
      count,
      factIds,
      ...(factIds[0] === undefined ? {} : { primaryFactId: factIds[0] }),
    }
  }

  if (toolName === 'memory_remember') {
    const args = parseArgsObject(block.call?.argsRaw)
    const writtenRecords = Array.isArray(meta?.['writtenRecords']) ? meta['writtenRecords'] : []
    const firstWritten = writtenRecords.find(isRecord)
    const primaryFactId = readNonEmptyString(
      meta?.['rememberedFactId']
      ?? meta?.['factId']
      ?? meta?.['id']
      ?? firstWritten?.['id'],
    )
    const seen = new Set<string>()
    const factIds: string[] = []
    if (primaryFactId !== undefined) {
      seen.add(primaryFactId)
      factIds.push(primaryFactId)
    }
    for (const entry of writtenRecords) {
      if (!isRecord(entry)) continue
      const id = readNonEmptyString(entry['id'])
      if (id !== undefined && !seen.has(id)) {
        seen.add(id)
        factIds.push(id)
      }
    }
    const rawStatement = readNonEmptyString(
      meta?.['statement']
      ?? firstWritten?.['statement']
      ?? args?.['statement'],
    )
    if (primaryFactId === undefined && rawStatement === undefined) return null
    return {
      kind: 'remember',
      ...(primaryFactId === undefined ? {} : { factId: primaryFactId }),
      factIds,
      shortText: rawStatement === undefined ? '' : truncateSingleLine(rawStatement),
    }
  }

  return null
}

/**
 * Convert a {@link MemoryChipModel} into the navigation payload sent to Memory Studio.
 * @param model - Quiet chip model.
 * @returns Structured deep-link navigation target.
 */
export function memoryChipTarget(model: MemoryChipModel): MemoryChipNavigationTarget {
  if (model.kind === 'recall') {
    return {
      kind: 'recall',
      ...(model.primaryFactId === undefined ? {} : { factId: model.primaryFactId }),
      factIds: model.factIds,
    }
  }
  return {
    kind: 'remember',
    ...(model.factId === undefined ? {} : { factId: model.factId }),
    factIds: model.factIds,
    ...(model.shortText === '' ? {} : { statement: model.shortText }),
  }
}
