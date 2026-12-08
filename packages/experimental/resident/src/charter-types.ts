/**
 * Vocabulary shared by charter validation: protected fields, autonomy caps,
 * issue records, and approval verdicts.
 * @module @moonweaveai/orsus-experimental-resident/src/charter-types
 */

import type { ActionClass, AutonomyLevel, CharterDraft } from './types.ts'

/**
 * Charter fields that change what a resident may do. An amendment that changes
 * one needs an approval from a human with editor rights on the persona page.
 */
export const PROTECTED_FIELDS = ['autonomy', 'budget', 'scopes', 'escalation', 'capabilities', 'environment', 'heartbeat'] as const

/** One of {@link PROTECTED_FIELDS}. */
export type ProtectedField = (typeof PROTECTED_FIELDS)[number]

/** Every field of a charter draft, in declaration order. */
export const CHARTER_FIELDS = [
  'role', 'purpose', 'domains', 'accountabilities', 'duties', 'autonomy', 'budget', 'scopes', 'escalation',
  'quietHours', 'presetId', 'personaPage', 'kpis', 'capabilities', 'environment', 'heartbeat', 'harnessId',
] as const satisfies readonly (keyof CharterDraft)[]

/** Compile-time assertion that {@link CHARTER_FIELDS} covers every property of {@link CharterDraft}. */
const _EXHAUSTIVE_CHARTER_FIELDS: Record<keyof CharterDraft, true> = {
  role: true, purpose: true, domains: true, accountabilities: true, duties: true,
  autonomy: true, budget: true, scopes: true, escalation: true, quietHours: true,
  presetId: true, personaPage: true, kpis: true, capabilities: true, environment: true, heartbeat: true, harnessId: true,
}
void _EXHAUSTIVE_CHARTER_FIELDS

/** One of {@link CHARTER_FIELDS}. */
export type CharterField = (typeof CHARTER_FIELDS)[number]

/**
 * Highest autonomy level a charter can grant per action class. Classes that
 * are absent have no cap below L4. These are policy constants, not configuration.
 */
export const AUTONOMY_CAPS: Readonly<Partial<Record<ActionClass, AutonomyLevel>>> = {
  'spend': 2,
}

/**
 * What a charter issue is about.
 * `unknown-preset`, `unknown-skill`, `unknown-scope`, and `unknown-member` name a reference that no resolver confirmed.
 * `autonomy-cap` is an autonomy level above {@link AUTONOMY_CAPS}.
 * `duty-autonomy` is a duty level above every level the charter grants.
 */
export type CharterIssueKind =
  | 'unknown-preset' | 'unknown-skill' | 'unknown-scope' | 'unknown-member' | 'autonomy-cap' | 'duty-autonomy'

/** One problem found in a charter. */
export interface CharterIssue {
  readonly kind: CharterIssueKind
  /** Dotted path to the offending field, such as `duties.0.procedure.skill`. */
  readonly path: string
  /** What is wrong and what would fix it. */
  readonly message: string
}

/**
 * A resolver's judgement of an approval. Everything except `accepted` rejects
 * the operation: `not-a-member` (the principal is not in the persona page's Space),
 * `not-human` (an agent or automation principal), `not-an-editor` (a member without
 * edit rights on the persona page), `request-not-granted` (the approval request
 * was not answered with a grant by that principal).
 */
export type ApprovalVerdict = 'accepted' | 'not-a-member' | 'not-human' | 'not-an-editor' | 'request-not-granted'

/** An {@link ApprovalVerdict} that rejects. */
export type RejectedApprovalVerdict = Exclude<ApprovalVerdict, 'accepted'>
