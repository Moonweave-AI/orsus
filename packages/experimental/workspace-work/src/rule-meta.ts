/**
 * The work domain's `rule_meta` table: the owner, instruction, and schedule or event text that an engine rule does
 * not hold. The engine alone stores rules and runs.
 * @module @moonweaveai/orsus-experimental-workspace-work/rule-meta
 */

import { scopedKey, scopedTxTable } from '@moonweaveai/orsus-storage-domain'
import type { WorkDomain } from './kernel.ts'
import type { RuleMetaRecord } from './schema.ts'

/** Identity of the engine rule a row belongs to. */
export interface RuleMetaOwner {
  readonly id: string
  /** Space the rule belongs to. */
  readonly scopePage: string
}

/** Access to the stored text of engine rules. */
export interface RuleMetaStore {
  /**
   * Read the row of a rule.
   * @param rule - engine rule.
   * @returns the stored row, or undefined when the rule has none.
   */
  readonly of: (rule: RuleMetaOwner) => RuleMetaRecord | undefined
  /**
   * Replace the row of a rule.
   * @param rule - engine rule.
   * @param meta - text to store.
   */
  readonly save: (rule: RuleMetaOwner, meta: Omit<RuleMetaRecord, 'id' | 'spaceId' | 'rev'>) => Promise<void>
  /**
   * Remove the row of a rule that no longer exists.
   * @param rule - removed engine rule.
   */
  readonly forget: (rule: RuleMetaOwner) => Promise<void>
}

/**
 * Open the stored text of engine rules.
 * @param domain - open work domain.
 * @returns the reader and writer of `rule_meta`.
 */
export function ruleMetaStore(domain: WorkDomain): RuleMetaStore {
  const of: RuleMetaStore['of'] = rule => domain.table('rule_meta').get(scopedKey(rule.scopePage, rule.id))
  return {
    of,
    save: (rule, meta) => {
      const rev = (of(rule)?.rev ?? 0) + 1
      return domain.transaction((tx) => {
        scopedTxTable(tx.table('rule_meta'), rule.scopePage).put(rule.id, { ...meta, id: rule.id, spaceId: rule.scopePage, rev })
      })
    },
    forget: rule => domain.transaction((tx) => { scopedTxTable(tx.table('rule_meta'), rule.scopePage).delete(rule.id) }),
  }
}
