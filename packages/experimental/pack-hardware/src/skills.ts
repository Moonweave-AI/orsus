/**
 * Loader for the hardware pack's bundled Agent Skills (`skills/<name>/SKILL.md`) into `ctx.skills` registrations.
 * @module @moonweaveai/cantilune-experimental-pack-hardware/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackHardwareError } from './errors.ts'
import { HARDWARE_SKILL_NAMES, type HardwareSkillName } from './templates.ts'

/**
 * Parse a bundled `SKILL.md` file into a {@link SkillRegistration}.
 * @param file - `file:` URL pointing to the bundled `SKILL.md`.
 * @returns skill registration suitable for `ctx.skills.register()`.
 * @throws PackHardwareError `PACK_HARDWARE_CONFIG` when the file cannot be read or lacks YAML front matter with `name` and `description`.
 */
export function loadBundledSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackHardwareError(`Bundled hardware skill file cannot be read: ${file.href}`, 'PACK_HARDWARE_CONFIG', { cause: error })
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(text)
  const frontMatter = match?.[1] ?? ''
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(frontMatter)?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  if (match === null || name === undefined || description === undefined) {
    throw new PackHardwareError(`Bundled hardware skill file lacks required front matter (name, description): ${file.href}`, 'PACK_HARDWARE_CONFIG')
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
 * Load all bundled Agent Skills shipped by the hardware pack.
 * @param baseUrl - module URL inside `src/` or `lib/` whose parent directory contains `skills/`.
 * @returns array of parsed skill registrations in {@link HARDWARE_SKILL_NAMES} order.
 */
export function loadHardwarePackSkills(baseUrl: string | URL = import.meta.url): readonly SkillRegistration[] {
  return HARDWARE_SKILL_NAMES.map((skillName: HardwareSkillName) =>
    loadBundledSkill(new URL(`../skills/${skillName}/SKILL.md`, baseUrl)))
}
