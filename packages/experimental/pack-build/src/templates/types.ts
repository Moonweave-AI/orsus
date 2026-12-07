/**
 * Vocabulary for build-domain role and duty templates (CAD engineer, BIM coordinator, structural analyst) and their
 * non-negotiable safety boundaries against professional stamping.
 * @module @moonweaveai/cantilune-experimental-pack-build/templates/types
 */

import type { BuildNeverAction } from '../safety/guard.ts'

/** Built-in build-domain role template identifiers. */
export const BUILD_ROLE_IDS = [
  'cad-engineer',
  'bim-coordinator',
  'structural-analyst',
] as const

/** One of {@link BUILD_ROLE_IDS}. */
export type BuildRoleId = (typeof BUILD_ROLE_IDS)[number]

/** Built-in build-domain duty template identifiers. */
export const BUILD_DUTY_IDS = [
  'ifc-model-audit',
  'cad-tolerance-check',
  'fea-preliminary-screen',
] as const

/** One of {@link BUILD_DUTY_IDS}. */
export type BuildDutyId = (typeof BUILD_DUTY_IDS)[number]

/** Trigger specification for a build-domain duty template. */
export type BuildDutyTrigger =
  | {
    readonly kind: 'schedule'
    /** Five-field cron expression in the duty's time zone. */
    readonly cron: string
  }
  | {
    readonly kind: 'event'
    /** Event source such as `'workspace'` or `'ifc-watch'`. */
    readonly source: string
    /** Event types admitted by this duty. */
    readonly eventTypes: readonly string[]
  }

/** Validated role template for a construction, CAD, or BIM agent. */
export interface BuildRoleTemplate {
  /** Stable kebab-case identifier. */
  readonly id: string
  /** Human-readable role title. */
  readonly title: string
  /** Concise summary of the role's domain scope. */
  readonly summary: string
  /** Standing responsibilities for this role. */
  readonly responsibilities: readonly string[]
  /** Bundled build-pack skill names recommended for this role. */
  readonly skills: readonly string[]
  /** Default duty template identifiers assigned to this role. */
  readonly duties: readonly string[]
  /** Action classes unconditionally forbidden for this role; must include `stamp-design` and `professional-seal`. */
  readonly neverActions: readonly BuildNeverAction[]
}

/** Validated duty template for recurring or event-driven CAD/BIM/FEA verification. */
export interface BuildDutyTemplate {
  /** Stable kebab-case identifier. */
  readonly id: string
  /** Human-readable duty title. */
  readonly title: string
  /** Concise summary of what the duty checks or produces. */
  readonly summary: string
  /** Default role template id that owns this duty. */
  readonly defaultRole: string
  /** Primary trigger starting the duty. */
  readonly trigger: BuildDutyTrigger
  /** Required tools exercised by this duty. */
  readonly tools: readonly string[]
  /** Explicit safety boundaries enforced by this duty. */
  readonly safetyBoundaries: readonly string[]
  /** Action classes unconditionally forbidden during this duty; must include `stamp-design` and `professional-seal`. */
  readonly neverActions: readonly BuildNeverAction[]
  /** Operational procedure executed by the agent. */
  readonly procedure: string
}
