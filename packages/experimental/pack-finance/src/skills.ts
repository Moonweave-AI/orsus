/**
 * Bundled Agent Skills loader for `@moonweaveai/cantilune-experimental-pack-finance`.
 * @module @moonweaveai/cantilune-experimental-pack-finance/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackFinanceError } from './errors.ts'

/** Canonical names of the four bundled skills shipped under `skills/<name>/SKILL.md`. */
export const FINANCE_SKILL_NAMES = [
  'company-teardown-filings',
  'factor-research-leakage',
  'portfolio-risk-report',
  'earnings-brief',
] as const

/** One bundled finance pack skill name. */
export type FinanceSkillName = (typeof FINANCE_SKILL_NAMES)[number]

/**
 * Parse one bundled `SKILL.md` file into a {@link SkillRegistration} accepted by `ctx.skills.register()`.
 * @param file - `file:` URL pointing to the `SKILL.md` file.
 * @returns validated skill registration with `source: 'bundled'`.
 * @throws PackFinanceError `PACK_FINANCE_CONFIG` when the file cannot be read or lacks front matter.
 */
export function loadBundledFinanceSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackFinanceError('A bundled finance pack skill file cannot be read.', 'PACK_FINANCE_CONFIG', { cause: error })
  }
  const normalized = text.replaceAll('\r\n', '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(normalized)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  const content = (match?.[2] ?? '').trim()
  if (match === null || name === undefined || name === '' || description === undefined || description === '' || content === '') {
    throw new PackFinanceError('A bundled finance pack skill file lacks front matter with name, description, and body.', 'PACK_FINANCE_CONFIG')
  }
  return {
    name,
    description,
    content,
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/**
 * Load all four bundled finance pack skills relative to `skillsRoot`.
 * @param skillsRoot - directory URL holding `<skill>/SKILL.md`; defaults to the package's `skills/` directory.
 * @returns skill registrations in canonical {@link FINANCE_SKILL_NAMES} order.
 */
export function loadFinanceSkills(skillsRoot: URL = new URL('../skills/', import.meta.url)): readonly SkillRegistration[] {
  return FINANCE_SKILL_NAMES.map(skillName => loadBundledFinanceSkill(new URL(`${skillName}/SKILL.md`, skillsRoot)))
}
