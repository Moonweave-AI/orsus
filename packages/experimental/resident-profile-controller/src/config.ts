/**
 * Deployment settings of directly created agents.
 * @module @moonweaveai/orsus-experimental-resident-profile-controller/src/config
 */

import type { Volatile } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { AgentStateLimits } from './agent-state.ts'
import {
  AUTONOMY_CAPS, AUTONOMY_VECTORS, AUTONOMY_VECTOR_NAMES, type ActionClass, type AutonomyLevel, type AutonomyVectorName,
} from '@moonweaveai/orsus-experimental-resident'

/** A complete autonomy matrix, or the name of a vector over every action class. */
export type AutonomySetting = AutonomyVectorName | Readonly<Record<ActionClass, AutonomyLevel>>

/**
 * Charter values a direct creation takes from the deployment; no Remote request can set them. An agent creator never
 * hands out more than it holds: the new agent's autonomy is capped per class at the creator's, and its daily cost
 * limit at what remains of the creator's after the agents it already created.
 */
export interface AgentDefaults {
  /** Agent preset of every directly created agent, and of the plugin catalog. */
  readonly presetId: string
  /**
   * Autonomy limits of a new agent: a vector name or a complete matrix. A `write` plugin permission runs without a
   * prompt only where the limit of the tool's action class allows it. Settings edits it without a restart; read it
   * with {@link currentAutonomy} at each use.
   */
  readonly autonomy: Volatile<AutonomySetting>
  /** Daily model cost limit of a new agent in US dollars. */
  readonly dailyCostLimitUsd: number
  /** Monthly ledger limit as a multiple of the daily limit. */
  readonly monthlyDays: number
  /** Breaker window limit as a fraction of the daily limit. */
  readonly breakerDailyFraction: number
  /** Preset modules every plugin selection mounts without offering them as plugins. */
  readonly supportPlugins: string[]
  /** Most unarchived agents one agent may have created; an agent creator beyond it is refused. */
  readonly maxAgentsPerCreator: number
}

/** Plugin configuration. */
export interface Config {
  /** Limits, autonomy, and support plugins a new agent takes until its charter overrides them. */
  readonly agentDefaults: AgentDefaults
  /** Time limits of the shared agent state. */
  readonly agentStates: AgentStateLimits
  /** Limits of agents that work on their own. */
  readonly worksAlone: {
    /** Shortest time between two looks that changes in the Space start for one agent. */
    readonly eventGapMinutes: number
  }
}

const DEFAULT_AUTONOMY: Readonly<Record<ActionClass, AutonomyLevel>> = {
  'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 4, 'message-human': 2,
  'external-send': 2, 'merge-deploy': 2, 'spend': 0, 'workforce': 2,
}

const level = (action: ActionClass): z<AutonomyLevel> => z.union(
  [0, 1, 2, 3, 4].filter((value): value is AutonomyLevel => value <= (AUTONOMY_CAPS[action] ?? 4)).map(value => z.const(value)),
).default(DEFAULT_AUTONOMY[action])

/**
 * Read the autonomy matrix new agents take now.
 * @param defaults - validated deployment defaults.
 * @returns a fresh complete matrix.
 */
export function currentAutonomy(defaults: AgentDefaults): Record<ActionClass, AutonomyLevel> {
  const setting = defaults.autonomy.get()
  return { ...typeof setting === 'string' ? AUTONOMY_VECTORS[setting] : setting }
}

/** Configuration input; every field has a default. */
export interface ConfigInput {
  /** Deployment values of new agents; omitted fields take their documented defaults. */
  readonly agentDefaults?: Partial<Omit<AgentDefaults, 'autonomy'>> & { readonly autonomy?: AutonomySetting }
  /** Time limits of the shared agent state. */
  readonly agentStates?: Partial<AgentStateLimits>
  /** Limits of agents that work on their own. */
  readonly worksAlone?: { readonly eventGapMinutes?: number }
}

/** Validated plugin configuration. */
export const Config: z<ConfigInput, Config> = z.object({
  agentDefaults: z.object({
    presetId: z.string().default('resident'),
    autonomy: z.union([
      ...AUTONOMY_VECTOR_NAMES.map(name => z.const(name)),
      z.object({
        'read': level('read'), 'write-domain': level('write-domain'), 'task': level('task'),
        'message-agent': level('message-agent'), 'message-human': level('message-human'),
        'external-send': level('external-send'), 'merge-deploy': level('merge-deploy'),
        'spend': level('spend'), 'workforce': level('workforce'),
      }),
    ]).default(DEFAULT_AUTONOMY).volatile(),
    dailyCostLimitUsd: z.number().min(0).default(5),
    monthlyDays: z.natural().min(1).max(366).default(30),
    breakerDailyFraction: z.number().min(0.01).max(1).default(0.5),
    supportPlugins: z.array(z.string()).default([
      '@moonweaveai/orsus-skill-filesystem',
      '@moonweaveai/orsus-agent-instructions',
      '@moonweaveai/orsus-time-context',
      '@moonweaveai/orsus-tool-jobs',
      '@moonweaveai/orsus-compaction-basic',
      '@moonweaveai/orsus-compaction-tool-result-pruner',
      '@moonweaveai/orsus-workflow-ptc',
    ]),
    maxAgentsPerCreator: z.natural().min(1).default(5),
  }),
  worksAlone: z.object({ eventGapMinutes: z.natural().min(1).default(10) }),
  agentStates: z.object({
    quietRunLimitMs: z.natural().min(1000).default(30 * 60_000),
    failedShownMs: z.natural().min(0).default(15 * 60_000),
    shownTextChars: z.natural().min(1).default(200),
  }),
})
