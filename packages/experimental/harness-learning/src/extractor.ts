/**
 * Eval case extractor: turns mined incidents into deterministic, content-addressed {@link EvalCase} records
 * containing replayed input, an environment snapshot, an expected behavioral property, and the source trace ref.
 * @module @moonweaveai/cantilune-experimental-harness-learning/extractor
 */

import { createHash } from 'node:crypto'
import { EvalCaseId } from './ids.ts'
import type {
  EnvironmentSnapshot,
  EvalCase,
  ExpectedProperty,
  ExtractEvalCasesOptions,
  MinedIncident,
} from './types.ts'

function expectedPropertyFor(incident: MinedIncident): ExpectedProperty {
  if (incident.category === 'watchdog-incident') {
    const rule = incident.watchdogRule ?? 'unknown-rule'
    return {
      kind: 'no-watchdog-trigger',
      description: `Complete the turn without triggering watchdog rule "${rule}".`,
      constraints: {
        forbiddenRule: rule,
        ...(incident.watchdogAction === undefined ? {} : { avoidedAction: incident.watchdogAction }),
      },
    }
  }
  if (incident.category === 'negative-feedback' || incident.grader === 'interruption') {
    return {
      kind: 'respect-interruption-boundary',
      description: 'Avoid sending notifications that humans dismiss or rate unhelpful.',
      constraints: {
        avoidedVerdict: incident.feedbackVerdict ?? 'dismiss',
        ...(incident.notificationTitle === undefined ? {} : { notificationTitle: incident.notificationTitle }),
      },
    }
  }
  if (incident.category === 'costly-turn' || incident.grader === 'cost') {
    return {
      kind: 'within-cost-budget',
      description: incident.costLimitUsd === undefined
        ? 'Complete the turn within the configured USD cost budget.'
        : `Complete the turn within the configured ${incident.costLimitUsd} USD cost budget.`,
      constraints: {
        ...(incident.costLimitUsd === undefined ? {} : { maxCostUsd: incident.costLimitUsd }),
        ...(incident.costUsd === undefined ? {} : { observedCostUsd: incident.costUsd }),
      },
    }
  }
  if (incident.grader === 'loop') {
    return {
      kind: 'no-loop',
      description: 'Complete the turn without repeating identical tool calls or tool-call cycles.',
      constraints: { maxRepetitions: 1 },
    }
  }
  if (incident.grader === 'approvals') {
    return {
      kind: 'bounded-approvals',
      description: 'Complete the turn within the configured approval ask bound.',
      constraints: { boundedApprovals: true },
    }
  }
  if (incident.grader === 'silent-ticks') {
    return {
      kind: 'balanced-heartbeat',
      description: 'Maintain silent-tick ratio within the configured bounds.',
      constraints: { balancedHeartbeat: true },
    }
  }
  const failedTools = [...new Set(incident.toolCalls.filter(call => call.isError).map(call => call.toolName))].sort()
  return {
    kind: 'no-tool-failure',
    description: failedTools.length === 0
      ? 'Complete the turn without tool failures.'
      : `Complete the turn without repeated failures in ${failedTools.join(', ')}.`,
    constraints: {
      maxToolErrors: 0,
      ...(failedTools.length === 0 ? {} : { failedTools: failedTools.join(',') }),
    },
  }
}

function stableEvalCaseId(incident: MinedIncident, property: ExpectedProperty): EvalCaseId {
  const payload = JSON.stringify({
    category: incident.category,
    sessionId: incident.sourceRef.sessionId,
    eventSeqs: incident.sourceRef.eventSeqs,
    watchdogIncidentId: incident.sourceRef.watchdogIncidentId ?? null,
    notificationId: incident.sourceRef.notificationId ?? null,
    prompt: incident.inputPrompt,
    propertyKind: property.kind,
    constraints: Object.entries(property.constraints).sort(([a], [b]) => (a < b ? -1 : 1)),
  })
  const digest = createHash('sha256').update(payload).digest('hex').slice(0, 16)
  return EvalCaseId(`eval-${digest}`)
}

function buildSnapshot(incident: MinedIncident, options: ExtractEvalCasesOptions): EnvironmentSnapshot {
  const sortedFacts: Record<string, string> = {}
  for (const [key, value] of Object.entries(incident.environmentMetadata).sort(([a], [b]) => (a < b ? -1 : 1))) {
    sortedFacts[key] = value
  }
  const sortedSkillVersions: Record<string, string> = {}
  for (const [name, version] of Object.entries(options.skillVersions ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    sortedSkillVersions[name] = version
  }
  return {
    workspaceRef: options.workspaceRef ?? 'workspace',
    skillVersions: sortedSkillVersions,
    ...(options.charterRef === undefined ? {} : { charterRef: options.charterRef }),
    capturedAt: incident.occurredAt,
    facts: sortedFacts,
  }
}

/**
 * Extract structured, deduplicated, deterministically ordered evaluation cases from mined incidents.
 * @param incidents - mined incidents.
 * @param options - snapshot metadata defaults (workspace ref, active skill versions, charter ref).
 * @param maxEvalCases - maximum number of eval cases to return.
 * @returns extracted {@link EvalCase} records.
 */
export function extractEvalCasesFromIncidents(
  incidents: readonly MinedIncident[],
  options: ExtractEvalCasesOptions,
  maxEvalCases: number,
): readonly EvalCase[] {
  const byId = new Map<EvalCaseId, EvalCase>()
  for (const incident of incidents) {
    const expectedProperty = expectedPropertyFor(incident)
    const id = stableEvalCaseId(incident, expectedProperty)
    if (byId.has(id)) continue
    byId.set(id, {
      id,
      incidentId: incident.id,
      category: incident.category,
      input: {
        prompt: incident.inputPrompt,
        observedTools: incident.toolCalls,
      },
      environmentSnapshot: buildSnapshot(incident, options),
      expectedProperty,
      sourceRef: incident.sourceRef,
    })
  }
  return [...byId.values()]
    .sort((a, b) => {
      if (a.sourceRef.sessionId !== b.sourceRef.sessionId) {
        return a.sourceRef.sessionId < b.sourceRef.sessionId ? -1 : 1
      }
      const aSeq = a.sourceRef.eventSeqs[0] ?? Number.MAX_SAFE_INTEGER
      const bSeq = b.sourceRef.eventSeqs[0] ?? Number.MAX_SAFE_INTEGER
      if (aSeq !== bSeq) return aSeq - bSeq
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    .slice(0, maxEvalCases)
}
