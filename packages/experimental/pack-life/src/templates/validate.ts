/**
 * Loud validation and charter/duty conversion for daily-life role and duty templates.
 * @module @moonweaveai/cantilune-experimental-pack-life/templates/validate
 */

import type { AutonomyActionClass, Stage2ActionClass } from '@moonweaveai/cantilune-experimental-autonomy'
import {
  ACTION_CLASSES, DUTY_KINDS, DUTY_OUTPUTS, DutyId,
  type AutonomyLevel, type CharterDraft, type DutySpec, type HeartbeatWindow, type TriggerSpec,
} from '@moonweaveai/cantilune-experimental-resident/types'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import { PackLifeError } from '../errors.ts'
import {
  LIFE_AGENDA_CLASSES, LIFE_EVENT_SOURCES, LIFE_NEVER_ACTIONS, LIFE_ROUTINE_STAGE2_ACTIONS, LIFE_SENSITIVE_ACTIONS,
  type CharterDraftOptions, type LifeDutyTemplate, type LifeDutyTrigger, type LifeHeartbeatDefaults,
  type LifeRoleTemplate,
} from './types.ts'

const SLUG = /^[a-z][a-z0-9-]*$/u
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

const AGENDA_SET: ReadonlySet<string> = new Set(LIFE_AGENDA_CLASSES)
const DUTY_KIND_SET: ReadonlySet<string> = new Set(DUTY_KINDS)
const DUTY_OUTPUT_SET: ReadonlySet<string> = new Set(DUTY_OUTPUTS)
const EVENT_SOURCE_SET: ReadonlySet<string> = new Set(LIFE_EVENT_SOURCES)
const NEVER_SET: ReadonlySet<string> = new Set(LIFE_NEVER_ACTIONS)
const SENSITIVE_SET: ReadonlySet<string> = new Set(LIFE_SENSITIVE_ACTIONS)
const STAGE2_SET: ReadonlySet<string> = new Set([
  ...LIFE_ROUTINE_STAGE2_ACTIONS, ...LIFE_SENSITIVE_ACTIONS, ...LIFE_NEVER_ACTIONS,
])
const ALL_ACTION_SET: ReadonlySet<string> = new Set([...ACTION_CLASSES, ...STAGE2_SET])

const FINANCE_CLERK_ALLOWED: ReadonlySet<string> = new Set([
  'read', 'write-domain', 'task', 'message-agent', 'message-human', 'commerce-stage',
])

function fail(subject: string, rule: string): never {
  throw new PackLifeError(`pack-life template ${subject}: ${rule}`, 'PACK_LIFE_INVALID_TEMPLATE')
}

function nonEmptyText(subject: string, field: string, value: string): void {
  if (value.trim() === '') fail(subject, `${field} must not be empty`)
}

function uniqueNonEmptyStrings(subject: string, field: string, values: readonly string[], requireNonEmpty: boolean): void {
  if (requireNonEmpty && values.length === 0) fail(subject, `${field} must not be empty`)
  const seen = new Set<string>()
  for (const item of values) {
    if (item.trim() === '') fail(subject, `${field} must not contain blank entries`)
    if (seen.has(item)) fail(subject, `${field} repeats "${item}"`)
    seen.add(item)
  }
}

function validTimeZone(zone: string): boolean {
  return zone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(zone)
}

function validateWindow(subject: string, field: string, window: HeartbeatWindow): void {
  if (!CLOCK_TIME.test(window.start) || !CLOCK_TIME.test(window.end)) {
    fail(subject, `${field} must use 24-hour HH:MM start and end times`)
  }
  if (window.start === window.end) {
    fail(subject, `${field} start and end must differ`)
  }
}

function validateHeartbeat(subject: string, heartbeat: LifeHeartbeatDefaults): void {
  if (!Number.isInteger(heartbeat.intervalMinutes) || heartbeat.intervalMinutes < 1) {
    fail(subject, 'heartbeat.intervalMinutes must be a positive integer')
  }
  if (!Number.isInteger(heartbeat.jitterMinutes) || heartbeat.jitterMinutes < 0 || heartbeat.jitterMinutes >= heartbeat.intervalMinutes) {
    fail(subject, 'heartbeat.jitterMinutes must be an integer in [0, intervalMinutes)')
  }
  validateWindow(subject, 'heartbeat.activeHours', heartbeat.activeHours)
  for (const quiet of heartbeat.quietHours) validateWindow(subject, 'heartbeat.quietHours', quiet)
  uniqueNonEmptyStrings(subject, 'heartbeat.checklist', heartbeat.checklist, true)
  if (!Number.isFinite(heartbeat.idleBudgetShare) || heartbeat.idleBudgetShare <= 0 || heartbeat.idleBudgetShare > 1) {
    fail(subject, 'heartbeat.idleBudgetShare must be in (0, 1]')
  }
}

function validateAutonomyLevel(subject: string, field: string, level: AutonomyLevel): void {
  if (!Number.isInteger(level) || level < 0 || level > 4) {
    fail(subject, `${field} must be an integer in 0..4`)
  }
}

function validateActionClasses(subject: string, field: string, classes: readonly AutonomyActionClass[]): Set<string> {
  const seen = new Set<string>()
  for (const action of classes) {
    if (!ALL_ACTION_SET.has(action)) fail(subject, `${field} contains unknown action class "${action}"`)
    if (seen.has(action)) fail(subject, `${field} repeats action class "${action}"`)
    seen.add(action)
  }
  return seen
}

function validateNeverActions(subject: string, neverActions: readonly Stage2ActionClass[]): Set<string> {
  const seen = new Set<string>()
  for (const action of neverActions) {
    if (!STAGE2_SET.has(action)) fail(subject, `neverActions contains unknown Stage 2 action class "${action}"`)
    if (seen.has(action)) fail(subject, `neverActions repeats "${action}"`)
    seen.add(action)
  }
  for (const required of LIFE_NEVER_ACTIONS) {
    if (!seen.has(required)) fail(subject, `neverActions must include "${required}"`)
  }
  return seen
}

function validateTrigger(subject: string, trigger: LifeDutyTrigger): void {
  switch (trigger.kind) {
    case 'schedule': {
      const fields = trigger.cron.trim().split(/\s+/u)
      if (fields.length !== 5) fail(subject, 'schedule trigger cron must have five fields')
      if (trigger.timeZone !== undefined && !validTimeZone(trigger.timeZone)) {
        fail(subject, `schedule trigger timeZone "${trigger.timeZone}" must be a valid IANA time zone`)
      }
      return
    }
    case 'heartbeat': {
      if (!AGENDA_SET.has(trigger.agendaClass)) fail(subject, `heartbeat trigger agendaClass "${trigger.agendaClass}" is invalid`)
      if (trigger.provider !== undefined && trigger.provider.trim() === '') {
        fail(subject, 'heartbeat trigger provider must not be blank')
      }
      return
    }
    case 'event': {
      if (!EVENT_SOURCE_SET.has(trigger.source)) fail(subject, `event trigger source "${trigger.source}" is invalid`)
      uniqueNonEmptyStrings(subject, 'event trigger eventTypes', trigger.eventTypes, true)
      return
    }
    default:
      assertNever(trigger, `pack-life template ${subject}: unknown trigger kind`)
  }
}

/**
 * Validate a daily-life role template and enforce its safety invariants.
 * @param template - role template to check.
 * @returns the same template when valid.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when any required field, heartbeat window, action policy, or
 *   finance-clerk scope constraint is violated.
 */
export function validateRoleTemplate(template: LifeRoleTemplate): LifeRoleTemplate {
  if (!SLUG.test(template.id)) fail(`role "${template.id}"`, 'id must be kebab-case starting with a lowercase letter')
  const subject = `role "${template.id}"`
  nonEmptyText(subject, 'title', template.title)
  nonEmptyText(subject, 'summary', template.summary)
  uniqueNonEmptyStrings(subject, 'responsibilities', template.responsibilities, true)
  validateHeartbeat(subject, template.heartbeat)
  for (const action of ACTION_CLASSES) {
    validateAutonomyLevel(subject, `autonomy.${action}`, template.autonomy[action])
  }
  if (template.autonomy.spend > 2) fail(subject, 'autonomy.spend exceeds the charter cap of 2')
  if (template.autonomy['external-send'] > 2) fail(subject, 'autonomy.external-send must not exceed 2')
  const allowed = validateActionClasses(subject, 'allowedActions', template.allowedActions)
  const restricted = validateActionClasses(subject, 'restrictedActions', template.restrictedActions)
  const never = validateNeverActions(subject, template.neverActions)
  if (allowed.size === 0) fail(subject, 'allowedActions must not be empty')
  for (const action of allowed) {
    if (NEVER_SET.has(action) || never.has(action)) fail(subject, `allowedActions must not include never-class "${action}"`)
    if (SENSITIVE_SET.has(action)) fail(subject, `allowedActions must not include sensitive class "${action}"`)
    if (restricted.has(action)) fail(subject, `action class "${action}" cannot be both allowed and restricted`)
  }
  for (const action of restricted) {
    if (NEVER_SET.has(action) || never.has(action)) fail(subject, `restrictedActions must not include never-class "${action}"`)
  }
  if (template.id === 'finance-clerk') {
    if (template.autonomy.spend !== 0) fail(subject, 'finance-clerk must keep autonomy.spend at 0')
    for (const action of allowed) {
      if (!FINANCE_CLERK_ALLOWED.has(action)) {
        fail(subject, `finance-clerk is scoped to ledger and staging only and cannot allow "${action}"`)
      }
    }
  }
  uniqueNonEmptyStrings(subject, 'skills', template.skills, false)
  uniqueNonEmptyStrings(subject, 'duties', template.duties, true)
  return template
}

/**
 * Validate a daily-life duty template and enforce its trigger and approval safety invariants.
 * @param template - duty template to check.
 * @returns the same template when valid.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when any required field, trigger, approval boundary, or duty-specific
 *   invariant is violated.
 */
export function validateDutyTemplate(template: LifeDutyTemplate): LifeDutyTemplate {
  if (!SLUG.test(template.id)) fail(`duty "${template.id}"`, 'id must be kebab-case starting with a lowercase letter')
  const subject = `duty "${template.id}"`
  nonEmptyText(subject, 'title', template.title)
  nonEmptyText(subject, 'summary', template.summary)
  if (!SLUG.test(template.defaultRole)) fail(subject, `defaultRole "${template.defaultRole}" must be a valid kebab-case role id`)
  if (!AGENDA_SET.has(template.agendaClass)) fail(subject, `agendaClass "${template.agendaClass}" is invalid`)
  if (!DUTY_KIND_SET.has(template.dutyKind)) fail(subject, `dutyKind "${template.dutyKind}" is invalid`)
  if (!DUTY_OUTPUT_SET.has(template.output)) fail(subject, `output "${template.output}" is invalid`)
  validateTrigger(subject, template.trigger)
  for (const secondary of template.secondaryTriggers ?? []) validateTrigger(subject, secondary)
  const never = validateNeverActions(subject, template.neverActions)
  const approvals = new Set<string>()
  for (const action of template.requiredApprovals) {
    if (!STAGE2_SET.has(action)) fail(subject, `requiredApprovals contains unknown action class "${action}"`)
    if (NEVER_SET.has(action) || never.has(action)) fail(subject, `requiredApprovals must not include never-class "${action}"`)
    if (approvals.has(action)) fail(subject, `requiredApprovals repeats "${action}"`)
    approvals.add(action)
  }
  uniqueNonEmptyStrings(subject, 'safetyBoundaries', template.safetyBoundaries, true)
  validateAutonomyLevel(subject, 'autonomy', template.autonomy)
  if (approvals.size > 0 && template.autonomy > 2) {
    fail(subject, 'autonomy must not exceed 2 when requiredApprovals is non-empty')
  }
  if (!Number.isInteger(template.cooldownMs) || template.cooldownMs < 0) fail(subject, 'cooldownMs must be a non-negative integer')
  if (!Number.isInteger(template.maxActivationsPerDay) || template.maxActivationsPerDay < 1) {
    fail(subject, 'maxActivationsPerDay must be a positive integer')
  }
  nonEmptyText(subject, 'topicKeyTemplate', template.topicKeyTemplate)
  nonEmptyText(subject, 'procedure', template.procedure)
  if (template.id === 'inbox-triage' && !approvals.has('external-send')) {
    fail(subject, 'inbox-triage must require external-send approval for outbound replies')
  }
  if (template.id === 'bill-subscription-review' && (!template.ledgerConnected || template.defaultRole !== 'finance-clerk')) {
    fail(subject, 'bill-subscription-review must connect to billsLedger and default to finance-clerk')
  }
  return template
}

/**
 * Validate a complete catalog of role and duty templates, including id uniqueness and cross-references.
 * @param roles - role templates to validate.
 * @param duties - duty templates to validate.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` on duplicate ids, invalid templates, or broken role/duty links.
 */
export function validateTemplateCatalog(roles: readonly LifeRoleTemplate[], duties: readonly LifeDutyTemplate[]): void {
  const roleIds = new Set<string>()
  for (const role of roles) {
    validateRoleTemplate(role)
    if (roleIds.has(role.id)) fail(`role "${role.id}"`, 'duplicate role id')
    roleIds.add(role.id)
  }
  const dutyIds = new Set<string>()
  for (const duty of duties) {
    validateDutyTemplate(duty)
    if (dutyIds.has(duty.id)) fail(`duty "${duty.id}"`, 'duplicate duty id')
    dutyIds.add(duty.id)
    if (!roleIds.has(duty.defaultRole)) fail(`duty "${duty.id}"`, `defaultRole "${duty.defaultRole}" is not in the catalog`)
  }
  for (const role of roles) {
    for (const dutyId of role.duties) {
      if (!dutyIds.has(dutyId)) fail(`role "${role.id}"`, `references unknown duty "${dutyId}"`)
    }
  }
}

/**
 * Convert a validated {@link LifeDutyTrigger} into a resident {@link TriggerSpec}.
 * @param trigger - typed duty trigger.
 * @param defaultTimeZone - IANA time zone applied when a schedule trigger omits `timeZone`.
 * @returns the resident trigger spec.
 */
export function triggerToTriggerSpec(trigger: LifeDutyTrigger, defaultTimeZone: string): TriggerSpec {
  switch (trigger.kind) {
    case 'schedule':
      return { kind: 'schedule', config: { cron: trigger.cron, timeZone: trigger.timeZone ?? defaultTimeZone } }
    case 'heartbeat':
      return {
        kind: 'heartbeat',
        config: {
          agendaClass: trigger.agendaClass,
          ...trigger.provider === undefined ? {} : { provider: trigger.provider },
        },
      }
    case 'event':
      return { kind: trigger.source, config: { eventTypes: [...trigger.eventTypes] } }
    default:
      assertNever(trigger, 'pack-life: unknown duty trigger kind')
  }
}

/**
 * Materialize a validated {@link LifeDutyTemplate} into a resident {@link DutySpec}.
 * @param template - duty template to materialize.
 * @param timeZone - IANA time zone for schedule triggers without an explicit zone.
 * @returns the validated `DutySpec`.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when the template or time zone is invalid.
 */
export function toDutySpec(template: LifeDutyTemplate, timeZone: string): DutySpec {
  validateDutyTemplate(template)
  if (!validTimeZone(timeZone)) fail(`duty "${template.id}"`, `timeZone "${timeZone}" must be a valid IANA time zone`)
  const triggers: TriggerSpec[] = [
    triggerToTriggerSpec(template.trigger, timeZone),
    ...(template.secondaryTriggers ?? []).map(item => triggerToTriggerSpec(item, timeZone)),
  ]
  return {
    id: DutyId(template.id),
    kind: template.dutyKind,
    triggers,
    procedure: template.procedure,
    output: template.output,
    autonomy: template.autonomy,
    topicKey: { template: template.topicKeyTemplate },
    cooldownMs: template.cooldownMs,
    maxActivationsPerDay: template.maxActivationsPerDay,
  }
}

/**
 * Materialize a validated {@link LifeRoleTemplate} and its duty templates into a resident {@link CharterDraft}.
 * @param role - role template to materialize.
 * @param duties - duty templates referenced by `role.duties`.
 * @param options - deployment bindings (preset, persona page, owner, optional scopes and budget).
 * @param defaultTimeZone - fallback IANA time zone when `options.timeZone` is omitted.
 * @returns the charter draft ready for `ctx.residents.provision()`.
 * @throws PackLifeError `PACK_LIFE_INVALID_TEMPLATE` when validation fails or a referenced duty is missing.
 */
export function toCharterDraft(
  role: LifeRoleTemplate,
  duties: readonly LifeDutyTemplate[],
  options: CharterDraftOptions,
  defaultTimeZone: string,
): CharterDraft {
  validateRoleTemplate(role)
  const timeZone = options.timeZone ?? defaultTimeZone
  if (!validTimeZone(timeZone)) fail(`role "${role.id}"`, `timeZone "${timeZone}" must be a valid IANA time zone`)
  if (options.presetId.trim() === '') fail(`role "${role.id}"`, 'presetId must not be empty')
  if (options.owner.trim() === '') fail(`role "${role.id}"`, 'owner must not be empty')
  const byId = new Map(duties.map(duty => [duty.id, duty]))
  const dutySpecs = role.duties.map((dutyId) => {
    const duty = byId.get(dutyId)
    if (duty === undefined) fail(`role "${role.id}"`, `missing duty template "${dutyId}"`)
    return toDutySpec(duty, timeZone)
  })
  return {
    role: { title: role.title, roleId: role.id },
    purpose: role.summary,
    domains: [...(options.domains ?? [])],
    accountabilities: [...role.responsibilities],
    duties: dutySpecs,
    autonomy: { ...role.autonomy },
    budget: {
      ...options.dailyCostLimitUsd === undefined ? {} : { dailyCostLimitUsd: options.dailyCostLimitUsd },
      ...options.dailyTokenLimit === undefined ? {} : { dailyTokenLimit: options.dailyTokenLimit },
    },
    scopes: [...(options.scopes ?? [])],
    escalation: [{ kind: 'human', principal: options.owner }],
    quietHours: [],
    presetId: options.presetId,
    personaPage: options.personaPage,
    kpis: [],
    heartbeat: {
      intervalMinutes: role.heartbeat.intervalMinutes,
      jitterMinutes: role.heartbeat.jitterMinutes,
      timeZone,
      activeHours: { ...role.heartbeat.activeHours },
      quietHours: role.heartbeat.quietHours.map(window => ({ ...window })),
      checklist: [...role.heartbeat.checklist],
      idleBudgetShare: role.heartbeat.idleBudgetShare,
    },
  }
}
