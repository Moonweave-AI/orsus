/**
 * Bundled Agent Skills loader for the science pack.
 * @module @moonweaveai/cantilune-experimental-pack-science/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackScienceError } from './errors.ts'

/** Names of the four bundled skills shipped under `skills/<name>/SKILL.md`. */
export const SCIENCE_SKILL_NAMES = [
  'bioinformatics-sequence-structure',
  'cheminformatics-rdkit',
  'formal-proof-lean-z3',
  'scientific-literature-extraction',
] as const

/** One bundled science pack skill name. */
export type ScienceSkillName = (typeof SCIENCE_SKILL_NAMES)[number]

/**
 * Parse one bundled `SKILL.md` file into a {@link SkillRegistration} accepted by `ctx.skills.register()`.
 * @param file - `file:` URL pointing to the `SKILL.md` file.
 * @returns validated skill registration with `source: 'bundled'`.
 * @throws PackScienceError `PACK_SCIENCE_CONFIG` when the file cannot be read or lacks valid YAML front matter.
 */
export function loadBundledScienceSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackScienceError('A bundled science pack skill file cannot be read.', 'PACK_SCIENCE_CONFIG', { cause: error })
  }
  const normalized = text.replaceAll('\r\n', '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(normalized)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  const content = (match?.[2] ?? '').trim()
  if (match === null || name === undefined || name === '' || description === undefined || description === '' || content === '') {
    throw new PackScienceError('A bundled science pack skill file lacks front matter with name, description, and body.', 'PACK_SCIENCE_CONFIG')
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
 * Load all four bundled science pack skills relative to `skillsRoot`.
 * @param skillsRoot - directory URL holding `<skill>/SKILL.md`; defaults to the package's `skills/` directory.
 * @returns skill registrations in canonical {@link SCIENCE_SKILL_NAMES} order.
 */
export function loadScienceSkills(skillsRoot: URL = new URL('../skills/', import.meta.url)): readonly SkillRegistration[] {
  return SCIENCE_SKILL_NAMES.map(skillName => loadBundledScienceSkill(new URL(`${skillName}/SKILL.md`, skillsRoot)))
}
