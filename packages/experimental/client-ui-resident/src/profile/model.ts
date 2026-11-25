import type { AgentCapabilityConfig } from '@moonweaveai/dsh-experimental-resident/types'
/** Pure resident profile model: autonomy caps, charter draft patches, and failure messages. */

import type { ActionClass, AutonomyLevel } from '@moonweaveai/dsh-experimental-resident/types'
import type {
  DraftCharterRequest,
  ResidentProfileView,
} from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { RemoteFailure } from '@moonweaveai/dsh-typert-protocol'
import type { NS, ResidentProfileKey } from '../client/locales.ts'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'

/** Translate in the resident profile namespace. */
export type ProfileTranslate = TranslateNS<typeof NS>

/**
 * Format an epoch-millisecond instant for the member's locale.
 * @param epochMs - milliseconds since the Unix epoch.
 * @returns the date and time in the browser's locale and time zone.
 */
export function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString()
}

/** Wire form of the autonomy matrix. */
export type AutonomyMatrix = ResidentProfileView['autonomy']

/**
 * Every action category in matrix order. Copies `ACTION_CLASSES` of the resident package, because a value import
 * from another plugin cannot enter the browser bundle; a test keeps the two equal.
 */
export const ACTION_CLASSES = [
  'read', 'write-domain', 'task', 'message-agent', 'message-human',
  'external-send', 'merge-deploy', 'spend', 'workforce',
] as const satisfies readonly ActionClass[]

/** Longest accepted reason for a fact correction or charter draft. */
export const MAX_REASON_LENGTH = 500

/** Highest autonomy level. */
export const MAX_LEVEL: AutonomyLevel = 4

/**
 * Highest level a charter can grant per action category. Copies the policy constant `AUTONOMY_CAPS` of the resident
 * package, whose entry point loads Host code that the browser bundle must not import; a test keeps the two equal.
 */
export const AUTONOMY_CAPS: Readonly<Partial<Record<ActionClass, AutonomyLevel>>> = {
  'external-send': 2,
  'merge-deploy': 2,
  'spend': 2,
  'workforce': 1,
}

/**
 * Cap of an action category.
 * @param action - the action category.
 * @returns the highest level the charter can grant, or {@link MAX_LEVEL} when the category has no cap.
 */
export function capOf(action: ActionClass): AutonomyLevel {
  return AUTONOMY_CAPS[action] ?? MAX_LEVEL
}

/** One row of the autonomy matrix. */
export interface MatrixRow {
  /** Action category. */
  readonly action: ActionClass
  /** Level the charter grants. */
  readonly level: AutonomyLevel
  /** Highest grantable level, or `undefined` when the category has no cap below L4. */
  readonly cap: AutonomyLevel | undefined
}

/**
 * List the autonomy matrix in the fixed action category order.
 * @param autonomy - the charter's autonomy matrix.
 * @returns one row per action category.
 */
export function matrixRows(autonomy: AutonomyMatrix): readonly MatrixRow[] {
  return ACTION_CLASSES.map(action => ({ action, level: autonomy[action], cap: AUTONOMY_CAPS[action] }))
}

/**
 * Levels a draft may choose for a category.
 * @param action - the action category.
 * @returns the levels from L0 up to the category's cap.
 */
export function levelChoices(action: ActionClass): readonly AutonomyLevel[] {
  const levels: AutonomyLevel[] = [0, 1, 2, 3, 4]
  return levels.filter(level => level <= capOf(action))
}

/**
 * Read the level a level selector reports.
 * @param value - option value of a selector built from {@link levelChoices}.
 * @returns the level the option stands for.
 */
export function levelOf(value: string): AutonomyLevel {
  return Number(value) as AutonomyLevel
}

/** Editable charter fields of a draft form. */
export interface DraftForm {
  /** Purpose text. */
  readonly purpose: string
  /** Accountabilities, one per line. */
  readonly accountabilities: string
  /** Chosen autonomy matrix. */
  readonly autonomy: AutonomyMatrix
  /** Daily cost limit in dollars; empty leaves the policy uncapped. */
  readonly costLimit: string
  /** Daily token limit; empty leaves the policy uncapped. */
  readonly tokenLimit: string
  /** Configuration for the resident’s Agent. */
  readonly capabilities: AgentCapabilityConfig
  /** Registered Agent runtime preset applied by the charter. */
  readonly presetId: string
  /** Reason for the change. */
  readonly reason: string
}

/**
 * Start a draft form from the applied charter.
 * @param profile - the loaded profile.
 * @returns a form whose fields equal the applied charter and whose reason is empty.
 */
export function initialDraft(profile: ResidentProfileView): DraftForm {
  return {
    purpose: profile.charter.purpose,
    accountabilities: profile.charter.accountabilities.join('\n'),
    autonomy: profile.autonomy,
    costLimit: profile.charter.budget.dailyCostLimitUsd?.toString() ?? '',
    tokenLimit: profile.charter.budget.dailyTokenLimit?.toString() ?? '',
    capabilities: profile.charter.capabilities ?? { model: '', systemPrompt: '', skills: [], mcpServers: [], plugins: [] },
    presetId: profile.charter.presetId,
    reason: '',
  }
}

/**
 * Compute the charter patch of a draft form.
 * @param profile - the loaded profile the draft starts from.
 * @param form - the edited fields.
 * @returns a patch holding only the changed fields, or `null` when nothing changed.
 */
export function draftPatch(profile: ResidentProfileView, form: DraftForm): DraftCharterRequest['patch'] | null {
  const purpose = form.purpose.trim()
  const accountabilities = form.accountabilities.split('\n').map(line => line.trim()).filter(line => line !== '')
  const autonomyChanged = ACTION_CLASSES.some(action => form.autonomy[action] !== profile.autonomy[action])
  const cost = form.costLimit.trim() === '' ? undefined : Number(form.costLimit)
  const tokens = form.tokenLimit.trim() === '' ? undefined : Number(form.tokenLimit)
  if ((cost !== undefined && (!Number.isFinite(cost) || cost < 0))
    || (tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens < 0))) return null
  const budgetChanged = cost !== profile.charter.budget.dailyCostLimitUsd || tokens !== profile.charter.budget.dailyTokenLimit
  const capabilitiesChanged = JSON.stringify(form.capabilities) !== JSON.stringify(initialDraft(profile).capabilities)
  if (capabilitiesChanged && form.capabilities.model === '') return null
  const patch = {
    ...(form.presetId === profile.charter.presetId ? {} : { presetId: form.presetId }),
    ...(capabilitiesChanged ? { capabilities: form.capabilities } : {}),
    ...(budgetChanged ? { budget: {
      ...(cost === undefined ? {} : { dailyCostLimitUsd: cost }),
      ...(tokens === undefined ? {} : { dailyTokenLimit: tokens }),
    } } : {}),
    ...(purpose !== profile.charter.purpose ? { purpose } : {}),
    ...(accountabilities.join('\n') !== profile.charter.accountabilities.join('\n') ? { accountabilities } : {}),
    ...(autonomyChanged ? { autonomy: form.autonomy } : {}),
  }
  return Object.keys(patch).length === 0 ? null : patch
}

/**
 * Check a reason against the controller's limits.
 * @param reason - text typed by the member.
 * @returns whether the controller accepts it.
 */
export function validReason(reason: string): boolean {
  return reason.trim() !== '' && reason.length <= MAX_REASON_LENGTH
}

/** A failure rendered as a dictionary key with its parameters. */
export interface FailureMessage {
  /** Dictionary key of the message. */
  readonly key: Extract<ResidentProfileKey, `error.${string}`>
  /** Values for the key's placeholders. */
  readonly params?: Readonly<Record<string, string | number>>
}

/**
 * Map a Remote failure to the message the page shows.
 * @param error - the failure of a Remote call.
 * @returns the message key and its parameters.
 */
export function failureMessage(error: RemoteFailure): FailureMessage {
  switch (error.code) {
    case 'resident-profile/not-found': return { key: 'error.notFound' }
    case 'resident-profile/forbidden': return { key: 'error.forbidden' }
    case 'resident-profile/revision-conflict':
      return { key: 'error.conflict', params: { revision: error.details.currentRevision } }
    case 'gateway/bad-request': return { key: 'error.badRequest', params: { message: error.message } }
    default:
      console.error(`[client-ui-resident] unmapped Remote failure ${error.code}`, error)
      return { key: 'error.unmapped', params: { code: error.code } }
  }
}
