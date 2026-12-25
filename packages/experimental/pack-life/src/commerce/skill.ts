/**
 * Loading of the pack's Agent Skills files into skill registrations.
 * @module @moonweaveai/orsus-experimental-pack-life/commerce/skill
 */

import { readFileSync } from 'node:fs'
import { bundledSkillFromText, type SkillRegistration } from '@moonweaveai/orsus-skill'
import { PackLifeError } from '../errors.ts'

/** Name of the commerce staging skill. */
export const COMMERCE_STAGING_SKILL = 'commerce-staging'

/**
 * Read a bundled `SKILL.md` into a registration.
 * @param file - location of the file, resolved by the entry module relative to the package root.
 * @returns the registration for `ctx.skills.register()`.
 * @throws PackLifeError `PACK_LIFE_CONFIG` when the file is missing or its front matter lacks a name or description.
 */
export function loadBundledSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackLifeError('A bundled pack skill file cannot be read.', 'PACK_LIFE_CONFIG', { cause: error })
  }
  const skill = bundledSkillFromText(text)
  if (skill === undefined) {
    throw new PackLifeError('A bundled pack skill file lacks front matter with a name and a description.', 'PACK_LIFE_CONFIG')
  }
  return skill
}
