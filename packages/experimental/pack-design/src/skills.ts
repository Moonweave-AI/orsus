/**
 * Loading of the design pack's bundled Agent Skills (`skills/<name>/SKILL.md`) into `ctx.skills` registrations.
 * @module @moonweaveai/cantilune-experimental-pack-design/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackDesignError } from './errors.ts'

/** Canonical names of the five bundled Agent Skills shipped by the design pack. */
export const DESIGN_SKILL_NAMES = [
  'design-brand-image-sets',
  'design-tokens-from-brief',
  'design-html-prototype-critique',
  'design-svg-icon-set',
  'design-slides-and-docs',
] as const

/** One bundled design skill name. */
export type DesignSkillName = (typeof DESIGN_SKILL_NAMES)[number]

/**
 * Resolve the file URL of a bundled skill's `SKILL.md` relative to this module (works from both `src/` and built `lib/`).
 * @param skillName - bundled skill identifier.
 * @returns `file:` URL pointing to `skills/<skillName>/SKILL.md`.
 */
export function bundledSkillUrl(skillName: DesignSkillName): URL {
  return new URL(`../skills/${skillName}/SKILL.md`, import.meta.url)
}

/**
 * Parse a bundled Agent Skills markdown file into a `ctx.skills.register()` registration.
 * @param file - location of the `SKILL.md` file.
 * @returns skill registration with name, description, and body content.
 * @throws PackDesignError `PACK_DESIGN_CONFIG` when the file is unreadable or lacks `name`/`description` front matter.
 */
export function loadBundledDesignSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackDesignError('A bundled design skill file cannot be read.', 'PACK_DESIGN_CONFIG', { cause: error })
  }
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(text)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  if (match === null || name === undefined || description === undefined) {
    throw new PackDesignError('A bundled design skill file lacks front matter with name and description.', 'PACK_DESIGN_CONFIG')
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
 * Load all five bundled Agent Skills shipped by the design pack.
 * @returns registrations in {@link DESIGN_SKILL_NAMES} order.
 * @throws PackDesignError `PACK_DESIGN_CONFIG` when any bundled skill file is missing or malformed.
 */
export function loadAllDesignSkills(): readonly SkillRegistration[] {
  return DESIGN_SKILL_NAMES.map(skillName => loadBundledDesignSkill(bundledSkillUrl(skillName)))
}
