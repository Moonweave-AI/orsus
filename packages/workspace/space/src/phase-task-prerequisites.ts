/** Explicit phase prerequisites for task evidence and project progression. @module orsus-space/phase-task-prerequisites */
import type { StructuredPlan } from './workstreams.ts'

/** Required mapped contributions and formal milestone acceptances of one prerequisite phase. */
export interface PhaseTaskEvidencePrerequisite {
  readonly phaseId: string
  readonly taskIds: readonly string[]
  readonly milestoneIds: readonly string[]
}

/**
 * Resolve declared ancestor phases from explicit task ownership or the generated verification's milestone.
 * Contribution to a collective milestone never assigns a business task to that milestone's execution phase.
 * An empty task mapping remains explicit so consumers cannot treat it as accepted evidence.
 * @param plan - Authorized formal plan version.
 * @param taskId - Task whose prerequisite contributions are needed.
 * @param milestoneId - Exact generated verification's milestone, when supplied by its owner.
 * @returns Deduplicated prerequisites in phase identity order, without inferred task ordering.
 */
export function phaseTaskEvidencePrerequisites(plan: StructuredPlan, taskId: string,
  milestoneId?: string): readonly PhaseTaskEvidencePrerequisite[] {
  const ownedPhase = milestoneId === undefined ? undefined : plan.milestones.find(milestone => milestone.id === milestoneId)?.phaseId
  const targets = plan.phases.filter(phase => milestoneId === undefined ? phase.taskIds.includes(taskId) : phase.id === ownedPhase)
  const pending = targets.flatMap(phase => phase.dependsOn), visited = new Set<string>()
  const result: PhaseTaskEvidencePrerequisite[] = []
  while (pending.length > 0) {
    const phaseId = pending.pop()
    if (phaseId === undefined || visited.has(phaseId)) continue
    visited.add(phaseId)
    const phase = plan.phases.find(item => item.id === phaseId)
    if (phase === undefined) { result.push({ phaseId, taskIds: [], milestoneIds: [] }); continue }
    pending.push(...phase.dependsOn)
    const milestones = plan.milestones.filter(item => item.phaseId === phaseId
      && (item.taskIds.length > 0 || phase.taskIds.length > 0))
    result.push({ phaseId, milestoneIds: milestones.map(item => item.id), taskIds: [...new Set(milestones.length === 0
      ? phase.taskIds : milestones.flatMap(item => item.taskIds.length > 0 ? item.taskIds : phase.taskIds))] })
  }
  return result.sort((left, right) => left.phaseId.localeCompare(right.phaseId))
}
