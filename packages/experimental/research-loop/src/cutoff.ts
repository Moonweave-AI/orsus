/**
 * Point-in-time cutoff (`frame.asOf`) utilities, `agent.inject()` activation context, and
 * `tools/pre-execute` / `tools/post-execute` waterfall hooks enforcing `CUTOFF_VIOLATION` and dropping undated results.
 * @module @moonweaveai/cantilune-experimental-research-loop/cutoff
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { PostToolDecision, PreToolDecision } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { ResearchLoopSettings } from './config.ts'
import { ResearchLoopError } from './errors.ts'
import type { CampaignId } from './ids.ts'
import type { CampaignRecord } from './types.ts'

declare module '@moonweaveai/cantilune-llm' {
  interface MessageSourceMap {
    /** Logged point-in-time cutoff (`frame.asOf`) injected at activation by `@moonweaveai/cantilune-experimental-research-loop`. */
    'research-loop-cutoff': {
      readonly kind: 'research-loop-cutoff'
      readonly campaignId: CampaignId
      readonly asOf: string
    }
  }
}

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/u
const ISO_MONTH = /^(\d{4})-(\d{2})$/u
const ISO_YEAR = /^(\d{4})$/u
const ISO_DATETIME_PREFIX = /^(\d{4}-\d{2}-\d{2})[T\s]/u
const WAYBACK_SEGMENT = /\/web\/(\d{4})(\d{2})(\d{2})(?:\d{0,6})?(?:[a-z_]+)?\//iu
const ARCHIVE_DOT_DATE = /\/(\d{4})\.(\d{2})\.(\d{2})(?:-\d+)?\//u
const ARCHIVE_COMPACT_DATE = /\/(\d{4})(\d{2})(\d{2})\d{0,6}\//u

const LIST_RESULT_KEYS = [
  'results',
  'sources',
  'papers',
  'hits',
  'items',
  'rows',
  'facts',
  'episodes',
  'records',
  'filings',
] as const

const ITEM_DATE_KEYS = [
  'publishedAt',
  'publishedDate',
  'published_at',
  'published_date',
  'date',
  'timestamp',
  'recordedAt',
  'recorded_at',
  'validFrom',
  'valid_from',
  'filingDate',
  'filing_date',
  'archivedAt',
  'archived_at',
  'snapshotDate',
  'snapshot_date',
  'lastModified',
  'last_modified',
  'asOf',
  'as_of',
] as const

/** Cutoff-governed tool family. */
export type CutoffToolFamily = 'memory' | 'scholar' | 'market-data' | 'web-fetch' | 'web-search'

/** Result of evaluating a pending tool call against `frame.asOf`. */
export type PreCutoffEvaluation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly offendingSource?: string | undefined }

/** Result of filtering or rejecting a completed tool result against `frame.asOf`. */
export type PostCutoffEvaluation =
  | { readonly action: 'pass' }
  | { readonly action: 'replace'; readonly value: JsonValue; readonly droppedCount: number }
  | { readonly action: 'block'; readonly reason: string; readonly offendingSource?: string | undefined }

/**
 * Validate whether a string is a real Gregorian calendar day formatted as `YYYY-MM-DD`.
 * @param value - candidate date string.
 * @returns `true` when `value` parses and round-trips to the exact same `YYYY-MM-DD`.
 */
export function isValidIsoDay(value: string): boolean {
  if (!ISO_DAY.test(value)) return false
  const parsed = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

/**
 * Validate and return a `YYYY-MM-DD` calendar day, throwing `RESEARCH_LOOP_INPUT_INVALID` otherwise.
 * @param value - candidate date string.
 * @param field - field name used in error diagnostics.
 * @returns the validated `YYYY-MM-DD` string.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on malformed or impossible dates.
 */
export function requireIsoDay(value: string, field: string): string {
  const trimmed = value.trim()
  if (!isValidIsoDay(trimmed)) {
    throw new ResearchLoopError(`${field} must be a valid calendar day as YYYY-MM-DD`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  return trimmed
}

/**
 * Resolve a partial or full publication date (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, ISO timestamp, or epoch ms)
 * conservatively to its latest possible UTC calendar day (`YYYY-MM-DD`), so imprecise dates never leak post-cutoff data.
 * @param raw - raw date value from a tool argument or response item.
 * @returns `YYYY-MM-DD`, or `undefined` when absent or unparseable.
 */
export function latestCalendarDay(raw: unknown): string | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    const day = new Date(raw).toISOString().slice(0, 10)
    return isValidIsoDay(day) ? day : undefined
  }
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  if (ISO_DAY.test(trimmed)) return isValidIsoDay(trimmed) ? trimmed : undefined
  const datetimeMatch = ISO_DATETIME_PREFIX.exec(trimmed)
  if (datetimeMatch?.[1] !== undefined) {
    return isValidIsoDay(datetimeMatch[1]) ? datetimeMatch[1] : undefined
  }
  const monthMatch = ISO_MONTH.exec(trimmed)
  if (monthMatch?.[1] !== undefined && monthMatch[2] !== undefined) {
    const year = Number(monthMatch[1])
    const month = Number(monthMatch[2])
    if (month < 1 || month > 12) return undefined
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const day = `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, '0')}`
    return isValidIsoDay(day) ? day : undefined
  }
  const yearMatch = ISO_YEAR.exec(trimmed)
  if (yearMatch?.[1] !== undefined) {
    const day = `${yearMatch[1]}-12-31`
    return isValidIsoDay(day) ? day : undefined
  }
  return undefined
}

/**
 * Extract the snapshot calendar day (`YYYY-MM-DD`) from an allowed web archive URL (such as Wayback Machine or archive.ph).
 * @param url - URL passed to `web_fetch` or returned by `web_search`.
 * @param archiveUrlPrefixes - configured lowercase archive URL prefixes.
 * @returns snapshot `YYYY-MM-DD`, or `undefined` if the URL is not a dated archive snapshot.
 */
export function extractArchiveSnapshotDay(url: string, archiveUrlPrefixes: readonly string[]): string | undefined {
  const lower = url.trim().toLowerCase()
  if (!archiveUrlPrefixes.some(prefix => lower.startsWith(prefix))) return undefined
  const wayback = WAYBACK_SEGMENT.exec(url)
  if (wayback?.[1] !== undefined && wayback[2] !== undefined && wayback[3] !== undefined) {
    const candidate = `${wayback[1]}-${wayback[2]}-${wayback[3]}`
    if (isValidIsoDay(candidate)) return candidate
  }
  const dotted = ARCHIVE_DOT_DATE.exec(url)
  if (dotted?.[1] !== undefined && dotted[2] !== undefined && dotted[3] !== undefined) {
    const candidate = `${dotted[1]}-${dotted[2]}-${dotted[3]}`
    if (isValidIsoDay(candidate)) return candidate
  }
  const compact = ARCHIVE_COMPACT_DATE.exec(url)
  if (compact?.[1] !== undefined && compact[2] !== undefined && compact[3] !== undefined) {
    const candidate = `${compact[1]}-${compact[2]}-${compact[3]}`
    if (isValidIsoDay(candidate)) return candidate
  }
  return undefined
}

/**
 * Classify a tool name into its cutoff-governed family using validated plugin settings.
 * @param toolName - registered tool name.
 * @param settings - validated research-loop settings.
 * @returns the matching family, or `undefined` for tools outside point-in-time cutoff scope.
 */
export function classifyCutoffTool(toolName: string, settings: ResearchLoopSettings): CutoffToolFamily | undefined {
  const lower = toolName.trim().toLowerCase()
  if (settings.memoryToolNames.includes(lower)) return 'memory'
  if (lower === 'web_fetch') return 'web-fetch'
  if (lower === 'web_search') return 'web-search'
  if (settings.scholarToolPrefixes.some(prefix => lower.startsWith(prefix))) return 'scholar'
  if (settings.marketDataToolPrefixes.some(prefix => lower.startsWith(prefix))) return 'market-data'
  return undefined
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Readonly<Record<string, unknown>>
}

function readFirstArg(args: Readonly<Record<string, unknown>>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (Object.hasOwn(args, key) && args[key] !== undefined) return args[key]
  }
  return undefined
}

/**
 * Check a pending tool call's arguments against an active `frame.asOf` point-in-time cutoff.
 * @param toolName - registered tool name.
 * @param rawArgs - parsed arguments supplied by the model.
 * @param cutoff - active `YYYY-MM-DD` cutoff.
 * @param settings - validated research-loop settings.
 * @returns `{ ok: true }` when allowed to dispatch, or `{ ok: false, reason }` to deny with `CUTOFF_VIOLATION`.
 */
export function evaluatePreExecuteCutoff(
  toolName: string,
  rawArgs: unknown,
  cutoff: string,
  settings: ResearchLoopSettings,
): PreCutoffEvaluation {
  const family = classifyCutoffTool(toolName, settings)
  if (family === undefined) return { ok: true }
  const args = asRecord(rawArgs) ?? {}

  switch (family) {
    case 'memory': {
      const requested = readFirstArg(args, ['asOf', 'as_of'])
      const day = latestCalendarDay(requested)
      if (day === undefined) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: ${toolName} must set asOf <= ${cutoff} while point-in-time cutoff is active.`,
        }
      }
      if (day > cutoff) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: ${toolName} requested asOf=${day}, which exceeds active cutoff ${cutoff}.`,
          offendingSource: day,
        }
      }
      return { ok: true }
    }
    case 'scholar': {
      const requested = readFirstArg(args, ['publishedBefore', 'submittedBefore', 'date', 'asOf'])
      const day = latestCalendarDay(requested)
      if (day === undefined) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: ${toolName} must specify publishedBefore <= ${cutoff} while point-in-time cutoff is active.`,
        }
      }
      if (day > cutoff) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: ${toolName} requested date bound ${day}, which exceeds active cutoff ${cutoff}.`,
          offendingSource: day,
        }
      }
      return { ok: true }
    }
    case 'market-data': {
      const requested = readFirstArg(args, ['asOf', 'as_of', 'endDate', 'end_date', 'to', 'date'])
      const day = latestCalendarDay(requested)
      if (day === undefined) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: market-data tool ${toolName} must specify a point-in-time bound (asOf/endDate/date) <= ${cutoff}.`,
        }
      }
      if (day > cutoff) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: market-data tool ${toolName} requested date ${day}, which exceeds active cutoff ${cutoff}.`,
          offendingSource: day,
        }
      }
      return { ok: true }
    }
    case 'web-fetch': {
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      if (url.length === 0) return { ok: true }
      const archiveDay = extractArchiveSnapshotDay(url, settings.archiveUrlPrefixes)
      const explicitArchiveDay = latestCalendarDay(readFirstArg(args, ['archivedAt', 'snapshotDate', 'archiveTimestamp']))
      const effectiveDay = archiveDay ?? explicitArchiveDay
      if (effectiveDay === undefined) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: web_fetch refused unarchived live URL "${url}" under cutoff ${cutoff}; use a dated archive snapshot on or before ${cutoff}.`,
          offendingSource: url,
        }
      }
      if (effectiveDay > cutoff) {
        return {
          ok: false,
          reason: `CUTOFF_VIOLATION: web_fetch archive snapshot "${url}" is dated ${effectiveDay}, which exceeds active cutoff ${cutoff}.`,
          offendingSource: url,
        }
      }
      return { ok: true }
    }
    case 'web-search': {
      const requested = readFirstArg(args, ['before', 'until', 'endDate', 'end_date', 'publishedBefore', 'asOf'])
      if (requested !== undefined) {
        const day = latestCalendarDay(requested)
        if (day === undefined || day > cutoff) {
          const text = typeof requested === 'string' || typeof requested === 'number'
            ? String(requested)
            : JSON.stringify(requested)
          return {
            ok: false,
            reason: `CUTOFF_VIOLATION: web_search date bound "${text}" is invalid or exceeds active cutoff ${cutoff}.`,
            offendingSource: text,
          }
        }
      }
      return { ok: true }
    }
  }
}

function itemDateOf(item: unknown, archiveUrlPrefixes: readonly string[]): string | undefined {
  const record = asRecord(item)
  if (record === undefined) return undefined
  for (const key of ITEM_DATE_KEYS) {
    if (Object.hasOwn(record, key)) {
      const day = latestCalendarDay(record[key])
      if (day !== undefined) return day
    }
  }
  const url = typeof record.url === 'string' ? record.url : typeof record.locator === 'string' ? record.locator : undefined
  if (url !== undefined) {
    return extractArchiveSnapshotDay(url, archiveUrlPrefixes)
  }
  return undefined
}

function filterItemArray(
  items: readonly JsonValue[],
  cutoff: string,
  archiveUrlPrefixes: readonly string[],
): { readonly kept: JsonValue[]; readonly dropped: number } {
  const kept: JsonValue[] = []
  let dropped = 0
  for (const item of items) {
    const day = itemDateOf(item, archiveUrlPrefixes)
    // Drop undated results and any result dated after the cutoff.
    if (day === undefined || day > cutoff) {
      dropped += 1
    } else {
      kept.push(item)
    }
  }
  return { kept, dropped }
}

/**
 * Filter or block a completed tool value under an active `frame.asOf` point-in-time cutoff.
 * Drops undated and post-cutoff entries from list outputs, and blocks single-source outputs dated after cutoff or undated.
 * @param toolName - registered tool name.
 * @param value - canonical lossless-JSON value returned by the tool.
 * @param cutoff - active `YYYY-MM-DD` cutoff.
 * @param settings - validated research-loop settings.
 * @returns pass, filtered replacement value, or block decision with `CUTOFF_VIOLATION`.
 */
export function filterPostExecuteCutoff(
  toolName: string,
  value: JsonValue,
  cutoff: string,
  settings: ResearchLoopSettings,
): PostCutoffEvaluation {
  const family = classifyCutoffTool(toolName, settings)
  if (family === undefined) return { action: 'pass' }

  if (Array.isArray(value)) {
    const { kept, dropped } = filterItemArray(value, cutoff, settings.archiveUrlPrefixes)
    return dropped > 0 ? { action: 'replace', value: kept, droppedCount: dropped } : { action: 'pass' }
  }

  const record = asRecord(value)
  if (record === undefined) return { action: 'pass' }

  // List-bearing outputs (web_search, scholar search, memory_recall, market-data series).
  const matchedListKeys = LIST_RESULT_KEYS.filter(key => Array.isArray(record[key]))
  if (matchedListKeys.length > 0) {
    let totalDropped = 0
    const next: Record<string, JsonValue> = {}
    for (const [key, fieldValue] of Object.entries(record)) {
      next[key] = fieldValue as JsonValue
    }
    let singleOriginalLength: number | undefined
    let singleFilteredLength: number | undefined
    for (const key of matchedListKeys) {
      const list = record[key] as readonly JsonValue[]
      const { kept, dropped } = filterItemArray(list, cutoff, settings.archiveUrlPrefixes)
      if (dropped > 0) {
        totalDropped += dropped
        next[key] = kept
      }
      if (matchedListKeys.length === 1) {
        singleOriginalLength = list.length
        singleFilteredLength = kept.length
      }
    }
    let strippedUndatedContent = false
    if (family === 'web-search' && Object.hasOwn(next, 'content')) {
      delete next.content
      strippedUndatedContent = true
    }
    if (totalDropped === 0 && !strippedUndatedContent) return { action: 'pass' }
    if (singleOriginalLength !== undefined && singleFilteredLength !== undefined) {
      if (next.count === singleOriginalLength) next.count = singleFilteredLength
      if (next.total === singleOriginalLength) next.total = singleFilteredLength
    }
    return { action: 'replace', value: next, droppedCount: totalDropped }
  }

  // Single-paper lookup output (`scholar_lookup`).
  if (family === 'scholar' && asRecord(record.paper) !== undefined) {
    const day = itemDateOf(record.paper, settings.archiveUrlPrefixes)
    if (day === undefined) {
      return {
        action: 'block',
        reason: `CUTOFF_VIOLATION: ${toolName} returned an undated paper; undated sources are dropped under cutoff ${cutoff}.`,
      }
    }
    if (day > cutoff) {
      return {
        action: 'block',
        reason: `CUTOFF_VIOLATION: ${toolName} returned a paper dated ${day}, after active cutoff ${cutoff}.`,
        offendingSource: day,
      }
    }
    return { action: 'pass' }
  }

  // Single fetched page (`web_fetch`) or single market-data / memory record.
  const publishedDay = latestCalendarDay(readFirstArg(record, ['publishedAt', 'publishedDate', 'date', 'lastModified', 'timestamp']))
  if (publishedDay !== undefined && publishedDay > cutoff) {
    return {
      action: 'block',
      reason: `CUTOFF_VIOLATION: ${toolName} returned content dated ${publishedDay}, after active cutoff ${cutoff}.`,
      offendingSource: publishedDay,
    }
  }
  const effectiveDay = itemDateOf(record, settings.archiveUrlPrefixes)
  if (effectiveDay === undefined) {
    return {
      action: 'block',
      reason: `CUTOFF_VIOLATION: ${toolName} returned an undated resource without a pre-cutoff archive timestamp under cutoff ${cutoff}.`,
    }
  }
  if (effectiveDay > cutoff) {
    return {
      action: 'block',
      reason: `CUTOFF_VIOLATION: ${toolName} returned a resource dated ${effectiveDay}, after active cutoff ${cutoff}.`,
      offendingSource: effectiveDay,
    }
  }
  return { action: 'pass' }
}

/**
 * Format the logged point-in-time cutoff context message injected via `agent.inject()` at activation.
 * @param campaign - campaign record whose active frame sets `asOf`.
 * @param asOf - validated `YYYY-MM-DD` cutoff date.
 * @returns deterministic context text explaining cutoff constraints and disclosure requirements.
 */
export function formatCutoffContextMessage(campaign: CampaignRecord, asOf: string): string {
  return [
    `[Research Loop Point-in-Time Cutoff] Campaign "${campaign.title}" (${campaign.id}) enforces frame.asOf = ${asOf}.`,
    `All memory recall, scholarly search, market-data queries, web search, and web fetch calls must observe <= ${asOf}.`,
    'Unarchived live web pages, post-cutoff sources, and undated results are refused (CUTOFF_VIOLATION) or dropped.',
    `State the ${asOf} cutoff explicitly in all reports because model training data may still contain later facts.`,
  ].join('\n')
}

/**
 * Inject `frame.asOf` into an Agent as logged user context through `agent.inject()`.
 * Reuses the standard Session inbox splice and user message events, requiring no new Session event type.
 * @param agent - live Agent being activated.
 * @param campaign - campaign record.
 * @param asOf - validated `YYYY-MM-DD` cutoff date.
 */
export function injectCutoffMessage(agent: Agent, campaign: CampaignRecord, asOf: string): void {
  agent.inject(createUserMessage({
    content: [{ type: 'text', text: formatCutoffContextMessage(campaign, asOf) }],
    source: {
      kind: 'research-loop-cutoff',
      campaignId: campaign.id,
      asOf,
    },
  }))
}

/**
 * Register the `tools/pre-execute` and `tools/post-execute` cutoff enforcement waterfalls inside `ctx.effect()`.
 * Always delegates via `next()` when no cutoff applies or no violation is found.
 * @param ctx - Cordis context hosting the tool runtime.
 * @param cutoffOfSession - resolves the active `YYYY-MM-DD` cutoff for a Session id, or `undefined`.
 * @param settings - validated research-loop settings.
 * @returns disposer unregistering both waterfall listeners.
 */
export function registerCutoffHooks(
  ctx: Context,
  cutoffOfSession: (sessionId: SessionId) => string | undefined,
  settings: ResearchLoopSettings,
): () => void {
  const disposePre = ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    const sessionId = exec.agent?.session.id
    if (sessionId === undefined) return next()
    const cutoff = cutoffOfSession(sessionId)
    if (cutoff === undefined) return next()
    const verdict = evaluatePreExecuteCutoff(exec.name, exec.arguments, cutoff, settings)
    if (!verdict.ok) {
      return {
        kind: 'deny',
        reason: verdict.reason,
        info: { name: 'ResearchLoopError', code: 'CUTOFF_VIOLATION' },
      }
    }
    return next()
  })

  const disposePost = ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const sessionId = exec.agent?.session.id
    if (sessionId === undefined || result.isError) return next()
    const cutoff = cutoffOfSession(sessionId)
    if (cutoff === undefined) return next()
    const verdict = filterPostExecuteCutoff(exec.name, result.value, cutoff, settings)
    if (verdict.action === 'pass') return next()
    if (verdict.action === 'replace') {
      return { kind: 'accept', value: verdict.value }
    }
    return {
      kind: 'block',
      feedback: [{ type: 'text', text: verdict.reason }],
    }
  })

  return () => {
    disposePre()
    disposePost()
  }
}
