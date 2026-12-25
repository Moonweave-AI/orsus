/**
 * Checks shared by the packs' role and duty template validators. Each pack raises its own template error.
 * @module @moonweaveai/orsus-experimental-bench/pack-templates
 */

/** Role template fields the catalog check reads. */
interface CatalogRole {
  /** Role id, unique in the catalog. */
  readonly id: string
  /** Ids of the duties the role carries. */
  readonly duties: readonly string[]
}

/** Duty template fields the catalog check reads. */
interface CatalogDuty {
  /** Duty id, unique in the catalog. */
  readonly id: string
  /** Id of the role the duty is assigned to by default. */
  readonly defaultRole: string
}

/** Template checks bound to one pack's failure function; see {@link packTemplateChecks}. */
export interface PackTemplateChecks {
  /**
   * Require a text field to hold more than whitespace.
   * @param subject - template named in the failure, such as `role "x"`.
   * @param field - field name.
   * @param value - field text.
   */
  readonly text: (subject: string, field: string, value: string) => void
  /**
   * Require a list field to hold no blank and no repeated entries, and optionally at least one entry.
   * @param subject - template named in the failure.
   * @param field - field name.
   * @param values - list entries.
   * @param requireNonEmpty - whether an empty list fails.
   */
  readonly list: (subject: string, field: string, values: readonly string[], requireNonEmpty: boolean) => void
  /**
   * Validate every template, then require unique role and duty ids, a catalog role as each duty's default role, and
   * catalog duties for each role's duties, in that order.
   * @param roles - role templates.
   * @param duties - duty templates.
   * @param validateRole - the pack's role template validator.
   * @param validateDuty - the pack's duty template validator.
   */
  readonly catalog: <R extends CatalogRole, D extends CatalogDuty>(
    roles: readonly R[],
    duties: readonly D[],
    validateRole: (role: R) => unknown,
    validateDuty: (duty: D) => unknown,
  ) => void
}

/**
 * Build the template checks of one pack.
 * @param fail - throws the pack's template error for a subject and the rule it breaks.
 * @returns the text, list, and catalog checks.
 */
export function packTemplateChecks(fail: (subject: string, rule: string) => never): PackTemplateChecks {
  return {
    text: (subject, field, value) => {
      if (value.trim() === '') fail(subject, `${field} must not be empty`)
    },
    list: (subject, field, values, requireNonEmpty) => {
      if (requireNonEmpty && values.length === 0) fail(subject, `${field} must not be empty`)
      const seen = new Set<string>()
      for (const item of values) {
        if (item.trim() === '') fail(subject, `${field} must not contain blank entries`)
        if (seen.has(item)) fail(subject, `${field} repeats "${item}"`)
        seen.add(item)
      }
    },
    catalog: (roles, duties, validateRole, validateDuty) => {
      const roleIds = new Set<string>()
      for (const role of roles) {
        validateRole(role)
        if (roleIds.has(role.id)) fail(`role "${role.id}"`, 'duplicate role id')
        roleIds.add(role.id)
      }
      const dutyIds = new Set<string>()
      for (const duty of duties) {
        validateDuty(duty)
        if (dutyIds.has(duty.id)) fail(`duty "${duty.id}"`, 'duplicate duty id')
        dutyIds.add(duty.id)
        if (!roleIds.has(duty.defaultRole)) fail(`duty "${duty.id}"`, `defaultRole "${duty.defaultRole}" is not in the catalog`)
      }
      for (const role of roles) {
        for (const dutyId of role.duties) {
          if (!dutyIds.has(dutyId)) fail(`role "${role.id}"`, `references unknown duty "${dutyId}"`)
        }
      }
    },
  }
}
