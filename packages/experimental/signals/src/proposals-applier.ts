/** Optional task-owner application through the existing Space and Project Graph providers. */
import type { Context } from '@moonweaveai/cordis'
import type ProjectGraph from '@moonweaveai/dsh-project-graph'
import type SpaceRegistry from '@moonweaveai/dsh-space'
import { ReplanInvalid } from './proposals-errors.ts'
import type { ReplanApplier } from './proposals-types.ts'

/**
 * Resolve the default task-owner writer. No writer is available without both optional services.
 * Task agreements have no revision metadata API; this writer returns no immutable revision ids.
 * @param ctx - host service store.
 * @returns a task-owner writer, or undefined when Space or Project Graph is absent.
 */
export function defaultReplanApplier(ctx: Context): ReplanApplier | undefined {
  const graph: ProjectGraph | undefined = ctx.get('projectGraph')
  const space: SpaceRegistry | undefined = ctx.get('spaceRegistry')
  if (graph === undefined || space === undefined) return undefined
  return {
    apply: async (request) => {
      // Resident ids are not Space principal ids; this adapter requires an approving human principal.
      if (request.approvedBy.kind !== 'human') throw new ReplanInvalid('the default task-owner applier requires a human approver')
      const actorId = request.approvedBy.principal
      const writes = request.changes.map((change) => {
        const { ownerPrincipalId, expectedRevision } = change.patch
        if (change.op !== 'update' || change.target.kind !== 'task'
          || Object.keys(change.patch).some(key => key !== 'ownerPrincipalId' && key !== 'expectedRevision')
          || typeof ownerPrincipalId !== 'string' || ownerPrincipalId.trim() === ''
          || typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) {
          throw new ReplanInvalid('the default applier supports only task owner updates with ownerPrincipalId and expectedRevision')
        }
        const task = space.getPage(change.target.id)
        if (task === undefined || task.kind !== 'task') throw new ReplanInvalid('the task is unavailable')
        let project = task
        const visited = new Set<string>()
        while (project.organizationRole !== 'project') {
          if (project.parentId === null || visited.has(project.id)) throw new ReplanInvalid('the task has no project')
          visited.add(project.id)
          const parent = space.getPage(project.parentId)
          if (parent === undefined || parent.spaceId !== task.spaceId) throw new ReplanInvalid('the task project is unavailable')
          project = parent
        }
        return {
          access: { spaceId: task.spaceId, projectId: project.id, actorId },
          update: { taskPageId: task.id, ownerPrincipalId, expectedRevision },
        }
      })
      for (const write of writes) await graph.setTaskOwner(write.access, write.update)
      return { revisions: [] }
    },
  }
}
