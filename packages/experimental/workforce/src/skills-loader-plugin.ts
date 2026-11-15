/**
 * Cordis plugin that makes `ctx.skills` enforce skill promotion.
 * Withheld, candidate, rejected, demoted, and revoked names stop resolving through every provider. A shared name
 * resolves only to the bytes the owner approved, served by this plugin's own provider.
 * @module @moonweaveai/dsh-experimental-workforce/skills-loader-plugin
 */

import type { Context } from '@moonweaveai/cordis'
import type { SkillCandidate, SkillDefinition, SkillGate, SkillProvider, SkillProviderControl } from '@moonweaveai/dsh-skill'
import type { ApprovedSkill, SkillPromotionService, SkillVisibility } from './skills-types.ts'

/** Provider label of approved skills. */
export const approvedSkillProvider = 'workforce-approved'

/** Cordis plugin name. */
export const skillLoaderName = 'workforce-skill-loader'

/** Services the plugin needs. */
export const skillLoaderInject = ['skills', 'skillPromotions'] as const

/** Rank of approved skills inside the global layer. The gate, not the rank, pins the name. */
const APPROVED_RANK = 100

function candidateOf(skill: ApprovedSkill): SkillCandidate {
  return {
    name: skill.name,
    description: skill.description,
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'workforce',
    provider: approvedSkillProvider,
    rank: APPROVED_RANK,
    locator: skill.sha256,
    metadata: { sha256: skill.sha256, templateId: skill.templateId, version: skill.version },
  }
}

/**
 * Skill provider that serves approved skills and nothing else.
 * @param view - current visibility; read on every list and load.
 * @returns the provider. `get` refuses a candidate whose digest is no longer the approved digest.
 */
export function approvedSkillSource(view: () => SkillVisibility): SkillProvider {
  return {
    name: approvedSkillProvider,
    list: () => Promise.resolve(view().approved.map(candidateOf)),
    get: (candidate) => {
      const approved = view().approved.find(skill => skill.name === candidate.name && skill.sha256 === candidate.locator)
      if (approved === undefined) return Promise.resolve(undefined)
      const definition: SkillDefinition = { ...candidateOf(approved), content: approved.body }
      return Promise.resolve(definition)
    },
  }
}

/**
 * Build the loader gate plugin.
 * @returns a Cordis plugin object. Disposal removes the gate, the provider, and the change subscription.
 */
export function createSkillLoaderPlugin(): {
  readonly name: typeof skillLoaderName
  readonly inject: typeof skillLoaderInject
  apply(ctx: Context): void
} {
  return {
    name: skillLoaderName,
    inject: skillLoaderInject,
    apply: (ctx) => { mount(ctx, ctx.skillPromotions) },
  }
}

function mount(ctx: Context, service: SkillPromotionService): void {
  let view: SkillVisibility | undefined
  const current = (): SkillVisibility => {
    view ??= service.visibility()
    return view
  }
  ctx.effect(function* () {
    const controls: SkillProviderControl[] = []
    yield ctx.skills.registerGate((control) => {
      controls.push(control)
      const gate: SkillGate = {
        name: skillLoaderName,
        admits: (candidate) => {
          const approved = current().approved.find(skill => skill.name === candidate.name)
          if (approved !== undefined) {
            return candidate.provider === approvedSkillProvider && candidate.locator === approved.sha256
          }
          return !current().withheld.includes(candidate.name)
        },
      }
      return gate
    })
    yield service.onChange(() => {
      view = undefined
      for (const control of controls) control.invalidate()
    })
    yield ctx.skills.registerProvider(() => approvedSkillSource(current))
  }, 'workforce.skill-loader')
}
