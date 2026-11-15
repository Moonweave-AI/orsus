/** Deployment settings for the automation editor. */

import z from '@moonweaveai/schemastery'

/** Counts and the Space binding of the editor. */
export interface AutomationsConfig {
  /**
   * Space whose members may edit rules. Null uses the Goals `spaceId` so an existing deployment
   * keeps loading.
   */
  spaceId: string | null
  /** Most readable rules returned by one list. */
  maxListedRules: number
  /** Most runs returned for one rule. */
  maxRuns: number
  /** Most characters of one draft field. */
  maxFieldChars: number
  /** Most readable pages offered as a scope or a sample. */
  samplePageLimit: number
  /** Most actions in one draft. */
  maxActions: number
  /** Most condition rows in one draft. */
  maxConditions: number
}

/** Plugin configuration of this controller after defaults are applied. */
export interface AutomationsControllerConfig {
  /** Editor tunables. */
  readonly automations: AutomationsConfig
}

const DEFAULTS = {
  spaceId: null,
  maxListedRules: 100,
  maxRuns: 50,
  maxFieldChars: 500,
  samplePageLimit: 50,
  maxActions: 10,
  maxConditions: 20,
} as const

/**
 * Loader config validator. Omitting `automations` binds the editor to the Goals Space and the counts above.
 * A blank Space id or a count outside its range fails at load.
 */
export const Config = z.object({
  automations: z.object({
    spaceId: z.union([z.string().pattern(/^\S+$/), z.const(null)]).default(null),
    maxListedRules: z.number().step(1).min(1).max(1000).default(DEFAULTS.maxListedRules),
    maxRuns: z.number().step(1).min(1).max(500).default(DEFAULTS.maxRuns),
    maxFieldChars: z.number().step(1).min(1).max(8000).default(DEFAULTS.maxFieldChars),
    samplePageLimit: z.number().step(1).min(1).max(500).default(DEFAULTS.samplePageLimit),
    maxActions: z.number().step(1).min(1).max(50).default(DEFAULTS.maxActions),
    maxConditions: z.number().step(1).min(0).max(100).default(DEFAULTS.maxConditions),
  }).default(DEFAULTS),
})

/**
 * Resolve the Space the editor serves. An explicit string `automations.spaceId` wins. Null and an omitted id use the Goals Space.
 * @param config - plugin configuration after validation.
 * @returns the Space id.
 */
export function editorSpaceId(config: { readonly spaceId: string; readonly automations: AutomationsConfig }): string {
  const bound = config.automations.spaceId
  if (typeof bound === 'string') return bound
  return config.spaceId
}
