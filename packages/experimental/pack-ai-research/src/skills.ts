/**
 * Bundled Agent Skills loader for `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/skills
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/cantilune-skill'
import { PackAiResearchError } from './errors.ts'

/** Canonical names of the four bundled skills shipped under `skills/<name>/SKILL.md`. */
export const AI_RESEARCH_SKILL_NAMES = [
  'reproduce-a-paper',
  'run-ablation-grid',
  'write-experiment-report',
  'prepare-submission',
] as const

/** One bundled AI research pack skill name. */
export type AiResearchSkillName = (typeof AI_RESEARCH_SKILL_NAMES)[number]

/**
 * Parse one bundled `SKILL.md` file into a {@link SkillRegistration} accepted by `ctx.skills.register()`.
 * @param file - `file:` URL pointing to the `SKILL.md` file.
 * @returns validated skill registration with `source: 'bundled'`.
 * @throws PackAiResearchError `PACK_AI_RESEARCH_CONFIG` when the file cannot be read or lacks front matter.
 */
export function loadBundledAiResearchSkill(file: URL): SkillRegistration {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error: unknown) {
    throw new PackAiResearchError('A bundled AI research pack skill file cannot be read.', 'PACK_AI_RESEARCH_CONFIG', { cause: error })
  }
  const normalized = text.replaceAll('\r\n', '\n')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(normalized)
  const field = (key: string): string | undefined => new RegExp(`^${key}:\\s*(.+)$`, 'mu').exec(match?.[1] ?? '')?.[1]?.trim()
  const name = field('name')
  const description = field('description')
  const content = (match?.[2] ?? '').trim()
  if (match === null || name === undefined || name === '' || description === undefined || description === '' || content === '') {
    throw new PackAiResearchError('A bundled AI research pack skill file lacks front matter with name, description, and body.', 'PACK_AI_RESEARCH_CONFIG')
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
 * Load all four bundled AI research pack skills relative to `skillsRoot`.
 * @param skillsRoot - directory URL holding `<skill>/SKILL.md`; defaults to the package's `skills/` directory.
 * @returns skill registrations in canonical {@link AI_RESEARCH_SKILL_NAMES} order.
 */
export function loadAiResearchSkills(skillsRoot: URL = new URL('../skills/', import.meta.url)): readonly SkillRegistration[] {
  return AI_RESEARCH_SKILL_NAMES.map(skillName => loadBundledAiResearchSkill(new URL(`${skillName}/SKILL.md`, skillsRoot)))
}
