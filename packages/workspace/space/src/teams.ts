/** Permission-filtered member and task views over the existing space ledger. @module orsus-space/teams */

import type { AgentRecord, PageRecord, RunRecord, MemberRole, TaskMetaRecord } from './spec.ts'
import type { SpaceSnapshot, TaskVerificationFor } from './public-types.ts'
import type { TaskAcceptanceReason, TaskHistoricalAcceptanceState } from './task-acceptance.ts'

/** Stable task groups, with human review taking precedence over execution. */
export type TeamTaskGroup = 'needsAttention' | 'inProgress' | 'notStarted' | 'recentComplete'

/** One authorized task and its native execution facts. */
export interface TeamTask {
  readonly id: string
  readonly title: string
  readonly assigneeId: string | null
  readonly human: boolean
  readonly humanSubmission: NonNullable<TaskMetaRecord['humanTask']>['submission']
  readonly humanActions: readonly ('start' | 'submit' | 'accept')[]
  readonly group: TeamTaskGroup | 'history'
  readonly status: NonNullable<PageRecord['status']>
  /** Current execution or review detail; terminal and ready tasks omit historical progress. */
  readonly stage: string | null
  readonly activeRunCount: number
  readonly runIds: readonly string[]
  readonly sessionIds: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
  readonly startedAt: string | null
  readonly acceptedAt: string | null
  /** Current acceptance failure; historical acceptance time remains available separately. */
  readonly acceptanceReason?: TaskAcceptanceReason | null
  /** Historical independent receipt, including when current versions require revalidation. */
  readonly historicalAcceptance?: TaskHistoricalAcceptanceState
  /** Later working revisions are separate from the selected evidence and its acceptance. */
  readonly workingCopy?: NonNullable<SpaceSnapshot['taskMeta'][number]['workingCopy']>
  /** Generated project verification; present only in explicit history, outside business task groups. */
  readonly verificationFor?: TaskVerificationFor
  readonly attentionAt: string | null
}

/** A page of one task group. Cursor is the last returned task id. */
export interface TeamTaskPage {
  readonly group: TeamTaskGroup | 'history'
  readonly items: readonly TeamTask[]
  readonly total: number
  readonly nextCursor: string | null
}

/** Human identities come from the existing people directory. */
export interface TeamMember {
  readonly id: string
  readonly kind: 'human' | 'ai'
  readonly name: string
  readonly avatar: AgentRecord['avatar']
  readonly responsibility: string
  readonly roleDescription: string
  readonly instructions: string | null
  readonly modelId: string | null
  readonly status: 'active' | 'paused' | 'archived'
  readonly collaboratorIds: readonly string[]
  /**
   * Present for an agent from {@link SpaceSnapshot.directoryAgents}. It can be assigned to tasks; it is not a Space
   * member, so project bindings, team messages, and task runs refuse it.
   */
  readonly directory?: true
  readonly permissions: { readonly readableScope: 'space' | 'selected'; readonly writableScope: 'space' | 'selected'; readonly toolPreset: string | null; readonly role: MemberRole | null }
}

/**
 * Project members using the directory and AI configuration already filtered for this viewer.
 * @param snapshot - current authorized space snapshot.
 * @returns active humans, visible AI members, and visible directory agents, without duplicate identities. An archived
 * directory agent is listed only while a visible page or task agreement still names it.
 */
export function teamMembers(snapshot: SpaceSnapshot): TeamMember[] {
  const agents = new Map(snapshot.agents.map(agent => [agent.id, agent]))
  const principals = new Map(snapshot.principals.map(principal => [principal.id, principal]))
  const named = new Set([...snapshot.pages.map(page => page.assigneeAgentId),
    ...snapshot.taskMeta.map(meta => meta.ownerPrincipalId)])
  const directory = (snapshot.directoryAgents ?? []).filter(agent => agent.status !== 'archived' || named.has(agent.id))
    .map((agent): TeamMember => ({ id: agent.id, kind: 'ai', name: agent.name, avatar: { kind: 'monogram' },
      responsibility: '', roleDescription: '', instructions: null, modelId: null, status: agent.status,
      collaboratorIds: [], directory: true,
      permissions: { readableScope: 'selected', writableScope: 'selected', toolPreset: null, role: null } }))
  const members = snapshot.members.filter(member => member.status === 'active').flatMap<TeamMember>((member) => {
    const ai = agents.get(member.principalId)
    const principal = principals.get(member.principalId)
    if (ai !== undefined) return [{ id: ai.id, kind: 'ai' as const, name: ai.name, avatar: ai.avatar, responsibility: ai.duty, roleDescription: ai.instructions,
      instructions: ai.instructions, modelId: ai.modelId, status: ai.status, collaboratorIds: ai.collaboratorIds,
      permissions: { readableScope: ai.readableScope, writableScope: ai.writableScope, toolPreset: ai.toolPreset, role: null } }]
    if (principal === undefined || principal.kind === 'agent' || principal.kind === 'automation') return []
    return [{ id: principal.id, kind: 'human' as const, name: principal.displayName, avatar: principal.avatar ?? { kind: 'monogram' as const },
      responsibility: member.responsibility, roleDescription: member.roleDescription, instructions: null, modelId: null, status: 'active' as const, collaboratorIds: member.collaboratorIds,
      permissions: { readableScope: member.role === 'owner' ? 'space' as const : 'selected' as const,
        writableScope: member.role === 'owner' ? 'space' as const : 'selected' as const, toolPreset: null, role: member.role } }]
  })
  return [...members, ...directory]
}

const active = (run: RunRecord): boolean => run.endedAt === null && (run.phase === 'starting' || run.phase === 'running')

/**
 * Build stable task rows from the current task lifecycle, without promoting historical execution stages.
 * A still-open submitted run requires independent acceptance.
 * @param snapshot - current authorized pages, runs and acceptance records.
 * @param now - comparison instant for the seven-day completion window.
 * @param includeHistory - include canceled and older accepted tasks when true; false returns the default workstream.
 * @returns one row per visible task selected by the history policy.
 */
export function teamTasks(snapshot: Pick<SpaceSnapshot, 'pages' | 'taskMeta' | 'runs' | 'principals'>, now: string, includeHistory = false): TeamTask[] {
  const recent = new Date(now).getTime() - 7 * 24 * 60 * 60 * 1000
  return snapshot.pages.flatMap((page) => {
    if (page.kind !== 'task' || page.lifecycle !== 'active' || page.status === null || (!includeHistory && page.status === 'cancelled')) return []
    const meta = snapshot.taskMeta.find(item => item.pageId === page.id)
    const verification = meta?.verificationFor
    if (!includeHistory && verification != null) return []
    const acceptanceReason = page.status === 'done'
      ? meta?.currentAcceptance !== undefined ? meta.currentAcceptance.reason
        : meta?.recheckRequired === true ? 'recheck_required' : meta === undefined ? 'evidence_missing' : null : null
    const status = acceptanceReason === null ? page.status : 'review'
    const runs = snapshot.runs.filter(run => run.taskPageId === page.id).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt))
    const owner = snapshot.principals.find(person => person.id === meta?.ownerPrincipalId)
    const human = page.assigneeAgentId === null && owner !== undefined && (owner.kind === 'local-user' || owner.kind === 'account') && runs.length === 0
    const current = runs.findLast(run => run.endedAt === null)
    const running = runs.filter(active)
    const attention = status !== 'done' && status !== 'cancelled'
      && (status === 'review' || status === 'failed' || status === 'waiting'
      || meta?.blockedReason !== null && meta?.blockedReason !== undefined
      || current?.phase === 'submitted' || current?.phase === 'failed' || current?.phase === 'waiting')
    const acceptedAt = status === 'done' ? meta?.acceptedAt ?? null : null
    if (!includeHistory && status === 'done' && (acceptedAt === null || new Date(acceptedAt).getTime() < recent)) return []
    const group: TeamTaskGroup | 'history' = verification != null || status === 'cancelled' ? 'history'
      : status === 'done' ? 'recentComplete' : attention ? 'needsAttention'
        : running.length > 0 || status === 'running' ? 'inProgress' : 'notStarted'
    const stage = acceptanceReason !== null || page.status === 'done' || page.status === 'cancelled' || page.status === 'draft'
      || page.status === 'queued' || page.status === 'rework' ? null
      : current?.stageLabel ?? (page.status === 'review' ? meta?.humanTask?.submission?.note : null)
        ?? (typeof meta?.blockedReason === 'string' ? meta.blockedReason : meta?.blockedReason?.message) ?? null
    return [{ id: page.id, title: page.title, human, humanSubmission: meta?.humanTask?.submission ?? null,
      humanActions: meta?.humanActions ?? [], assigneeId: page.assigneeAgentId ?? meta?.ownerPrincipalId ?? null,
      group, status, stage, acceptanceReason,
      ...(meta?.historicalAcceptance === undefined ? {} : { historicalAcceptance: meta.historicalAcceptance }),
      ...(meta?.workingCopy == null ? {} : { workingCopy: meta.workingCopy }),
      ...(verification == null ? {} : { verificationFor: verification }),
      activeRunCount: running.length, runIds: runs.map(run => run.id),
      sessionIds: runs.flatMap(run => run.sessionId === null ? [] : [run.sessionId]),
      createdAt: page.createdAt, updatedAt: page.updatedAt, startedAt: runs[0]?.startedAt ?? meta?.humanTask?.startedAt ?? null, acceptedAt,
      attentionAt: attention ? current?.startedAt ?? page.updatedAt : null }]
  })
}

/**
 * Select one group with stable lifecycle-based ordering and cursor pagination.
 * @param tasks - authorized task projection.
 * @param group - group to return.
 * @param limit - positive maximum page size.
 * @param cursor - last returned task id; null begins a page.
 * @returns task page; a vanished cursor restarts at the current beginning.
 */
export function teamTaskPage(tasks: readonly TeamTask[], group: TeamTaskGroup | 'history', limit: number, cursor: string | null): TeamTaskPage {
  const rows = tasks.filter(task => task.group === group).toSorted((a, b) => {
    const left = group === 'needsAttention' ? a.attentionAt ?? a.createdAt : group === 'inProgress' ? a.startedAt ?? a.createdAt
      : group === 'recentComplete' || group === 'history' ? a.acceptedAt ?? a.updatedAt : a.createdAt
    const right = group === 'needsAttention' ? b.attentionAt ?? b.createdAt : group === 'inProgress' ? b.startedAt ?? b.createdAt
      : group === 'recentComplete' || group === 'history' ? b.acceptedAt ?? b.updatedAt : b.createdAt
    return (group === 'inProgress' || group === 'recentComplete' || group === 'history' ? right.localeCompare(left) : left.localeCompare(right))
      || a.id.localeCompare(b.id)
  })
  const start = cursor === null ? 0 : Math.max(0, rows.findIndex(row => row.id === cursor) + 1)
  const items = rows.slice(start, start + limit)
  return { group, items, total: rows.length, nextCursor: start + items.length < rows.length ? items.at(-1)?.id ?? null : null }
}
