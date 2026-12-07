/**
 * Pure UI presenters of the `campaign` model tool. They run on live calls and on Session-log replay,
 * reading only validated arguments and persisted result metadata.
 * @module @moonweaveai/cantilune-experimental-research-loop/presentation
 */

import type { ToolCallView, ToolResult, ToolResultView } from '@moonweaveai/cantilune-tools'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'

const TITLE_CHARS = 64

function clip(text: string): string {
  const flat = text.split(/\s+/u).filter(word => word !== '').join(' ')
  return flat.length > TITLE_CHARS ? `${flat.slice(0, TITLE_CHARS - 1)}…` : flat
}

function metaField(result: ToolResult, key: string): JsonValue | undefined {
  const meta = result.isError ? undefined : result.meta
  if (meta === undefined || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  return meta[key]
}

/** Minimal arguments read by {@link presentCampaignCall} and {@link presentCampaignResult}. */
export interface CampaignPresentationArgs {
  /** Top-level action (`status`, `transition`, `checkpoint`, or `package`). */
  readonly action: string
  /** Optional campaign id. */
  readonly campaignId?: string | undefined
  /** Optional transition operator name. */
  readonly operator?: string | undefined
  /** Optional title for checkpoint or package creation. */
  readonly title?: string | undefined
}

/**
 * Pending UI card for a `campaign` tool call.
 * @param args - validated call arguments.
 * @returns a card matching the action kind (`search` for status, `edit` for mutations).
 */
export function presentCampaignCall(args: CampaignPresentationArgs): ToolCallView {
  const target = args.campaignId === undefined ? '' : ` (${clip(args.campaignId)})`
  if (args.action === 'status') {
    return {
      card: 'generic',
      title: `Inspect campaign status${target}`,
      kind: 'search',
      rawInput: args.campaignId ?? 'all',
    }
  }
  if (args.action === 'transition') {
    const op = args.operator ?? 'advance'
    return {
      card: 'generic',
      title: `Campaign transition: ${clip(op)}${target}`,
      kind: 'edit',
      rawInput: op,
    }
  }
  if (args.action === 'checkpoint') {
    return {
      card: 'generic',
      title: args.title === undefined ? `Campaign checkpoint${target}` : `Checkpoint: ${clip(args.title)}`,
      kind: 'edit',
      rawInput: args.title ?? args.campaignId ?? 'checkpoint',
    }
  }
  return {
    card: 'generic',
    title: `Package campaign release${target}`,
    kind: 'edit',
    rawInput: args.campaignId ?? 'package',
  }
}

/**
 * Completed UI card for a `campaign` tool call.
 * @param args - validated call arguments.
 * @param result - logged tool result carrying persisted metadata.
 * @returns concise status card, or `undefined` to fall back to the raw result.
 */
export function presentCampaignResult(args: CampaignPresentationArgs, result: ToolResult): ToolResultView | undefined {
  const action = metaField(result, 'action')
  if (typeof action !== 'string') return undefined
  if (action === 'status') {
    const nodeCount = metaField(result, 'nodeCount')
    if (typeof nodeCount === 'number') {
      return { card: 'generic', title: `Campaign status (${nodeCount} nodes)` }
    }
    const count = metaField(result, 'campaignCount')
    return typeof count === 'number' ? { card: 'generic', title: `Listed ${count} campaigns` } : undefined
  }
  if (action === 'transition') {
    const operator = metaField(result, 'operator')
    return typeof operator === 'string'
      ? { card: 'generic', title: `Applied ${clip(operator)}` }
      : { card: 'generic', title: `Applied ${clip(args.operator ?? 'transition')}` }
  }
  if (action === 'checkpoint') {
    const status = metaField(result, 'checkpointStatus')
    return typeof status === 'string'
      ? { card: 'generic', title: `Checkpoint ${status}` }
      : { card: 'generic', title: 'Checkpoint updated' }
  }
  const included = metaField(result, 'includedClaims')
  return typeof included === 'number'
    ? { card: 'generic', title: `Release package built (${included} verified claims)` }
    : { card: 'generic', title: 'Release package built' }
}
