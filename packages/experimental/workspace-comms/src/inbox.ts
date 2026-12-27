/**
 * The `inbox` kind and its actions. An Inbox entity is one human-inbox item as the viewing member reads it: read
 * marks, Later deadlines, and personal acknowledgements are per member. Agents have no Inbox, so an agent's view of
 * the kind is empty and an agent deciding an item is refused.
 * @module @moonweaveai/orsus-experimental-workspace-comms/inbox
 */

import {
  DECISION_KINDS, InboxItemId, inboxSnoozedUntil, isInboxDeferred, isInboxUnread, isPersonalAcknowledgement, needsOneTimeDecision,
  originatingSessionIdOf, sandboxRisk,
  type HumanInboxItem, type InboxDecisionScope, type InboxItemState,
} from '@moonweaveai/orsus-experimental-human-inbox'
import type {} from '@moonweaveai/orsus-session'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-space'
import {
  EntityId, WorkspaceActionForbidden, type EntityFilter, type EntityPage, type EntitySummary, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  entityHref, entityOf, guard, humanTitle, idOf, looksLikeOpaqueId, nameOf, pageOf, plain, putPatch, refOf, refuse,
  resolveFromEntities, whereText, type CommsContext,
} from './core.ts'
import { answerWorkSession, declineWorkSession, workSessionOf } from './works-alone-answer.ts'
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

/** What a member may send as the answer of a question item. */
interface QuestionReply {
  readonly text?: string | undefined
  readonly choice?: string | undefined
  readonly answers?: readonly QuestionPartReply[] | undefined
}

interface QuestionPartReply {
  readonly id: string
  readonly selected?: readonly string[] | undefined
  readonly text?: string | undefined
}

interface AskedQuestion {
  readonly id: string
  readonly options?: readonly { readonly label: string }[] | undefined
  readonly multiSelect?: boolean | undefined
}

/**
 * One answer per question. `text` and `choice` answer an item with a single question; several questions need `answers`,
 * so that no question gets an answer the member did not give to it.
 */
function questionAnswers(
  questions: readonly AskedQuestion[],
  input: QuestionReply,
): { id: string; selected: string[]; custom?: string }[] {
  const [only] = questions
  const single = (question: AskedQuestion): readonly QuestionPartReply[] => {
    const picked = question.options?.find(option => option.label === input.choice)
    return [{ id: question.id, selected: picked === undefined ? [] : [picked.label], text: input.text }]
  }
  const given = input.answers
    ?? (questions.length === 1 && only !== undefined ? single(only) : refuse('inbox.answer-incomplete'))
  if (given.length !== questions.length) refuse('inbox.answer-incomplete')
  return questions.map((question) => {
    const own = given.find(entry => entry.id === question.id) ?? refuse('inbox.answer-incomplete')
    const selected = [...own.selected ?? []]
    const custom = own.text?.trim() ?? ''
    const offered = selected.every(label => (question.options ?? []).some(option => option.label === label))
    if (!offered || (selected.length > 1 && question.multiSelect !== true)) refuse('inbox.answer-unknown-option')
    if (selected.length === 0 && custom === '') refuse(questions.length === 1 ? 'inbox.answer-empty' : 'inbox.answer-incomplete')
    return { id: question.id, selected, ...(custom === '' ? {} : { custom }) }
  })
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

const MAX_PARENT_SESSION_HOPS = 8

interface SpaceRootSessionLookup {
  readonly spaceOfSession?: (sessionId: SessionId) => string | undefined
}

function validSpaceId(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed !== '' && trimmed !== '$local' ? trimmed : undefined
}

function firstActiveSpaceId(c: CommsContext): string | undefined {
  const spaces = c.registry.listSpaces()
  if (spaces.length === 0) return undefined
  const active = spaces.find(space => !space.deleted && space.lifecycle === 'active' && !space.archived)
    ?? spaces.find(space => !space.deleted)
    ?? spaces[0]
  return validSpaceId(active?.id)
}

/**
 * Resolve the Space that owns one Human Inbox item so multi-Space viewers never observe items from another Space.
 * Legacy items without a Space fall back only to the first active Space.
 * @param c - communication context.
 * @param item - stored inbox item.
 * @returns owning Space id, or undefined when no Space can be resolved.
 */
export function itemSpaceId(c: CommsContext, item: HumanInboxItem): string | undefined {
  const direct = validSpaceId(item.spaceId)
  if (direct !== undefined) return direct
  const reviewSpace = validSpaceId(item.review?.spaceId)
  if (reviewSpace !== undefined) return reviewSpace
  if (item.from.kind === 'agent') {
    const residentSpace = validSpaceId(c.residents.get(item.from.resident)?.charter.personaPage.spaceId)
    if (residentSpace !== undefined) return residentSpace
  }
  const sid = item.toolCall?.sessionId
  if (sid !== undefined) {
    const spaceRoot: SpaceRootSessionLookup | undefined = c.ctx?.get('spaceRoot')
    const sessionSpace = validSpaceId(spaceRoot?.spaceOfSession?.(sid))
    if (sessionSpace !== undefined) return sessionSpace
  }
  return firstActiveSpaceId(c)
}

function matchesViewerSpace(c: CommsContext, item: HumanInboxItem, viewer: WorkspaceActor): boolean {
  const space = itemSpaceId(c, item)
  return space === viewer.spaceId
}

function channelIdFromTopic(topicKey: string): string | undefined {
  if (!topicKey.startsWith('chat:')) return undefined
  const id = topicKey.slice('chat:'.length)
  return id.length > 0 ? id : undefined
}

function channelIdOf(c: CommsContext, item: HumanInboxItem): string | undefined {
  const trigger = item.basis.trigger
  if (trigger !== undefined) {
    const match = /\bchat:([^\s,)]+)/u.exec(trigger)
    if (match?.[1] !== undefined && match[1].length > 0) return match[1]
  }
  const sessionId = item.toolCall?.sessionId
  if (sessionId === undefined) return undefined
  const directChannel = channelIdFromTopic(sessionId)
  if (directChannel !== undefined) return directChannel
  const sessionChain = new Set<string>([sessionId])
  const sessions = c.ctx?.get('sessions')
  let current: SessionId = sessionId
  for (let hop = 0; hop < MAX_PARENT_SESSION_HOPS; hop += 1) {
    const parent: SessionId | undefined = sessions?.get(current)?.header.parentSession
    if (parent === undefined || sessionChain.has(parent)) break
    const parentChannel = channelIdFromTopic(parent)
    if (parentChannel !== undefined) return parentChannel
    sessionChain.add(parent)
    current = parent
  }
  if (typeof c.residents.threads === 'function') {
    if (item.from.kind === 'agent') {
      for (const thread of c.residents.threads(item.from.resident)) {
        if (sessionChain.has(thread.sessionId)) {
          const id = channelIdFromTopic(thread.topicKey)
          if (id !== undefined) return id
        }
      }
    }
    for (const resident of c.residents.list()) {
      if (item.from.kind === 'agent' && resident.id === item.from.resident) continue
      for (const thread of c.residents.threads(resident.id)) {
        if (sessionChain.has(thread.sessionId)) {
          const id = channelIdFromTopic(thread.topicKey)
          if (id !== undefined) return id
        }
      }
    }
  }
  return undefined
}

// Resident lifecycle approval drafts remain visible in Workspace Inbox so humans can inspect and decide them normally.
const INTERNAL_SECTIONS: ReadonlySet<string> = new Set()
const RUNTIME_APPROVAL_SECTIONS: ReadonlySet<string> = new Set(['approvals', 'autonomy', 'workspace-action'])

function isRuntimeTrigger(trigger: string | undefined): boolean {
  return trigger?.startsWith('session-approval:') === true
    || trigger?.startsWith('autonomy:') === true
    || trigger?.startsWith('workspace-action:') === true
}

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
    || trigger?.startsWith('chat-mention:') === true
    || isRuntimeTrigger(trigger)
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

/** Rule of a failed-run alert: its incident id is the rule id followed by revision, window, cause, and generation. */
function failedRuleOf(item: HumanInboxItem): string | undefined {
  const incident = prefixed(item.id, 'system-alert:automations:')
  return incident === undefined ? undefined : incident.split(':').slice(0, -4).join(':')
}

/** Whether the Host accepts only `once` for the item: it demands a fresh decision, or it is a draft no agent wrote. */
function onceOnly(item: HumanInboxItem): boolean {
  return needsOneTimeDecision(item) || (item.kind === 'draft' && item.from.kind !== 'agent')
}

/** Whether the item is a draft that names no Session, so no `session` allowance can cover it. */
function sessionless(item: HumanInboxItem): boolean {
  return item.kind === 'draft' && originatingSessionIdOf(item) === undefined
}

/**
 * Tools whose approval text Orsus writes itself: its first line names the action, and the lines up to `Operation:` say
 * what is sent. The text of any other tool can hold words of the agent, so it never becomes the title of a request.
 */
const SELF_DESCRIBING_TOOLS: ReadonlySet<string> = new Set(['connector_call', 'review_comment', 'review_submit', 'review_merge'])

/** Longest action text shown beside the title; the whole text stays in the body. */
const ACTION_TEXT_CHARS = 280

/** Title and one-paragraph explanation of an item; a call to a connected app is named by what it does, not by its tool. */
function wordsOf(item: HumanInboxItem): { readonly title: string; readonly consequence: string | undefined } {
  const tool = item.toolCall?.toolName
  const stored = { title: item.title, consequence: item.risk?.note }
  if (tool === undefined || !SELF_DESCRIBING_TOOLS.has(tool) || item.title !== `Approve ${tool}`) return stored
  const [first = '', ...rest] = item.body.split(/\r?\n/u)
  const title = first.replace(/ at https?:\/\/\S+\.$/u, '').replace(/\.$/u, '').trim()
  if (title === '') return stored
  // The sent content may hold such a line too, so the last one counts; the exact input after it is JSON without empty lines.
  const operation = rest.findLastIndex(line => line.startsWith('Operation: '))
  const added = operation === -1 ? -1 : rest.indexOf('', operation)
  const lines = operation === -1 ? rest : [...added === -1 ? [] : rest.slice(added), ...rest.slice(0, operation)]
  const action = lines.filter(line => line.trim() !== '').join('\n')
  return {
    title,
    consequence: action === '' ? stored.consequence : action.length > ACTION_TEXT_CHARS ? `${action.slice(0, ACTION_TEXT_CHARS - 1)}…` : action,
  }
}

function inboxEntity(c: CommsContext, item: HumanInboxItem, principal: string): WorkspaceEntity {
  const now = c.now()
  const acknowledged = isPersonalAcknowledgement(item, principal, now)
  const decision = item.decision
  const agent = item.from.kind === 'agent' ? item.from.resident : idOf(item.from)
  const trigger = item.basis.trigger
  const channelId = channelIdOf(c, item)
  const targetHref = channelId !== undefined
    ? `orsus://group/${channelId}#approval=${item.id}`
    : item.toolCall?.sessionId !== undefined
      ? `orsus://session/${item.toolCall.sessionId}#approval=${item.id}`
      : workSessionOf(item) !== undefined
        ? `orsus://session/${workSessionOf(item)}`
        : `orsus://inbox/${item.id}`
  const freshApproval = needsOneTimeDecision(item)
  const refs = domainRefsOf(item)
  const words = wordsOf(item)
  return entityOf(c, INBOX_KIND, item.id, {
    kind: kindOf(item),
    agent,
    title: words.title,
    consequence: words.consequence,
    body: item.body,
    activity: item.activity === undefined ? undefined : plain(item.activity),
    askedBy: item.askedBy === undefined ? undefined : plain(item.askedBy),
    request: item.request === undefined ? undefined : plain(item.request),
    wording: item.wording === undefined ? undefined : plain(item.wording),
    status: STATUS[item.state],
    at: item.createdAt,
    unread: isInboxUnread(item, principal),
    snoozedUntil: inboxSnoozedUntil(item, principal, now),
    later: isInboxDeferred(item, principal, now),
    repeatable: !onceOnly(item) && (
      (item.kind === 'approval' && item.toolCall !== undefined)
      || (item.kind === 'draft' && (item.toolCall !== undefined || item.title.startsWith('Draft: ')))
    ),
    onceOnly: onceOnly(item) ? true : undefined,
    sessionless: sessionless(item) ? true : undefined,
    capability: item.toolCall?.toolName,
    decidedBy: decision === undefined ? undefined : idOf(decision.by),
    decidedAt: decision?.at,
    scope: decision?.scope,
    storedAllowance: decision?.storedAllowance,
    allowanceNotStored: c.domain.table('allowance_unstored').get(item.id),
    dismissed: acknowledged,
    completion: acknowledged ? item.completion : undefined,
    questions: plain((item.question?.questions ?? []).map(question => ({
      id: question.id, question: question.question, header: question.header, detail: question.detail,
      options: (question.options ?? []).map(option => ({ label: option.label, description: option.description })),
      multiSelect: question.multiSelect === true,
    }))),
    answer: answerOf(item),
    risk: item.risk === undefined
      ? undefined
      : {
        level: item.risk.level,
        note: item.risk.note,
        ...item.risk.note === sandboxRisk(item.risk.sandboxMode).note ? { sandboxMode: item.risk.sandboxMode } : {},
        ...item.risk.tier === undefined ? {} : { tier: item.risk.tier },
      },
    toolCall: item.toolCall === undefined ? undefined : plain({
      toolName: item.toolCall.toolName,
      arguments: item.toolCall.arguments,
      sessionId: item.toolCall.sessionId,
      pluginId: freshApproval ? undefined : item.toolCall.pluginId,
      freshApproval: freshApproval ? true : undefined,
      jobScoped: item.toolCall.jobScoped,
      similar: freshApproval ? undefined : item.toolCall.similar,
    }),
    channelId,
    workSession: workSessionOf(item),
    section: item.section,
    targetHref,
    draft: item.draft === undefined ? undefined : plain({ to: item.draft.to, subject: item.draft.subject, body: item.draft.body }),
    basis: isRuntimeTrigger(trigger) ? trigger : workSessionOf(item) !== undefined ? item.basis.triage : (item.basis.triage ?? trigger),
    op: opOf(item, agent),
    plugin: freshApproval ? undefined : (item.toolCall?.pluginId ?? prefixed(trigger, 'connector:')),
    automation: failedRuleOf(item),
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
  if (item === undefined || actor.kind !== 'human' || !item.to.includes(actor.id) || !matchesViewerSpace(c, item, actor)) {
    refuse('inbox.not-found')
  }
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

const agentForbidden = { key: 'inbox.agent-decides' }

function summarizeInbox(c: CommsContext, entity: WorkspaceEntity): EntitySummary {
  const title = humanTitle(entity['title'], String(entity.id), 'Inbox item')
  const consequence = typeof entity['consequence'] === 'string' && entity['consequence'].trim() !== ''
    ? entity['consequence'].trim()
    : undefined
  const agentId = typeof entity['agent'] === 'string' ? entity['agent'] : undefined
  const agentName = agentId === undefined ? undefined : nameOf(c, agentId)
  const subtitle = consequence ?? (agentName !== undefined && !looksLikeOpaqueId(agentName) ? agentName : undefined)
  const kind = typeof entity['kind'] === 'string' ? entity['kind'] : undefined
  const status = typeof entity['status'] === 'string' ? entity['status'] : undefined
  const statusTone = status === 'open'
    ? 'warning'
    : status === 'allowed' || status === 'resolved'
      ? 'success'
      : status === 'denied' || kind === 'failure'
        ? 'danger'
        : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(kind === undefined ? {} : { badge: kind }),
    icon: 'inbox',
    statusTone,
    href: entityHref(INBOX_KIND, String(entity.id)),
  }
}

/**
 * Register the `inbox` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerInbox(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const disposeKind = workspace.registerKind(INBOX_KIND, {
    descriptor: {
      summary: 'Human inbox request, approval, question, or notification.',
      searchableFields: ['title', 'body', 'kind', 'status'],
      summarize: entity => summarizeInbox(c, entity),
      resolveRef(query: string, viewer: WorkspaceActor) {
        if (viewer.kind !== 'human') return { status: 'none' }
        const entities = c.inbox.list(viewer.id, undefined, { limit: c.limits.inboxWindow }).items
          .filter(item => !INTERNAL_SECTIONS.has(item.section) && matchesViewerSpace(c, item, viewer))
          .map(item => inboxEntity(c, item, viewer.id))
        return resolveFromEntities(INBOX_KIND, entities, entity => summarizeInbox(c, entity), query)
      },
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      if (viewer.kind !== 'human') return { items: [], nextCursor: null }
      const status = whereText(filter, 'status')
      const kind = whereText(filter, 'kind')
      const page = c.inbox.list(viewer.id, undefined, { limit: c.limits.inboxWindow })
      const items = page.items
        .filter(item => !INTERNAL_SECTIONS.has(item.section) && matchesViewerSpace(c, item, viewer))
        .map(item => inboxEntity(c, item, viewer.id))
        .filter(item => (status === undefined || item['status'] === status) && (kind === undefined || item['kind'] === kind))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const item = c.inbox.get(InboxItemId(id))
      if (item === undefined || viewer.kind !== 'human' || !item.to.includes(viewer.id)) return undefined
      if (INTERNAL_SECTIONS.has(item.section) || !matchesViewerSpace(c, item, viewer)) return undefined
      return inboxEntity(c, item, viewer.id)
    },
  })
  const sk = workspace.schemaKit

  const inboxIdField = sk.entityRef(INBOX_KIND, { aliases: ['itemId', 'inboxId'] })
  const idInput = sk.object({ id: inboxIdField })
  const allowInput = sk.object({
    id: inboxIdField,
    scope: sk.optional(sk.enum(['once', 'session', 'hour', 'always'] as const)),
    note: sk.optional(sk.string({ aliases: ['reason', 'comment'] })),
  })
  const denyInput = sk.object({
    id: inboxIdField,
    note: sk.optional(sk.string({ aliases: ['reason', 'comment'] })),
  })
  const answerInput = sk.object({
    id: inboxIdField,
    text: sk.optional(sk.string({ aliases: ['answer', 'reply', 'body'] })),
    choice: sk.optional(sk.string({ aliases: ['option'] })),
    answers: sk.optional(sk.array(sk.struct({
      id: sk.string({ description: 'Id of the question this answers.' }),
      selected: sk.optional(sk.array(sk.string())),
      text: sk.optional(sk.string()),
    }))),
  })
  const readInput = sk.object({
    id: inboxIdField,
    read: sk.optional(sk.boolean()),
  })
  const snoozeInput = sk.object({
    id: inboxIdField,
    until: sk.nullable(sk.number({ int: true, min: 1 })),
  })
  const restoreInput = sk.object({
    id: inboxIdField,
    completion: sk.optional(sk.number({ int: true, min: 0 })),
  })

  const disposers = [
    disposeKind,
    workspace.registerAction('allowRequest', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Approve an open inbox approval request with an optional allowance scope.',
      input: allowInput,
      plan(input, actor) {
        const item = openItem(c, input.id, actor)
        const scope = input.scope ?? 'once'
        if ((onceOnly(item) && scope !== 'once') || (sessionless(item) && scope === 'session')) {
          refuse('inbox.scope-not-offered')
        }
        const supportsScopedAllowance = !onceOnly(item) && (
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
    }),
    workspace.registerAction('denyRequest', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Reject an open inbox approval or decision request.',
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
    }),
    workspace.registerAction('answerInbox', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Answer an open inbox question or decision item.',
      input: answerInput,
      plan(input, actor) {
        const item = openItem(c, input.id, actor)
        const asks = item.kind === 'question' || DECISION_KINDS.includes(item.kind)
        if (!asks) refuse('inbox.takes-no-answer')
        const text = input.text?.trim() ?? ''
        const questions = item.question?.questions
        if (text === '' && input.choice === undefined && (questions === undefined || input.answers === undefined)) refuse('inbox.answer-empty')
        const answers = questions === undefined ? [] : questionAnswers(questions, input)
        return {
          target: target(item),
          text: { key: 'inbox.answered', params: { title: item.title } },
          async apply() {
            if (item.question === undefined) {
              const verdict = input.choice === 'rejected' ? 'rejected' : 'approved'
              await guard(() => c.inbox.decide(item.id, verdict, refOf(actor), text === '' ? input.choice : text))
            } else {
              const workSession = workSessionOf(item)
              if (workSession !== undefined) {
                // The agent is told first, so a session that is gone leaves the question open.
                const said = answers.flatMap(entry => [...entry.selected, ...entry.custom === undefined ? [] : [entry.custom]]).join('\n')
                if (actor.kind !== 'human' || c.ctx === undefined || !await answerWorkSession(c.ctx, item, workSession, said)) refuse('inbox.question-closed')
              }
              // The work session already holds the answer, so the inbox only records it.
              const detach = workSession === undefined ? undefined : c.inbox.bindQuestionContinuation(item.id, () => true)
              try {
                await guard(() => c.inbox.answerQuestion(item.id, { answers }, refOf(actor),
                  (call, answer) => c.deliverAnswer(call, answer)))
              } finally {
                detach?.()
              }
            }
            return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
          },
        }
      },
    }),
    workspace.registerAction('markInboxRead', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Mark an inbox item as read or unread for the acting member.',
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
    }),
    workspace.registerAction('snoozeInbox', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Snooze an open inbox item until a timestamp or wake it immediately.',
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
    }),
    workspace.registerAction('dismissInbox', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Dismiss an open non-approval inbox item.',
      input: idInput,
      plan(input, actor) {
        const item = itemOf(c, input.id, actor)
        if (item.state !== 'open') refuse('inbox.not-open')
        if (item.kind === 'approval') refuse('inbox.approval-first')
        const workSession = item.kind === 'question' ? workSessionOf(item) : undefined
        if (workSession !== undefined) {
          return {
            target: target(item),
            text: { key: 'inbox.dismissed', params: { title: item.title } },
            async apply() {
              await guard(() => c.inbox.closeQuestion(item.id, refOf(actor)))
              if (c.ctx !== undefined) await declineWorkSession(c.ctx, item, workSession)
              return { value: null, patches: [putPatch(c, INBOX_KIND, item.id)] }
            },
          }
        }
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
              inverse: (outcome: { readonly value: JsonValue }) => ({
                action: 'restoreInboxItem',
                input: outcome.value === null ? { id: item.id } : { id: item.id, completion: outcome.value },
              }),
            }
            : {}),
        }
      },
    }),
    workspace.registerAction('restoreInboxItem', {
      authority: 'routine',
      area: 'comms',
      kind: INBOX_KIND,
      summary: 'Reopen a previously dismissed personal inbox item.',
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
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
