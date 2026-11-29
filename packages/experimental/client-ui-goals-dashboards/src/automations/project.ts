/** Project stored rules and runs into the editor's wire records. Inbox item ids are omitted. */

import type { AutomationRule, AutomationRuleView, AutomationRun } from '@moonweaveai/dsh-experimental-automations/types'
import { draftFromRule } from './draft-from-rule.ts'
import type { AutomationCard, RunCard } from './types.ts'

/**
 * Project one rule for the page.
 * @param rule - stored or adapted rule.
 * @param scopeTitle - current title of the scope page.
 * @param authorizerActive - whether the authorizer can write the scope page now.
 * @returns the card, including a draft whose external approval flag is clear.
 */
export function toCard(rule: AutomationRuleView, scopeTitle: string, authorizerActive: boolean): AutomationCard {
  return {
    id: rule.id,
    name: rule.name,
    scopePage: rule.scopePage,
    scopeTitle,
    authorizer: rule.authorizer,
    authorizerActive,
    enabled: rule.enabled,
    revision: rule.revision,
    origin: rule.origin.kind,
    updatedAt: rule.updatedAt,
    externalApproved: rule.externalApproval !== undefined,
    draft: draftFromRule(rule),
  }
}

/**
 * Mark a stored rule as native after create or update. The engine returns the rule without an origin.
 * @param rule - stored rule.
 * @returns the same rule with a native origin.
 */
export function asNative(rule: AutomationRule): AutomationRuleView {
  return { ...rule, origin: { kind: 'native' } }
}

/**
 * Project one run. The inbox item id is left out.
 * @param run - stored run.
 * @returns the card.
 */
export function toRun(run: AutomationRun): RunCard {
  return {
    id: run.id,
    outcome: run.outcome,
    startedAt: run.startedAt,
    ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
    ...(run.reason === undefined ? {} : { reason: run.reason }),
    ...(run.manualBy === undefined ? {} : { manualBy: run.manualBy }),
    receipts: run.receipts.map(receipt => ({
      index: receipt.index,
      kind: receipt.kind,
      status: receipt.status,
      ...(receipt.detail === undefined ? {} : { detail: receipt.detail }),
      ...(receipt.durationMs === undefined ? {} : { durationMs: receipt.durationMs }),
      ...(receipt.sessionId === undefined ? {} : { sessionId: receipt.sessionId }),
    })),
  }
}
