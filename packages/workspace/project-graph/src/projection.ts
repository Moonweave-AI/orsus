/** Rebuildable graph projection over current Space records; source content remains in Data Tree. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { brandString } from '@moonweaveai/cantilune-brand'
import { SpaceStateError, pageMutationRevision, currentRunArtifacts } from '@moonweaveai/cantilune-space'
import type SpaceRegistry from '@moonweaveai/cantilune-space'
import type { DataReference } from '@moonweaveai/cantilune-data-tree'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import type { ProjectGraphAccess, ProjectGraphEdge, ProjectGraphEdgeId, ProjectGraphEdgeKind, ProjectGraphNode, ProjectGraphNodeId, ProjectGraphNodeKind, ProjectGraphRevision } from './types.ts'

/** In-process full projection; consumers apply complete-result limits. */
export interface Projection {
  readonly nodes: ProjectGraphNode[]
  readonly edges: ProjectGraphEdge[]
  readonly revision: ProjectGraphRevision
  readonly watermarks: Record<string, string>
  readonly summary: Record<string, JsonValue>
}
/** Deterministic digest of projected metadata; document bytes are never accepted here.
* @param value - Serializable metadata.
* @returns SHA-256 digest.
*/
export const digest = (value: object): string => createHash('sha256').update(JSON.stringify(value, (_key, nested: unknown) => {
  if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) return nested
  return Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)))
})).digest('hex')
const brief = (value: string): string => value.slice(0, 180)
/** Read authoritative metadata under principal and delegated page visibility.
* @param registry - Current Space authority.
* @param access - Trusted actor and delegated scope.
* @returns Rebuilt authorized graph with source watermarks, never an atomic data snapshot.
*/
export function projectGraph(registry: SpaceRegistry, access: ProjectGraphAccess): Projection {
  const canRead = (id: string): boolean => {
    const page = registry.getPage(id)
    if (!page || access.canRead?.(id) === false || registry.resolveReadableRevision(id, access.actorId) === void 0) return false
    return page.kind !== 'task' && page.organizationRole !== 'project' || access.canReadVersion?.(id, page.headRevisionId) !== false
  }
  if (!canRead(access.projectId)) throw new SpaceStateError('page/not-found', 'The project graph is unavailable.')
  const project = registry.projectOverview(access.projectId, access.actorId, canRead)
  const snapshot = registry.snapshot(access.spaceId, access.actorId)
  const pages = new Map<string, typeof snapshot.pages[number]>(snapshot.pages.flatMap((page) => {
    if (page.lifecycle !== 'active' || !canRead(page.id)) return []
    const selected = access.selectVersion === void 0 ? page.headRevisionId : access.selectVersion(page.id)
    if (selected === void 0 || access.canReadVersion?.(page.id, selected) === false
      || registry.resolveReadableRevision(page.id, access.actorId, selected) === void 0) return []
    return [[page.id, {
      ...page,
      headRevisionId: selected,
    }]]
  }))
  if (pages.get(access.projectId)?.spaceId !== access.spaceId) throw new SpaceStateError('page/not-found', 'The project graph is unavailable.')
  const plan = registry.structuredPlan(access.projectId, access.actorId)
  const active = plan.versions.find(item => item.version === plan.activeVersion)?.plan
  const currentVerificationPages = new Set(registry.verificationTargets(access.projectId, access.actorId).map(target => target.pageId))
  const historicalPages = new Set(snapshot.taskMeta.filter(meta => meta.verificationFor?.projectId === access.projectId
    && !currentVerificationPages.has(meta.pageId)).map(meta => meta.pageId))
  for (let grew = true; grew;) {
    grew = false
    for (const page of snapshot.pages) if (page.parentId !== null && historicalPages.has(page.parentId) && !historicalPages.has(page.id)) {
      historicalPages.add(page.id); grew = true
    }
  }
  const candidates = new Map<string, ReturnType<SpaceRegistry['getTaskEvidenceCandidate']>>()
  const candidateFor = (taskId: string): ReturnType<SpaceRegistry['getTaskEvidenceCandidate']> => {
    if (!candidates.has(taskId)) {
      try { candidates.set(taskId, registry.getTaskEvidenceCandidate(taskId, access.actorId)) } catch (error) {
        // A readable task can retain evidence unavailable under this caller's exact source permissions.
        if (!(error instanceof SpaceStateError) || error.code !== 'page/forbidden' && error.code !== 'page/not-found') throw error
        candidates.set(taskId, undefined)
      }
    }
    return candidates.get(taskId)
  }
  const nodes = new Map<string, ProjectGraphNode>(), edges = new Map<string, ProjectGraphEdge>()
  const metaByPage = new Map(snapshot.taskMeta.map(item => [item.pageId, item]))
  const agentsById = new Map(snapshot.agents.map(item => [item.id, item]))
  const membersById = new Map(snapshot.members.map(item => [item.principalId, item]))
  const principalsById = new Map(snapshot.principals.map(item => [item.id, item]))
  const runsByTask = new Map<string, typeof snapshot.runs>()
  for (const run of snapshot.runs) {
    const rows = runsByTask.get(run.taskPageId) ?? []
    rows.push(run)
    runsByTask.set(run.taskPageId, rows)
  }
  const acceptancesByRun = new Map<string, typeof snapshot.acceptances>()
  for (const item of snapshot.acceptances) {
    const rows = acceptancesByRun.get(item.runId) ?? []
    rows.push(item)
    acceptancesByRun.set(item.runId, rows)
  }
  const node = (id: string, entityId: string, kind: ProjectGraphNodeKind, title: string, sourceRevision: string,
    state: string | null = null, details: Record<string, JsonValue> = {}): ProjectGraphNodeId => {
    const key = brandString<ProjectGraphNodeId>(id)
    nodes.set(key, {
      id: key,
      entityId,
      kind,
      title,
      sourceRevision,
      state,
      details,
    })
    return key
  }
  const setReference = (id: string, reference: DataReference): void => {
    const value = nodes.get(id)
    assert(value)
    nodes.set(id, {
      ...value,
      reference,
    })
  }
  const edge = (source: string, target: string, kind: ProjectGraphEdgeKind, details: Record<string, JsonValue> = {}): void => {
    if (!nodes.has(source) || !nodes.has(target)) return
    const id = digest({
      source,
      target,
      kind,
      details,
    })
    edges.set(id, {
      id: brandString<ProjectGraphEdgeId>(id),
      source: brandString<ProjectGraphNodeId>(source),
      target: brandString<ProjectGraphNodeId>(target),
      kind,
      details,
    })
  }
  const pageNode = (id: string): string | null => {
    const page = pages.get(id)
    if (!page) return null
    const key = `page:${id}`
    if (nodes.has(key)) return key
    const meta = metaByPage.get(id)
    const visibleWorkingRevision = (pageId: string): boolean => {
      const current = registry.getPage(pageId)
      return pages.has(pageId) && current !== undefined && access.canReadVersion?.(pageId, current.headRevisionId) !== false
    }
    const outputDrift = meta?.workingCopy?.outputPageIds.filter(visibleWorkingRevision) ?? []
    const inputDrift = meta?.workingCopy?.inputPageIds.filter(visibleWorkingRevision) ?? []
    const runs = runsByTask.get(id) ?? []
    const latest = runs.reduce<typeof runs[number] | undefined>((previous, run) =>
      previous === undefined || run.attempt > previous.attempt ? run : previous, undefined)
    const owner = meta?.ownerPrincipalId ?? page.assigneeAgentId
    const agent = agentsById.get(owner ?? '')
    const member = membersById.get(owner ?? '')
    const assigneeAvailable = agent !== void 0 ? agent.status === 'active' && agent.mayOwnTasks : member?.status === 'active'
    const dependencyReady = page.kind !== 'task' || registry.taskRelations(id, 'owner').dependencies.every(dependency => canRead(dependency.taskId) && registry.isTaskDependencySatisfied(dependency, access.actorId))
    let writeAllowed = access.canWrite?.(id) ?? true
    try {
      registry.assertPageAction(id, access.actorId, 'write')
    } catch (error) {
      if (!(error instanceof SpaceStateError)) throw error
      writeAllowed = false
    }
    const kind = id === access.projectId ? 'project' : page.kind === 'task' ? 'task' : 'data-reference'
    node(key, id, kind, page.title, digest({
      revision: pageMutationRevision(page),
      meta,
    }), page.status ?? page.lifecycle, {
      historical: historicalPages.has(id),
      headRevisionId: page.headRevisionId,
      dueAt: page.dueAt,
      acceptedAt: meta?.acceptedAt ?? null,
      acceptanceRuleId: meta?.acceptanceRuleId ?? null,
      acceptance: meta?.currentAcceptance === void 0 ? null : {
        current: meta.currentAcceptance.current,
        reason: meta.currentAcceptance.reason,
      },
      historicalAcceptance: meta?.historicalAcceptance === void 0 ? null : {
        accepted: meta.historicalAcceptance.accepted,
        acceptedAt: meta.historicalAcceptance.acceptedAt,
        acceptedBy: meta.historicalAcceptance.acceptedBy,
        decisionId: meta.historicalAcceptance.decisionId,
      },
      ...(meta?.candidateId == null ? {} : { candidateId: meta.candidateId }),
      ...(meta?.workingCopy == null ? {} : { workingCopy: {
        candidateId: meta.workingCopy.candidateId,
        changed: outputDrift.length > 0 || inputDrift.length > 0,
        outputPageIds: outputDrift,
        inputPageIds: inputDrift,
      } }),
      recheckRequired: meta?.recheckRequired ?? false,
      needsAttention: project.attentionTaskIds.includes(id),
      ownerPrincipalId: owner,
      taskRevision: meta?.revision ?? 1,
      assigneeAvailable,
      writeAllowed,
      dependencyReady,
      startedAt: runs[0]?.startedAt ?? null,
      finishedAt: latest?.endedAt ?? null,
      executionState: latest?.phase ?? null,
      priority: meta?.priority ?? null,
      taskRole: page.kind !== 'task' ? null : meta?.verificationFor == null ? 'business' : 'verification',
      verificationFor: meta?.verificationFor == null ? null : { ...meta.verificationFor },
    })
    if (kind === 'data-reference') setReference(key, {
      target: {
        sourceKind: 'space',
        scopeId: access.spaceId,
        objectId: id,
      },
      selection: registry.getPage(id)?.headRevisionId === page.headRevisionId ? { mode: 'current' } : {
        mode: 'pinned',
        versionId: page.headRevisionId,
      },
    })
    return key
  }
  const root = pageNode(access.projectId)
  assert(root !== null)
  const taskIds = new Set(project.taskIds.filter(id => pages.has(id)))
  const verificationTaskIds = snapshot.taskMeta.filter(meta => meta.verificationFor?.projectId === access.projectId
    && pages.get(meta.pageId)?.kind === 'task').map(meta => meta.pageId)
  const graphTaskIds = new Set([...taskIds, ...verificationTaskIds])
  for (const id of graphTaskIds) {
    pageNode(id)
    edge(root, `page:${id}`, 'CONTAINS')
  }
  const descendants = new Set([access.projectId, ...graphTaskIds])
  let grew = true
  while (grew) {
    grew = false
    for (const page of pages.values()) if (page.parentId !== null && descendants.has(page.parentId) && !descendants.has(page.id)) {
      descendants.add(page.id)
      pageNode(page.id)
      grew = true
    }
  }
  for (const id of descendants) {
    const parent = pages.get(id)?.parentId
    if (parent) {
      edge(`page:${parent}`, `page:${id}`, 'CONTAINS')
      if (pages.get(id)?.kind === 'task' && pages.get(parent)?.kind === 'task') edge(`page:${id}`, `page:${parent}`, 'PART_OF')
    }
  }
  for (const version of plan.versions) edge(root, node(`plan:${access.projectId}:${version.version}`, `${version.version}`, 'plan', `Plan ${version.version}`, String(plan.revision), version.status, { version: version.version,
    historical: version.version !== plan.activeVersion && version.version !== plan.draftVersion }), 'CONTAINS')
  const phaseId = (id: string): string => `phase:${access.projectId}:${id}`
  const milestoneId = (id: string): string => `milestone:${access.projectId}:${id}`
  for (const phase of project.phases) {
    const id = node(phaseId(phase.id), phase.id, 'phase', phase.title, String(plan.revision), phase.state, { taskCounts: { ...phase.taskCounts } })
    edge(root, id, 'CONTAINS')
    for (const taskId of phase.taskIds) edge(id, `page:${taskId}`, 'CONTAINS')
  }
  for (const phase of active?.phases ?? []) for (const previous of phase.dependsOn) edge(phaseId(phase.id), phaseId(previous), 'DEPENDS_ON')
  for (const milestone of project.milestones) {
    const id = node(milestoneId(milestone.id), milestone.id, 'milestone', milestone.title, String(plan.revision), milestone.state, {
      acceptedAt: milestone.acceptedAt,
      taskCounts: { ...milestone.taskCounts },
    })
    edge(root, id, 'CONTAINS')
    const definition = active?.milestones.find(item => item.id === milestone.id)
    if (definition?.phaseId) edge(phaseId(definition.phaseId), id, 'CONTAINS')
    for (const taskId of milestone.taskIds) edge(`page:${taskId}`, id, 'DELIVERS_TO')
  }
  for (const relation of snapshot.taskRelations) if (graphTaskIds.has(relation.taskPageId)) {
    for (const dependency of relation.dependencies) {
      const target = pageNode(dependency.taskId)
      if (target) edge(`page:${relation.taskPageId}`, target, 'DEPENDS_ON', {
        requires: dependency.requires,
        satisfied: registry.isTaskDependencySatisfied(dependency, access.actorId),
      })
    }
  }
  for (const person of project.participants) {
    const agent = agentsById.get(person.principalId)
    if (person.kind === 'ai' && (!agent || !canRead(agent.pageId))) continue
    const principal = principalsById.get(person.principalId)
    const id = node(`member:${person.principalId}`, person.principalId, 'member', agent?.name ?? principal?.displayName ?? person.principalId, digest({
      principal,
      agent,
      roles: person.roles,
    }), person.kind, { memberKind: person.kind })
    const role = node(`role:${access.projectId}:${person.principalId}`, person.principalId, 'project-role', person.projectRole ?? person.roles.join(', '), String(project.revision), null, { roles: [...person.roles] })
    edge(id, role, 'HAS_ROLE')
    edge(root, role, 'CONTAINS')
    for (const taskId of person.taskIds) edge(`page:${taskId}`, id, 'ASSIGNED_TO')
  }
  const reference = (pageId: string, revisionId: string): string | null => {
    if (!canRead(pageId) || access.canReadVersion?.(pageId, revisionId) === false) return null
    const revision = registry.resolveReadableRevision(pageId, access.actorId, revisionId)
    try {
      registry.assertPageAction(pageId, access.actorId, 'read', revisionId)
    } catch (error) {
      if (error instanceof SpaceStateError) return null
      throw error
    }
    const availability = revision === void 0 ? 'version_unavailable' : revision.text !== null || revision.blobId !== null && registry.getBlob(revision.blobId) !== void 0 ? 'readable' : 'metadata-only'
    const id = `data:${pageId}:${revisionId}`
    node(id, pageId, 'data-reference', pages.get(pageId)?.title ?? 'Data reference', revisionId, 'pinned', {
      availability,
      retention: 'source',
    })
    setReference(id, {
      target: {
        sourceKind: 'space',
        scopeId: access.spaceId,
        objectId: pageId,
      },
      selection: {
        mode: 'pinned',
        versionId: revisionId,
      },
    })
    return id
  }
  for (const run of snapshot.runs) if (graphTaskIds.has(run.taskPageId)) {
    const retained = registry.getRun(run.id), candidate = candidateFor(run.taskPageId)
    const latest = (runsByTask.get(run.taskPageId) ?? []).reduce<typeof run | undefined>((previous, item) =>
      previous === undefined || item.attempt > previous.attempt ? item : previous, undefined)
    const historical = historicalPages.has(run.taskPageId) || run.endedAt !== null && candidate?.runId !== run.id && latest?.id !== run.id
    const selectedAcceptanceId = metaByPage.get(run.taskPageId)?.acceptedDecisionId ?? metaByPage.get(run.taskPageId)?.acceptedRunId
    const selectedArtifacts = new Set((candidate?.runId === run.id ? candidate.artifacts : currentRunArtifacts(retained.artifacts))
      .map(item => `${item.pageId}:${item.revisionId}`))
    const id = node(`run:${run.id}`, run.id, 'run', `Attempt ${run.attempt}`, String(run.revision), run.phase, {
      historical,
      attempt: run.attempt,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      sessionId: run.sessionId,
      failure: run.failure === null ? null : {
        code: run.failure.code,
        message: brief(run.failure.message),
      },
    })
    if (run.sessionId !== null) {
      const session = node(`session:${run.sessionId}`, run.sessionId, 'data-reference', 'Execution session', String(run.revision), null, {
        historical,
        availability: 'not_observed',
        sequenceFrom: run.sessionSeqFrom,
        sequenceTo: run.sessionSeqTo,
      })
      setReference(session, {
        target: {
          sourceKind: 'session',
          scopeId: access.spaceId,
          objectId: run.sessionId,
        },
        selection: { mode: 'current' },
      })
      edge(id, session, 'PRODUCES')
    }
    edge(`page:${run.taskPageId}`, id, 'CONTAINS')
    edge(id, `member:${run.ownerPrincipalId}`, 'EXECUTED_BY')
    for (const pin of retained.inputPins) {
      const ref = reference(pin.pageId, pin.revisionId)
      if (ref) edge(id, ref, 'USES')
    }
    for (const artifact of retained.artifacts) {
      const ref = reference(artifact.pageId, artifact.revisionId)
      if (ref) edge(id, ref, 'PRODUCES', { historical: historical || !selectedArtifacts.has(`${artifact.pageId}:${artifact.revisionId}`) })
    }
    if (candidate?.runId === run.id) {
      for (const pin of candidate.inputPins) {
        const ref = reference(pin.pageId, pin.revisionId)
        if (ref) edge(`page:${run.taskPageId}`, ref, 'USES', { candidateId: candidate.id, selection: 'candidate' })
      }
    }
    const selectedReads = new Set(candidate?.runId === run.id ? candidate.observedReadIds : [])
    const observed = new Map<string, { count: number; selectedCount: number }>()
    for (const read of registry.getTaskEvidenceReads(run.id, access.actorId)) {
      if (read.reference.target.sourceKind !== 'space') continue
      const ref = reference(read.reference.target.objectId, read.reference.selection.versionId)
      if (!ref) continue
      const counts = observed.get(ref) ?? { count: 0, selectedCount: 0 }
      counts.count++
      if (selectedReads.has(read.id)) counts.selectedCount++
      observed.set(ref, counts)
    }
    for (const [ref, counts] of observed) {
      edge(id, ref, 'USES', { selection: 'observed', readCount: counts.count })
      if (counts.selectedCount > 0 && candidate) edge(`page:${run.taskPageId}`, ref, 'USES', {
        candidateId: candidate.id, selection: 'observed', readCount: counts.selectedCount,
      })
    }
    for (const acceptance of acceptancesByRun.get(run.id) ?? []) {
      const historicalDecision = historical || acceptance.id !== selectedAcceptanceId
        || metaByPage.get(run.taskPageId)?.currentAcceptance?.current !== true
      const review = node(`review:${acceptance.id}`, acceptance.id, 'review', 'Acceptance', digest(acceptance), 'accepted', {
        historical: historicalDecision,
        acceptedAt: acceptance.acceptedAt,
        acceptedBy: acceptance.acceptedBy,
        basis: brief(acceptance.basis),
        ...(acceptance.candidateId === undefined ? {} : { candidateId: acceptance.candidateId }),
      })
      edge(review, `page:${run.taskPageId}`, 'REVIEWS')
      edge(id, review, 'CONTAINS')
      edge(review, node(`decision:${acceptance.id}`, acceptance.id, 'decision', 'Acceptance decision', digest(acceptance), 'accepted', { basis: brief(acceptance.basis), historical: historicalDecision }), 'CONTAINS')
      for (const artifact of acceptance.artifacts ?? retained.artifacts) {
        const ref = reference(artifact.pageId, artifact.revisionId)
        if (ref) edge(review, ref, 'SUPPORTED_BY')
      }
    }
  }
  for (const resource of project.resourceRefs) if (resource.type === 'page') {
    const page = pages.get(resource.objectId)
    if (page) {
      const ref = reference(page.id, resource.version ?? page.headRevisionId)
      if (ref) edge(root, ref, 'USES')
    }
  }
  for (const link of snapshot.references) if (descendants.has(link.fromPageId)) {
    const target = pages.get(link.toPageId)
    if (!target) continue
    const ref = reference(target.id, link.pin === 'head' ? target.headRevisionId : link.pin)
    if (ref) {
      const candidate = candidateFor(link.fromPageId)
      const currentInput = candidate === undefined || candidate.inputPins.some(pin => pin.pageId === link.toPageId
        && pin.revisionId === (link.pin === 'head' ? target.headRevisionId : link.pin))
      edge(`page:${link.fromPageId}`, ref, link.kind === 'output' ? 'PRODUCES' : 'USES', {
        referenceKind: link.kind, anchor: link.anchor,
        historical: link.kind === 'output' || historicalPages.has(link.fromPageId) || link.kind === 'input' && !currentInput,
      })
    }
  }
  for (const resource of project.resourceRefs) if (resource.type !== 'page') {
    const id = node(`resource:${access.projectId}:${resource.id}`, resource.objectId, 'data-reference', resource.label, resource.version ?? 'unobserved', null, {
      resourceType: resource.type,
      declaredVersion: resource.version,
      availability: 'not_observed',
    })
    if (resource.type === 'mount') setReference(id, {
      target: {
        sourceKind: 'files',
        scopeId: resource.objectId,
        objectId: 'root',
      },
      selection: resource.version === null ? { mode: 'current' } : {
        mode: 'pinned',
        versionId: resource.version,
      },
    })
    edge(root, id, 'USES')
  }
  for (const output of snapshot.taskOutputs ?? []) {
    if (!output.selected || !graphTaskIds.has(output.taskId)) continue
    const ref = reference(output.pageId, output.revisionId)
    if (ref) edge(`page:${output.taskId}`, ref, 'PRODUCES', { selection: 'current', accepted: output.accepted,
      historical: historicalPages.has(output.taskId) })
  }
  const currentReferences = new Set<string>()
  for (const link of edges.values()) if (link.details['historical'] !== true && nodes.get(link.source)?.details['historical'] !== true) {
    if (String(link.target).startsWith('data:')) currentReferences.add(link.target)
  }
  for (const [id, value] of nodes) if (id.startsWith('data:')) {
    nodes.set(id, { ...value, details: { ...value.details, historical: !currentReferences.has(id) } })
  }
  const rank = (value: ProjectGraphNode): number => value.kind === 'project' ? 0 : value.kind === 'phase' ? 1 : value.kind === 'milestone' ? 2 : value.kind === 'task' && value.details['needsAttention'] === true ? 3 : value.kind === 'task' ? 4 : 5
  const allNodes = [...nodes.values()].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
  const allEdges = [...edges.values()].sort((a, b) => a.id.localeCompare(b.id))
  const watermarks = {
    project: String(project.revision),
    plan: String(plan.revision),
    records: digest({
      nodes: allNodes,
      edges: allEdges,
    }),
  }
  const summary: Record<string, JsonValue> = {
    description: brief(project.description),
    goal: active === void 0 ? null : brief(active.goal),
    status: project.status,
    health: project.health,
    taskCounts: { ...project.taskCounts },
    progress: { ...project.progress },
    activeVersion: plan.activeVersion,
    draftVersion: plan.draftVersion,
  }
  return {
    nodes: allNodes,
    edges: allEdges,
    watermarks,
    summary,
    revision: brandString<ProjectGraphRevision>(digest({
      watermarks,
      summary,
    })),
  }
}
