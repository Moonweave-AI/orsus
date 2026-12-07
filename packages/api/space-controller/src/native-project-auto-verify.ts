/** Current authorization and accepted evidence for bounded automatic project verification. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { SpaceStateError, currentRunArtifacts } from '@moonweaveai/cantilune-space'
import { intersectPreset } from './gates.ts'

export { automaticVerificationRecord, type NativeAutoVerificationState } from './automatic-state.ts'

/** Exact source cohort and current authority for generated verification work only. */
export interface AutomaticVerificationSource {
  readonly authorizer: string
  readonly toolPreset: string
  readonly taskIds: readonly string[]
  readonly readablePageIds: readonly string[]
  readonly sourceDigest: string
  readonly sourceDigests: Readonly<Record<string, string>>
  readonly sourceStartedAt: readonly string[]
  readonly planVersion: number
  readonly reviewerAgentId: string
  readonly deliveryAgentId: string
}

/**
 * Resolve persisted execution authority without granting or dispatching original business tasks.
 * Discovery carries no authority; every source, task, project and candidate is checked for the retained authorizer.
 * @param ctx - native ledger and current permission presets.
 * @param projectId - logical project selected by a domain change or startup scan.
 * @param generatedIds - retained verification tasks excluded from the original business cohort.
 * @returns exact accepted cohort and two current independent verification members.
 */
export function automaticVerificationSource(ctx: Context, projectId: string,
  generatedIds: ReadonlySet<string>): AutomaticVerificationSource {
  const registry = ctx.spaceRegistry, page = registry.getPage(projectId)
  if (page?.lifecycle !== 'active' || page.organizationRole !== 'project' || page.project?.status !== 'active') {
    throw new SpaceStateError('page/forbidden', 'The project is unavailable or archived.')
  }
  const discovery = registry.snapshot(page.spaceId)
  const ids = discovery.projects.find(project => project.projectId === projectId)?.taskIds
    .filter(id => !generatedIds.has(id)).slice().sort() ?? []
  if (ids.length === 0) throw new SpaceStateError('forbidden', 'Automatic verification requires accepted business tasks.')
  const runs = ids.flatMap((id) => {
    const meta = discovery.taskMeta.find(item => item.pageId === id)
    if (meta?.acceptedRunId == null || meta.acceptedAt === null || registry.getPage(id)?.status !== 'done') return []
    const run = registry.getRun(meta.acceptedRunId)
    if (run.taskPageId !== id || run.spaceId !== page.spaceId || run.endedAt === null || run.artifacts.length === 0
      || !discovery.acceptances.some(item => item.runId === run.id)) {
      throw new SpaceStateError('forbidden', 'Accepted business tasks require retained independent acceptance and candidate evidence.')
    }
    return [run]
  })
  if (runs.length === 0) {
    throw new SpaceStateError('forbidden', 'Automatic verification requires retained independent acceptance of business evidence.')
  }
  const sources = runs.map(run => ({ run, work: registry.getRunWorkSet(run.id) }))
  const first = sources[0]
  if (first === undefined || first.work.authorizedBy === null) {
    throw new SpaceStateError('page/forbidden', 'The accepted business task authorizer is unavailable.')
  }
  const authorizer = first.work.authorizedBy
  if (sources.some(({ run, work }) => work.authorizedBy !== authorizer || work.runId !== run.id
    || work.revision !== run.workSetRevision || work.spaceId !== page.spaceId)) {
    throw new SpaceStateError('page/forbidden', 'Accepted business tasks require one unchanged retained execution authorizer.')
  }
  registry.assertPageAction(projectId, authorizer, 'write')
  const state = authorizer === 'owner' ? discovery : registry.snapshot(page.spaceId, authorizer)
  const plan = registry.structuredPlan(projectId, authorizer)
  const active = plan.versions.find(version => version.version === plan.activeVersion)
  if (active === undefined || active.plan.acceptanceRules.length === 0) {
    throw new SpaceStateError('forbidden', 'Activate a project plan with explicit acceptance rules before automatic verification.')
  }
  const acceptedIds = new Set(runs.map(run => run.taskPageId))
  const eligibleMilestone = active.plan.milestones.some((milestone) => {
    const linked = milestone.taskIds.length > 0 ? milestone.taskIds
      : active.plan.phases.find(phase => phase.id === milestone.phaseId)?.taskIds ?? []
    return linked.length > 0 && linked.every(id => acceptedIds.has(id))
  })
  if (runs.length !== ids.length && !eligibleMilestone) {
    throw new SpaceStateError('forbidden', 'Automatic verification awaits independent acceptance of a mapped milestone or every business task.')
  }
  for (const id of ids) {
    registry.assertPageAction(id, authorizer, 'read')
    const meta = state.taskMeta.find(item => item.pageId === id)
    if (meta === undefined || !meta.objective.trim() || !meta.acceptanceCriteria.trim() || meta.expectedOutputs.length === 0) {
      throw new SpaceStateError('page/forbidden', 'Business task agreements are incomplete or no longer readable.')
    }
  }
  let toolPreset = first.work.toolPreset
  for (const { work } of sources) toolPreset = intersectPreset(ctx.permissionPresets, toolPreset, work.toolPreset)
  if (ctx.permissionPresets.resolve(toolPreset).sandbox === 'read-only'
    || registry.getSpace(page.spaceId)?.archived !== false || registry.getSpace(page.spaceId)?.settings.confirm.edit === 'confirm') {
    throw new SpaceStateError('page/forbidden', 'Current project policy does not authorize automatic verification writes.')
  }
  const readable = new Set([projectId, ...ids])
  for (const { run, work } of sources) {
    registry.assertPageAction(run.taskPageId, authorizer, 'read')
    const meta = state.taskMeta.find(item => item.pageId === run.taskPageId)
    if (meta?.acceptedRunId !== run.id || meta.acceptedAt === null || !meta.objective.trim() || !meta.acceptanceCriteria.trim()
      || meta.expectedOutputs.length === 0) throw new SpaceStateError('page/forbidden', 'Accepted business task agreements are incomplete or no longer readable.')
    for (const pin of run.inputPins) {
      if (!work.readablePageIds.includes(pin.pageId)) {
        throw new SpaceStateError('page/forbidden', 'An original business input is outside its retained execution scope.')
      }
    }
    const decision = registry.getAcceptanceDecision(run.id)
    for (const pin of [...run.inputPins, ...(decision?.reviewedInputs ?? []),
      ...currentRunArtifacts(decision?.artifacts ?? run.artifacts)]) {
      registry.assertPageAction(pin.pageId, authorizer, 'read', pin.revisionId)
      if (registry.resolveReadableRevision(pin.pageId, authorizer, pin.revisionId)?.id !== pin.revisionId) {
        throw new SpaceStateError('page/forbidden', 'An exact business source revision is no longer readable.')
      }
      readable.add(pin.pageId)
    }
    if (!meta.currentAcceptance?.current) {
      throw new SpaceStateError('page/revision-conflict', 'Accepted business evidence changed or requires independent revalidation.')
    }
    for (const artifact of currentRunArtifacts(registry.getAcceptanceDecision(run.id)?.artifacts ?? run.artifacts)) {
      const output = registry.getPage(artifact.pageId)
      if (output?.lifecycle !== 'active' || (artifact.evidence?.trim() ?? '') === '') {
        throw new SpaceStateError('page/revision-conflict', 'Selected accepted business evidence is unavailable.')
      }
    }
  }
  const candidates = state.agents.filter(member => member.status === 'active' && state.commentablePageIds.includes(member.pageId))
    .sort((left, right) => left.id.localeCompare(right.id))
  const roleIds = (roles: readonly string[]) => new Set(page.project?.agentBindings
    .filter(binding => roles.includes(binding.role.trim().toLowerCase())).map(binding => binding.agentId))
  const deliveries = roleIds(['delivery', 'verification', 'verifier', '交付', '核验', '阶段核验'])
  const reviewers = roleIds(['review', 'reviewer', 'independent review', 'independent reviewer', '审核', '审查', '验收', '独立审核'])
  const delivery = candidates.slice().sort((a, b) => Number(deliveries.has(b.id)) - Number(deliveries.has(a.id)))
    .find(member => member.mayOwnTasks
    && intersectPreset(ctx.permissionPresets, member.toolPreset, toolPreset) === member.toolPreset)
  const reviewer = candidates.slice().sort((a, b) => Number(reviewers.has(b.id)) - Number(reviewers.has(a.id)))
    .find(member => member.id !== delivery?.id)
  if (delivery === undefined || reviewer === undefined) {
    throw new SpaceStateError('self-accept', 'Automatic verification requires an authorized executor and a different active independent reviewer.')
  }
  readable.add(delivery.pageId); readable.add(reviewer.pageId)
  const sourceDigests = Object.fromEntries(sources.map(({ run, work }) => [run.taskPageId,
    createHash('sha256').update(JSON.stringify({ taskId: run.taskPageId, runId: run.id, workSetId: work.id,
      revision: work.revision, acceptance: registry.getAcceptanceDecision(run.id)?.id,
      reviewedInputs: registry.getAcceptanceDecision(run.id)?.reviewedInputs, artifacts: currentRunArtifacts(registry.getAcceptanceDecision(run.id)?.artifacts ?? run.artifacts).map(item => ({ pageId: item.pageId, revisionId: item.revisionId })) })).digest('hex')]))
  const sourceDigest = createHash('sha256').update(JSON.stringify({ projectId, planVersion: active.version, authorizer, toolPreset,
    sources: Object.entries(sourceDigests).sort(([a], [b]) => a.localeCompare(b)) })).digest('hex')
  return { authorizer, toolPreset, taskIds: ids, readablePageIds: [...readable], sourceDigest, sourceDigests,
    sourceStartedAt: runs.map(run => run.startedAt), planVersion: active.version,
    reviewerAgentId: reviewer.id, deliveryAgentId: delivery.id }
}
