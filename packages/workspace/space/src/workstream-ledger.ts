/**
 * Project and formal-plan mutations over the existing Space page ledger.
 * Every aggregate write includes its durable retry identity before notification.
 * @module @moonweaveai/cantilune-space/src/workstream-ledger
 */

import { createHash } from 'node:crypto'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'
import type { AcceptanceRecord, DependencyRecord, PageRecord, RunRecord, TaskMetaRecord } from './spec.ts'
import { teamTasks } from './teams.ts'
import type { TaskAcceptanceState, TaskHistoricalAcceptanceState, TaskWorkingCopyDrift } from './task-acceptance.ts'
import { projectRecord, structuredPlan, structuredPlanRecord, taskRelationsRecord } from './workstreams.ts'
import type { PlanApplyRequest, ProjectApplyRequest, ProjectOverview, ProjectRecord, ProjectResourceRef,
  StructuredPlan, StructuredPlanRecord, StructuredPlanRequestReceipt, StructuredPlanState, TaskDependency, TaskRelations,
  TaskRelationsRecord, TaskRelationsRequest, ProjectTeamId, ProjectObjectiveId } from './workstreams.ts'

type FailureCode = 'page/forbidden' | 'page/not-found' | 'page/revision-conflict' | 'page/cycle' | 'not-a-task'
type Page = PageRecord & { id: string }

/** Page ownership and authorization operations supplied by SpaceRegistry. */
interface WorkstreamHost {
  readonly pages: KvTable<string, PageRecord>
  readonly plans: KvTable<string, StructuredPlanRecord>
  readonly relations: KvTable<string, TaskRelationsRecord>
  readonly legacyDependencies: KvTable<string, DependencyRecord>
  readonly taskMeta: KvTable<string, TaskMetaRecord>
  readonly runs: KvTable<string, RunRecord>
  readonly acceptances: KvTable<string, AcceptanceRecord>
  taskAcceptance(pageId: string): TaskAcceptanceState
  historicalTaskAcceptance(pageId: string): TaskHistoricalAcceptanceState
  taskWorkingCopyDrift(pageId: string, readable: (id: string) => boolean): TaskWorkingCopyDrift | null
  participant(spaceId: string, principalId: string, actorId: string): { kind: 'human' | 'ai'; pageId: string | null } | null
  page(pageId: string): Page
  canRead(pageId: string, actorId: string): boolean
  canReadCurrent(pageId: string, actorId: string): boolean
  assert(pageId: string, actorId: string, action: 'read' | 'write'): void
  assertPerson(spaceId: string, principalId: string): void
  assertAgent(spaceId: string, agentId: string, actorId: string): void
  assertResource(spaceId: string, resource: ProjectResourceRef, actorId: string): void
  /** Refuse team and objective ids that their optional owners cannot confirm; receives only newly added links. */
  assertLinks(teamId: ProjectTeamId | undefined, objectiveIds: readonly ProjectObjectiveId[]): void
  createPage(input: {
    spaceId: string
    actorId: string
    requestId: string
    title: string
    initialProject: Omit<ProjectRecord, 'pageId' | 'createdAt' | 'updatedAt'>
  }, authorize?: () => void): Promise<Page>
  createPlannedTask(project: Page, actorId: string, version: number, blueprint: StructuredPlan['taskBlueprints'][number],
    authorize: () => void): Promise<string>
  changed(spaceId: string, reason: string): void
  exclusive<T>(key: string, operation: () => Promise<T>): Promise<T>
  fail(code: FailureCode, message: string): never
}

/** Aggregate operations; the owning SpaceRegistry supplies lifecycle and current ACL checks. */
export class WorkstreamLedger {
  /** @param host - page authority, atomic record storage, and mutation serialization. */
  constructor(private readonly host: WorkstreamHost) {}

  private digest(input: object): string {
    const normalize = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(normalize)
      if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value)
        .filter(([, item]) => item !== undefined).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, item]) => [key, normalize(item)]))
      return value
    }
    return createHash('sha256').update(JSON.stringify(normalize(input))).digest('hex')
  }

  private receipt(request: { requestId: string; actorId: string }, digest: string, revision: number) {
    if (request.requestId.trim() === '') this.host.fail('page/forbidden', 'a mutation requires a request id')
    return { requestId: request.requestId, actorId: request.actorId, digest, revision }
  }

  private planDigest(plan: StructuredPlan): string {
    return this.digest({ ...plan,
      phases: plan.phases.map(phase => ({ ...phase, dependsOn: [...new Set(phase.dependsOn)].sort(), taskIds: [...phase.taskIds].sort() })),
      milestones: plan.milestones.map(milestone => ({ ...milestone, taskIds: [...milestone.taskIds].sort() })) })
  }

  private replay(requests: ProjectRecord['requests'], input: { requestId: string; actorId: string }, digest: string): boolean {
    const found = requests.find(item => item.actorId === input.actorId && item.requestId === input.requestId)
    if (found === undefined) return false
    if (found.digest !== digest) this.host.fail('page/revision-conflict', 'the request id already identifies different arguments')
    return true
  }

  private assertRevision(actual: number, expected: number | undefined): void {
    if (actual !== expected) this.host.fail('page/revision-conflict', `revision changed; expected ${String(expected)}, current ${actual}`)
  }

  private project(page: Page): ProjectRecord {
    if (page.kind !== 'organization' || page.organizationRole !== 'project') this.host.fail('page/not-found', 'the project is unavailable')
    return page.project ?? { spaceId: page.spaceId, pageId: page.id, revision: 0, description: '', health: 'unknown',
      leadPersonId: null, memberPersonIds: [], agentBindings: [], resourceRefs: [], status: 'active',
      createdAt: page.createdAt, updatedAt: page.updatedAt, requests: [] }
  }

  /**
   * Read project metadata and authorized related task IDs using current page grants.
   * @param projectId - project page identity.
   * @param actorId - authenticated principal.
   * @param scope - optional additional current read restriction for delegated callers.
   * @returns project overview and milestone progress from its active plan.
   */
  projectOverview(projectId: string, actorId: string, scope: (pageId: string) => boolean = () => true): ProjectOverview {
    this.host.assert(projectId, actorId, 'read')
    if (!scope(projectId) || !this.host.canReadCurrent(projectId, actorId)) this.host.fail('page/forbidden', 'the current project is unavailable')
    const page = this.host.page(projectId)
    const { requests: _requests, ...project } = this.project(page)
    const plan = this.host.plans.get(projectId)
    const active = plan?.versions.find(version => version.version === plan.activeVersion)
    const readable = (id: string): boolean => this.host.canReadCurrent(id, actorId) && scope(id)
    const business = (id: string): boolean => this.host.taskMeta.get(id)?.verificationFor == null
    const taskIds = [...this.host.relations.entries()].flatMap(([pageId, relation]) => relation.spaceId === page.spaceId
      && relation.projectIds.includes(projectId) && readable(pageId)
      && business(pageId)
      && this.host.page(pageId).kind === 'task' && this.host.page(pageId).lifecycle === 'active' ? [pageId] : [])
    const tasks = taskIds.map(id => this.host.page(id))
    const runs = [...this.host.runs.entries()].flatMap(([id, run]) => taskIds.includes(run.taskPageId) ? [{ ...run, id }] : [])
    const metadata = tasks.flatMap((task) => {
      const meta = this.host.taskMeta.get(task.id)
      return meta === undefined ? [] : [{ ...meta, pageId: task.id, currentAcceptance: this.host.taskAcceptance(task.id),
        historicalAcceptance: this.host.historicalTaskAcceptance(task.id), workingCopy: this.host.taskWorkingCopyDrift(task.id, readable) }]
    })
    const rows = teamTasks({ pages: tasks, runs, taskMeta: metadata, principals: [] }, new Date().toISOString(), true)
    const acceptedTasks = new Set(rows.filter(row => row.status === 'done' && this.taskAccepted(row.id)).map(row => row.id))
    const attentionTaskIds = rows.filter(row => row.status === 'done' ? !acceptedTasks.has(row.id) : row.group === 'needsAttention')
      .map(row => row.id)
    const attention = new Set(attentionTaskIds)
    const counts = (ids: readonly string[]): ProjectOverview['taskCounts'] => {
      const result = { total: 0, needsAttention: 0, inProgress: 0, notStarted: 0, completed: 0, cancelled: 0 }
      for (const row of rows.filter(item => ids.includes(item.id))) {
        result.total++
        if (row.status === 'cancelled') result.cancelled++
        else if (attention.has(row.id)) result.needsAttention++
        else if (row.status === 'done') result.completed++
        else if (row.group === 'inProgress') result.inProgress++
        else result.notStarted++
      }
      return result
    }
    const mapped = (ids: readonly string[]) => [...new Set(ids)].filter(id => taskIds.includes(id))
    const state = (ids: readonly string[], taskCounts: ProjectOverview['taskCounts']): ProjectOverview['phases'][number]['state'] =>
      ids.length === 0 ? 'unmapped' : taskCounts.needsAttention > 0 || taskCounts.cancelled > 0 ? 'needs_attention'
        : taskCounts.completed === ids.length ? 'completed' : taskCounts.notStarted === ids.length ? 'not_started' : 'in_progress'
    const phases = active?.plan.phases.map((phase) => {
      const declared = phase.taskIds.filter(business)
      const ids = mapped(declared)
      const taskCounts = counts(ids)
      return { id: phase.id, title: phase.title, taskIds: ids, taskCounts,
        state: ids.length === declared.length ? state(ids, taskCounts) : 'unmapped' as const }
    }) ?? []
    const milestones = active?.plan.milestones.map((milestone) => {
      const mappedIds = (milestone.taskIds.length > 0 ? milestone.taskIds
        : active.plan.phases.find(phase => phase.id === milestone.phaseId)?.taskIds ?? []).filter(business)
      const ids = mapped(mappedIds)
      const taskCounts = counts(ids)
      const acceptedAt = plan?.milestoneAcceptances.find(item => item.version === active.version
        && item.milestoneId === milestone.id)?.acceptedAt ?? null
      const taskState = ids.length === mappedIds.length ? state(ids, taskCounts) : 'unmapped' as const
      const currentAcceptance = acceptedAt !== null && (mappedIds.length === 0
        || taskCounts.completed === mappedIds.length && ids.length === mappedIds.length)
      return { id: milestone.id, title: milestone.title, taskIds: ids, taskCounts, acceptedAt,
        state: currentAcceptance ? 'accepted' as const : acceptedAt !== null ? 'needs_attention' as const
          : taskState === 'completed' ? 'awaiting_acceptance' as const : taskState }
    }) ?? []
    const accepted = milestones.filter(item => item.state === 'accepted').length
    const participants = new Map<string, {
      principalId: string
      kind: 'human' | 'ai'
      roles: ProjectOverview['participants'][number]['roles'][number][]
      taskIds: string[]
      projectRole: string | null
    }>()
    const add = (id: string | null, role: ProjectOverview['participants'][number]['roles'][number], taskId?: string, projectRole?: string) => {
      if (id === null) return
      const person = this.host.participant(page.spaceId, id, actorId)
      if (person === null || person.pageId !== null && !readable(person.pageId)) return
      const item = participants.get(id) ?? { principalId: id, kind: person.kind, roles: [], taskIds: [], projectRole: null }
      if (!item.roles.includes(role)) item.roles.push(role)
      if (taskId !== undefined && !item.taskIds.includes(taskId)) item.taskIds.push(taskId)
      if (projectRole !== undefined) item.projectRole = projectRole
      participants.set(id, item)
    }
    add(project.leadPersonId, 'lead')
    for (const id of project.memberPersonIds) add(id, 'member')
    for (const binding of project.agentBindings) add(binding.agentId, 'agent_binding', undefined, binding.role)
    for (const task of tasks) {
      const meta = this.host.taskMeta.get(task.id)
      add(task.assigneeAgentId ?? meta?.ownerPrincipalId ?? null, 'assignee', task.id)
      for (const id of meta?.collaboratorIds ?? []) add(id, 'collaborator', task.id)
    }
    for (const run of runs) add(run.ownerPrincipalId, 'executor', run.taskPageId)
    const people = [...participants.values()].sort((a, b) => a.principalId.localeCompare(b.principalId))
    return { ...project, projectId, title: page.title, taskIds, attentionTaskIds,
      taskCounts: counts(taskIds), phases, milestones, participants: people,
      participantCounts: { total: people.length, human: people.filter(item => item.kind === 'human').length,
        ai: people.filter(item => item.kind === 'ai').length },
      resourceRefs: project.resourceRefs.filter(resource => resource.type !== 'page' || readable(resource.objectId)),
      progress: { accepted, planned: milestones.length, ratio: milestones.length === 0 ? null : accepted / milestones.length } }
  }

  private taskAccepted(taskId: string): boolean {
    return this.host.taskAcceptance(taskId).current
  }

  /**
   * List active and archived logical projects the principal can currently read.
   * @param spaceId - containing space.
   * @param actorId - authenticated principal.
   * @param scope - optional additional current read restriction for delegated callers.
   * @returns one overview per active project page, with its independent project status.
   */
  listProjects(spaceId: string, actorId: string, scope: (pageId: string) => boolean = () => true): ProjectOverview[] {
    return [...this.host.pages.entries()].flatMap(([id, page]) => page.spaceId === spaceId && page.lifecycle === 'active'
      && page.kind === 'organization' && page.organizationRole === 'project' && this.host.canReadCurrent(id, actorId) && scope(id)
      ? [this.projectOverview(id, actorId, scope)] : [])
  }

  /**
   * Apply one project change, preserving its page identity and durable retry identity.
   * Retries return the current authorized aggregate without repeating the mutation.
   * @param input - action, actor, request identity, and displayed revision.
   * @param authorize - optional live delegation check, repeated inside the writer; omitted for trusted host calls.
   * @returns the current project overview after commit.
   */
  async applyProject(input: ProjectApplyRequest, authorize?: () => void): Promise<ProjectOverview> {
    return this.host.exclusive('workstream-projects', async () => {
      authorize?.()
      const digest = this.digest(input)
      const now = new Date().toISOString()
      this.receipt(input, digest, 0)
      if (input.action === 'create') {
        const fields = input.project ?? {}
        if (fields.title === undefined || fields.title.trim() === '') this.host.fail('page/forbidden', 'a project requires a title')
        const existing = [...this.host.pages.entries()].find(([, page]) => page.spaceId === input.spaceId
          && page.project?.requests.some(item => item.actorId === input.actorId && item.requestId === input.requestId))
        if (existing !== undefined) {
          this.host.assert(existing[0], input.actorId, 'write')
          this.replay(existing[1].project?.requests ?? [], input, digest)
          return this.projectOverview(existing[0], input.actorId)
        }
        this.validatePeople(input.spaceId, fields, input.actorId)
        this.host.assertLinks(fields.teamId ?? undefined, fields.objectiveIds ?? [])
        const initialProject = { spaceId: input.spaceId, revision: 1, description: fields.description ?? '',
          health: fields.health ?? 'unknown' as const, leadPersonId: fields.leadPersonId ?? null,
          memberPersonIds: [...new Set(fields.memberPersonIds ?? [])], agentBindings: [...(fields.agentBindings ?? [])],
          ...(fields.teamId == null ? {} : { teamId: fields.teamId }),
          ...(fields.objectiveIds === undefined ? {} : { objectiveIds: [...new Set(fields.objectiveIds)] }),
          resourceRefs: [], status: 'active' as const,
          requests: [this.receipt(input, digest, 1)] }
        projectRecord.parse({ ...initialProject, pageId: 'pending', createdAt: now, updatedAt: now })
        const page = await this.host.createPage({ spaceId: input.spaceId, actorId: input.actorId,
          requestId: input.requestId, title: fields.title, initialProject }, authorize)
        return this.projectOverview(page.id, input.actorId)
      }
      if (input.projectId === undefined) this.host.fail('page/not-found', 'the project id is required')
      const projectId = input.projectId
      const action = input.action
      return this.host.exclusive('tree', () => this.host.exclusive(`page:${projectId}`, async () => {
        this.host.assert(projectId, input.actorId, 'write')
        const page = this.host.page(projectId)
        if (page.spaceId !== input.spaceId || page.lifecycle !== 'active') this.host.fail('page/not-found', 'the project is unavailable')
        const current = this.project(page)
        if (this.replay(current.requests, input, digest)) return this.projectOverview(page.id, input.actorId)
        this.assertRevision(current.revision, input.expectedRevision)
        const fields = input.project ?? {}
        this.validatePeople(input.spaceId, fields, input.actorId)
        if (action === 'update') {
          this.host.assertLinks(fields.teamId == null || fields.teamId === current.teamId ? undefined : fields.teamId,
            (fields.objectiveIds ?? []).filter(id => current.objectiveIds?.includes(id) !== true))
        }
        let next = { ...current, revision: current.revision + 1, updatedAt: now }
        let title = page.title
        switch (action) {
          case 'update':
            title = fields.title ?? title
            next = { ...next, description: fields.description ?? current.description, health: fields.health ?? current.health,
              leadPersonId: fields.leadPersonId === undefined ? current.leadPersonId : fields.leadPersonId,
              memberPersonIds: fields.memberPersonIds === undefined ? current.memberPersonIds : [...new Set(fields.memberPersonIds)],
              agentBindings: fields.agentBindings === undefined ? current.agentBindings : [...fields.agentBindings],
              ...(fields.teamId === undefined ? {} : { teamId: fields.teamId }),
              ...(fields.objectiveIds === undefined ? {} : { objectiveIds: [...new Set(fields.objectiveIds)] }) }
            break
          case 'bind_resource': {
            if (input.resource === undefined) this.host.fail('page/forbidden', 'the resource is required')
            this.host.assertResource(input.spaceId, input.resource, input.actorId)
            const resource = input.resource
            next = { ...next, resourceRefs: [...current.resourceRefs.filter(item => item.id !== resource.id), resource] }
            break
          }
          case 'unbind_resource':
            if (input.resourceId === undefined) this.host.fail('page/forbidden', 'the resource id is required')
            next = { ...next, resourceRefs: current.resourceRefs.filter(item => item.id !== input.resourceId) }
            break
          case 'archive': next.status = 'archived'; break
          case 'restore': next.status = 'active'; break
          default: return assertNever(action)
        }
        if (title.trim() === '' || title.length > 300) this.host.fail('page/forbidden', 'a project title must contain 1 to 300 characters')
        next.requests = [...current.requests, this.receipt(input, digest, next.revision)]
        authorize?.()
        this.host.assert(page.id, input.actorId, 'write')
        const { id: _id, ...body } = page
        await this.host.pages.put(page.id, { ...body, title, updatedAt: now, project: projectRecord.parse(next) })
        this.host.changed(input.spaceId, 'project')
        return this.projectOverview(page.id, input.actorId)
      }))
    })
  }

  private validatePeople(spaceId: string, fields: NonNullable<ProjectApplyRequest['project']>, actorId: string): void {
    if (fields.leadPersonId != null) this.host.assertPerson(spaceId, fields.leadPersonId)
    for (const memberId of fields.memberPersonIds ?? []) this.host.assertPerson(spaceId, memberId)
    for (const binding of fields.agentBindings ?? []) this.host.assertAgent(spaceId, binding.agentId, actorId)
  }

  private emptyPlan(page: Page): StructuredPlanRecord {
    const level = page.kind === 'task' ? 'task' : page.organizationRole === 'project' ? 'project' : null
    if (level === null) this.host.fail('page/forbidden', 'only a project or task can own a formal plan')
    return { spaceId: page.spaceId, ownerPageId: page.id, level, revision: 0, versions: [], draftVersion: null,
      activeVersion: null, activations: [], milestoneAcceptances: [], requests: [] }
  }

  /**
   * Read immutable formal-plan versions and their current status.
   * @param ownerPageId - task or project page.
   * @param actorId - authenticated principal.
   * @returns revision zero when no formal plan exists.
   */
  structuredPlan(ownerPageId: string, actorId: string): StructuredPlanState {
    this.host.assert(ownerPageId, actorId, 'read')
    const { requests: _requests, ...record } = this.host.plans.get(ownerPageId) ?? this.emptyPlan(this.host.page(ownerPageId))
    return { ...record, versions: record.versions.map(version => ({ ...version,
      status: version.version === record.activeVersion ? 'active' : version.version === record.draftVersion ? 'draft' : 'superseded' })) }
  }

  /**
   * Read the caller's retained receipt without exposing other plan request identities.
   * @param ownerPageId - task or project page, checked for current read access.
   * @param actorId - authenticated principal recorded on the mutation.
   * @param requestId - exact durable mutation identity.
   * @returns a detached receipt, or undefined when no caller-owned receipt exists.
   */
  structuredPlanRequestReceipt(ownerPageId: string, actorId: string, requestId: string): StructuredPlanRequestReceipt | undefined {
    this.host.assert(ownerPageId, actorId, 'read')
    const receipt = this.host.plans.get(ownerPageId)?.requests.find(item => item.requestId === requestId && item.actorId === actorId)
    return receipt === undefined ? undefined : { ...receipt }
  }

  /**
   * Apply one formal plan lifecycle operation.
   * @param input - owner, expected revision, retry identity, and structured plan action.
   * @param authorize - optional live delegation check; omitted for trusted host calls.
   * @param source - trusted Host marker for an Agent-authored task draft.
   * @returns the current authorized plan state; unchanged content and repeated activation retain its revision.
   */
  async applyPlan(input: PlanApplyRequest, authorize?: () => void, source?: 'task_agent'): Promise<StructuredPlanState> {
    return this.host.exclusive(`formal-plan:${input.ownerPageId}`, async () => {
      authorize?.()
      this.host.assert(input.ownerPageId, input.actorId, 'write')
      const page = this.host.page(input.ownerPageId)
      if (page.lifecycle !== 'active') this.host.fail('page/forbidden', 'the plan owner is not active')
      const current = this.host.plans.get(page.id) ?? this.emptyPlan(page)
      const digest = this.digest(source === undefined ? input : { ...input, source })
      this.receipt(input, digest, 0)
      if (this.replay(current.requests, input, digest)) return this.structuredPlan(page.id, input.actorId)
      this.assertRevision(current.revision, input.expectedRevision)
      let next = { ...current, revision: current.revision + 1 }
      const now = new Date().toISOString()
      switch (input.action) {
        case 'create_draft':
        case 'revise_draft': {
          if (source === 'task_agent' && current.level !== 'task') this.host.fail('page/forbidden', 'A task planner can only draft a task plan.')
          if (input.action === 'revise_draft' && current.draftVersion === null) this.host.fail('page/revision-conflict', 'there is no draft to revise')
          if (input.plan === undefined) this.host.fail('page/forbidden', 'structured plan contents are required')
          const plan = structuredPlan.parse(input.plan)
          this.validatePlan(plan, page, input.actorId)
          const latest = current.versions.find(version => version.version === (current.draftVersion ?? current.activeVersion))
          const draftSource = source ?? (current.draftVersion === null ? undefined : latest?.source)
          if (latest !== undefined && draftSource === latest.source && this.planDigest(latest.plan) === this.planDigest(plan)) {
            next = current
            break
          }
          if (input.action === 'create_draft' && current.draftVersion !== null) this.host.fail('page/revision-conflict', 'a draft already exists')
          const version = (current.versions.at(-1)?.version ?? 0) + 1
          next = { ...next, draftVersion: version,
            versions: [...current.versions, { version, plan, createdAt: now, createdBy: input.actorId,
              ...(draftSource === undefined ? {} : { source: draftSource }) }] }
          break
        }
        case 'adopt_draft': {
          const selection = input.selection
          const draft = current.versions.find(item => item.version === current.draftVersion)
          if (!selection || !draft || selection.draftVersion !== draft.version || page.organizationRole !== 'project') {
            this.host.fail('page/revision-conflict', 'Select the current project planning draft.')
          }
          const selected = (all: readonly { id: string }[], ids: readonly string[]): boolean =>
            new Set(ids).size === ids.length && ids.every(id => all.some(item => item.id === id))
          if (!selected(draft.plan.milestones, selection.milestoneIds)
            || !selected(draft.plan.taskBlueprints, selection.taskBlueprintIds)) {
            this.host.fail('page/forbidden', 'The selection contains an unknown planning item.')
          }
          const plan = structuredClone(draft.plan)
          plan.milestones = plan.milestones.filter(item => selection.milestoneIds.includes(item.id))
          plan.taskBlueprints = plan.taskBlueprints.filter(item => selection.taskBlueprintIds.includes(item.id))
          if (plan.taskBlueprints.some(item => item.milestoneId !== undefined && !selection.milestoneIds.includes(item.milestoneId))) {
            this.host.fail('page/forbidden', 'Select the milestone of each linked task.')
          }
          const authorizeTask = (): void => {
            authorize?.()
            this.host.assert(page.id, input.actorId, 'write')
            if (this.host.page(page.id).lifecycle !== 'active' || this.project(this.host.page(page.id)).status !== 'active') {
              this.host.fail('page/forbidden', 'The project is no longer active.')
            }
          }
          authorizeTask()
          this.validatePlan(plan, page, input.actorId)
          for (const blueprint of plan.taskBlueprints) {
            const taskId = await this.host.createPlannedTask(page, input.actorId, draft.version, blueprint, authorizeTask)
            const milestone = plan.milestones.find(item => item.id === blueprint.milestoneId)
            if (milestone && !milestone.taskIds.includes(taskId)) milestone.taskIds.push(taskId)
          }
          this.validatePlan(plan, page, input.actorId)
          const version = (current.versions.at(-1)?.version ?? 0) + 1
          next = {
            ...next,
            versions: [...current.versions, { version, plan, createdAt: now, createdBy: input.actorId }],
            draftVersion: null,
            activeVersion: version,
            activations: [...current.activations, { version, at: now, actorId: input.actorId }],
          }
          break
        }
        case 'activate': {
          const draft = current.versions.find(version => version.version === (current.draftVersion ?? current.activeVersion))
          if (draft === undefined) this.host.fail('page/revision-conflict', 'there is no draft to activate')
          if (draft.source === 'task_agent') this.host.fail('page/forbidden', 'Review and select the steps of the task draft.')
          this.validatePlan(draft.plan, page, input.actorId)
          if (current.draftVersion === null) {
            next = current
            break
          }
          next = { ...next, activeVersion: draft.version, draftVersion: null,
            activations: [...current.activations, { version: draft.version, at: now, actorId: input.actorId }] }
          break
        }
        case 'adopt_task_draft': {
          const draft = current.versions.find(version => version.version === current.draftVersion)
          const selection = input.taskSelection
          if (current.level !== 'task' || draft?.source !== 'task_agent' || selection?.draftVersion !== draft.version) {
            this.host.fail('page/revision-conflict', 'Select the current Agent draft for this task.')
          }
          const phaseIds = new Set(selection.phaseIds)
          if (phaseIds.size !== selection.phaseIds.length
            || selection.phaseIds.some(id => !draft.plan.phases.some(phase => phase.id === id))) {
            this.host.fail('page/forbidden', 'The selection contains an unknown task step.')
          }
          if (phaseIds.size === 0) {
            next.draftVersion = null
            break
          }
          const plan = {
            ...draft.plan,
            phases: draft.plan.phases.filter(phase => phaseIds.has(phase.id))
              .map(phase => ({ ...phase, dependsOn: phase.dependsOn.filter(id => phaseIds.has(id)) })),
            milestones: draft.plan.milestones.filter(item => item.phaseId === null || phaseIds.has(item.phaseId)),
          }
          plan.taskBlueprints = plan.taskBlueprints.filter(item => item.milestoneId === undefined
            || plan.milestones.some(milestone => milestone.id === item.milestoneId))
          this.validatePlan(plan, page, input.actorId)
          const version = (current.versions.at(-1)?.version ?? 0) + 1
          next = { ...next, draftVersion: null, activeVersion: version,
            versions: [...current.versions, { version, plan, createdAt: now, createdBy: input.actorId }],
            activations: [...current.activations, { version, at: now, actorId: input.actorId }] }
          break
        }
        case 'accept_milestone': {
          const active = current.versions.find(version => version.version === current.activeVersion)
          if (input.milestoneId === undefined || active === undefined || !active.plan.milestones.some(item => item.id === input.milestoneId)
            || input.basis === undefined || input.basis.trim() === '') this.host.fail('page/forbidden', 'an active milestone and acceptance basis are required')
          if (current.milestoneAcceptances.some(item => item.version === active.version && item.milestoneId === input.milestoneId)) {
            this.host.fail('page/revision-conflict', 'the milestone is already accepted')
          }
          next = { ...next, milestoneAcceptances: [...current.milestoneAcceptances, { version: active.version,
            milestoneId: input.milestoneId, acceptedAt: now, acceptedBy: input.actorId, basis: input.basis }] }
          break
        }
        default: return assertNever(input.action)
      }
      next = { ...next, requests: [...current.requests, this.receipt(input, digest, next.revision)] }
      authorize?.()
      this.host.assert(page.id, input.actorId, 'write')
      await this.host.plans.put(page.id, structuredPlanRecord.parse(next))
      if (next.revision !== current.revision) this.host.changed(page.spaceId, 'formal-plan')
      return this.structuredPlan(page.id, input.actorId)
    })
  }

  private validatePlan(plan: StructuredPlan, owner: Page, actorId: string): void {
    const phaseIds = new Set(plan.phases.map(phase => phase.id))
    if (phaseIds.size !== plan.phases.length || new Set(plan.milestones.map(item => item.id)).size !== plan.milestones.length
      || new Set(plan.taskBlueprints.map(item => item.id)).size !== plan.taskBlueprints.length) this.host.fail('page/cycle', 'plan identifiers must be unique')
    const edges = new Map(plan.phases.map(phase => [phase.id, phase.dependsOn]))
    if (plan.phases.some(phase => phase.dependsOn.some(target => !phaseIds.has(target)))
      || plan.milestones.some(item => item.phaseId !== null && !phaseIds.has(item.phaseId))) this.host.fail('page/forbidden', 'a plan phase reference is missing')
    this.assertDag(edges)
    for (const item of [...plan.phases, ...plan.milestones]) {
      if (new Set(item.taskIds).size !== item.taskIds.length) this.host.fail('page/forbidden', 'mapped task identifiers must be unique')
      for (const taskId of item.taskIds) {
        this.host.assert(taskId, actorId, 'read')
        const task = this.host.page(taskId)
        if (task.kind !== 'task' || task.lifecycle !== 'active' || task.spaceId !== owner.spaceId || !this.host.canReadCurrent(taskId, actorId)
          || (owner.kind === 'task' ? taskId !== owner.id && !this.isDescendant(taskId, owner.id)
            : !this.host.relations.get(taskId)?.projectIds.includes(owner.id))) {
          this.host.fail('page/forbidden', 'plan tasks must be active tasks associated with their plan owner')
        }
      }
    }
  }

  private isDescendant(taskId: string, ownerId: string): boolean {
    let parentId = this.host.page(taskId).parentId
    const seen = new Set<string>()
    while (parentId !== null && !seen.has(parentId)) {
      if (parentId === ownerId) return true
      seen.add(parentId)
      parentId = this.host.page(parentId).parentId
    }
    return false
  }

  private emptyRelations(task: Page): TaskRelationsRecord {
    if (task.kind !== 'task') this.host.fail('not-a-task', 'only a task has task relations')
    return { spaceId: task.spaceId, taskPageId: task.id, revision: 0, projectIds: [], primaryProjectId: null,
      dependencyTaskIds: [...this.host.legacyDependencies.entries()]
        .flatMap(([, edge]) => edge.fromTaskPageId === task.id ? [edge.toTaskPageId] : []), requests: [] }
  }

  /**
   * Read the primary project of a task without an access check; callers filter by their own authority.
   * @param taskPageId - task page.
   * @returns the primary project id, or null when the task has none.
   */
  primaryProjectOf(taskPageId: string): string | null {
    return this.host.relations.get(taskPageId)?.primaryProjectId ?? null
  }

  /**
   * Read task associations without revealing inaccessible project or dependency IDs.
   * @param taskPageId - existing task page.
   * @param actorId - authenticated principal.
   * @returns current relation revision, initially zero.
   */
  taskRelations(taskPageId: string, actorId: string): TaskRelations {
    this.host.assert(taskPageId, actorId, 'read')
    const { requests: _requests, ...record } = this.host.relations.get(taskPageId) ?? this.emptyRelations(this.host.page(taskPageId))
    const projectIds = record.projectIds.filter(id => this.host.canRead(id, actorId))
    const dependencies = this.requirements(record).filter(item => this.host.canRead(item.taskId, actorId))
    const relatedTaskIds = (record.relatedTaskIds ?? []).filter(id => this.host.canRead(id, actorId))
    return { ...record, dependencies, projectIds, relatedTaskIds, primaryProjectId:
      record.primaryProjectId !== null && projectIds.includes(record.primaryProjectId)
        ? record.primaryProjectId : null, dependencyTaskIds: record.dependencyTaskIds.filter(id => this.host.canRead(id, actorId)) }
  }

  /**
   * Atomically replace the specified project links and task dependencies after DAG validation.
   * @param input - current relation revision and authorized replacement sets.
   * @param authorize - optional live delegation check; omitted for trusted host calls.
   * @returns current authorized links; no execution or task body is duplicated.
   */
  async relateTask(input: TaskRelationsRequest, authorize?: () => void): Promise<TaskRelations> {
    return this.host.exclusive('task-relations', async () => {
      authorize?.()
      const { task, next, replayed } = this.prepareRelations(input)
      if (!replayed) {
        this.host.assert(task.id, input.actorId, 'write')
        await this.host.relations.put(task.id, next)
        this.host.changed(task.spaceId, 'task-relations')
      }
      return this.taskRelations(task.id, input.actorId)
    })
  }

  /**
   * Check relation permissions, references, revision, and DAG without reserving or mutating records.
   * The writer repeats this check after serialization.
   * @param input - exact proposed relation mutation.
   */
  validateTaskRelations(input: TaskRelationsRequest): void { this.prepareRelations(input) }

  private prepareRelations(input: TaskRelationsRequest): { task: Page; next: TaskRelationsRecord; replayed: boolean } {
    this.host.assert(input.taskPageId, input.actorId, 'write')
    const task = this.host.page(input.taskPageId)
    if (task.lifecycle !== 'active') this.host.fail('page/forbidden', 'the task is not active')
    const current = this.host.relations.get(task.id) ?? this.emptyRelations(task)
    const digest = this.digest(input)
    this.receipt(input, digest, 0)
    if (this.replay(current.requests, input, digest)) return { task, next: current, replayed: true }
    this.assertRevision(current.revision, input.expectedRevision)
    const projectIds = input.projectIds === undefined ? current.projectIds : [...new Set(input.projectIds)]
    if (input.dependencies !== undefined && input.dependencyTaskIds !== undefined) {
      this.host.fail('page/forbidden', 'use dependencies or legacy dependencyTaskIds, not both')
    }
    const dependencies = input.dependencies === undefined
      ? input.dependencyTaskIds === undefined ? this.requirements(current)
        : [...new Set(input.dependencyTaskIds)].map(taskId => ({ taskId, requires: 'accepted' as const }))
      : [...input.dependencies]
    const dependencyTaskIds = dependencies.map(item => item.taskId)
    if (new Set(dependencyTaskIds).size !== dependencyTaskIds.length) this.host.fail('page/forbidden', 'each prerequisite task must occur once')
    const primaryProjectId = input.primaryProjectId === undefined ? current.primaryProjectId : input.primaryProjectId
    if (primaryProjectId !== null && !projectIds.includes(primaryProjectId)) this.host.fail('page/forbidden', 'the primary project must be in the project links')
    for (const removedId of [...current.projectIds.filter(id => !projectIds.includes(id)),
      ...current.dependencyTaskIds.filter(id => !dependencyTaskIds.includes(id))]) this.host.assert(removedId, input.actorId, 'read')
    if (primaryProjectId !== current.primaryProjectId && current.primaryProjectId !== null) {
      this.host.assert(current.primaryProjectId, input.actorId, 'read')
    }
    for (const projectId of projectIds) {
      this.host.assert(projectId, input.actorId, 'read')
      const project = this.host.page(projectId)
      this.project(project)
      if (project.spaceId !== task.spaceId || project.lifecycle !== 'active') this.host.fail('page/forbidden', 'task projects must be active pages in the same space')
    }
    for (const dependencyId of dependencyTaskIds) {
      this.host.assert(dependencyId, input.actorId, 'read')
      const dependency = this.host.page(dependencyId)
      if (dependency.kind !== 'task' || dependency.spaceId !== task.spaceId || dependency.lifecycle !== 'active') this.host.fail('page/forbidden', 'dependencies must be active tasks in the same space')
    }
    const edges = this.dependencyMap(task.spaceId)
    edges.set(task.id, dependencyTaskIds)
    this.assertDag(edges)
    const relatedTaskIds = input.relatedTaskIds === undefined ? current.relatedTaskIds ?? [] : [...new Set(input.relatedTaskIds)]
    for (const relatedId of relatedTaskIds) {
      if (relatedId === task.id) this.host.fail('page/forbidden', 'a task cannot be related to itself')
      this.host.assert(relatedId, input.actorId, 'read')
      const related = this.host.page(relatedId)
      if (related.kind !== 'task' || related.spaceId !== task.spaceId || related.lifecycle !== 'active') this.host.fail('page/forbidden', 'related tasks must be active tasks in the same space')
    }
    const next = taskRelationsRecord.parse({ ...current, projectIds, primaryProjectId, dependencyTaskIds, dependencies, relatedTaskIds,
      revision: current.revision + 1, requests: [...current.requests, this.receipt(input, digest, current.revision + 1)] })
    return { task, next, replayed: false }
  }

  /**
   * Preserve the trusted legacy plan writer's additive dependency behavior in the authoritative relation row.
   * @param taskPageId - task already checked by the legacy writer.
   * @param targets - additional dependencies accepted by that writer.
   * @returns resolution after the dependency set is durable.
   */
  async appendLegacyDependencies(taskPageId: string, targets: readonly string[]): Promise<void> {
    return this.host.exclusive('task-relations', async () => {
      const task = this.host.page(taskPageId)
      const current = this.host.relations.get(taskPageId) ?? this.emptyRelations(task)
      const dependencyTaskIds = [...new Set([...current.dependencyTaskIds, ...targets])]
      const edges = this.dependencyMap(task.spaceId)
      edges.set(taskPageId, dependencyTaskIds)
      this.assertDag(edges)
      const dependencies = [...this.requirements(current), ...targets.filter(id => !current.dependencyTaskIds.includes(id))
        .map(taskId => ({ taskId, requires: 'accepted' as const }))]
      await this.host.relations.put(taskPageId, { ...current, dependencyTaskIds, dependencies, revision: current.revision + 1 })
    })
  }

  /**
   * Project the authoritative dependency set, replacing legacy edges once a task owns a relation record.
   * @param spaceId - containing space.
   * @returns dependency records with stable task-pair identities.
   */
  dependencies(spaceId: string): (DependencyRecord & { id: string })[] {
    return [...this.dependencyMap(spaceId)].flatMap(([fromTaskPageId, targets]) => targets.map((toTaskPageId) => {
      const relation = this.host.relations.get(fromTaskPageId)
      const requires = relation === undefined ? 'accepted' : this.requirements(relation).find(item => item.taskId === toTaskPageId)?.requires ?? 'accepted'
      return { id: `${fromTaskPageId}\0${toTaskPageId}`, spaceId, fromTaskPageId, toTaskPageId, kind: 'finish-to-start' as const, requires }
    }))
  }

  private requirements(record: Pick<TaskRelationsRecord, 'dependencies' | 'dependencyTaskIds'>): TaskDependency[] {
    return record.dependencies ?? record.dependencyTaskIds.map(taskId => ({ taskId, requires: 'accepted' }))
  }

  private dependencyMap(spaceId: string): Map<string, string[]> {
    const edges = new Map<string, string[]>()
    for (const [, edge] of this.host.legacyDependencies.entries()) {
      if (edge.spaceId !== spaceId || this.host.relations.get(edge.fromTaskPageId) !== undefined) continue
      edges.set(edge.fromTaskPageId, [...(edges.get(edge.fromTaskPageId) ?? []), edge.toTaskPageId])
    }
    for (const [id, relation] of this.host.relations.entries()) if (relation.spaceId === spaceId) edges.set(id, relation.dependencyTaskIds)
    return edges
  }

  private assertDag(edges: ReadonlyMap<string, readonly string[]>): void {
    const visiting = new Set<string>()
    const complete = new Set<string>()
    const visit = (node: string): void => {
      if (visiting.has(node)) this.host.fail('page/cycle', 'dependencies must form an acyclic graph')
      if (complete.has(node)) return
      visiting.add(node)
      for (const next of edges.get(node) ?? []) visit(next)
      visiting.delete(node)
      complete.add(node)
    }
    for (const node of edges.keys()) visit(node)
  }
}
