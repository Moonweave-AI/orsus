/**
 * Loader for the algorithms pack's bundled Agent Skills files (`skills/*\/SKILL.md`).
 * @module @moonweaveai/cantilune-experimental-pack-algorithms/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { AlgorithmsPackError } from './errors.ts'

/** Canonical skill names shipped by the algorithms pack. */
export const ALGORITHMS_SKILL_NAMES = [
  'implement-and-prove-algorithm',
  'optimize-hot-path-counters',
  'model-mip-sat-smt',
] as const

/** One of {@link ALGORITHMS_SKILL_NAMES}. */
export type AlgorithmsSkillName = (typeof ALGORITHMS_SKILL_NAMES)[number]

/**
 * Parse one bundled `SKILL.md` file into a {@link SkillRegistration} for `ctx.skills.register()`.
 * @param file - `file:` URL of the `SKILL.md` document.
 * @returns validated skill registration with `source: 'bundled'`.
 * @throws AlgorithmsPackError `ALGORITHMS_SKILL_INVALID` when the file is unreadable or lacks YAML front matter
 *   with `name` and `description`.
 */
export function loadBundledSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new AlgorithmsPackError('A bundled algorithms pack skill file could not be read.', 'ALGORITHMS_SKILL_INVALID', { cause: error })
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(text)
  const frontMatter = match?.[1] ?? ''
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(frontMatter)?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  const body = match?.[2]?.trim() ?? ''
  const missingField = name === undefined || name.length === 0 || description === undefined || description.length === 0
  if (match === null || missingField || body.length === 0) {
    throw new AlgorithmsPackError('A bundled algorithms pack skill file lacks valid name, description, or body.', 'ALGORITHMS_SKILL_INVALID')
  }
  return {
    name,
    description,
    content: body,
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/**
 * Load all three bundled algorithms pack skills from `skills/` relative to the package root.
 * @param baseUrl - module URL inside `src/` or `lib/` used to resolve `../skills/<name>/SKILL.md`.
 * @returns ordered bundled skill registrations.
 * @throws AlgorithmsPackError `ALGORITHMS_SKILL_INVALID` when any bundled skill file is missing or malformed.
 */
export function loadBundledAlgorithmsSkills(baseUrl: string | URL = import.meta.url): readonly SkillRegistration[] {
  return ALGORITHMS_SKILL_NAMES.map(skillName =>
    loadBundledSkill(new URL(`../skills/${skillName}/SKILL.md`, baseUrl)))
}
