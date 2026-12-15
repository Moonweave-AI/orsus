/**
 * Pure UI presenters of the memory tools. They run on live calls and on Session-log replay, so they read only the
 * arguments and the persisted result metadata.
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ToolCallView, ToolResult, ToolResultView } from '@moonweaveai/orsus-tools'

const TITLE_CHARS = 60

function clip(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length <= TITLE_CHARS ? flat : `${flat.slice(0, TITLE_CHARS - 1)}…`
}

function isRecord(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read a persisted metadata field.
 * @param result - the completed tool result.
 * @param key - the metadata field.
 * @returns the field value, or undefined for a failed call or metadata of another shape.
 */
function metaField(result: ToolResult, key: string): JsonValue | undefined {
  if (result.isError || !isRecord(result.meta)) return undefined
  return result.meta[key]
}

/**
 * Pending card of `memory_recall`.
 * @param args - validated arguments.
 * @returns a search-kind card titled with the query.
 */
export function presentRecallCall(args: { readonly query: string }): ToolCallView {
  return { card: 'generic', title: `Recall: ${clip(args.query)}`, kind: 'search', rawInput: args.query }
}

/**
 * Completed card of `memory_recall`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title with the number of source excerpts or facts, or undefined to keep the raw result.
 */
export function presentRecallResult(_args: { readonly query: string }, result: ToolResult): ToolResultView | undefined {
  const excerpts = metaField(result, 'sourceEvidenceCount')
  if (typeof excerpts === 'number' && excerpts > 0) {
    return { card: 'generic', title: excerpts === 1 ? 'Recalled 1 source excerpt' : `Recalled ${excerpts} source excerpts` }
  }
  const count = metaField(result, 'count')
  if (typeof count !== 'number') return undefined
  return { card: 'generic', title: count === 1 ? 'Recalled 1 fact' : `Recalled ${count} facts` }
}

/**
 * Pending card of `memory_remember`.
 * @param args - validated arguments.
 * @returns an edit-kind card titled with the statement.
 */
export function presentRememberCall(args: { readonly statement: string }): ToolCallView {
  return { card: 'generic', title: `Remember: ${clip(args.statement)}`, kind: 'edit', rawInput: args.statement }
}

/**
 * Completed card of `memory_remember`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title naming the stored fact, or undefined to keep the raw result.
 */
export function presentRememberResult(_args: { readonly statement: string }, result: ToolResult): ToolResultView | undefined {
  const id = metaField(result, 'id')
  if (typeof id !== 'string') return undefined
  return { card: 'generic', title: `Remembered fact ${id}` }
}

/**
 * Pending card of `memory_request_forget`.
 * @param args - validated arguments.
 * @returns a delete-kind card naming the fact and the reason.
 */
export function presentForgetCall(args: { readonly factId: string; readonly reason: string }): ToolCallView {
  return { card: 'generic', title: `Request to forget ${args.factId}`, kind: 'delete', rawInput: args.reason }
}

/**
 * Completed card of `memory_request_forget`.
 * @param args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title with the request status, or undefined to keep the raw result.
 */
export function presentForgetResult(
  args: { readonly factId: string; readonly reason: string },
  result: ToolResult,
): ToolResultView | undefined {
  const status = metaField(result, 'status')
  if (status === 'pending') return { card: 'generic', title: `Forget request for ${args.factId} is pending` }
  if (status === 'already-pending') return { card: 'generic', title: `Forget request for ${args.factId} was already pending` }
  if (status === 'archived') return { card: 'generic', title: `Archived fact ${args.factId}` }
  if (status === 'forgotten') return { card: 'generic', title: `Forgotten fact ${args.factId}` }
  return undefined
}

/**
 * Pending card of `memory_consolidate`.
 * @param args - validated arguments.
 * @returns a generic card describing consolidation.
 */
export function presentConsolidateCall(args: { readonly layer?: string | undefined }): ToolCallView {
  const label = args.layer === undefined ? 'memory' : `${args.layer} memory`
  return { card: 'generic', title: `Consolidate ${label}`, kind: 'edit', rawInput: label }
}

/**
 * Completed card of `memory_consolidate`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a summary title reporting consolidation counts, or undefined to keep the raw result.
 */
export function presentConsolidateResult(
  _args: { readonly layer?: string | undefined },
  result: ToolResult,
): ToolResultView | undefined {
  const merged = metaField(result, 'merged')
  const promoted = metaField(result, 'promoted')
  const invalidatedCount = metaField(result, 'invalidatedCount')
  if (typeof merged !== 'number' || typeof promoted !== 'number' || typeof invalidatedCount !== 'number') return undefined
  return {
    card: 'generic',
    title: `Consolidated: +${promoted} promoted, ${merged} merged, ${invalidatedCount} invalidated`,
  }
}
