/**
 * Bridges agent- and schedule-driven changes on Tasks, Projects/Milestones, Calendar blocks/schedules, and Goals/KRs
 * into concise, deduplicated Human Inbox items so the Inbox stays focused on those four workspace domains.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/domain-inbox-feed
 */

import type { MemberRef } from '@moonweaveai/cantilune-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { EntityId, type WorkspaceActor, type WorkspaceChange, type WorkspaceEntity } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { nameOf, type CommsContext } from './core.ts'
import type { InboxDomainCategory } from './types.ts'

const DOMAIN_SECTION = 'work-updates'
const MAX_SEEN_KEYS = 2000

const KIND_TO_CATEGORY: Readonly<Record<string, InboxDomainCategory>> = {
  task: 'task',
  project: 'project',
  milestone: 'project',
  block: 'calendar',
  schedule: 'calendar',
  goal: 'goal',
}

function stringField(entity: WorkspaceEntity | undefined, key: string): string | undefined {
  const value = entity?.[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function titleOf(kind: string, entity: WorkspaceEntity | undefined, fallbackId: string): string {
  return stringField(entity, 'title')
    ?? stringField(entity, 'name')
    ?? `${kind} ${fallbackId}`
}

function taskSummary(op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'proposal' | 'brief'
  readonly headline: string
  readonly body: string
} {
  const status = stringField(entity, 'status')
  const priority = stringField(entity, 'priority')
  const metaParts: string[] = []
  if (status !== undefined) metaParts.push(`状态：${status}`)
  if (priority !== undefined) metaParts.push(`优先级：${priority}`)
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  if (summary !== undefined) metaParts.push(summary)
  const needsReview = status === 'blocked' || status === 'review'
  const verb = op === 'createTask'
    ? '新建任务'
    : status === 'done'
      ? '完成任务'
      : status === 'blocked'
        ? '任务受阻'
        : status === 'review'
          ? '任务待验收'
          : '更新任务'
  return {
    kind: needsReview ? 'proposal' : 'brief',
    headline: `${verb}：${title}`,
    body: `${actorName} ${verb}「${title}」${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function projectSummary(kind: string, op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'proposal' | 'brief'
  readonly headline: string
  readonly body: string
} {
  const health = stringField(entity, 'health')
  const status = stringField(entity, 'status')
  const needsAttention = health === 'risk' || health === 'off'
  const verb = kind === 'milestone'
    ? (op.startsWith('create') ? '新建里程碑' : '更新里程碑')
    : op === 'createProject'
      ? '新建项目'
      : needsAttention
        ? '项目风险提醒'
        : status === 'done' || status === 'completed'
          ? '项目完成'
          : '更新项目'
  const metaParts: string[] = []
  if (health !== undefined) metaParts.push(`健康度：${health}`)
  if (status !== undefined) metaParts.push(`状态：${status}`)
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  if (summary !== undefined) metaParts.push(summary)
  return {
    kind: needsAttention ? 'proposal' : 'brief',
    headline: `${verb}：${title}`,
    body: `${actorName} ${verb}「${title}」${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function calendarSummary(kind: string, op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'reminder'
  readonly headline: string
  readonly body: string
} {
  const verb = kind === 'schedule'
    ? (op.startsWith('create') ? '新建日程自动化' : '更新日程自动化')
    : (op.startsWith('create') ? '新增日程安排' : '更新日程安排')
  const state = stringField(entity, 'state') ?? stringField(entity, 'status')
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'notes')
  const metaParts = [state === undefined ? undefined : `状态：${state}`, summary].filter((part): part is string => part !== undefined)
  return {
    kind: 'reminder',
    headline: `${verb}：${title}`,
    body: `${actorName} ${verb}「${title}」${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function goalSummary(op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'brief'
  readonly headline: string
  readonly body: string
} {
  const verb = op === 'createGoal'
    ? '新建目标'
    : op === 'updateKeyResult'
      ? '更新关键结果'
      : op === 'checkIn'
        ? '提交目标进展'
        : '更新目标'
  const status = stringField(entity, 'status') ?? stringField(entity, 'health')
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  const metaParts = [status === undefined ? undefined : `状态：${status}`, summary].filter((part): part is string => part !== undefined)
  return {
    kind: 'brief',
    headline: `${verb}：${title}`,
    body: `${actorName} ${verb}「${title}」${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

/**
 * Subscribe to workspace domain mutations on Tasks, Projects/Milestones, Calendar blocks/schedules, and Goals,
 * posting deduplicated domain notifications to active human members of the Space when agents or schedules act.
 * @param c - communication context carrying `workspace`, `inbox`, `registry`, and `residents`.
 * @returns a disposer that stops watching domain changes.
 */
export function registerDomainInboxFeed(c: CommsContext): () => void {
  const seenTriggers = new Set<string>()
  let disposed = false

  const remember = (key: string): boolean => {
    if (seenTriggers.has(key)) return false
    seenTriggers.add(key)
    if (seenTriggers.size > MAX_SEEN_KEYS) {
      const oldest = seenTriggers.values().next().value
      if (oldest !== undefined) seenTriggers.delete(oldest)
    }
    return true
  }

  const handleChange = (change: WorkspaceChange): void => {
    if (disposed || change.activityId === undefined) return
    const domainPatches = change.patches.filter(patch => patch.op === 'put' && KIND_TO_CATEGORY[patch.kind] !== undefined)
    if (domainPatches.length === 0) return
    const humans = c.registry.listMembers(change.spaceId)
      .filter(member => member.status === 'active')
      .map(member => member.principalId)
    const viewerId = humans[0]
    if (viewerId === undefined) return
    const viewer: WorkspaceActor = { kind: 'human', id: viewerId, spaceId: change.spaceId }
    let activityEntry: ReturnType<CommsContext['workspace']['activity']>['items'][number] | undefined
    try {
      const recent = c.workspace.activity({ limit: 8 }, viewer)
      activityEntry = recent.items.find(item => item.id === change.activityId)
    } catch {
      // Space may be archived or unavailable during teardown; skip feed notification cleanly.
      return
    }
    if (activityEntry === undefined || activityEntry.result !== 'applied') return
    if (activityEntry.actor.kind !== 'agent' && activityEntry.actor.kind !== 'system') return
    const from: MemberRef = activityEntry.actor.kind === 'agent'
      ? { kind: 'agent', resident: ResidentId(activityEntry.actor.id) }
      : { kind: 'human', principal: viewerId }
    const actorName = nameOf(c, activityEntry.actor.id)

    for (const patch of domainPatches) {
      const category = KIND_TO_CATEGORY[patch.kind]
      if (category === undefined) continue
      const trigger = `${category}:${patch.id}:${patch.rev}`
      let entity: WorkspaceEntity | undefined
      try {
        entity = c.workspace.get(patch.kind, EntityId(patch.id), viewer)
      } catch {
        // Ignore transient or unregistered kind reads.
      }
      const title = titleOf(patch.kind, entity, patch.id)
      const built = category === 'task'
        ? taskSummary(activityEntry.op, entity, title, actorName)
        : category === 'project'
          ? projectSummary(patch.kind, activityEntry.op, entity, title, actorName)
          : category === 'calendar'
            ? calendarSummary(patch.kind, activityEntry.op, entity, title, actorName)
            : goalSummary(activityEntry.op, entity, title, actorName)
      for (const human of humans) {
        if (!remember(`${human}:${trigger}`)) continue
        void c.inbox.post({
          kind: built.kind,
          to: [human],
          from,
          title: built.headline,
          body: built.body,
          section: DOMAIN_SECTION,
          spaceId: change.spaceId,
          basis: { trigger },
        }).catch(() => undefined)
      }
    }
  }

  const stop = c.workspace.watch(handleChange)
  return () => {
    disposed = true
    stop()
  }
}
