/** Scoped logical-project and structured-project-plan native callbacks. @module dsh-cantilune-tools/projects */

import type ProjectGraph from '@moonweaveai/cantilune-project-graph'
import type { ProjectGraphAccess } from '@moonweaveai/cantilune-project-graph'
import SpaceRegistry, { SpaceStateError } from '@moonweaveai/cantilune-space'
import { projectResourceRef, structuredPlan } from '@moonweaveai/cantilune-space/types'
import type { ProjectOverview } from '@moonweaveai/cantilune-space/types'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import { readProjectGraph } from './project-graph.ts'
import type { CantiluneExecution } from './types.ts'

/** Current project authority captured from the authenticated execution context. */
export interface NativeProjectContext {
  readonly graph: Pick<ProjectGraph, 'overview' | 'expand'>
  readonly graphSelectVersion?: (pageId: string) => string | undefined
  readonly graphCanReadVersion?: (pageId: string, revisionId: string) => boolean
  readonly graphScopeKey?: string
  /** Shared Host graph authority, including synchronous observation scopes. */
  readonly graphAccess?: (projectId: string) => ProjectGraphAccess
  /** Validate shared read authority within one synchronous project projection, never across an awaited operation. */
  readonly withReadObservation?: <T>(read: () => T) => T
  readonly registry: SpaceRegistry
  readonly spaceId: string
  readonly actorId: string
  readonly assertRead: (pageId: string) => void
  readonly assertWrite: (pageId: string) => void
  readonly assertDestination: (spaceId: string, parentId: string | null) => void
  readonly assertManageSpace: (spaceId: string) => void
}

type ProjectExecution = Pick<CantiluneExecution, 'projectQuery' | 'projectApply' | 'projectPlan'>
function json(value: unknown): JsonValue {
  const result = snapshotJsonValue(value)
  if (result === undefined) throw new Error('native project result is not lossless JSON')
  return result as JsonValue
}

/**
 * Build project operations without granting filesystem or review authority.
 * Logical project pages, resource references, and related tasks retain their existing permissions.
 * @param context - fixed identity and current delegated read, write, root-creation, and lifecycle authority.
 * @returns three semantic project callbacks consumed by the native tool installer.
 */
export function createNativeProjectExecution(context: NativeProjectContext): ProjectExecution {
  const { registry, spaceId, actorId } = context
  const canRead = (pageId: string): boolean => {
    try {
      context.assertRead(pageId)
      return true
    } catch (error) {
      if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return false
      throw error
    }
  }
  const formalPlan = (projectId: string) => {
    const state = registry.structuredPlan(projectId, actorId)
    return { ownerPageId: state.ownerPageId, revision: state.revision, activeVersion: state.activeVersion,
      draftVersion: state.draftVersion, versionCount: state.versions.length,
      versions: state.versions.filter(item => item.version === state.activeVersion || item.version === state.draftVersion)
        .map(item => ({ ...item, plan: { ...item.plan,
          phases: item.plan.phases.map(phase => ({ ...phase, taskIds: phase.taskIds.filter(canRead) })),
          milestones: item.plan.milestones.map(milestone => ({ ...milestone, taskIds: milestone.taskIds.filter(canRead) })) } })),
      milestoneAcceptances: state.milestoneAcceptances.filter(item => item.version === state.activeVersion) }
  }
  const project = (item: ProjectOverview, limit = 100) => ({ ...item, formalPlan: formalPlan(item.projectId),
    taskCount: item.taskIds.filter(canRead).length,
    resourceCount: item.resourceRefs.filter(resource => resource.type !== 'page' || canRead(resource.objectId)).length, milestoneCount: item.milestones.length,
    taskIds: item.taskIds.filter(canRead).slice(0, limit),
    attentionTaskIds: item.attentionTaskIds.slice(0, limit),
    participants: item.participants.slice(0, limit).map(person => ({ ...person, taskIds: person.taskIds.slice(0, limit) })),
    phases: item.phases.slice(0, limit).map(phase => ({ ...phase, taskIds: phase.taskIds.slice(0, limit) })),
    milestones: item.milestones.slice(0, limit).map(milestone => ({ ...milestone, taskIds: milestone.taskIds.slice(0, limit) })),
    resourceRefs: item.resourceRefs.filter(resource => resource.type !== 'page' || canRead(resource.objectId)).slice(0, limit),
    agentBindings: item.agentBindings.filter((binding) => {
      const agent = registry.getAgent(binding.agentId)
      return agent !== undefined && canRead(agent.pageId)
    }).slice(0, limit), truncated: item.taskIds.filter(canRead).length > limit || item.resourceRefs.filter(resource => resource.type !== 'page' || canRead(resource.objectId)).length > limit
      || item.milestones.length > limit || item.agentBindings.length > limit || item.participants.length > limit
      || item.phases.length > limit
      || item.attentionTaskIds.length > limit
      || [...item.phases, ...item.milestones, ...item.participants].some(value => value.taskIds.length > limit) })
  return {
    async projectQuery(args, signal) {
      signal.throwIfAborted()
      if (args.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the project tool belongs to another space')
      if (args.view === 'graph') {
        if (args.projectId === undefined) throw new SpaceStateError('page/not-found', 'a project id is required')
        context.assertRead(args.projectId)
        return readProjectGraph(context, args, canRead)
      }
      const result = (): JsonValue => {
        if (args.view !== 'list') {
          if (args.projectId === undefined) throw new SpaceStateError('page/not-found', 'a project id is required')
          context.assertRead(args.projectId)
          return json(project(registry.projectOverview(args.projectId, actorId, canRead), args.limit ?? 100))
        }
        let items = registry.listProjects(spaceId, actorId, canRead)
        if (args.filters?.status !== undefined) items = items.filter(item => item.status === args.filters?.status)
        if (args.filters?.query !== undefined) {
          const query = args.filters.query.toLocaleLowerCase()
          items = items.filter(item => `${item.title}\n${item.description}`.toLocaleLowerCase().includes(query))
        }
        items.sort((left, right) => left.projectId.localeCompare(right.projectId))
        const start = args.cursor === undefined ? 0 : Math.max(0, items.findIndex(item => item.projectId === args.cursor) + 1)
        const selected = items.slice(start, start + (args.limit ?? 100)).map(item => ({ projectId: item.projectId, nodeId: item.pageId,
          title: item.title, description: item.description, status: item.status, health: item.health, revision: item.revision,
          progress: item.progress, taskCounts: item.taskCounts, participantCounts: item.participantCounts,
          taskCount: item.taskIds.length, resourceCount: item.resourceRefs.filter(resource => resource.type !== 'page' || canRead(resource.objectId)).length }))
        return json({ items: selected, total: items.length,
          nextCursor: start + selected.length < items.length ? selected.at(-1)?.projectId ?? null : null })
      }
      return context.withReadObservation === undefined ? result() : context.withReadObservation(result)
    },
    async projectApply(args, signal) {
      const authorize = (): void => {
        signal.throwIfAborted()
        if (args.spaceId !== spaceId) throw new SpaceStateError('page/forbidden', 'the project tool belongs to another space')
        if (args.action === 'create') context.assertDestination(spaceId, null)
        else {
          if (args.projectId === undefined) throw new SpaceStateError('page/not-found', 'a project id is required')
          context.assertWrite(args.projectId)
        }
        if (args.action === 'archive' || args.action === 'restore') context.assertManageSpace(spaceId)
        if (args.resource?.type === 'page') context.assertRead(args.resource.objectId)
        for (const binding of args.project?.agentBindings ?? []) {
          const agent = registry.getAgent(binding.agentId)
          if (agent === undefined) throw new SpaceStateError('page/not-found', 'the project agent is unavailable')
          context.assertRead(agent.pageId)
        }
      }
      authorize()
      const result = await registry.applyProject({ spaceId, actorId, requestId: args.requestId, action: args.action,
        ...(args.projectId === undefined ? {} : { projectId: args.projectId }),
        ...(args.expectedRevision === undefined ? {} : { expectedRevision: args.expectedRevision }),
        ...(args.project === undefined ? {} : { project: args.project }),
        ...(args.resource === undefined ? {} : { resource: projectResourceRef.parse(args.resource) }),
        ...(args.resourceId === undefined ? {} : { resourceId: args.resourceId }),
      }, authorize)
      context.assertRead(result.projectId)
      return json(project(registry.projectOverview(result.projectId, actorId, canRead)))
    },
    async projectPlan(args, signal) {
      const authorize = (): void => {
        signal.throwIfAborted()
        context.assertWrite(args.projectId)
        const page = registry.getPage(args.projectId)
        if (page?.spaceId !== spaceId || page.organizationRole !== 'project') throw new SpaceStateError('page/not-found', 'the project is unavailable')
        const state = args.action === 'activate' ? registry.structuredPlan(args.projectId, actorId) : null
        const plan = args.plan ?? state?.versions.find(version => version.version === state.draftVersion)?.plan
        for (const item of [...plan?.phases ?? [], ...plan?.milestones ?? []]) {
          for (const taskId of item.taskIds ?? []) context.assertRead(taskId)
        }
      }
      authorize()
      await registry.applyPlan({ ownerPageId: args.projectId, actorId, requestId: args.requestId,
        expectedRevision: args.expectedRevision, action: args.action,
        ...(args.plan === undefined ? {} : { plan: structuredPlan.parse(args.plan) }) }, authorize)
      return json(formalPlan(args.projectId))
    },
  }
}
