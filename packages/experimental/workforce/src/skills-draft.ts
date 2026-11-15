/**
 * Parse and canonicalize a candidate SKILL.md.
 * The name grammar matches the public skill name: lowercase letters, digits, and single hyphens.
 * @module @moonweaveai/dsh-experimental-workforce/skills-draft
 */

import { createHash } from 'node:crypto'
import { stringify, parseDocument } from 'yaml'
import { z } from 'zod'
import { SkillPromotionError } from './skills-errors.ts'

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const MAX_NAME = 64
const MAX_DESCRIPTION = 400
const MAX_TAGS = 8

const frontmatterSchema = z.object({
  name: z.string().regex(NAME).max(MAX_NAME),
  description: z.string().min(1).max(MAX_DESCRIPTION),
  tags: z.array(z.string().regex(NAME).max(MAX_NAME)).max(MAX_TAGS).optional(),
}).strict()

/** Fields taken from a valid SKILL.md draft. */
export interface ParsedSkillDraft {
  readonly name: string
  readonly description: string
  readonly tags: readonly string[]
  readonly body: string
}

/**
 * Parse a SKILL.md draft.
 * The skill name is always one of the tags used to select evaluation tasks.
 * @param markdown - caller-supplied file text.
 * @param maxDraftBytes - maximum size of both the supplied text and the canonical text.
 * @returns the draft fields.
 * @throws SkillPromotionError `invalid-draft` when the file breaks the skill rules or the size limit.
 */
export function parseSkillMarkdown(markdown: string, maxDraftBytes: number): ParsedSkillDraft {
  if (Buffer.byteLength(markdown) > maxDraftBytes) {
    throw new SkillPromotionError('invalid-draft', `SKILL.md exceeds ${String(maxDraftBytes)} bytes; shorten it and submit again.`)
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/u.exec(markdown)
  if (match === null) {
    throw new SkillPromotionError('invalid-draft', 'SKILL.md needs YAML frontmatter between --- lines and an instruction body.')
  }
  const frontmatter = match[1]
  const rawBody = match[2]
  /* v8 ignore next 3 -- both captures exist whenever this frontmatter pattern matches */
  if (frontmatter === undefined || rawBody === undefined) {
    throw new SkillPromotionError('invalid-draft', 'SKILL.md needs YAML frontmatter between --- lines and an instruction body.')
  }
  let value: unknown
  try {
    const document = parseDocument(frontmatter, { uniqueKeys: true })
    if (document.errors.length > 0 || document.warnings.length > 0) throw new Error('invalid YAML')
    value = document.toJS({ maxAliasCount: 0 })
  } catch (error) {
    throw new SkillPromotionError('invalid-draft', 'SKILL.md frontmatter is not plain YAML; remove tags and aliases.', { cause: error })
  }
  const parsed = frontmatterSchema.safeParse(value)
  if (!parsed.success) {
    const reason = parsed.error.issues.map(issue => `${issue.path.join('.') || 'frontmatter'}: ${issue.message}`).join('; ')
    throw new SkillPromotionError('invalid-draft', `SKILL.md frontmatter was rejected: ${reason}.`)
  }
  const tags = [...new Set([parsed.data.name, ...parsed.data.tags ?? []])].sort()
  if (tags.length > MAX_TAGS) {
    throw new SkillPromotionError('invalid-draft', `A skill may list at most ${String(MAX_TAGS)} tags including its name.`)
  }
  if (parsed.data.tags !== undefined && new Set(parsed.data.tags).size !== parsed.data.tags.length) {
    throw new SkillPromotionError('invalid-draft', 'SKILL.md tags must be unique; remove the repeated tag.')
  }
  const body = rawBody.trim()
  if (body.length === 0) {
    throw new SkillPromotionError('invalid-draft', 'SKILL.md needs an instruction body after the frontmatter.')
  }
  const draft = { name: parsed.data.name, description: parsed.data.description, tags, body }
  if (Buffer.byteLength(canonicalSkillMarkdown(draft)) > maxDraftBytes) {
    throw new SkillPromotionError('invalid-draft', `Canonical SKILL.md exceeds ${String(maxDraftBytes)} bytes; shorten it and submit again.`)
  }
  return draft
}

/**
 * Rebuild SKILL.md from parsed fields.
 * @param draft - fields from {@link parseSkillMarkdown}.
 * @returns canonical file text.
 */
export function canonicalSkillMarkdown(draft: ParsedSkillDraft): string {
  const front = stringify({ name: draft.name, description: draft.description, tags: [...draft.tags] }).trimEnd()
  return `---\n${front}\n---\n\n${draft.body}\n`
}

/**
 * SHA-256 of canonical SKILL.md bytes. Evaluation, owner approval, and loading bind to this digest.
 * @param markdown - canonical SKILL.md text.
 * @returns lowercase hexadecimal digest of the UTF-8 bytes.
 */
export function skillContentHash(markdown: string): string {
  return createHash('sha256').update(markdown, 'utf8').digest('hex')
}
