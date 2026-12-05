/**
 * The `check-your-visual-work` skill: the render, look, fix loop as a skill the skill registry lists next to the tools.
 * @module @moonweaveai/dsh-experimental-render/skill
 */

import { readFileSync } from 'node:fs'
import type { SkillRegistration } from '@moonweaveai/dsh-skill'
import type { LookSettings } from './types.ts'

/** Name of the shipped skill. */
export const VISUAL_CHECK_SKILL = 'check-your-visual-work'

const SKILL_FILE = new URL(`../skills/${VISUAL_CHECK_SKILL}/SKILL.md`, import.meta.url)

/**
 * Read the skill file and fill in the configured number of rounds.
 * @param settings - `look` settings that carry `maxRounds`.
 * @param read - returns the skill file text; defaults to the file shipped in this package.
 * @returns the registration for `ctx.skills.register()`.
 * @throws Error when the file lacks frontmatter with a description or a `{{maxRounds}}` placeholder.
 */
export function visualCheckSkill(settings: Pick<LookSettings, 'maxRounds'>, read: () => string = () => readFileSync(SKILL_FILE, 'utf8')): SkillRegistration {
  const raw = read()
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(raw)
  const description = frontmatter?.[1] === undefined ? undefined : /^description:\s*(.+)$/mu.exec(frontmatter[1])?.[1]?.trim()
  if (frontmatter === null || description === undefined) throw new Error(`render: the ${VISUAL_CHECK_SKILL} skill file has no frontmatter description`)
  const body = raw.slice(frontmatter[0].length).trim()
  if (!body.includes('{{maxRounds}}')) throw new Error(`render: the ${VISUAL_CHECK_SKILL} skill file does not state its round limit with {{maxRounds}}`)
  return {
    name: VISUAL_CHECK_SKILL,
    description,
    content: body.replaceAll('{{maxRounds}}', String(settings.maxRounds)),
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}
