/**
 * Loading of the systems pack's bundled Agent Skills (`skills/<name>/SKILL.md`) into skill registrations.
 * @module @moonweaveai/cantilune-experimental-pack-systems/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackSystemsError } from './errors.ts'

/** Canonical names of the four skills bundled with `@moonweaveai/cantilune-experimental-pack-systems`. */
export const SYSTEMS_SKILL_NAMES = [
  'architecture-design-doc',
  'iac-plan-review',
  'kind-cluster-bringup',
  'trace-incident-analysis',
] as const

/** One bundled skill name of the systems pack. */
export type SystemsSkillName = (typeof SYSTEMS_SKILL_NAMES)[number]

/**
 * Parse one bundled `SKILL.md` file into a {@link SkillRegistration}.
 * @param file - `file:` URL of the skill file, resolved relative to the package root.
 * @returns the skill registration ready for `ctx.skills.register()`.
 * @throws PackSystemsError `SYSTEMS_SKILL_INVALID` when the file cannot be read or lacks front matter `name` or `description`.
 */
export function loadBundledSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackSystemsError('A bundled systems-pack skill file cannot be read.', 'SYSTEMS_SKILL_INVALID', { cause: error })
  }
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  if (match === null || name === undefined || description === undefined) {
    throw new PackSystemsError('A bundled systems-pack skill file lacks YAML front matter with name and description.', 'SYSTEMS_SKILL_INVALID')
  }
  return {
    name,
    description,
    content: (match[2] ?? '').trim(),
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/**
 * Load all four bundled systems-pack skills relative to the given package root URL.
 * @param baseUrl - module URL inside `src/` or `lib/` used to resolve `../skills/<name>/SKILL.md`.
 * @returns all four skill registrations in {@link SYSTEMS_SKILL_NAMES} order.
 * @throws PackSystemsError `SYSTEMS_SKILL_INVALID` when any bundled skill file is missing or malformed.
 */
export function loadBundledSystemsSkills(baseUrl: URL): readonly SkillRegistration[] {
  return SYSTEMS_SKILL_NAMES.map(skill => loadBundledSkill(new URL(`../skills/${skill}/SKILL.md`, baseUrl)))
}
