/**
 * The skill source: the winning skills of `ctx.skills`, whatever provider supplies them.
 * @module @moonweaveai/cantilune-experimental-capability-catalog/sources/skills
 */

import type { SkillCatalogSnapshot, SkillSummary, SkillViewOptions } from '@moonweaveai/cantilune-skill'
import { CapabilityError } from '../errors.ts'
import { capabilityEntryId } from '../ids.ts'
import type { CapabilityEntry, CapabilitySource } from '../types.ts'

/** The part of `ctx.skills` this source reads. */
export interface SkillsPort {
  /**
   * Observe the skill catalog.
   * @param options - abort signal.
   * @returns sorted summaries and whether discovery completed.
   */
  snapshot(options: SkillViewOptions): Promise<SkillCatalogSnapshot>
}

/** Source name of the skills. */
export const SKILLS_SOURCE = 'skills'

/** Version label of a skill that carries no publication facts, so it is not third-party. */
export const LOCAL_SKILL_VERSION = 'local'

function toEntry(skill: SkillSummary): CapabilityEntry {
  const publication = skill.publication
  const version = publication?.version ?? LOCAL_SKILL_VERSION
  return {
    id: capabilityEntryId('skill', skill.name, version),
    kind: 'skill',
    name: skill.name,
    description: skill.description,
    publisher: publication?.publisher ?? `local:${skill.source}`,
    // The publisher of a third-party skill is its own frontmatter claim; the review approves the content digest only.
    publisherEvidence: 'none',
    version,
    digest: publication?.digest,
    permissions: (skill.allowedTools ?? []).map(tool => `tool:${tool}`),
    network: [],
    credentials: [],
    costNotes: '',
  }
}

/**
 * Build the skill source. Local, plugin-embedded, and registry skills all arrive through the skill registry's
 * providers, so one read covers them.
 * @param skills - the `ctx.skills` service.
 * @returns the source; its reads reject with `CAPABILITY_SOURCE_INCOMPLETE` when discovery did not finish.
 */
export function skillsSource(skills: SkillsPort): CapabilitySource {
  return {
    name: SKILLS_SOURCE,
    async read(signal) {
      const observed = await skills.snapshot({ signal })
      if (!observed.complete) {
        throw new CapabilityError('Skill discovery did not complete.', 'CAPABILITY_SOURCE_INCOMPLETE')
      }
      return { entries: observed.skills.map(toEntry), rejected: [] }
    },
  }
}
