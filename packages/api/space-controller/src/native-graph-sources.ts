/** Live review and project-execution metadata contributed by their existing owners. */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { ProjectGraphEdge, ProjectGraphEdgeId, ProjectGraphNodeId, ProjectGraphSourceNode } from '@moonweaveai/cantilune-project-graph'

/** Register summaries without copying evidence, findings, credentials or source content.
 * @param ctx - Host containing the current domain owners and graph service.
 */
export function registerNativeGraphSources(ctx: Context): void {
  ctx.effect(() => ctx.projectGraph.registerSource('native-execution', (access) => {
    const readable = (id: string): boolean => access.canRead?.(id) !== false
      && ctx.spaceRegistry.getPage(id)?.spaceId === access.spaceId
      && ctx.spaceRegistry.resolveReadableRevision(id, access.actorId) !== undefined
    const nodes: ProjectGraphSourceNode[] = [], edges: ProjectGraphEdge[] = []
    const id = (value: string): ProjectGraphNodeId => brandString<ProjectGraphNodeId>(value)
    const edge = (source: string, target: string, kind: ProjectGraphEdge['kind']): void => {
      edges.push({ id: brandString<ProjectGraphEdgeId>(`native:${source}:${kind}:${target}`), source: id(source), target: id(target), kind, details: {} })
    }
    const project = ctx.spaceRegistry.projectOverview(access.projectId, access.actorId, readable)
    for (const taskId of project.taskIds) {
      const task = ctx.spaceRegistry.getPage(taskId)
      if (task === undefined || !readable(taskId)) continue
      for (const review of ctx.get('nativeReviews')?.list(taskId) ?? []) {
        if (review.projectId !== access.projectId || review.authorizer !== access.actorId) continue
        const key = `native-review:${review.id}`
        nodes.push({ id: id(key), ownerPageId: taskId, entityId: review.id, kind: 'review',
          title: Array.from(task.title).slice(0, 180).join(''), state: review.phase, sourceRevision: review.updatedAt,
          details: { source: 'native-review', taskId, createdAt: review.createdAt, updatedAt: review.updatedAt,
            pendingDecision: review.pendingDecision !== null, failureCode: review.failureCode,
            continuationCount: review.continuationCount,
            ...(review.candidateId === null ? {} : { candidateId: review.candidateId }),
            ...(review.decisionProtocolVersion !== 2 ? {} : { criteria: {
              total: review.criterionRequirements.length,
              passed: review.criterionResults.filter(item => item.status === 'passed').length,
              failed: review.criterionResults.filter(item => item.status === 'failed').length,
              undetermined: review.criterionResults.filter(item => item.status === 'undetermined').length,
            } }) } })
        edge(key, `page:${taskId}`, 'REVIEWS')
        edge(key, `run:${review.sourceRunId}`, 'REVIEWS')
        const reviewer = ctx.spaceRegistry.getAgent(review.reviewerAgentId)
        if (reviewer !== undefined && readable(reviewer.pageId)) {
          const memberKey = `native-reviewer:${review.id}`
          nodes.push({ id: id(memberKey), ownerPageId: reviewer.pageId, entityId: reviewer.id, kind: 'member',
            title: reviewer.name, state: 'ai', sourceRevision: String(review.reviewerRevision),
            details: { memberKind: 'ai', role: 'reviewer' } })
          edge(key, memberKey, 'EXECUTED_BY')
        }
        if (review.reviewerSessionId !== null) {
          const sessionKey = `native-review-session:${review.id}`
          nodes.push({ id: id(sessionKey), ownerPageId: taskId, entityId: review.reviewerSessionId,
            kind: 'data-reference', title: 'Review session', state: null, sourceRevision: review.updatedAt,
            details: { availability: 'not_observed' }, reference: {
              target: { sourceKind: 'session', scopeId: access.spaceId, objectId: review.reviewerSessionId },
              selection: { mode: 'current' },
            } })
          edge(key, sessionKey, 'USES')
        }
        for (const pin of review.pins) {
          if (!readable(pin.pageId) || access.canReadVersion?.(pin.pageId, pin.revisionId) === false) continue
          const revision = ctx.spaceRegistry.resolveReadableRevision(pin.pageId, access.actorId, pin.revisionId)
          if (revision === undefined) continue
          const pinKey = `native-review-pin:${review.id}:${pin.pageId}:${pin.revisionId}`
          nodes.push({ id: id(pinKey), ownerPageId: pin.pageId, entityId: pin.pageId,
            kind: 'data-reference', title: 'Review evidence', state: 'pinned', sourceRevision: pin.revisionId,
            details: { digest: pin.digest, availability: 'not_observed' }, reference: {
              target: { sourceKind: 'space', scopeId: access.spaceId, objectId: pin.pageId },
              selection: { mode: 'pinned', versionId: pin.revisionId },
            } })
          edge(key, pinKey, 'SUPPORTED_BY')
        }
      }
    }
    for (const run of ctx.get('nativeProjectRuns')?.list(access.projectId, access.actorId) ?? []) {
      const key = `project-run:${run.id}`
      nodes.push({ id: id(key), ownerPageId: access.projectId, entityId: run.id, kind: 'run',
        title: Array.from(project.title).slice(0, 180).join(''), state: run.phase, sourceRevision: String(run.revision), details: {
          source: 'project-execution', planVersion: run.planVersion, createdAt: run.createdAt,
          updatedAt: run.updatedAt, pendingOperation: run.pending?.kind ?? null,
        } })
      edge(`page:${access.projectId}`, key, 'CONTAINS')
      for (const taskId of new Set([...run.taskIds, ...Object.values(run.milestoneTasks),
        ...(run.deliveryTaskId === null ? [] : [run.deliveryTaskId])])) {
        if (readable(taskId)) edge(key, `page:${taskId}`, 'CONTAINS')
      }
    }
    return { nodes, edges, watermark: createHash('sha256').update(JSON.stringify({ nodes, edges })).digest('hex') }
  }))
}
