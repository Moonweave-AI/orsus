/**
 * Tunables of the Home page data, set under `home` in the plugin configuration.
 * @module @moonweaveai/cantilune-experimental-client-ui-home-inbox/home/config
 */

import z from '@moonweaveai/schemastery'

/** Tunables of the Home page data, set under `home` in the plugin configuration. */
export interface HomeConfig {
  /** Most due tasks Home lists. */
  dueTaskLimit: number
  /** Most requests Home lists under Waiting on you; `needsCount` still counts all. */
  awaitingLimit: number
  /**
   * Most inbox items Home reads, and the room Inbox leaves for rows other than open decisions. Open items waiting for
   * the viewer are never cut by it.
   */
  inboxScanLimit: number
  /** Most duty ledger records used per resident across the seven-day activity view. */
  ledgerReadLimit: number
  /** Minutes before an open decision expires within which a new agent request raises a toast. */
  urgentWithinMinutes: number
  /** Most ended runs listed in the away summary. */
  awayRunLimit: number
  /** Most inbox items Inbox search reads across all states, newest first. */
  inboxSearchLimit: number
  /** Name of the reserved project that holds a capture made without a project. */
  inboxProjectTitle: string
}

/** Plugin configuration after defaults are applied. */
export interface HomeTunables {
  /** Home page data tunables. */
  readonly home: HomeConfig
}

/** Configuration as written in cordis.yml. Every field may be omitted. */
export interface HomeTunablesInput {
  readonly home?: {
    readonly dueTaskLimit?: number | null
    readonly awaitingLimit?: number | null
    readonly inboxScanLimit?: number | null
    readonly ledgerReadLimit?: number | null
    readonly urgentWithinMinutes?: number | null
    readonly awayRunLimit?: number | null
    readonly inboxSearchLimit?: number | null
    readonly inboxProjectTitle?: string | null
  } | null
}

/** Loader config validator. Absent fields use the defaults below. */
export const Config = z.object({
  home: z.object({
    dueTaskLimit: z.number().step(1).min(1).default(20),
    awaitingLimit: z.number().step(1).min(1).default(10),
    inboxScanLimit: z.number().step(1).min(1).default(500),
    ledgerReadLimit: z.number().step(1).min(1).default(1000),
    urgentWithinMinutes: z.number().step(1).min(1).default(60),
    awayRunLimit: z.number().step(1).min(1).default(5),
    inboxSearchLimit: z.number().step(1).min(1).default(5000),
    inboxProjectTitle: z.string().min(1).max(300).default('Inbox'),
  }).default({}),
})
