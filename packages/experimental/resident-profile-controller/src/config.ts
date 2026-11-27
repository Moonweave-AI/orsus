/**
 * Deployment settings of directly created agents.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/src/config
 */

import z from '@moonweaveai/schemastery'
import { AUTONOMY_CAPS, type ActionClass, type AutonomyLevel } from '@moonweaveai/dsh-experimental-resident'

/** Charter values a direct creation takes from the deployment; no Remote request can set them. */
export interface AgentDefaults {
  /** Agent preset of every directly created agent, and of the plugin catalog. */
  readonly presetId: string
  /**
   * Autonomy limits of a new agent. A `write` plugin permission runs without a prompt only where the limit of the
   * tool's action class allows it.
   */
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  /** Daily model cost limit of a new agent in US dollars. */
  readonly dailyCostLimitUsd: number
  /** Monthly ledger limit as a multiple of the daily limit. */
  readonly monthlyDays: number
  /** Breaker window limit as a fraction of the daily limit. */
  readonly breakerDailyFraction: number
  /** Preset modules every plugin selection mounts without offering them as plugins. */
  readonly supportPlugins: string[]
}

/** Plugin configuration. */
export interface Config {
  readonly agentDefaults: AgentDefaults
}

const DEFAULT_AUTONOMY: Readonly<Record<ActionClass, AutonomyLevel>> = {
  'read': 4, 'write-domain': 4, 'task': 4, 'message-agent': 2, 'message-human': 2,
  'external-send': 2, 'merge-deploy': 2, 'spend': 0, 'workforce': 0,
}

const level = (action: ActionClass): z<AutonomyLevel> => z.union(
  [0, 1, 2, 3, 4].filter((value): value is AutonomyLevel => value <= (AUTONOMY_CAPS[action] ?? 4)).map(value => z.const(value)),
).default(DEFAULT_AUTONOMY[action])

/** Configuration input; every field has a default. */
export interface ConfigInput {
  /** Deployment values of new agents; omitted fields take their documented defaults. */
  readonly agentDefaults?: Partial<AgentDefaults>
}

/** Validated plugin configuration. */
export const Config: z<ConfigInput, Config> = z.object({
  agentDefaults: z.object({
    presetId: z.string().default('resident'),
    autonomy: z.object({
      'read': level('read'), 'write-domain': level('write-domain'), 'task': level('task'),
      'message-agent': level('message-agent'), 'message-human': level('message-human'),
      'external-send': level('external-send'), 'merge-deploy': level('merge-deploy'),
      'spend': level('spend'), 'workforce': level('workforce'),
    }),
    dailyCostLimitUsd: z.number().min(0).default(5),
    monthlyDays: z.natural().min(1).max(366).default(30),
    breakerDailyFraction: z.number().min(0.01).max(1).default(0.5),
    supportPlugins: z.array(z.string()).default(['@moonweaveai/dsh-skill-filesystem']),
  }),
})
