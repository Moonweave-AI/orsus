/**
 * The `inbox` kind and its actions. An Inbox entity is one human-inbox item as the viewing member reads it: read
 * marks, Later deadlines, and personal acknowledgements are per member. Agents have no Inbox, so an agent's view of
 * the kind is empty and an agent deciding an item is refused.
 * @module @moonweaveai/dsh-experimental-workspace-comms/inbox
 */

import { z } from 'zod'
import {
  DECISION_KINDS, InboxItemId, inboxSnoozedUntil, isInboxDeferred, isPersonalAcknowledgement,
  type HumanInboxItem, type InboxDecisionScope, type InboxItemState,
} from '@moonweaveai/dsh-experimental-human-inbox'
import {
  EntityId, WorkspaceActionForbidden, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import { entityOf, guard, idOf, pageOf, plain, putPatch, refOf, refuse, whereText, type CommsContext } from './core.ts'
import type { InboxDomainCategory, InboxFields, InboxKind, InboxStatus } from './types.ts'

/** Kind name. */
export const INBOX_KIND = 'inbox'

const target = (item: HumanInboxItem) => ({ kind: INBOX_KIND, id: EntityId(item.id), label: item.title })

const STATUS: Readonly<Record<InboxItemState, InboxStatus>> = {
  open: 'open', approved: 'allowed', rejected: 'denied', done: 'resolved', expired: 'withdrawn',
}

function kindOf(item: HumanInboxItem): InboxKind {
  switch (item.kind) {
    case 'approval': return 'approval'
    case 'question': return 'question'
    case 'proposal': return item.review === undefined ? 'decision' : 'review'
    case 'requisition':
    case 'draft': return 'decision'
    case 'mention': return 'mention'
    case 'alert': return 'failure'
    case 'reminder':
    case 'brief':
    case 'assignment': return 'info'
    default: return 'info'
  }
}

function answerOf(item: HumanInboxItem): { text: string; choice?: string } | undefined {
  const given = item.question?.answer?.answers
  if (given !== undefined) {
    const choice = given.flatMap(entry => entry.selected)[0]
    const text = given.map(entry => entry.custom).filter((entry): entry is string => entry !== undefined && entry !== '').join('\n')
    return { text, ...(choice === undefined ? {} : { choice }) }
  }
  if (item.decision === undefined || item.state === 'open') return undefined
  return { text: '', choice: item.decision.verdict }
}

interface SettleableDomain {
  settlePending(id: string, actor: WorkspaceActor): Promise<unknown>
}

function hasSettlePending(domain: WorkspaceDomainService): domain is WorkspaceDomainService & SettleableDomain {
  return 'settlePending' in domain && typeof domain.settlePending === 'function'
}

function prefixed(trigger: string | undefined, prefix: string): string | undefined {
  if (trigger === undefined || !trigger.startsWith(prefix)) return undefined
  const value = trigger.slice(prefix.length)
  return value.length > 0 ? value : undefined
}

function opOf(item: HumanInboxItem, agent: string): InboxFields['op'] {
  if (item.toolCall === undefined) return undefined
  let input: Record<string, JsonValue> = {}
  if (item.toolCall.arguments !== undefined) {
    try {
      const parsed = JSON.parse(item.toolCall.arguments) as JsonValue
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed
    } catch (_error: unknown) {
      // Unparsed tool arguments leave input empty.
    }
  }
  return { action: item.toolCall.toolName, input, actor: agent }
}

function channelIdOf(c: CommsContext, item: HumanInboxItem): string | undefined {
  const trigger = item.basis.trigger
  if (trigger !== undefined) {
    const match = /\bchat:([^\s,)]+)/u.exec(trigger)
    if (match?.[1] !== undefined && match[1].length > 0) return match[1]
  }
  const sessionId = item.toolCall?.sessionId
  if (sessionId !== undefined && item.from.kind === 'agent' && typeof c.residents.threads === 'function') {
    for (const thread of c.residents.threads(item.from.resident)) {
      if (thread.sessionId === sessionId && thread.topicKey.startsWith('chat:')) {
        const id = thread.topicKey.slice('chat:'.length)
        if (id.length > 0) return id
      }
    }
  }
  return undefined
}

const INTERNAL_SECTIONS: ReadonlySet<string> = new Set(['resident-lifecycle'])
const RUNTIME_APPROVAL_SECTIONS: ReadonlySet<string> = new Set(['approvals', 'autonomy', 'workspace-action'])

function domainRefsOf(item: HumanInboxItem): {
  readonly category?: InboxDomainCategory
  readonly task?: string
  readonly project?: string
  readonly calendar?: string
  readonly goal?: string
} {
  const trigger = item.basis.trigger
  const isRuntime = item.kind === 'approval'
    || item.kind === 'mention'
    || item.kind === 'question'
    || item.toolCall !== undefined
    || RUNTIME_APPROVAL_SECTIONS.has(item.section)
    || (item.kind === 'draft' && item.title.startsWith('Draft: '))
    || trigger?.startsWith('session-approval:') === true
    || trigger?.startsWith('chat-mention:') === true
    || trigger?.startsWith('autonomy:') === true
    || trigger?.startsWith('workspace-action:') === true
  const task = item.review?.taskId ?? prefixed(trigger, 'task:')
  const project = prefixed(trigger, 'project:') ?? prefixed(trigger, 'milestone:')
  const calendar = prefixed(trigger, 'calendar:') ?? prefixed(trigger, 'block:') ?? prefixed(trigger, 'schedule:')
  const goal = prefixed(trigger, 'goal:') ?? prefixed(trigger, 'kr:')
  if (isRuntime) {
    return {
      ...(task === undefined ? {} : { task }),
      ...(project === undefined ? {} : { project }),
    }
  }
  const category: InboxDomainCategory | undefined = task !== undefined
    ? 'task'
    : project !== undefined
      ? 'project'
      : calendar !== undefined
        ? 'calendar'
        : goal !== undefined
          ? 'goal'
          : undefined
  return {
    ...(category === undefined ? {} : { category }),
    ...(task === undefined ? {} : { task }),
    ...(project === undefined ? {} : { project }),
    ...(calendar === undefined ? {} : { calendar }),
    ...(goal === undefined ? {} : { goal }),
  }
}

function inboxEntity(c: CommsContext, item: HumanInboxItem, principal: string): WorkspaceEntity {
  const now = c.now()
  const acknowledged = isPersonalAcknowledgement(item, principal, now)
  const decision = item.decision
  const agent = item.from.kind === 'agent' ? item.from.resident : idOf(item.from)
  const trigger = item.basis.trigger
  const channelId = channelIdOf(c, item)
  const freshApproval = item.toolCall?.freshApproval === true
  const refs = domainRefsOf(item)
  return entityOf(c, INBOX_KIND, item.id, {
    kind: kindOf(item),
    agent,
    title: item.title,
    consequence: item.risk?.note,
    body: item.body,
    status: STATUS[item.state],
    at: item.createdAt,
    unread: item.readBy?.includes(principal) !== true,
    snoozedUntil: inboxSnoozedUntil(item, principal, now),
    later: isInboxDeferred(item, principal, now),
    repeatable: !freshApproval && (
      (item.kind === 'approval' && item.toolCall !== undefined)
      || (item.kind === 'draft' && (item.toolCall !== undefined || item.title.startsWith('Draft: ')))
    ),
    capability: item.toolCall?.toolName,
    decidedBy: decision === undefined ? undefined : idOf(decision.by),
    decidedAt: decision?.at,
    scope: decision?.scope,
    dismissed: acknowledged,
    completion: acknowledged ? item.completion : undefined,
    questions: plain((item.question?.questions ?? []).map(question => ({
      id: question.id, question: question.question, header: question.header, detail: question.detail,
      options: (question.options ?? []).map(option => ({ label: option.label, description: option.description })),
      multiSelect: question.multiSelect === true,
    }))),
    answer: answerOf(item),
    risk: item.risk === undefined ? undefined : { level: item.risk.level, note: item.risk.note },
    toolCall: item.toolCall === undefined ? undefined : plain({
      toolName: item.toolCall.toolName,
      arguments: item.toolCall.arguments,
      sessionId: item.toolCall.sessionId,
      pluginId: freshApproval ? undefined : item.toolCall.pluginId,
      freshApproval: freshApproval ? true : undefined,
    }),
    channelId,
    draft: item.draft === undefined ? undefined : plain({ to: item.draft.to, subject: item.draft.subject, body: item.draft.body }),
    basis: item.basis.triage ?? trigger,
    op: opOf(item, agent),
    plugin: freshApproval ? undefined : (item.toolCall?.pluginId ?? prefixed(trigger, 'connector:')),
    category: refs.category,
    task: refs.task,
    project: refs.project,
    calendar: refs.calendar,
    goal: refs.goal,
    actions: item.actions?.length ?? 0,
  })
}

function itemOf(c: CommsContext, id: string, actor: WorkspaceActor): HumanInboxItem {
  const item = c.inbox.get(InboxItemId(id))
  if (item === undefined || actor.kind !== 'human' || !item.to.includes(actor.id)) refuse('inbox.not-found')
  return item
}

function openItem(c: CommsContext, id: string, actor: WorkspaceActor): HumanInboxItem {
  if (actor.kind === 'agent') {
    throw new WorkspaceActionForbidden(agentForbidden, { kind: INBOX_KIND, id: EntityId(id), label: id }, agentForbidden)
  }
  const item = itemOf(c, id, actor)
  if (item.state !== 'open') refuse('inbox.not-open')
  return item
}

const idInput = z.object({ id: z.string().min(1) })
const allowInput = z.object({ id: z.string().min(1), scope: z.enum(['once', 'session', 'hour', 'always']).optional(), note: z.string().optional() })
const denyInput = z.object({ id: z.string().min(1), note: z.string().optional() })
const answerInput = z.object({ id: z.string().min(1), text: z.string().optional(), choice: z.string().optional() })
const readInput = z.object({ id: z.string().min(1), read: z.boolean().optional() })
const snoozeInput = z.object({ id: z.string().min(1), until: z.number().int().positive().nullable() })
const restoreInput = z.object({ id: z.string().min(1), completion: z.number().int().nonnegative().optional() })

const agentForbidden = { key: 'inbox.agent-decides' }

/**
 * Register the `inbox` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerInbox(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const disposers = [
    workspace.registerKind(INBOX_KIND, {
      list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
        if (viewer.kind !== 'human') return { items: [], nextCursor: null }
        const status = whereText(filter, 'status')
        const kind = whereText(filter, 'kind')
        const page = c.inbox.list(viewer.id, undefined, { limit: c.limits.inboxWindow })
        const items = page.items
          .filter(item => !INTERNAL_SECTIONS.has(item.section))
          .map(item => inboxEntity(c, item, viewer.id))
          .filter(item => (status === undefined || item['status'] === status) && (kind === undefined || item['kind'] === kind))
        return pageOf(items, filter)
      },
      get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
        const item = c.inbox.get(InboxItemId(id))
        if (item === undefined || viewer.kind !== 'human' || !item.to.includes(viewer.id)) return undefined
        if (INTERNAL_SECTIONS.has(item.section)) return undefined
        return inboxEntity(c, item, viewer.id)
      },
    }),
    workspace.registerAction('allowRequest', {
      authority: 'routine',
      input: allowInput,
      plan(input, actor) {
        const item = openItem(c, input.id, actor)
        const scope = input.scope ?? 'once'
        const freshApproval = item.toolCall?.freshApproval === true
        if (freshApproval && scope !== 'once') {
          refuse('inbox.scope-not-offered')
        }
        const supportsScopedAllowance = !freshApproval && (
          (item.kind === 'approval' && item.toolCall !== undefined)
          || (item.kind === 'draft' && (item.toolCall !== undefined || item.title.startsWith('Draft: ')))
        )
        if ((scope === 'session' || scope === 'hour') && !supportsScopedAllowance) {
          refuse('inbox.scope-not-offered')
        }
        return {
          target: target(item),
          text: { key: 'inbox.allowed', params: { title: item.title, scope } },
          async apply() {
            const appliedScope: InboxDecisionScope | undefined = supportsScopedAllowance ? scope : undefined
            await guard(() => c.inbox.decide(item.id, 'approved', refOf(actor), input.note, undefined, appliedScope))
            if (hasSettlePending(c.workspace)) await c.workspace.settlePending(item.id, actor)
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof allowInput>, null>),
    workspace.registerAction('denyRequest', {
      authority: 'routine',
      input: denyInput,
      plan(input, actor) {
        const item = openItem(c, input.id, actor)
        return {
          target: target(item),
          text: { key: 'inbox.denied', params: { title: item.title } },
          async apply() {
            await guard(() => c.inbox.decide(item.id, 'rejected', refOf(actor), input.note))
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof denyInput>, null>),
    workspace.registerAction('answerInbox', {
      authority: 'routine',
      input: answerInput,
      plan(input, actor) {
        const item = openItem(c, input.id, actor)
        const asks = item.kind === 'question' || DECISION_KINDS.includes(item.kind)
        if (!asks) refuse('inbox.takes-no-answer')
        const text = input.text?.trim() ?? ''
        if (text === '' && input.choice === undefined) refuse('inbox.answer-empty')
        return {
          target: target(item),
          text: { key: 'inbox.answered', params: { title: item.title } },
          async apply() {
            if (item.question === undefined) {
              const verdict = input.choice === 'rejected' ? 'rejected' : 'approved'
              await guard(() => c.inbox.decide(item.id, verdict, refOf(actor), text === '' ? input.choice : text))
            } else {
              const answers = item.question.questions.map((question) => {
                const picked = input.choice !== undefined && (question.options ?? []).some(option => option.label === input.choice)
                return { id: question.id, selected: picked ? [input.choice as string] : [], ...(text === '' ? {} : { custom: text }) }
              })
              await guard(() => c.inbox.answerQuestion(item.id, { answers }, refOf(actor), (call, answer) => c.deliverAnswer(call, answer)))
            }
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof answerInput>, null>),
    workspace.registerAction('markInboxRead', {
      authority: 'routine',
      input: readInput,
      plan(input, actor) {
        const item = itemOf(c, input.id, actor)
        const read = input.read !== false
        return {
          target: target(item),
          text: { key: 'inbox.read-marked', params: { title: item.title } },
          silent: true,
          async apply() {
            await guard(() => c.inbox.setRead(item.id, read, refOf(actor)))
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof readInput>, null>),
    workspace.registerAction('snoozeInbox', {
      authority: 'routine',
      input: snoozeInput,
      plan(input, actor) {
        const item = itemOf(c, input.id, actor)
        if (item.state !== 'open') refuse('inbox.not-open')
        const before = inboxSnoozedUntil(item, actor.id, c.now())
        return {
          target: target(item),
          text: { key: 'inbox.snoozed', params: { title: item.title } },
          async apply() {
            if (input.until === null) await guard(() => c.inbox.setLater(item.id, false, refOf(actor)))
            else await guard(() => c.inbox.snooze(item.id, input.until as number, refOf(actor)))
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
          inverse: () => ({ action: 'snoozeInbox', input: { id: item.id, until: before ?? null } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof snoozeInput>, null>),
    workspace.registerAction('dismissInbox', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const item = itemOf(c, input.id, actor)
        if (item.state !== 'open') refuse('inbox.not-open')
        if (item.kind === 'approval') refuse('inbox.approval-first')
        const personal = item.to.every(recipient => recipient === actor.id)
        return {
          target: target(item),
          text: { key: 'inbox.dismissed', params: { title: item.title } },
          async apply() {
            const settled = await guard(() => c.inbox.decide(item.id, 'done', refOf(actor)))
            return { value: settled.completion ?? null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
          ...(personal
            ? {
              inverse: outcome => ({
                action: 'restoreInboxItem',
                input: outcome.value === null ? { id: item.id } : { id: item.id, completion: outcome.value },
              }),
            }
            : {}),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, number | null>),
    workspace.registerAction('restoreInboxItem', {
      authority: 'routine',
      input: restoreInput,
      plan(input, actor) {
        const item = itemOf(c, input.id, actor)
        const completion = input.completion ?? item.completion
        if (completion === undefined || !isPersonalAcknowledgement(item, actor.id, c.now())) refuse('inbox.not-dismissed')
        return {
          target: target(item),
          text: { key: 'inbox.restored', params: { title: item.title } },
          async apply() {
            await guard(() => c.inbox.reopen(item.id, completion, refOf(actor)))
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
          inverse: () => ({ action: 'dismissInbox', input: { id: item.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof restoreInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
