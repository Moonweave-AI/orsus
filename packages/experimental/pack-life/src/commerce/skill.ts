/**
 * Loading of the pack's Agent Skills files into skill registrations.
 * @module @moonweaveai/cantilune-experimental-pack-life/commerce/skill
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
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
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  if (match === null || name === undefined || description === undefined) {
    throw new PackLifeError('A bundled pack skill file lacks front matter with a name and a description.', 'PACK_LIFE_CONFIG')
  }
  // Group 2 always participates when the front matter matched.
  /* v8 ignore next */
  return { name, description, content: (match[2] ?? '').trim(), source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } }
}
