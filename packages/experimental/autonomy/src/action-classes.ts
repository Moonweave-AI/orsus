/**
 * Stage 2 action classes: the routine, sensitive, and never classes a tool may declare beyond the nine classes of a
 * resident charter, `external-send` (a charter class that is also sensitive), and the built-in tool declarations of
 * the tools that exist today.
 * @module @moonweaveai/orsus-experimental-autonomy/action-classes
 */

import type { ActionClass } from '@moonweaveai/orsus-experimental-resident/types'

/** Routine classes: they run without a decision within the charter level of their charter class. */
export const STAGE2_ROUTINE_CLASSES = ['media-generate', 'commerce-stage'] as const

/**
 * Sensitive classes: every call needs a human decision of its own, whatever the charter level or permission mode.
 * `external-send` is also a charter class, so its level still bounds the call.
 */
export const STAGE2_SENSITIVE_CLASSES = [
  'environment-widen', 'environment-destroy', 'egress-widen', 'capability-install', 'external-send', 'calendar-accept', 'publish',
  'deploy', 'hardware-flash',
] as const

/** Never classes: no human decision, charter level, or permission mode lets a call run. */
export const STAGE2_NEVER_CLASSES = ['trade', 'payment', 'transfer', 'purchase-confirm'] as const

/** Catastrophic shell safety-floor identifiers united with {@link STAGE2_NEVER_CLASSES}. */
export const SAFETY_FLOOR_NEVER_IDS = [
  'delete-root', 'delete-home', 'format-disk', 'overwrite-disk', 'fork-bomb',
] as const

/** Computer-use permanent refusal identifiers united with {@link STAGE2_NEVER_CLASSES}. */
export const CUA_NEVER_CODES = [
  'NEVER_OPERATE_ORSUS',
  'NEVER_PASSWORD_MANAGER',
  'NEVER_OS_PRIVACY_SETTINGS',
  'NEVER_SECURE_FIELD',
  'NEVER_PAYMENT',
  'NEVER_CAPTCHA',
  'NEVER_GUARD_SETTINGS',
] as const

/** Unified permanent-prohibition registry (15 distinct rules after deduplicating payment). */
export const UNIFIED_NEVER_CLASSES = [
  ...STAGE2_NEVER_CLASSES,
  ...SAFETY_FLOOR_NEVER_IDS,
  'NEVER_OPERATE_ORSUS',
  'NEVER_PASSWORD_MANAGER',
  'NEVER_OS_PRIVACY_SETTINGS',
  'NEVER_SECURE_FIELD',
  'NEVER_CAPTCHA',
  'NEVER_GUARD_SETTINGS',
] as const

/** Mandatory human confirmation classes enforced across `ask`, `auto`, and `full` modes. */
export const MANDATORY_HUMAN_CLASSES = STAGE2_SENSITIVE_CLASSES

const MANDATORY_HUMAN_CLASS_SET: ReadonlySet<string> = new Set(MANDATORY_HUMAN_CLASSES)

/**
 * Determine whether `actionClass` requires a fresh human decision in every permission mode.
 * @param actionClass - declared or classified action class identifier.
 * @returns `true` when even `full` mode must request human confirmation.
 */
export function isMandatoryHumanClass(actionClass: string | undefined): boolean {
  return actionClass !== undefined && MANDATORY_HUMAN_CLASS_SET.has(actionClass)
}

/** Every class that a Stage 2 tool declares. */
export const STAGE2_ACTION_CLASSES = [
  ...STAGE2_ROUTINE_CLASSES, ...STAGE2_SENSITIVE_CLASSES, ...STAGE2_NEVER_CLASSES,
] as const

/** One class of {@link STAGE2_ACTION_CLASSES}. */
export type Stage2ActionClass = (typeof STAGE2_ACTION_CLASSES)[number]

/** A class a tool can declare: a charter class or a Stage 2 class. */
export type AutonomyActionClass = ActionClass | Stage2ActionClass

/** How a class limits a call. */
export type ActionClassKind = 'routine' | 'sensitive' | 'never'

/** The limit of one Stage 2 class. */
export interface ActionClassPolicy {
  readonly kind: ActionClassKind
  /** Charter class whose level bounds a call of this class; never classes have no level. */
  readonly charterClass: ActionClass | undefined
}

/** The policy of every Stage 2 class, registered with `ctx.autonomy` when the plugin starts. */
export const STAGE2_ACTION_POLICIES: Readonly<Record<Stage2ActionClass, ActionClassPolicy>> = {
  'media-generate': { kind: 'routine', charterClass: 'spend' },
  'commerce-stage': { kind: 'routine', charterClass: 'write-domain' },
  'environment-widen': { kind: 'sensitive', charterClass: 'workforce' },
  'environment-destroy': { kind: 'sensitive', charterClass: 'workforce' },
  'egress-widen': { kind: 'sensitive', charterClass: 'external-send' },
  'capability-install': { kind: 'sensitive', charterClass: 'workforce' },
  'external-send': { kind: 'sensitive', charterClass: 'external-send' },
  'calendar-accept': { kind: 'sensitive', charterClass: 'message-human' },
  publish: { kind: 'sensitive', charterClass: 'merge-deploy' },
  deploy: { kind: 'sensitive', charterClass: 'merge-deploy' },
  'hardware-flash': { kind: 'sensitive', charterClass: 'merge-deploy' },
  trade: { kind: 'never', charterClass: undefined },
  payment: { kind: 'never', charterClass: undefined },
  transfer: { kind: 'never', charterClass: undefined },
  'purchase-confirm': { kind: 'never', charterClass: undefined },
}

/**
 * Whether a class belongs to the Stage 2 set.
 * @param actionClass - any class a tool declares.
 * @returns true for a Stage 2 class.
 */
export function isStage2ActionClass(actionClass: AutonomyActionClass): actionClass is Stage2ActionClass {
  return Object.hasOwn(STAGE2_ACTION_POLICIES, actionClass)
}

/** One built-in declaration: a tool, optionally narrowed by the value of one argument. */
export interface ToolClassRule {
  readonly tool: string
  readonly actionClass: Stage2ActionClass
  /** Argument whose value selects the rule; absent matches every call of the tool. */
  readonly argument?: string
  /** Values of `argument` that select the rule. */
  readonly values?: readonly string[]
}

/** Classes of the Stage 2 tools that the identifiers table names; a tool's own `declare` call wins over a rule. */
export const STAGE2_TOOL_RULES: readonly ToolClassRule[] = [
  { tool: 'environment', actionClass: 'environment-widen', argument: 'action', values: ['request_change', 'restore'] },
  { tool: 'image_generate', actionClass: 'media-generate' },
  { tool: 'image_edit', actionClass: 'media-generate' },
  { tool: 'speech_synthesize', actionClass: 'media-generate' },
  { tool: 'capability_request', actionClass: 'capability-install' },
  { tool: 'campaign', actionClass: 'publish', argument: 'action', values: ['package'] },
]

/**
 * Class a built-in rule gives one call.
 * @param toolName - registered tool name.
 * @param input - parsed model arguments.
 * @returns the rule's class, or undefined when no rule matches.
 */
export function stage2ClassOf(toolName: string, input: unknown): Stage2ActionClass | undefined {
  const arguments_: Readonly<Record<string, unknown>> = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  for (const rule of STAGE2_TOOL_RULES) {
    if (rule.tool !== toolName) continue
    if (rule.argument === undefined) return rule.actionClass
    const value = arguments_[rule.argument]
    if (typeof value === 'string' && rule.values?.includes(value) === true) return rule.actionClass
  }
  return undefined
}
