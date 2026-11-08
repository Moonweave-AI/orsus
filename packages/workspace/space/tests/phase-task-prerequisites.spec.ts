/** Phase evidence follows only the formal plan's declared DAG and task mappings. */
import { expect, it } from 'vitest'
import { structuredPlan } from '../src/workstreams.ts'
import { phaseTaskEvidencePrerequisites } from '../src/phase-task-prerequisites.ts'

it('resolves mapped ancestor contributions without adding unrelated tasks or repeating shared ancestors', () => {
  const plan = structuredPlan.parse({ goal: 'Close reviewed research', phases: [
    { id: 'source', title: 'Source', taskIds: ['source-task', 'other-source-task'] },
    { id: 'check', title: 'Check', taskIds: ['check-task'], dependsOn: ['source'] },
    { id: 'close', title: 'Close', taskIds: ['close-task'], dependsOn: ['check', 'source'] },
    { id: 'unrelated', title: 'Unrelated', taskIds: ['unrelated-task'] },
  ], milestones: [
    { id: 'source-accepted', title: 'Source accepted', phaseId: 'source', taskIds: ['source-task'] },
    { id: 'check-accepted', title: 'Check accepted', phaseId: 'check' },
  ] })
  expect(phaseTaskEvidencePrerequisites(plan, 'close-task')).toEqual([
    { phaseId: 'check', taskIds: ['check-task'], milestoneIds: ['check-accepted'] },
    { phaseId: 'source', taskIds: ['source-task'], milestoneIds: ['source-accepted'] },
  ])
  expect(phaseTaskEvidencePrerequisites(plan, 'generated-check', 'check-accepted')).toEqual([
    { phaseId: 'source', taskIds: ['source-task'], milestoneIds: ['source-accepted'] },
  ])
  expect(phaseTaskEvidencePrerequisites(plan, 'unrelated-task')).toEqual([])
})

it('retains an unmapped prerequisite phase without inventing contributions from another phase', () => {
  const plan = structuredPlan.parse({ goal: 'Require explicit stage evidence', phases: [
    { id: 'unmapped', title: 'Unmapped prerequisite' },
    { id: 'close', title: 'Close', taskIds: ['close-task'], dependsOn: ['unmapped'] },
  ] })
  expect(phaseTaskEvidencePrerequisites(plan, 'close-task')).toEqual([
    { phaseId: 'unmapped', taskIds: [], milestoneIds: [] },
  ])
})

it('does not assign an earlier contributor to a collective milestone execution phase', () => {
  const plan = structuredPlan.parse({ goal: 'Verify contributions from separate phases', phases: [
    { id: 'analysis', title: 'Analyze', taskIds: ['analysis-task'] },
    { id: 'delivery', title: 'Deliver', taskIds: ['delivery-task'], dependsOn: ['analysis'] },
  ], milestones: [{ id: 'verified', title: 'Collective delivery verified', phaseId: 'delivery',
    taskIds: ['analysis-task', 'delivery-task', 'contributor-without-phase'] }] })
  expect(phaseTaskEvidencePrerequisites(plan, 'analysis-task')).toEqual([])
  expect(phaseTaskEvidencePrerequisites(plan, 'contributor-without-phase')).toEqual([])
  expect(phaseTaskEvidencePrerequisites(plan, 'delivery-task')).toEqual([
    { phaseId: 'analysis', taskIds: ['analysis-task'], milestoneIds: [] },
  ])
  expect(phaseTaskEvidencePrerequisites(plan, 'generated-verification', 'verified')).toEqual([
    { phaseId: 'analysis', taskIds: ['analysis-task'], milestoneIds: [] },
  ])
})
