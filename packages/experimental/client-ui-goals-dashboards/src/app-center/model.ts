/** Draft editing for the app center. The Host remains the authority for every save. */

import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { AppCenterGapId } from './gaps.ts'
import type { AppCenterKey, NS } from './locales.ts'
import {
  ACTION_CLASSES, OWNING_SIDES, isPolicyIssue, parseReplace,
  type McpActionClass, type AppCenterLimits, type OwningSide, type PolicyIssue, type ReplaceResult,
} from './policy.ts'
import type { AppCenterView } from './types.ts'

/** Translate in the app center namespace. */
export type AppCenterTranslate = TranslateNS<typeof NS>

/** One MCP row while it is being edited. */
export interface ServerDraft {
  /** Stable key for this browser session. */
  readonly key: string
  /** Server name field. */
  readonly serverName: string
  /** Selected action class. */
  readonly actionClass: McpActionClass
  /** Comma-separated resident ids. */
  readonly residents: string
}

/** One sync row while it is being edited. */
export interface SyncDraft {
  /** Stable key for this browser session. */
  readonly key: string
  /** External tool field. */
  readonly tool: string
  /** Field name. */
  readonly field: string
  /** Selected owning side. */
  readonly owner: OwningSide
}

/** Both lists while they are being edited. */
export interface AppCenterDraft {
  /** MCP rows. */
  readonly servers: readonly ServerDraft[]
  /** Sync rows. */
  readonly sync: readonly SyncDraft[]
}

/** Dictionary key of each action class. */
export const ACTION_LABEL = {
  'read': 'action.read',
  'write-domain': 'action.write-domain',
  'task': 'action.task',
  'message-agent': 'action.message-agent',
  'message-human': 'action.message-human',
  'external-send': 'action.external-send',
  'merge-deploy': 'action.merge-deploy',
  'spend': 'action.spend',
  'workforce': 'action.workforce',
} as const satisfies Record<McpActionClass, AppCenterKey>

/** Dictionary key of each owning side. */
export const OWNER_LABEL = {
  space: 'owner.space',
  external: 'owner.external',
} as const satisfies Record<OwningSide, AppCenterKey>

/** Dictionary key of each read-only integration. */
export const GAP_LABEL = {
  webhooks: 'gap.webhooks',
  a2a: 'gap.a2a',
  sources: 'gap.sources',
  connectors: 'gap.connectors',
} as const satisfies Record<AppCenterGapId, AppCenterKey>

const ISSUE_KEY = {
  'not-object': 'issue.not-object',
  'unknown-field': 'issue.unknown-field',
  'revision': 'issue.revision',
  'servers-shape': 'issue.servers-shape',
  'too-many-servers': 'issue.too-many-servers',
  'server-name': 'issue.server-name',
  'duplicate-server': 'issue.duplicate-server',
  'action-class': 'issue.action-class',
  'residents-shape': 'issue.residents-shape',
  'resident-id': 'issue.resident-id',
  'duplicate-resident': 'issue.duplicate-resident',
  'too-many-residents': 'issue.too-many-residents',
  'sync-shape': 'issue.sync-shape',
  'too-many-sync': 'issue.too-many-sync',
  'sync-tool': 'issue.sync-tool',
  'sync-field': 'issue.sync-field',
  'owning-side': 'issue.owning-side',
  'duplicate-sync': 'issue.duplicate-sync',
} as const satisfies Record<PolicyIssue, AppCenterKey>

/**
 * Map a policy rejection to its dictionary key.
 * @param issue - the code `parseReplace` returned.
 * @returns the key of a plain notice.
 */
export function issueKey(issue: PolicyIssue): AppCenterKey {
  return ISSUE_KEY[issue]
}

/**
 * Map a failed call to a dictionary key.
 * @param error - the failure the controller reported.
 * @returns the key of a plain notice. Any other failure shows the generic notice.
 */
export function failureKey(error: RemoteFailure): AppCenterKey {
  if (error.code === 'app-center/unauthenticated') return 'error.unauthenticated'
  if (error.code === 'app-center/forbidden') return 'error.forbidden'
  if (error.code === 'app-center/conflict') return 'error.conflict'
  if (error.code === 'app-center/read-only') return 'error.readOnly'
  if (error.code === 'app-center/invalid') return isPolicyIssue(error.details.reason) ? issueKey(error.details.reason) : 'error.invalid'
  return 'error.generic'
}

/**
 * Accept an action class chosen in the form.
 * @param value - the select value.
 * @returns the class, or undefined when the value is not one of {@link ACTION_CLASSES}.
 */
export function actionChoice(value: string): McpActionClass | undefined {
  for (const action of ACTION_CLASSES) if (action === value) return action
  return undefined
}

/**
 * Accept an owning side chosen in the form.
 * @param value - the select value.
 * @returns the side, or undefined when the value is not one of {@link OWNING_SIDES}.
 */
export function ownerChoice(value: string): OwningSide | undefined {
  for (const owner of OWNING_SIDES) if (owner === value) return owner
  return undefined
}

/**
 * Split a resident field on commas and whitespace.
 * @param text - the field value.
 * @returns the non-empty pieces, still unvalidated.
 */
export function splitResidents(text: string): string[] {
  return text.split(/[\s,]+/).filter(part => part.length > 0)
}

/**
 * Copy a view into editable rows.
 * @param view - the document the Host returned.
 * @returns rows whose keys last for this browser session.
 */
export function draftFrom(view: AppCenterView): AppCenterDraft {
  return {
    servers: view.mcpServers.map((row, index) => ({
      key: `loaded-server-${index}`, serverName: row.serverName, actionClass: row.actionClass, residents: row.allowedResidents.join(', '),
    })),
    sync: view.syncFields.map((row, index) => ({
      key: `loaded-sync-${index}`, tool: row.tool, field: row.field, owner: row.owner,
    })),
  }
}

/**
 * Build the key of a row added in this browser session. Loaded rows use the `loaded-` prefix, so the two never collide.
 * @param prefix - the row kind.
 * @param count - a counter that increases for every added row.
 * @returns a key unique among loaded and added rows.
 */
export function addedKey(prefix: 'server' | 'sync', count: number): string {
  return `added-${prefix}-${count}`
}

/**
 * Start a blank MCP row.
 * @param key - a key unique in the current draft.
 * @returns a row whose class is the MCP default.
 */
export function blankServer(key: string): ServerDraft {
  return { key, serverName: '', actionClass: 'external-send', residents: '' }
}

/**
 * Start a blank sync row.
 * @param key - a key unique in the current draft.
 * @returns a row owned by the Space until the owner chooses otherwise.
 */
export function blankSync(key: string): SyncDraft {
  return { key, tool: '', field: '', owner: 'space' }
}

/**
 * Check a draft before it is sent.
 * @param draft - the rows on screen.
 * @param expectedRevision - the fence from the last accepted read.
 * @param limits - the caps from that read.
 * @returns the replace body, or the first rejection. Nothing is written here.
 */
export function requestFrom(draft: AppCenterDraft, expectedRevision: string, limits: AppCenterLimits): ReplaceResult {
  return parseReplace({
    expectedRevision,
    mcpServers: draft.servers.map(row => ({
      serverName: row.serverName, actionClass: row.actionClass, allowedResidents: splitResidents(row.residents),
    })),
    syncFields: draft.sync.map(row => ({ tool: row.tool, field: row.field, owner: row.owner })),
  }, limits)
}
