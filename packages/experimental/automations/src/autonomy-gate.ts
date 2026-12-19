/**
 * Asks `ctx.autonomy` whether an external action may run. A missing service denies the action.
 * @module @moonweaveai/orsus-experimental-automations/autonomy-gate
 */

import type { ExternalAction } from './types.ts'

/** What the engine knows about one external action when it asks for a decision. */
export interface ExternalAutonomyRequest {
  readonly authorizer: string
  readonly action: ExternalAction
  readonly trust: 'verified' | 'internal' | 'untrusted'
  /** The stored digest still matches and was approved by the authorizer. */
  readonly standingApproval: boolean
  /** An inbox approval for this exact pending action was just accepted. */
  readonly freshApproval: boolean
}

/** Decision the engine follows before it dispatches an external action. */
export interface ExternalAutonomyDecision {
  readonly outcome: 'allow' | 'approval' | 'deny'
  readonly detail?: string | undefined
}

/** Policy the engine consults for every external action. */
export interface ExternalAutonomy {
  /**
   * Decide whether the action may run, must wait for approval, or is denied.
   * @param request - the authorizer, the action, and the approvals already on record.
   * @returns the decision.
   */
  decide(request: ExternalAutonomyRequest): ExternalAutonomyDecision | Promise<ExternalAutonomyDecision>
}

/** Autonomy level a charter can grant. */
type Level = 0 | 1 | 2 | 3 | 4

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function levelOf(value: unknown): Level | undefined {
  if (value === 0 || value === 1 || value === 2 || value === 3 || value === 4) return value
  return undefined
}

function actionClassOf(action: ExternalAction): 'read' | 'external-send' {
  if (action.kind === 'http' && action.method === 'GET') return 'read'
  return 'external-send'
}

function authorizerLevel(residents: unknown, authorizer: string, actionClass: 'read' | 'external-send'): Level | undefined {
  if (!isRecord(residents) || typeof residents.get !== 'function') return undefined
  let view: unknown
  try {
    view = Reflect.apply(residents.get, residents, [authorizer])
  } catch (error: unknown) {
    void error
    return undefined
  }
  if (!isRecord(view) || !isRecord(view.charter) || !isRecord(view.charter.autonomy)) return undefined
  return levelOf(view.charter.autonomy[actionClass])
}

function parseDecision(value: unknown): ExternalAutonomyDecision {
  if (!isRecord(value)) return { outcome: 'deny', detail: 'ctx.autonomy returned no decision' }
  const outcome = value.outcome
  if (outcome !== 'allow' && outcome !== 'approval' && outcome !== 'deny') {
    return { outcome: 'deny', detail: 'ctx.autonomy returned no decision' }
  }
  return typeof value.detail === 'string' ? { outcome, detail: value.detail } : { outcome }
}

/**
 * Build the policy the plugin installs. It classifies each external automation action from structured fields,
 * calls `decideExternal` on `ctx.autonomy`, and reads the matching authorizer charter level when `ctx.residents` knows it.
 * @param autonomy - reads the current `ctx.autonomy` value.
 * @param residents - reads the current `ctx.residents` value.
 * @returns the policy.
 */
export function createAutomationAutonomy(autonomy: () => unknown, residents: () => unknown): ExternalAutonomy {
  return {
    async decide(request) {
      const service = autonomy()
      if (!isRecord(service) || typeof service.decideExternal !== 'function') {
        return { outcome: 'deny', detail: 'ctx.autonomy is not available' }
      }
      const actionClass = actionClassOf(request.action)
      const decide = service.decideExternal
      const result: unknown = await decide.call(service, {
        actionClass,
        trust: request.trust,
        standingApproval: request.standingApproval,
        freshApproval: request.freshApproval,
        authorizerLevel: authorizerLevel(residents(), request.authorizer, actionClass),
      })
      return parseDecision(result)
    },
  }
}
