/**
 * Pure UI presenters of the evidence tools. They run on live calls and on Session-log replay, so they read only the
 * arguments and the persisted result metadata.
 * @module @moonweaveai/orsus-experimental-evidence/presentation
 */

import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { ToolCallView, ToolResult, ToolResultView } from '@moonweaveai/orsus-tools'

const TITLE_CHARS = 60

function clip(text: string): string {
  const flat = text.split(/\s+/u).filter(word => word !== '').join(' ')
  return flat.length > TITLE_CHARS ? `${flat.slice(0, TITLE_CHARS - 1)}…` : flat
}

/**
 * Read one field of a tool result's persisted metadata; failed calls and metadata that is not a JSON object read as absent.
 * @param result - the logged tool result.
 * @param key - metadata field name.
 * @returns the field value, or undefined when absent.
 */
export function toolResultMetaField(result: ToolResult, key: string): JsonValue | undefined {
  const meta = result.isError ? undefined : result.meta
  if (meta === undefined || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  return meta[key]
}

/**
 * Pending card of `evidence_add`.
 * @param args - validated arguments.
 * @returns an edit-kind card titled with the claim.
 */
export function presentAddCall(args: { readonly text: string }): ToolCallView {
  return { card: 'generic', title: `Record claim: ${clip(args.text)}`, kind: 'edit', rawInput: args.text }
}

/**
 * Completed card of `evidence_add`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title with the source count, or undefined to keep the raw result.
 */
export function presentAddResult(_args: { readonly text: string }, result: ToolResult): ToolResultView | undefined {
  const sources = toolResultMetaField(result, 'sources')
  if (typeof sources !== 'number') return undefined
  const noun = sources === 1 ? 'source' : 'sources'
  const prefix = toolResultMetaField(result, 'alreadyRecorded') === true ? 'Claim already recorded' : 'Claim recorded'
  return { card: 'generic', title: `${prefix} with ${sources} ${noun}` }
}

/**
 * Pending card of `evidence_link`.
 * @param args - validated arguments.
 * @returns an edit-kind card naming the claim.
 */
export function presentLinkCall(args: { readonly claimId: string }): ToolCallView {
  return { card: 'generic', title: `Link a source to ${clip(args.claimId)}`, kind: 'edit', rawInput: args.claimId }
}

/**
 * Completed card of `evidence_link`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title naming the relation, or undefined to keep the raw result.
 */
export function presentLinkResult(_args: { readonly claimId: string }, result: ToolResult): ToolResultView | undefined {
  const relation = toolResultMetaField(result, 'relation')
  return typeof relation === 'string' ? { card: 'generic', title: `Source ${relation} the claim` } : undefined
}

/**
 * Pending card of `evidence_verify`.
 * @param args - validated arguments.
 * @returns a search-kind card for a verification and a delete-kind card for a retraction.
 */
export function presentVerifyCall(args: { readonly claimId: string; readonly retract?: boolean; readonly reason?: string }): ToolCallView {
  return args.retract === true
    ? { card: 'generic', title: `Retract ${clip(args.claimId)}`, kind: 'delete', rawInput: args.reason ?? args.claimId }
    : { card: 'generic', title: `Verify ${clip(args.claimId)}`, kind: 'search', rawInput: args.claimId }
}

/**
 * Completed card of `evidence_verify`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title with the new status, or undefined to keep the raw result.
 */
export function presentVerifyResult(
  _args: { readonly claimId: string; readonly retract?: boolean },
  result: ToolResult,
): ToolResultView | undefined {
  const status = toolResultMetaField(result, 'status')
  if (typeof status !== 'string') return undefined
  return { card: 'generic', title: toolResultMetaField(result, 'recorded') === true ? `Claim is now ${status}` : `Claim stays ${status}` }
}

/**
 * Pending card of `evidence_query`.
 * @param args - validated arguments.
 * @returns a search-kind card titled with the claim id or the text filter.
 */
export function presentQueryCall(args: { readonly claimId?: string; readonly text?: string }): ToolCallView {
  const subject = args.claimId ?? args.text
  return {
    card: 'generic',
    title: subject === undefined ? 'List claims' : `Query claims: ${clip(subject)}`,
    kind: 'search',
    ...(subject === undefined ? {} : { rawInput: subject }),
  }
}

/**
 * Completed card of `evidence_query`.
 * @param _args - validated arguments.
 * @param result - the logged result with its persisted metadata.
 * @returns a title with the match count, or undefined to keep the raw result.
 */
export function presentQueryResult(
  _args: { readonly claimId?: string; readonly text?: string },
  result: ToolResult,
): ToolResultView | undefined {
  const total = toolResultMetaField(result, 'total')
  if (typeof total !== 'number') return undefined
  return { card: 'generic', title: total === 1 ? '1 claim' : `${total} claims` }
}
