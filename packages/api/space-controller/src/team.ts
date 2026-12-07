/** Teams Remote over the space ledger and native task execution. @module dsh-api-space-controller/team */

import { Context } from '@moonweaveai/cordis'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@moonweaveai/cantilune-typert-protocol'
import type {} from '@moonweaveai/cantilune-agent'
import { ApprovalRequestId } from '@moonweaveai/cantilune-user-approval/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm/brand'
import { z } from 'zod'
import type {} from '@moonweaveai/cantilune-user-questions'
import type { ProjectionDefinition } from '@moonweaveai/cantilune-session-projection'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { FileUploadReceiptId } from '@moonweaveai/cantilune-client-file-upload/types'
import type {} from '@moonweaveai/cantilune-attachment'
import { SessionId } from '@moonweaveai/cantilune-session'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import { teamMembers, teamTasks, teamTaskPage } from '@moonweaveai/cantilune-space/types'
import type { TeamMessageRequest, TeamDispatchRecord, TeamOverview, TeamTaskPage, TeamTaskGroup, TeamTask, TeamActivityPage, AgentRecord, SpaceSnapshot } from '@moonweaveai/cantilune-space/types'
import { mediaTypeFor } from './mount.ts'
import { intersectPreset } from './gates.ts'
import type {} from './index.ts'
import type {} from './types.ts'


const attentionTimeSchema = z.object({ callId: z.string().transform(ToolCallId), at: z.string() }).strict()
const teamAttentionSchema = z.object({
  approvals: z.array(z.object({ id: z.string().transform(ApprovalRequestId), at: z.string(), detail: z.string().nullable() }).strict()),
  questions: z.array(attentionTimeSchema), questionTimes: z.array(attentionTimeSchema),
}).strict()
type TeamAttentionState = z.infer<typeof teamAttentionSchema>
type AttentionQuestionTime = z.infer<typeof attentionTimeSchema>

function rememberQuestion(rows: readonly AttentionQuestionTime[], value: AttentionQuestionTime): AttentionQuestionTime[] {
  const index = rows.findIndex(row => row.callId === value.callId)
  return index < 0 ? [...rows, value] : rows.with(index, value)
}

const teamAttentionProjection = {
  key: 'teamsAttention', stateSchema: teamAttentionSchema, stateVersion: 1,
  init: () => ({ approvals: [], questions: [], questionTimes: [] }),
  apply(state, event) {
    if (event.type === 'approval/asked') {
      const value = { id: event.data.id, at: new Date(event.time).toISOString(), detail: event.data.reason ?? null }
      const index = state.approvals.findIndex(row => row.id === value.id)
      return { ...state, approvals: index < 0 ? [...state.approvals, value] : state.approvals.with(index, value) }
    }
    if (event.type === 'approval/decided') {
      if (!state.approvals.some(row => row.id === event.data.id)) return state
      return { ...state, approvals: state.approvals.filter(row => row.id !== event.data.id) }
    }
    if (event.type === 'tool/call' && event.data.name === 'ask_user_question') {
      const value = { callId: event.data.callId, at: new Date(event.time).toISOString() }
      return { ...state, questions: rememberQuestion(state.questions, value), questionTimes: rememberQuestion(state.questionTimes, value) }
    }
    if (event.type === 'tool/result') {
      const callId = event.data.message.source.callId
      if (!state.questions.some(row => row.callId === callId)) return state
      return { ...state, questions: state.questions.filter(row => row.callId !== callId) }
    }
    return state
  },
} satisfies ProjectionDefinition<'teamsAttention', TeamAttentionState>

declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Native approvals, pending question calls, and retained question-call times for Teams attention. */
    teamsAttention: TeamAttentionState
  }
}

/** Limits inherited from the host's configured listing budget. */
export interface TeamConfig { readonly pageLimit: number }

declare module '@moonweaveai/cordis' {
  interface Context { /** Durable Teams orchestration. */ teamController: TeamController }
}

/** Owns member projections and committed message dispatch; reads never start execution. */
export class TeamController extends TypertRemoteService {
  static inject = ['spaceRegistry', 'spaceController']
  private readonly activityWrites = new Set<Promise<void>>()
  private readonly pending = new Map<string, Promise<TeamDispatchRecord & { id: string }>>()

  /**
   * Install Teams alongside the space capability.
   * @param ctx - current space and native execution services.
   * @param config - validated host listing limit.
   */
  constructor(ctx: Context, private readonly config: TeamConfig) {
    super(ctx, 'teamController', { namespace: 'teams' })
    ctx.inject(['sessionProjections'], (ctx) => {
      ctx.effect(() => ctx.sessionProjections.register(teamAttentionProjection), 'teams.attention')
    })
    ctx.effect(() => async () => { await Promise.allSettled([...this.pending.values(), ...this.activityWrites]) }, 'teams.dispatches')
    ctx.on('session/event', (session, event) => {
      const action = event.type === 'approval/asked' ? 'approval-requested' : event.type === 'approval/decided' ? 'approval-outcome-recorded'
        : event.type === 'tool/call' && event.data.name === 'ask_user_question' ? 'input-requested'
          : event.type === 'user/message' && event.data.source.kind === 'user-question-reply' ? 'input-answer-recorded' : null
      if (action === null) return
      const run = ctx.spaceRegistry.getSessionRun(String(session.id))
      if (run === undefined) return
      const actorId = event.type === 'approval/decided' || event.type === 'user/message' ? 'native-runtime' : run.ownerPrincipalId
      const details = `Session ${session.id}, event ${event.seq}${event.type === 'approval/decided' ? `, outcome ${event.data.outcome}` : ''}`
      const operation = ctx.spaceRegistry.recordTeamActivity(run.spaceId, actorId, action, run.taskPageId, details)
      this.activityWrites.add(operation)
      void operation.catch((error: unknown) => { ctx.logger.error('Teams interaction activity could not be indexed; inspect the native session log.', error) })
        .finally(() => { this.activityWrites.delete(operation) })
    })
  }

  /**
   * Read actual people, AI members, tasks, and activity in the currently authorized space.
   * @param request - space and authenticated product person selected by the local owner.
   * @returns overview with bounded group and activity pages.
   */
  @Remote('overview')
  overview(request: { readonly spaceId: string; readonly actorId: string }): TeamOverview {
    return this.readAuthorized(() => {
      this.assertLocalActor()
      const registry = this.ctx.spaceRegistry
      const snapshot = registry.snapshot(request.spaceId, request.actorId)
      const tasks = this.taskProjection(snapshot)
      const activity = registry.teamActivity({ ...request, limit: this.config.pageLimit, cursor: null })
      const groups: readonly TeamTaskGroup[] = ['needsAttention', 'inProgress', 'notStarted', 'recentComplete']
      return { attentionTaskIds: tasks.filter(task => task.group === 'needsAttention').map(task => task.id),
        members: teamMembers(snapshot).map(member => ({ ...member,
          recentActivity: registry.teamActivity({ ...request, memberId: member.id, limit: this.config.pageLimit, cursor: null }).items })),
        groups: groups.map(group => teamTaskPage(tasks, group, this.config.pageLimit, null)), activity }
    })
  }

  /**
   * Continue one deterministically ordered task group after current access filtering.
   * @param request - group, optional member, search, and last returned task id.
   * @returns bounded task page.
   */
  @Remote('tasks')
  tasks(request: {
    readonly spaceId: string
    readonly actorId: string
    readonly group: TeamTaskGroup
    readonly memberId?: string
    readonly query?: string
    readonly cursor?: string | null
  }): TeamTaskPage {
    return this.readAuthorized(() => {
      const { snapshot, query } = this.taskSearch(request)
      const tasks = this.taskProjection(snapshot).filter(task => (request.memberId === undefined
        || task.assigneeId === request.memberId) && task.title.toLocaleLowerCase().includes(query))
      return teamTaskPage(tasks, request.group, this.config.pageLimit, request.cursor ?? null)
    })
  }

  /** Recheck the local viewer's space access and normalize the task search text. */
  private taskSearch(request: { readonly spaceId: string; readonly actorId: string; readonly query?: string }) {
    this.assertLocalActor()
    const snapshot = this.ctx.spaceRegistry.snapshot(request.spaceId, request.actorId)
    this.ctx.spaceRegistry.teamActivity({ spaceId: request.spaceId, actorId: request.actorId, limit: 1, cursor: null })
    return { snapshot, query: request.query?.trim().toLocaleLowerCase() ?? '' }
  }

  /**
   * Read one current task, including manual action permissions, outside initial group pages.
   * @param request - authorized space, person, and task identity.
   * @returns the readable task or null when it is unavailable.
   */
  @Remote('task')
  task(request: { readonly spaceId: string; readonly actorId: string; readonly pageId: string }): { task: TeamTask | null } {
    return this.readAuthorized(() => {
      this.assertLocalActor()
      const snapshot = this.ctx.spaceRegistry.snapshot(request.spaceId, request.actorId)
      return { task: this.taskProjection(snapshot, true).find(task => task.id === request.pageId) ?? null }
    })
  }

  /**
   * Start, submit, or independently accept an explicitly assigned human task.
   * @param request - task, acting person, action, and required submission or acceptance note.
   * @returns the saved task identity after durable state and activity writes.
   */
  @Remote('humanTask')
  async humanTask(request: { readonly pageId: string; readonly actorId: string; readonly action: 'start' | 'submit' | 'accept'; readonly note?: string }): Promise<{ pageId: string }> {
    this.assertLocalActor()
    const page = await this.ctx.spaceRegistry.advanceHumanTask(request)
    return { pageId: page.id }
  }

  /**
   * Search canceled and accepted history without placing it in the four default work groups.
   * @param request - current space, optional member/status/search, and last returned task id.
   * @returns historical task page with group history and original task statuses.
   */
  @Remote('history')
  history(request: {
    readonly spaceId: string
    readonly actorId: string
    readonly memberId?: string
    readonly status?: 'done' | 'cancelled'
    readonly query?: string
    readonly cursor?: string | null
  }): TeamTaskPage {
    return this.readAuthorized(() => {
      const { snapshot, query } = this.taskSearch(request)
      const tasks = teamTasks(snapshot, new Date().toISOString(), true).filter(task => (task.status === 'done' || task.status === 'cancelled')
        && (request.status === undefined || task.status === request.status)
        && (request.memberId === undefined || task.assigneeId === request.memberId) && task.title.toLocaleLowerCase().includes(query))
        .map(task => ({ ...task, group: 'history' as const }))
      return teamTaskPage(tasks, 'history', this.config.pageLimit, request.cursor ?? null)
    })
  }

  /**
   * Read the global or member activity log without exposing currently inaccessible targets.
   * @param request - current space, viewer, optional member, and last returned activity id.
   * @returns bounded durable activity page.
   */
  @Remote('activity')
  activity(request: {
    readonly spaceId: string
    readonly actorId: string
    readonly memberId?: string
    readonly cursor?: string | null
  }): TeamActivityPage {
    return this.readAuthorized(() => {
      this.assertLocalActor()
      return this.ctx.spaceRegistry.teamActivity({ ...request, limit: this.config.pageLimit, cursor: request.cursor ?? null })
    })
  }

  /**
   * Undo one recorded operation by running its stored inverse. A target that changed since refuses with
   * `activity/changed-since`; reusing `requestId` after a lost response returns the first result.
   * @param request - current space, undoing person, activity row, and caller-minted request identity.
   * @returns the reversed row and the row that records the undo.
   */
  @Remote('undoActivity')
  async undoActivity(request: {
    readonly spaceId: string
    readonly actorId: string
    readonly activityId: string
    readonly requestId: string
  }): Promise<{ readonly activityId: string; readonly undoActivityId: string }> {
    this.assertLocalActor()
    const { activityId, undoActivityId } = await this.ctx.spaceRegistry.undoActivity({ ...request, source: 'ui' })
    return { activityId, undoActivityId }
  }

  /**
   * Save fields on an existing person, retaining their people-directory identity.
   * @param request - existing member, fields to update, and the optional loaded role description.
   * @returns the member id after a durable save.
   */
  @Remote('saveHuman')
  async saveHuman(request: {
    readonly spaceId: string
    readonly actorId: string
    readonly principalId: string
    readonly responsibility?: string
    readonly roleDescription?: string
    readonly expectedRoleDescription?: string
    readonly collaboratorIds?: readonly string[]
    readonly displayName?: string
    readonly avatar?: AgentRecord['avatar']
  }): Promise<{ principalId: string }> {
    this.assertLocalActor()
    try {
      await this.ctx.spaceRegistry.setMemberResponsibility(
        request.spaceId, request.principalId, request.responsibility, request.actorId, request,
      )
    } catch (error) {
      if (error instanceof SpaceStateError && error.code === 'page/revision-conflict') {
        throw new RemoteError('teams/member-description-conflict', error.message, {})
      }
      throw error
    }
    return { principalId: request.principalId }
  }

  /**
   * Commit Send exactly once: humans receive a queued task, AI members receive a native run.
   * A failed or interrupted receipt is returned on replay and never silently starts another run.
   * @param request - stable request identity and original message payload.
   * @returns durable task/run receipt; sent means admission, never completion or human acceptance.
   */
  @Remote('sendMessage')
  async sendMessage(request: TeamMessageRequest): Promise<TeamDispatchRecord & { id: string }> {
    this.assertLocalActor()
    if (request.sourceSessionId != null) {
      const sessions = this.ctx.get('sessionController')
      if (sessions === undefined) throw new Error('message sources require the native session service')
      const resolved = await sessions.resolveAgent(SessionId(request.sourceSessionId))
      if ('error' in resolved) throw new Error('the source conversation is unavailable')
    }
    return this.dispatch(request)
  }

  /**
   * Dispatch a message already authorized by a live AI work set.
   * @param request - authorizing person and exact current context subset.
   * @param fromPrincipalId - originating AI member for delegation; its live work set caps the new task.
   * @returns durable send receipt.
   */
  async dispatch(request: TeamMessageRequest, fromPrincipalId?: string): Promise<TeamDispatchRecord & { id: string }> {
    const registry = this.ctx.spaceRegistry
    const receipt = await registry.reserveTeamDispatch(request)
    const existing = this.pending.get(receipt.id)
    if (existing !== undefined) return existing
    const run = this.execute(receipt.id, fromPrincipalId)
    this.pending.set(receipt.id, run)
    try { return await run } finally { if (this.pending.get(receipt.id) === run) this.pending.delete(receipt.id) }
  }

  private async execute(id: string, fromPrincipalId?: string): Promise<TeamDispatchRecord & { id: string }> {
    const registry = this.ctx.spaceRegistry
    const receipt = registry.getTeamDispatch(id)
    if (receipt.state !== 'pending') {
      if (receipt.state === 'starting') return registry.updateTeamDispatch(id, { state: 'interrupted',
        runId: receipt.runId
          ?? registry.snapshot(receipt.spaceId, receipt.actorId).runs.find(run => run.taskPageId === receipt.taskPageId)?.id ?? null,
        error: 'Dispatch was interrupted. Inspect the linked execution before creating another task.' })
      return receipt
    }
    try {
      const delegated = fromPrincipalId === undefined ? undefined : this.delegationScope(receipt, fromPrincipalId)
      const source = delegated?.workSet
      const origin = delegated?.origin
      const taskPageId = await registry.prepareTeamTask(id)
      await registry.updateTeamDispatch(id, { state: 'starting' })
      const attachmentPageIds = await this.attachFiles(receipt, taskPageId)
      const member = registry.getAgent(receipt.targetPrincipalId)
      if (member === undefined) return await registry.updateTeamDispatch(id, { state: 'sent' })
      const presets = this.ctx.get('permissionPresets')
      if (presets === undefined || this.ctx.get('sessionController') === undefined || this.ctx.get('agents') === undefined) {
        throw new Error('AI task execution requires the session, agent and permission-preset services')
      }
      const senderPreset = source === undefined ? member.toolPreset
        : intersectPreset(presets, source.toolPreset, origin?.toolPreset ?? source.toolPreset)
      const preset = intersectPreset(presets, senderPreset, member.toolPreset)
      const started = await registry.startRun({ taskPageId, ownerPrincipalId: member.id, actorId: receipt.actorId,
        readablePageIds: [...receipt.contextPageIds, ...attachmentPageIds], toolPreset: preset, hold: true,
        spaceReadable: member.readableScope === 'space' && (source === undefined || source.spaceReadable && origin?.readableScope === 'space'),
        spaceWritable: member.writableScope === 'space' && (source === undefined || source.spaceWritable && origin?.writableScope === 'space') })
      await registry.updateTeamDispatch(id, { runId: started.run.id })
      const conversation = registry.getAgentConversation(member.id, receipt.actorId)
      const live = conversation === null ? undefined : this.ctx.get('agents')?.get(SessionId(conversation))
      const reuse = conversation !== null && live?.status !== 'running' && registry.getSessionRun(conversation)?.endedAt !== null
        ? conversation : null
      const taskPage = registry.getPage(taskPageId)
      if (taskPage === undefined) throw new SpaceStateError('page/not-found', 'the page is unavailable')
      await this.ctx.spaceController.executeHeldRun(started, { title: taskPage.title,
        objective: receipt.text, acceptanceCriteria: '', owner: member }, reuse)
      await registry.recordTeamActivity(receipt.spaceId, member.id, 'team-task-started', taskPageId, receipt.text)
      return await registry.updateTeamDispatch(id, { state: 'sent' })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'task dispatch failed'
      const reserved = registry.getTeamDispatch(id)
      const run = reserved.runId === null ? null : registry.getRun(reserved.runId)
      return registry.updateTeamDispatch(id, { state: run !== null && run.phase !== 'failed' ? 'interrupted' : 'failed', error: message })
    }
  }

  private delegationScope(receipt: TeamDispatchRecord, fromPrincipalId: string) {
    const registry = this.ctx.spaceRegistry
    registry.assertCollaborator(fromPrincipalId, receipt.targetPrincipalId, receipt.actorId)
    if (!registry.getSpace(receipt.spaceId)?.settings.agentMayStartRuns) throw new Error('this space does not allow agent-started tasks')
    const origin = registry.getAgent(fromPrincipalId)
    if (origin?.status !== 'active' || receipt.sourceSessionId === null) throw new Error('the delegating member is not active')
    const ordinary = registry.getSessionWorkSet(receipt.sourceSessionId)
    const attempt = registry.getSessionRun(receipt.sourceSessionId)
    let workSet = ordinary
    if (attempt !== undefined && (attempt.endedAt === null || ordinary === undefined)) {
      if (attempt.endedAt !== null || attempt.phase !== 'running') throw new Error('the delegating task no longer accepts operations')
      workSet = registry.getRunWorkSet(attempt.id)
    }
    if (workSet === undefined || workSet.authorizedBy !== receipt.actorId || workSet.aiMemberId !== fromPrincipalId) {
      throw new Error('the delegating conversation no longer has this member authorization')
    }
    for (const pageId of receipt.contextPageIds) registry.assertWorkSetPage(workSet.id, pageId, 'read')
    return { workSet, origin }
  }

  private async attachFiles(receipt: TeamDispatchRecord & { id: string }, taskPageId: string): Promise<string[]> {
    const pageIds: string[] = []
    for (const attachment of receipt.attachments) {
      let file: { data: string; fileName: string; mediaType: string }
      if (attachment.type === 'image') {
        file = { data: attachment.data, mediaType: attachment.mediaType,
          fileName: attachment.name ?? `image.${attachment.mediaType.split('/')[1]}` }
      } else {
        if (receipt.sourceSessionId === null) throw new Error('file attachments require their original conversation')
        const agent = this.ctx.get('agents')?.get(SessionId(receipt.sourceSessionId))
        const uploads = this.ctx.get('fileUploads')
        const storage = this.ctx.get('attachments')
        if (agent === undefined || uploads === undefined || storage === undefined) throw new Error('the original conversation file service is unavailable')
        const ref = uploads.resolve(agent, brandString<FileUploadReceiptId>(attachment.receiptId))
        if (ref === undefined) throw new Error('the file upload is unavailable in the original conversation; attach it again')
        const chunks: Buffer[] = []
        for await (const chunk of storage.readFileStream(ref)) chunks.push(Buffer.from(chunk))
        file = { data: Buffer.concat(chunks).toString('base64'), fileName: ref.name, mediaType: mediaTypeFor(ref.name) }
      }
      const uploaded = await this.ctx.spaceRegistry.upload({ ...file, spaceId: receipt.spaceId,
        parentId: taskPageId, authorId: receipt.actorId })
      pageIds.push(uploaded.page.id)
      await this.ctx.spaceRegistry.updateTeamDispatch(receipt.id, { attachmentPageIds: [...pageIds] })
      await this.ctx.spaceRegistry.recordTeamActivity(receipt.spaceId, receipt.actorId, 'team-task-file-attached', uploaded.page.id, file.fileName)
    }
    return pageIds
  }

  private taskProjection(snapshot: SpaceSnapshot, includeHistory = false): TeamTask[] {
    return this.nativeAttention(teamTasks(snapshot, new Date().toISOString(), includeHistory))
  }

  private nativeAttention(tasks: readonly TeamTask[]): TeamTask[] {
    return tasks.map((task) => {
      if (task.status === 'done' || task.status === 'cancelled') return task
      const attention: { at: string; detail: string | null }[] = []
      for (const sessionId of task.sessionIds) {
        const run = this.ctx.spaceRegistry.getSessionRun(sessionId)
        if (run === undefined || run.taskPageId !== task.id || run.endedAt !== null) continue
        const agent = this.ctx.get('agents')?.get(SessionId(sessionId))
        if (agent === undefined) continue
        const state = this.ctx.get('sessionProjections')?.stateOf(agent.session, 'teamsAttention')
        if (state === undefined) throw new Error('Teams native attention requires its session projection')
        attention.push(...state.approvals.map(({ at, detail }) => ({ at, detail })),
          ...state.questions.map(({ at }) => ({ at, detail: null })))
        if (this.ctx.get('userQuestions') !== undefined) {
          const questions = this.ctx.get('sessionProjections')?.stateOf(agent.session, 'userQuestions')
          for (const question of questions?.questions.active ?? []) {
            attention.push({ at: state.questionTimes.find(row => row.callId === question.callId)?.at ?? task.startedAt ?? task.createdAt,
              detail: question.questions[0]?.question ?? null })
          }
        }
      }
      const first = attention.toSorted((a, b) => a.at.localeCompare(b.at))[0]
      return first === undefined ? task : { ...task, group: 'needsAttention', attentionAt: first.at, stage: first.detail ?? task.stage }
    })
  }

  private readAuthorized<T>(operation: () => T): T {
    try { return operation() } catch (error) {
      if (error instanceof SpaceStateError && ['page/forbidden', 'space/not-member', 'forbidden', 'not-member'].includes(error.code)) {
        throw new RemoteError('teams/forbidden', error.message, {})
      }
      throw error
    }
  }

  private assertLocalActor(): void {
    if (principalOf(this.ctx.invocation) !== undefined) throw new RemoteError('teams/forbidden',
      'Teams requires the authenticated local product session.', {})
  }
}
