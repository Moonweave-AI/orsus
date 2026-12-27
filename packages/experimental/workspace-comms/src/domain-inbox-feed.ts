/**
 * Bridges agent- and schedule-driven changes on Tasks, Projects/Milestones, Calendar blocks/schedules, and Goals/KRs
 * into concise, deduplicated Human Inbox items so the Inbox stays focused on those four workspace domains.
 * @module @moonweaveai/orsus-experimental-workspace-comms/domain-inbox-feed
 */

import type { HumanInboxItem, InboxActivity, InboxActivityVerb, InboxDecision, MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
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

/** What one change did, before the reader's language is chosen. */
interface Summary {
  readonly kind: 'proposal' | 'brief' | 'reminder'
  readonly verb: InboxActivityVerb
  readonly meta: NonNullable<InboxActivity['meta']>
}

/** English words of each verb, for the item title and body that every reader without the activity shows. */
const VERB_TEXT: Readonly<Record<InboxActivityVerb, string>> = {
  taskCreated: 'Created task',
  taskCompleted: 'Completed task',
  taskBlocked: 'Task blocked',
  taskReview: 'Task ready for review',
  taskUpdated: 'Updated task',
  projectCreated: 'Created project',
  projectAtRisk: 'Project at risk',
  projectCompleted: 'Completed project',
  projectUpdated: 'Updated project',
  milestoneCreated: 'Created milestone',
  milestoneUpdated: 'Updated milestone',
  eventAdded: 'Added calendar event',
  eventUpdated: 'Updated calendar event',
  scheduleCreated: 'Created schedule',
  scheduleUpdated: 'Updated schedule',
  goalCreated: 'Created goal',
  goalUpdated: 'Updated goal',
  keyResultUpdated: 'Updated key result',
  goalCheckIn: 'Goal check-in',
  agentChange: 'Asked to change agent',
  waveGate: 'Asked to confirm before work starts',
  waveReview: 'Asked to confirm findings',
  waveRequest: 'Asked for confirmation',
  accessRequested: 'Asked for access',
  accessApproved: 'Approved your access request',
  accessDeclined: 'Declined your access request',
  docMentioned: 'Mentioned you in a page',
  commentMentioned: 'Mentioned you in a comment',
}

/** The stored values a notice repeats, without the absent ones. */
function metaOf(values: Readonly<Record<keyof NonNullable<InboxActivity['meta']>, string | undefined>>): NonNullable<InboxActivity['meta']> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
}

function taskSummary(op: string, entity: WorkspaceEntity | undefined): Summary {
  const status = stringField(entity, 'status')
  const isBlocked = status === 'blocked' || entity?.['blocked'] === true
  const needsReview = isBlocked || status === 'review'
  const verb = op === 'createTask'
    ? 'taskCreated'
    : status === 'done'
      ? 'taskCompleted'
      : isBlocked
        ? 'taskBlocked'
        : status === 'review'
          ? 'taskReview'
          : 'taskUpdated'
  return {
    // A task's creation asks for no review, whatever state it starts in.
    kind: needsReview && op !== 'createTask' ? 'proposal' : 'brief',
    verb,
    meta: metaOf({
      status, priority: stringField(entity, 'priority'), health: undefined,
      summary: stringField(entity, 'summary') ?? stringField(entity, 'description'),
    }),
  }
}

function projectSummary(kind: string, op: string, entity: WorkspaceEntity | undefined): Summary {
  const health = stringField(entity, 'health')
  const status = stringField(entity, 'status')
  const needsAttention = health === 'risk' || health === 'off'
  const verb = kind === 'milestone'
    ? (op.startsWith('create') ? 'milestoneCreated' : 'milestoneUpdated')
    : op === 'createProject'
      ? 'projectCreated'
      : needsAttention
        ? 'projectAtRisk'
        : status === 'done' || status === 'completed'
          ? 'projectCompleted'
          : 'projectUpdated'
  return {
    kind: needsAttention ? 'proposal' : 'brief',
    verb,
    meta: metaOf({ status, priority: undefined, health, summary: stringField(entity, 'summary') ?? stringField(entity, 'description') }),
  }
}

function calendarSummary(kind: string, op: string, entity: WorkspaceEntity | undefined): Summary {
  const created = op.startsWith('create')
  return {
    kind: 'reminder',
    verb: kind === 'schedule' ? (created ? 'scheduleCreated' : 'scheduleUpdated') : (created ? 'eventAdded' : 'eventUpdated'),
    meta: metaOf({
      status: stringField(entity, 'state') ?? stringField(entity, 'status'), priority: undefined, health: undefined,
      summary: stringField(entity, 'summary') ?? stringField(entity, 'notes'),
    }),
  }
}

function goalSummary(op: string, entity: WorkspaceEntity | undefined): Summary {
  return {
    kind: 'brief',
    verb: op === 'createGoal'
      ? 'goalCreated'
      : op === 'updateKeyResult'
        ? 'keyResultUpdated'
        : op === 'checkIn'
          ? 'goalCheckIn'
          : 'goalUpdated',
    meta: metaOf({
      status: stringField(entity, 'status') ?? stringField(entity, 'health'), priority: undefined, health: undefined,
      summary: stringField(entity, 'summary') ?? stringField(entity, 'description'),
    }),
  }
}

/** English title and body of a notice. */
function englishText({ verb, actor, title, meta }: InboxActivity): { readonly title: string; readonly body: string } {
  const facts = [
    meta?.health === undefined ? undefined : `Health: ${meta.health}`,
    meta?.status === undefined ? undefined : `Status: ${meta.status}`,
    meta?.priority === undefined ? undefined : `Priority: ${meta.priority}`,
    meta?.summary,
  ].filter((part): part is string => part !== undefined)
  return {
    title: `${VERB_TEXT[verb]}: ${title}`,
    body: `${actor} · ${VERB_TEXT[verb]}: "${title}"${facts.length > 0 ? `\n${facts.join(' · ')}` : ''}`,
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
        ? taskSummary(activityEntry.op, entity)
        : category === 'project'
          ? projectSummary(patch.kind, activityEntry.op, entity)
          : category === 'calendar'
            ? calendarSummary(patch.kind, activityEntry.op, entity)
            : goalSummary(activityEntry.op, entity)
      if (!remember(`${change.spaceId}:${trigger}`)) continue
      const activity: InboxActivity = { verb: built.verb, actor: actorName, title, meta: built.meta }
      void c.inbox.post({
        kind: built.kind,
        to: humans,
        from,
        ...englishText(activity),
        activity,
        section: DOMAIN_SECTION,
        spaceId: change.spaceId,
        basis: { trigger },
      }).catch(() => undefined)
    }
  }

  const stop = c.workspace.watch(handleChange)
  return () => {
    disposed = true
    stop()
  }
}
