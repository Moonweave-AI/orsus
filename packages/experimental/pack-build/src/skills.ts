/**
 * Synchronous loader for the build pack's bundled Agent Skills (`skills/<name>/SKILL.md`).
 * @module @moonweaveai/orsus-experimental-pack-build/skills
 */

import { readFileSync } from 'node:fs'
import { bundledSkillFromText, type SkillRegistration } from '@moonweaveai/orsus-skill'
import { PackBuildError } from './errors.ts'

/** Canonical names of the five bundled Agent Skills shipped by `@moonweaveai/orsus-experimental-pack-build`. */
export const BUILD_SKILL_NAMES = [
  'code-cad-from-spec',
  'ifc-query-and-edit',
  'building-compliance-check',
  'cad-rendered-views',
  'simple-fea',
] as const

/** One of {@link BUILD_SKILL_NAMES}. */
export type BuildSkillName = (typeof BUILD_SKILL_NAMES)[number]

/**
 * Read one bundled `SKILL.md` file into a {@link SkillRegistration}.
 * @param file - `file:` URL of the `SKILL.md` document.
 * @returns validated skill registration for `ctx.skills.register()`.
 * @throws PackBuildError `PACK_BUILD_CONFIG` when the file is unreadable or lacks `name`/`description` front matter.
 */
export function loadBundledBuildSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackBuildError(`pack-build: bundled skill file cannot be read (${file.pathname}).`, 'PACK_BUILD_CONFIG', { cause: error })
  }
  const skill = bundledSkillFromText(text)
  if (skill === undefined || skill.name === '' || skill.description === '') {
    throw new PackBuildError(`pack-build: bundled skill file (${file.pathname}) lacks front matter with name and description.`, 'PACK_BUILD_CONFIG')
  }
  return skill
}

/**
 * Load all five bundled Agent Skills relative to the package root.
 * @param skillsBaseUrl - optional base `file:` URL pointing to the `skills/` directory; defaults to `../skills/`.
 * @returns validated registrations in canonical {@link BUILD_SKILL_NAMES} order.
 */
export function loadBuildSkills(skillsBaseUrl: URL = new URL('../skills/', import.meta.url)): readonly SkillRegistration[] {
  return BUILD_SKILL_NAMES.map(skillName => loadBundledBuildSkill(new URL(`${skillName}/SKILL.md`, skillsBaseUrl)))
}
