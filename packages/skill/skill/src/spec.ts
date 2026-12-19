/**
 * Agent Skills specification fields: the frontmatter grammar shared by every skill provider.
 *
 * The parser covers the specification's `name`, `description`, `license`, `compatibility`, `metadata`, and
 * `allowed-tools` fields. Invocation controls and `whenToUse` are Orsus fields owned by their providers.
 *
 * @module @moonweaveai/orsus-skill/spec
 */

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Longest skill name the specification accepts. */
export const SKILL_NAME_MAX_LENGTH = 64
/** Longest description the specification accepts. */
export const SKILL_DESCRIPTION_MAX_LENGTH = 1024
/** Longest `compatibility` text the specification accepts. */
export const SKILL_COMPATIBILITY_MAX_LENGTH = 500

/** Specification fields of a valid skill after parsing. */
export interface SkillSpecFields {
  /** Kebab-case skill name, at most {@link SKILL_NAME_MAX_LENGTH} characters. */
  readonly name: string
  /** Routing description, at most {@link SKILL_DESCRIPTION_MAX_LENGTH} characters. */
  readonly description: string
  /** License name or bundled license file reference. */
  readonly license?: string
  /** Environment requirements in prose, at most {@link SKILL_COMPATIBILITY_MAX_LENGTH} characters. */
  readonly compatibility?: string
  /** Tool patterns the skill pre-approves, split from the space-delimited specification string. */
  readonly allowedTools?: readonly string[]
  /** Free-form metadata; under strict parsing every value is a string. */
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** Options of {@link parseSkillSpec}. */
export interface SkillSpecOptions {
  /** Name of the directory holding `SKILL.md`; absent for a single-file skill, which has no directory to match. */
  readonly directoryName?: string | undefined
  /**
   * Whether every specification rule is an error. Lenient parsing (the default) keeps skills that predate the
   * specification loading: an invalid optional field is dropped with a warning, and a directory name that differs
   * from `name` only warns. Name and description violations are errors in both modes.
   */
  readonly strict?: boolean | undefined
}

/** Result of {@link parseSkillSpec}. */
export type SkillSpecResult =
  | { readonly ok: true; readonly fields: SkillSpecFields; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly errors: readonly string[] }

/**
 * Parse specification fields from decoded YAML frontmatter.
 * @param data - decoded frontmatter mapping.
 * @param options - directory name and strictness.
 * @returns the validated fields with warnings, or every error that makes the skill invalid.
 */
export function parseSkillSpec(data: Readonly<Record<string, unknown>>, options: SkillSpecOptions = {}): SkillSpecResult {
  const strict = options.strict === true
  const errors: string[] = []
  const warnings: string[] = []
  // A problem of an optional field is an error under strict parsing and a warning (with the field dropped) otherwise.
  const optionalProblem = (message: string): void => {
    ;(strict ? errors : warnings).push(message)
  }

  const name = data.name
  if (typeof name !== 'string' || name.length === 0) {
    errors.push('frontmatter requires a non-empty string "name"')
  } else if (name.length > SKILL_NAME_MAX_LENGTH) {
    errors.push(`"name" is ${name.length} characters; the limit is ${SKILL_NAME_MAX_LENGTH}`)
  } else if (!SKILL_NAME.test(name)) {
    errors.push(`invalid skill name "${name}": use lowercase letters, digits, and single hyphens between them`)
  } else if (options.directoryName !== undefined && options.directoryName !== name) {
    optionalProblem(`"name" ("${name}") must equal its directory name ("${options.directoryName}")`)
  }

  const description = data.description
  if (typeof description !== 'string' || description.trim().length === 0) {
    errors.push('frontmatter requires a non-empty string "description"')
  } else if (description.length > SKILL_DESCRIPTION_MAX_LENGTH) {
    errors.push(`"description" is ${description.length} characters; the limit is ${SKILL_DESCRIPTION_MAX_LENGTH}`)
  }

  const license = optionalText(data, 'license', optionalProblem)
  const compatibility = optionalText(data, 'compatibility', optionalProblem)
  const compatibilityTooLong = compatibility !== undefined && compatibility.length > SKILL_COMPATIBILITY_MAX_LENGTH
  if (compatibilityTooLong) {
    optionalProblem(`"compatibility" is ${compatibility.length} characters; the limit is ${SKILL_COMPATIBILITY_MAX_LENGTH}`)
  }
  const allowedTools = parseAllowedTools(data['allowed-tools'], strict, optionalProblem)
  const metadata = parseMetadata(data.metadata, strict, optionalProblem)

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    fields: {
      name: name as string,
      description: description as string,
      ...license !== undefined ? { license } : {},
      ...compatibility !== undefined && !compatibilityTooLong ? { compatibility } : {},
      ...allowedTools !== undefined ? { allowedTools } : {},
      ...metadata !== undefined ? { metadata } : {},
    },
    warnings,
  }
}

function optionalText(
  data: Readonly<Record<string, unknown>>, key: string, problem: (message: string) => void,
): string | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'string' && value.trim().length > 0) return value
  problem(`"${key}" must be a non-empty string`)
  return undefined
}

function parseAllowedTools(
  value: unknown, strict: boolean, problem: (message: string) => void,
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') {
    const tools = value.split(/\s+/u).filter(tool => tool.length > 0)
    return tools.length > 0 ? tools : undefined
  }
  // Skills written for other loaders list tools as a YAML sequence; only strict parsing insists on the string form.
  if (!strict && Array.isArray(value) && value.every(tool => typeof tool === 'string' && tool.length > 0)) {
    return value as string[]
  }
  problem('"allowed-tools" must be a space-delimited string')
  return undefined
}

function parseMetadata(
  value: unknown, strict: boolean, problem: (message: string) => void,
): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    problem('"metadata" must be a mapping')
    return undefined
  }
  const entries = Object.entries(value)
  if (strict && entries.some(([, entry]) => typeof entry !== 'string')) {
    problem('"metadata" values must be strings')
    return undefined
  }
  return value as Record<string, unknown>
}
