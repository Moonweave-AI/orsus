/**
 * Loud validation of build-domain role and duty templates, guaranteeing every template enforces `stamp-design` and
 * `professional-seal` as never-class actions.
 * @module @moonweaveai/orsus-experimental-pack-build/templates/validate
 */

import { packTemplateChecks } from '@moonweaveai/orsus-experimental-bench'
import { assertNever } from '@moonweaveai/orsus-util-values'
import { PackBuildError } from '../errors.ts'
import { BUILD_NEVER_ACTIONS } from '../safety/guard.ts'
import type { BuildDutyTemplate, BuildDutyTrigger, BuildRoleTemplate } from './types.ts'

const SLUG = /^[a-z][a-z0-9-]*$/u

function fail(subject: string, rule: string): never {
  throw new PackBuildError(`pack-build template ${subject}: ${rule}`, 'PACK_BUILD_INVALID_TEMPLATE')
}

const { text: nonEmpty, list: uniqueStrings, catalog } = packTemplateChecks(fail)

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
  catalog(roles, duties, validateBuildRoleTemplate, validateBuildDutyTemplate)
}
