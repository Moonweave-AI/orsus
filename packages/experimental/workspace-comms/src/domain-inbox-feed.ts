/**
 * Bridges agent- and schedule-driven changes on Tasks, Projects/Milestones, Calendar blocks/schedules, and Goals/KRs
 * into concise, deduplicated Human Inbox items so the Inbox stays focused on those four workspace domains.
 * @module @moonweaveai/orsus-experimental-workspace-comms/domain-inbox-feed
 */

import type { HumanInboxItem, InboxDecision, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { EntityId, type WorkspaceActor, type WorkspaceChange, type WorkspaceEntity } from '@moonweaveai/orsus-experimental-workspace-domain'
import { nameOf, type CommsContext } from './core.ts'
import { itemSpaceId } from './inbox.ts'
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
  if (status !== undefined) metaParts.push(`Status: ${status}`)
  if (priority !== undefined) metaParts.push(`Priority: ${priority}`)
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  if (summary !== undefined) metaParts.push(summary)
  const isBlocked = status === 'blocked' || entity?.['blocked'] === true
  const needsReview = isBlocked || status === 'review'
  const verb = op === 'createTask'
    ? 'Created task'
    : status === 'done'
      ? 'Completed task'
      : isBlocked
        ? 'Task blocked'
        : status === 'review'
          ? 'Task ready for review'
          : 'Updated task'
  return {
    kind: needsReview ? 'proposal' : 'brief',
    headline: `${verb}: ${title}`,
    body: `${actorName} · ${verb}: "${title}"${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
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
    ? (op.startsWith('create') ? 'Created milestone' : 'Updated milestone')
    : op === 'createProject'
      ? 'Created project'
      : needsAttention
        ? 'Project at risk'
        : status === 'done' || status === 'completed'
          ? 'Completed project'
          : 'Updated project'
  const metaParts: string[] = []
  if (health !== undefined) metaParts.push(`Health: ${health}`)
  if (status !== undefined) metaParts.push(`Status: ${status}`)
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  if (summary !== undefined) metaParts.push(summary)
  return {
    kind: needsAttention ? 'proposal' : 'brief',
    headline: `${verb}: ${title}`,
    body: `${actorName} · ${verb}: "${title}"${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function calendarSummary(kind: string, op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'reminder'
  readonly headline: string
  readonly body: string
} {
  const verb = kind === 'schedule'
    ? (op.startsWith('create') ? 'Created schedule' : 'Updated schedule')
    : (op.startsWith('create') ? 'Added calendar event' : 'Updated calendar event')
  const state = stringField(entity, 'state') ?? stringField(entity, 'status')
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'notes')
  const metaParts = [state === undefined ? undefined : `Status: ${state}`, summary].filter((part): part is string => part !== undefined)
  return {
    kind: 'reminder',
    headline: `${verb}: ${title}`,
    body: `${actorName} · ${verb}: "${title}"${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function goalSummary(op: string, entity: WorkspaceEntity | undefined, title: string, actorName: string): {
  readonly kind: 'brief'
  readonly headline: string
  readonly body: string
} {
  const verb = op === 'createGoal'
    ? 'Created goal'
    : op === 'updateKeyResult'
      ? 'Updated key result'
      : op === 'checkIn'
        ? 'Goal check-in'
        : 'Updated goal'
  const status = stringField(entity, 'status') ?? stringField(entity, 'health')
  const summary = stringField(entity, 'summary') ?? stringField(entity, 'description')
  const metaParts = [status === undefined ? undefined : `Status: ${status}`, summary].filter((part): part is string => part !== undefined)
  return {
    kind: 'brief',
    headline: `${verb}: ${title}`,
    body: `${actorName} · ${verb}: "${title}"${metaParts.length > 0 ? `\n${metaParts.join(' · ')}` : ''}`,
  }
}

function isTaskInReviewOrBlocked(entity: WorkspaceEntity | undefined): boolean {
  if (entity === undefined || entity['trashed'] === true || entity['archived'] === true) return false
  const status = stringField(entity, 'status')
  return status === 'review' || status === 'blocked' || entity['blocked'] === true
}

function matchesTaskProposal(c: CommsContext, item: HumanInboxItem, spaceId: string, taskId: string): boolean {
  if (item.state !== 'open' || item.kind !== 'proposal') return false
  if (itemSpaceId(c, item) !== spaceId) return false
  if (item.review?.taskId === taskId) return true
  const trigger = item.basis.trigger
  return trigger === `task:${taskId}` || trigger?.startsWith(`task:${taskId}:`) === true
}

function settleOpenTaskProposals(
  c: CommsContext,
  spaceId: string,
  taskId: string,
  humans: readonly string[],
  entity: WorkspaceEntity | undefined,
  actingHumanId: string | undefined,
  inFlight: Set<string>,
): void {
  const status = stringField(entity, 'status')
  const verdict: InboxDecision = entity === undefined || entity['trashed'] === true || status === 'canceled' || status === 'cancelled'
    ? 'rejected'
    : 'approved'
  const seen = new Map<string, HumanInboxItem>()
  for (const human of humans) {
    for (const item of c.inbox.list(human, undefined, { limit: 200, states: ['open'] }).items) {
      if (matchesTaskProposal(c, item, spaceId, taskId)) seen.set(item.id, item)
    }
  }
  for (const item of seen.values()) {
    if (inFlight.has(item.id)) continue
    const deciderPrincipal = actingHumanId !== undefined && item.to.includes(actingHumanId)
      ? actingHumanId
      : item.to.find(recipient => humans.includes(recipient)) ?? item.to[0]
    if (deciderPrincipal === undefined) continue
    inFlight.add(item.id)
    const note = status === undefined
      ? `Task ${taskId} left review state`
      : `Task ${taskId} moved to ${status}`
    void c.inbox.decide(item.id, verdict, { kind: 'human', principal: deciderPrincipal }, note)
      .catch(() => undefined)
      .finally(() => { inFlight.delete(item.id) })
  }
}

/**
 * Subscribe to workspace domain mutations on Tasks, Projects/Milestones, Calendar blocks/schedules, and Goals,
 * posting deduplicated domain notifications to active human members of the Space when agents or schedules act,
 * and auto-settling open task review proposals whenever a task leaves `review` / `blocked`.
 * @param c - communication context carrying `workspace`, `inbox`, `registry`, and `residents`.
 * @returns a disposer that stops watching domain changes.
 */
export function registerDomainInboxFeed(c: CommsContext): () => void {
  const seenTriggers = new Set<string>()
  const settlingProposals = new Set<string>()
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
    if (disposed) return
    const taskPatches = change.patches.filter(patch => patch.kind === 'task')
    const domainPatches = change.patches.filter(patch => patch.op === 'put' && KIND_TO_CATEGORY[patch.kind] !== undefined)
    if (taskPatches.length === 0 && domainPatches.length === 0) return
    const humans = c.registry.listMembers(change.spaceId)
      .filter(member => member.status === 'active')
      .map(member => member.principalId)
    const viewerId = humans[0]
    if (viewerId === undefined) return
    const viewer: WorkspaceActor = { kind: 'human', id: viewerId, spaceId: change.spaceId }
    let activityEntry: ReturnType<CommsContext['workspace']['activity']>['items'][number] | undefined
    if (change.activityId !== undefined) {
      try {
        const recent = c.workspace.activity({ limit: 8 }, viewer)
        activityEntry = recent.items.find(item => item.id === change.activityId)
      } catch {
        // Space may be archived or unavailable during teardown; skip feed notification cleanly.
        return
      }
    }

    const actingHumanId = activityEntry?.actor.kind === 'human' ? activityEntry.actor.id : undefined
    for (const patch of taskPatches) {
      let entity: WorkspaceEntity | undefined
      if (patch.op !== 'drop') {
        try {
          entity = c.workspace.get('task', EntityId(patch.id), viewer)
        } catch {
          // Ignore transient or unregistered kind reads.
        }
      }
      if (!isTaskInReviewOrBlocked(entity)) {
        settleOpenTaskProposals(c, change.spaceId, patch.id, humans, entity, actingHumanId, settlingProposals)
      }
    }

    if (change.activityId === undefined || domainPatches.length === 0) return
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
