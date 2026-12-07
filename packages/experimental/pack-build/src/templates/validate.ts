/**
 * Loud validation of build-domain role and duty templates, guaranteeing every template enforces `stamp-design` and
 * `professional-seal` as never-class actions.
 * @module @moonweaveai/cantilune-experimental-pack-build/templates/validate
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { PackBuildError } from '../errors.ts'
import { BUILD_NEVER_ACTIONS } from '../safety/guard.ts'
import type { BuildDutyTemplate, BuildDutyTrigger, BuildRoleTemplate } from './types.ts'

const SLUG = /^[a-z][a-z0-9-]*$/u

function fail(subject: string, rule: string): never {
  throw new PackBuildError(`pack-build template ${subject}: ${rule}`, 'PACK_BUILD_INVALID_TEMPLATE')
}

function nonEmpty(subject: string, field: string, value: string): void {
  if (value.trim() === '') fail(subject, `${field} must not be empty`)
}

function uniqueStrings(subject: string, field: string, values: readonly string[], requireNonEmpty: boolean): void {
  if (requireNonEmpty && values.length === 0) fail(subject, `${field} must not be empty`)
  const seen = new Set<string>()
  for (const item of values) {
    if (item.trim() === '') fail(subject, `${field} must not contain blank entries`)
    if (seen.has(item)) fail(subject, `${field} repeats "${item}"`)
    seen.add(item)
  }
}

function validateNeverActions(subject: string, neverActions: readonly string[]): void {
  const set = new Set(neverActions)
  for (const required of BUILD_NEVER_ACTIONS) {
    if (!set.has(required)) fail(subject, `neverActions must include "${required}"`)
  }
}

function validateTrigger(subject: string, trigger: BuildDutyTrigger): void {
  switch (trigger.kind) {
    case 'schedule': {
      const fields = trigger.cron.trim().split(/\s+/u)
      if (fields.length !== 5) fail(subject, 'schedule trigger cron must have five fields')
      return
    }
    case 'event': {
      nonEmpty(subject, 'event trigger source', trigger.source)
      uniqueStrings(subject, 'event trigger eventTypes', trigger.eventTypes, true)
      return
    }
    default:
      assertNever(trigger, `pack-build template ${subject}: unknown trigger kind`)
  }
}

/**
 * Validate a build-domain role template.
 * @param template - role template to validate.
 * @returns the same template when valid.
 * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when any field or safety invariant fails.
 */
export function validateBuildRoleTemplate(template: BuildRoleTemplate): BuildRoleTemplate {
  if (!SLUG.test(template.id)) fail(`role "${template.id}"`, 'id must be lowercase kebab-case')
  const subject = `role "${template.id}"`
  nonEmpty(subject, 'title', template.title)
  nonEmpty(subject, 'summary', template.summary)
  uniqueStrings(subject, 'responsibilities', template.responsibilities, true)
  uniqueStrings(subject, 'skills', template.skills, true)
  uniqueStrings(subject, 'duties', template.duties, true)
  validateNeverActions(subject, template.neverActions)
  return template
}

/**
 * Validate a build-domain duty template.
 * @param template - duty template to validate.
 * @returns the same template when valid.
 * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` when any field, trigger, or safety invariant fails.
 */
export function validateBuildDutyTemplate(template: BuildDutyTemplate): BuildDutyTemplate {
  if (!SLUG.test(template.id)) fail(`duty "${template.id}"`, 'id must be lowercase kebab-case')
  const subject = `duty "${template.id}"`
  nonEmpty(subject, 'title', template.title)
  nonEmpty(subject, 'summary', template.summary)
  if (!SLUG.test(template.defaultRole)) fail(subject, `defaultRole "${template.defaultRole}" must be lowercase kebab-case`)
  validateTrigger(subject, template.trigger)
  uniqueStrings(subject, 'tools', template.tools, true)
  uniqueStrings(subject, 'safetyBoundaries', template.safetyBoundaries, true)
  validateNeverActions(subject, template.neverActions)
  nonEmpty(subject, 'procedure', template.procedure)
  return template
}

/**
 * Validate a complete build-domain role and duty template catalog, including cross-references.
 * @param roles - role templates to check.
 * @param duties - duty templates to check.
 * @throws PackBuildError `PACK_BUILD_INVALID_TEMPLATE` on duplicate ids or broken links.
 */
export function validateBuildTemplateCatalog(
  roles: readonly BuildRoleTemplate[],
  duties: readonly BuildDutyTemplate[],
): void {
  const roleIds = new Set<string>()
  for (const role of roles) {
    validateBuildRoleTemplate(role)
    if (roleIds.has(role.id)) fail(`role "${role.id}"`, 'duplicate role id')
    roleIds.add(role.id)
  }
  const dutyIds = new Set<string>()
  for (const duty of duties) {
    validateBuildDutyTemplate(duty)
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
