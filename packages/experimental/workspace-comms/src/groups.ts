/**
 * The `group` kind and its actions. A group entity is a direct message or a group as one member sees it, projected from
 * the channels, read positions, and preferences that space-chat owns and from the member's open Inbox items.
 * @module @moonweaveai/orsus-experimental-workspace-comms/groups
 */

import { randomUUID } from 'node:crypto'
import type { MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { CHAT_REPLY_MODES, ChannelId, ChatMessageId, type ChatChannel, type ChatPreference } from '@moonweaveai/orsus-experimental-space-chat'
import {
  EntityId, type EntityFilter, type EntityPage, type EntitySummary, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  bumpPatch, entityHref, entityOf, guard, humanTitle, idOf, isActivePerson, isRetired, nameOf, pageOf, personRef, plain, putPatch,
  refOf, refuse, resolveFromEntities, whereText, type CommsContext,
} from './core.ts'
import { itemSpaceId } from './inbox.ts'
import type { GroupSection } from './types.ts'

/** Kind name. */
export const GROUP_KIND = 'group'

const target = (id: string, label: string) => ({ kind: GROUP_KIND, id: EntityId(id), label })

/** What one viewer's group entities are computed from. Built once per query. */
interface View {
  readonly ref: MemberRef
  readonly spaceId: string
  readonly prefs: ReadonlyMap<string, ChatPreference>
  readonly unread: ReadonlyMap<string, number>
  /** Resident ids with an open Inbox item addressed to the viewer. */
  readonly waiting: ReadonlySet<string>
}

function viewOf(c: CommsContext, viewer: WorkspaceActor): View {
  const ref = refOf(viewer)
  if (ref.kind === 'agent') return { ref, spaceId: viewer.spaceId, prefs: new Map(), unread: new Map(), waiting: new Set() }
  const open = c.inbox.list(ref.principal, undefined, { limit: c.limits.inboxWindow, states: ['open'] }).items
    .filter(item => itemSpaceId(c, item) === viewer.spaceId)
  return {
    ref,
    spaceId: viewer.spaceId,
    prefs: c.chat.preferences(ref),
    unread: c.chat.unreadCounts(ref),
    waiting: new Set(open.flatMap(item => item.from.kind === 'agent' ? [item.from.resident] : [])),
  }
}

function channelVisibleInSpace(c: CommsContext, channel: ChatChannel, spaceId: string): boolean {
  for (const member of channel.members) {
    if (member.kind !== 'agent') continue
    const residentSpace = c.residents.get(member.resident)?.charter.personaPage.spaceId.trim()
    if (residentSpace !== undefined && residentSpace !== '' && residentSpace !== '$local' && residentSpace !== spaceId) {
      return false
    }
  }
  return true
}

function peerOf(channel: ChatChannel, viewer: MemberRef): MemberRef {
  return channel.members.find(member => idOf(member) !== idOf(viewer)) ?? channel.members[0] as MemberRef
}

/**
 * Active agents of a group, the lead first.
 * @param c - communication context.
 * @param channel - group channel.
 * @returns the resident ids.
 */
export function activeAgents(c: CommsContext, channel: ChatChannel): ResidentId[] {
  const lead = channel.group?.lead
  const active = channel.members.flatMap(member =>
    member.kind === 'agent' && !isRetired(c, member.resident) ? [member.resident] : [])
  return [...active.filter(id => id === lead), ...active.filter(id => id !== lead)]
}

/**
 * The agents a person's group message reaches when it mentions and names nobody. The group's reply rule decides: `all`
 * reaches every agent, `mention` none, and `lead` one: the agent addressed alone last, else the one that spoke last,
 * else the lead, else the first one.
 * @param c - communication context.
 * @param channel - group channel.
 * @param viewer - member whose readable messages say who spoke last.
 * @returns the resident ids, the lead first; empty in a group without active agents.
 */
export function unaddressedRecipients(c: CommsContext, channel: ChatChannel, viewer: MemberRef): ResidentId[] {
  const active = activeAgents(c, channel)
  if (channel.group?.replyMode === 'all') return active
  if (channel.group?.replyMode === 'mention') return []
  const sticky = active.find(id => id === c.floorController?.lastAddressedAgent(channel.id))
  if (sticky !== undefined) return [sticky]
  const messages = c.chat.messages(channel.id, viewer)
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined || message.deleted !== undefined) continue
    if (message.author.kind === 'agent' && active.includes(message.author.resident)) return [message.author.resident]
  }
  return active.slice(0, 1)
}

function groupEntity(c: CommsContext, channel: ChatChannel, view: View, trashed: boolean): WorkspaceEntity {
  const dm = channel.scope.kind === 'dm'
  const peer = dm ? peerOf(channel, view.ref) : undefined
  const attn = peer !== undefined && peer.kind === 'agent' && view.waiting.has(peer.resident) ? peer.resident : undefined
  const pref = view.prefs.get(channel.id)
  // The member's own placement wins over waiting: a pinned or hidden conversation stays where they put it.
  const section: GroupSection = pref?.hidden === true ? 'hidden' : pref?.pinned === true ? 'pinned'
    : attn !== undefined ? 'needs' : dm ? 'direct' : 'groups'
  const group = channel.group
  const firstMember = channel.members[0] === undefined ? undefined : idOf(channel.members[0])
  // A person who left still reads the history; what only members may read is left out for them.
  const live = !trashed && channel.members.some(member => idOf(member) === idOf(view.ref))
    && c.chat.channel(channel.id, view.ref) !== undefined
  const handoffs = live && !dm
    ? plain(c.chat.handoffs(channel.id, view.ref).map(h => ({
      threadId: h.threadId, from: h.from, to: h.to, state: h.state, hops: h.hops,
      cap: h.cap, granted: h.granted, grantable: h.grantable, ceiling: h.ceiling,
    })))
    : undefined
  const sessionLinks = live
    ? plain(c.chat.sessionLinks(channel.id, view.ref).map(link => ({
      sessionId: link.sessionId, linkedAt: link.linkedAt, linkedBy: idOf(link.linkedBy),
    })))
    : undefined
  const typing = live ? (c.typingAgents?.(channel.id) ?? []) : []
  const liveActivities = live ? (c.liveActivities?.(channel.id) ?? []) : []
  const activeWave = live ? c.activeWave?.(channel.id) : undefined
  const floorQueue = live ? c.floorQueue?.(channel.id) : undefined
  const maxMembers = c.chat.groupLimits().maxGroupRecipients + 1
  const nextRecipients = live && !dm ? unaddressedRecipients(c, channel, view.ref) : undefined
  const agentSessions = live ? agentSessionsOf(c, channel) : undefined
  return entityOf(c, GROUP_KIND, channel.id, {
    kind: dm ? 'dm' : 'group',
    name: group?.name ?? channel.topic ?? (peer === undefined ? channel.id : nameOf(c, idOf(peer))),
    members: channel.members.map(idOf),
    lead: group?.lead ?? (group?.humanLead !== undefined ? idOf(group.humanLead) : (!dm ? firstMember : undefined)),
    humanLead: group?.humanLead === undefined ? undefined : idOf(group.humanLead),
    nextRecipients,
    agentSessions,
    outcome: group?.outcome,
    by: group?.createdBy !== undefined ? idOf(group.createdBy) : (!dm ? firstMember : undefined),
    replyMode: group?.replyMode ?? (group === undefined ? undefined : 'lead'),
    maxHops: group?.maxHops,
    maxHopLimit: c.chat.groupLimits().maxHandoffHops,
    defaultHopLimit: c.chat.groupLimits().defaultHandoffHops,
    maxMembers,
    left: (channel.left ?? []).map(item => idOf(item.member)),
    trashed,
    readOnly: peer !== undefined && isRetired(c, idOf(peer)),
    sec: section,
    clearedThrough: pref?.clearedThrough,
    removed: pref?.removed === undefined ? undefined : [...pref.removed],
    unread: view.unread.get(channel.id) ?? 0,
    muted: pref?.muted === true,
    needs: attn !== undefined,
    attn,
    handoffs,
    sessionLinks,
    typingAgents: typing.length === 0 ? undefined : [...typing],
    liveActivities: liveActivities.length === 0 ? undefined : plain(liveActivities),
    activeWave: activeWave === undefined ? undefined : plain(activeWave),
    floorQueue: floorQueue === undefined ? undefined : plain(floorQueue),
  })
}

/** The Session in which each agent member answers in a conversation, by resident id. */
function agentSessionsOf(c: CommsContext, channel: ChatChannel): Readonly<Record<string, string>> | undefined {
  const topic = TopicKey(`chat:${channel.id}`)
  const found = channel.members.flatMap((member) => {
    if (member.kind !== 'agent') return []
    const thread = c.residents.threads?.(member.resident).find(item => item.topicKey === topic)
    return thread === undefined ? [] : [[member.resident, thread.sessionId] as const]
  })
  return found.length === 0 ? undefined : Object.fromEntries(found)
}

/** Channels one viewer reads as groups or direct messages, with deleted groups last. */
function conversations(c: CommsContext, view: View): { channel: ChatChannel; trashed: boolean }[] {
  const directs = new Set(c.chat.directs(view.ref).map(direct => direct.channel.id))
  const live = c.chat.channels(view.ref)
    .filter(channel => channel.projectionOf === undefined
      && (channel.scope.kind === 'group' || (channel.scope.kind === 'dm' && directs.has(channel.id)))
      && channelVisibleInSpace(c, channel, view.spaceId))
    .map(channel => ({ channel, trashed: false }))
  const removed = c.chat.deletedGroups(view.ref)
    .filter(item => channelVisibleInSpace(c, item.channel, view.spaceId))
    .map(item => ({ channel: item.channel, trashed: true }))
  return [...live, ...removed]
}

function groupOf(c: CommsContext, id: string, actor: WorkspaceActor): { channel: ChatChannel; trashed: boolean } {
  const found = conversations(c, viewOf(c, actor)).find(item => item.channel.id === id)
  if (found === undefined) refuse('group.not-found')
  return found
}

function groupsOnly(found: { channel: ChatChannel }): ChatChannel & { readonly group: NonNullable<ChatChannel['group']> } {
  if (found.channel.group === undefined) refuse('group.not-a-group')
  return found.channel as ChatChannel & { readonly group: NonNullable<ChatChannel['group']> }
}

function summarizeGroup(entity: WorkspaceEntity): EntitySummary {
  const isDm = entity['kind'] === 'dm'
  const title = humanTitle(entity['name'], String(entity.id), isDm ? 'Direct message' : 'Group')
  const outcome = typeof entity['outcome'] === 'string' && entity['outcome'].trim() !== '' ? entity['outcome'].trim() : undefined
  const members = Array.isArray(entity['members']) ? entity['members'].length : 0
  const subtitle = outcome ?? (members > 0 ? `${members} member${members === 1 ? '' : 's'}` : undefined)
  const statusTone = entity['needs'] === true ? 'warning' : entity['trashed'] === true ? 'danger' : 'neutral'
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    badge: isDm ? 'DM' : 'Group',
    icon: isDm ? 'dm' : 'group',
    statusTone,
    href: entityHref(GROUP_KIND, String(entity.id)),
  }
}

/**
 * Register the `group` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerGroups(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const disposeKind = workspace.registerKind(GROUP_KIND, {
    descriptor: {
      summary: 'Group channel or direct message conversation.',
      searchableFields: ['name', 'outcome'],
      summarize: summarizeGroup,
      resolveRef(query: string, viewer: WorkspaceActor) {
        const view = viewOf(c, viewer)
        const entities = conversations(c, view).map(item => groupEntity(c, item.channel, view, item.trashed))
        return resolveFromEntities(GROUP_KIND, entities, summarizeGroup, query)
      },
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const view = viewOf(c, viewer)
      const trashed = filter.where?.['trashed']
      const items = conversations(c, view)
        .filter(item => trashed === undefined || item.trashed === trashed)
        .map(item => groupEntity(c, item.channel, view, item.trashed))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const view = viewOf(c, viewer)
      const found = conversations(c, view).find(item => item.channel.id === String(id))
      return found === undefined ? undefined : groupEntity(c, found.channel, view, found.trashed)
    },
  })
  const sk = workspace.schemaKit
  const groupIdField = sk.entityRef(GROUP_KIND, { aliases: ['group', 'groupId', 'conv'] })
  const idInput = sk.object({ id: groupIdField })
  const createInput = sk.object({
    name: sk.string({ trim: true, min: 1, max: 80, aliases: ['title'] }),
    members: sk.array(sk.entityRef('person'), { min: 1, aliases: ['participants', 'people'] }),
    lead: sk.optional(sk.entityRef('person', { aliases: ['leadId'] })),
    outcome: sk.optional(sk.string({ trim: true, min: 1, max: 280, aliases: ['description', 'desc'] })),
  })
  const dmInput = sk.object({
    with: sk.entityRef('person', { aliases: ['person', 'target', 'user', 'agent'] }),
  })
  const inviteInput = sk.object({
    id: groupIdField,
    person: sk.entityRef('person', { aliases: ['member', 'memberId', 'agent', 'user'] }),
    /** Also make the added agent the lead; the undo of removing a lead sets it. */
    lead: sk.optional(sk.boolean()),
  })
  const leaveInput = sk.object({
    id: groupIdField,
    person: sk.optional(sk.entityRef('person', { aliases: ['member', 'memberId'] })),
  })
  const updateInput = sk.object({
    id: groupIdField,
    name: sk.optional(sk.string({ trim: true, min: 1, max: 80, aliases: ['title'] })),
    outcome: sk.optional(sk.string({ trim: true, min: 1, max: 280, aliases: ['goal', 'description'] })),
    replyMode: sk.optional(sk.enum(CHAT_REPLY_MODES)),
    maxHops: sk.optional(sk.nullable(sk.number({ int: true, min: 1 }))),
  })
  const renameInput = sk.object({
    id: groupIdField,
    name: sk.string({ trim: true, min: 1, max: 80, aliases: ['title'] }),
  })
  const leadInput = sk.object({
    id: groupIdField,
    lead: sk.entityRef('person', { aliases: ['leadId'] }),
    humanLead: sk.optional(sk.nullable(sk.entityRef('person'))),
  })
  const stopHandoffInput = sk.object({
    id: groupIdField,
    threadId: sk.string({ min: 1 }),
  })
  const allowHandoffsInput = sk.object({
    id: groupIdField,
    threadId: sk.string({ min: 1 }),
  })
  const preferenceInput = sk.object({
    id: groupIdField,
    pinned: sk.optional(sk.boolean()),
    hidden: sk.optional(sk.boolean()),
    muted: sk.optional(sk.boolean()),
  })
  const markReadInput = sk.object({
    id: groupIdField,
    through: sk.optional(sk.entityRef('message', { aliases: ['messageId'] })),
  })
  const conversationField = sk.entityRef(GROUP_KIND, { aliases: ['id', 'group', 'groupId', 'channel', 'channelId'] })
  const stopChannelAgentsInput = sk.object({
    conv: conversationField,
    resident: sk.optional(sk.string({ min: 1 })),
  })
  const continueRoundInput = sk.object({
    conv: conversationField,
    round: sk.string({ min: 1 }),
    resident: sk.optional(sk.string({ min: 1 })),
  })

  const disposers = [
    disposeKind,
    workspace.registerAction('createGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Create a group conversation with active members.',
      input: createInput,
      plan(input, actor) {
        for (const person of input.members) if (!isActivePerson(c, person)) refuse('group.inactive-person')
        const people = [...new Set(input.members.filter(person => person !== actor.id))]
        const maxRecipients = c.chat.groupLimits().maxGroupRecipients
        if (people.length > maxRecipients) {
          refuse('chat.members-invalid', {
            detail: `A group holds at most ${maxRecipients + 1} members (${maxRecipients} recipients besides its creator).`,
          })
        }
        const agentLead = input.lead !== undefined && personRef(c, input.lead).kind === 'agent' ? input.lead : people.find(person => personRef(c, person).kind === 'agent')
        const humanLead = input.lead !== undefined && personRef(c, input.lead).kind === 'human' && input.lead !== actor.id ? input.lead : undefined
        const useNativeGroup = actor.kind === 'human' && agentLead !== undefined && people.length >= 2
        return {
          target: target('new', input.name),
          text: { key: 'group.created', params: { name: input.name } },
          async apply() {
            if (useNativeGroup) {
              const channel = await guard(() => c.chat.createGroup(refOf(actor), {
                name: input.name, outcome: input.outcome ?? input.name, lead: ResidentId(agentLead),
                members: people.map(person => personRef(c, person)),
              }))
              if (humanLead !== undefined) {
                await guard(() => c.chat.updateGroup(channel.id, { humanLead: personRef(c, humanLead) as Extract<MemberRef, { kind: 'human' }> }, refOf(actor)))
              }
              return { value: channel.id, patches: [putPatch(c, GROUP_KIND, channel.id)] }
            }
            const channel = await guard(() => c.chat.createChannel({
              scope: { kind: 'group', ref: `group-${randomUUID()}` },
              topic: input.name,
              members: [refOf(actor), ...people.map(person => personRef(c, person))],
            }))
            return { value: channel.id, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          ...(useNativeGroup ? { inverse: (outcome: { readonly value: string }) => ({ action: 'deleteGroup', input: { id: outcome.value } }) } : {}),
        }
      },
    }),
    workspace.registerAction('createDM', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Open or resume a direct message conversation with a person or agent.',
      input: dmInput,
      plan(input, actor) {
        if (!isActivePerson(c, input.with)) refuse('group.inactive-person')
        if (input.with === actor.id) refuse('group.dm-self')
        return {
          target: target('new', nameOf(c, input.with)),
          text: { key: 'group.dm-opened', params: { name: nameOf(c, input.with) } },
          async apply() {
            const channel = await guard(() => c.chat.openDirect(refOf(actor), personRef(c, input.with)))
            return { value: channel.id, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          ...(actor.kind === 'human'
            ? { inverse: (outcome: { readonly value: string }) => ({ action: 'setGroupPreference', input: { id: outcome.value, hidden: true } }) }
            : {}),
        }
      },
    }),
    workspace.registerAction('setGroupPreference', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Pin, hide, or mute a conversation for the acting member.',
      input: preferenceInput,
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const found = groupOf(c, input.id, actor)
        const prev = c.chat.preferences(ref).get(found.channel.id)
        return {
          target: target(found.channel.id, found.channel.group?.name ?? found.channel.topic ?? found.channel.id),
          text: { key: 'group.preference-set', params: { id: found.channel.id } },
          async apply() {
            await guard(() => c.chat.setPreference(found.channel.id, {
              ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
              ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
              ...(input.muted === undefined ? {} : { muted: input.muted }),
            }, ref))
            return { value: null, patches: [bumpPatch(c, GROUP_KIND, found.channel.id)] }
          },
          inverse: () => ({
            action: 'setGroupPreference',
            input: {
              id: found.channel.id,
              pinned: prev?.pinned ?? false,
              hidden: prev?.hidden ?? false,
              muted: prev?.muted ?? false,
            },
          }),
        }
      },
    }),
    workspace.registerAction('clearGroupHistory', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Hide the conversation through a selected message for the acting member only.',
      input: sk.object({ id: groupIdField, through: sk.entityRef('message') }),
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const { channel } = groupOf(c, input.id, actor)
        const before = c.chat.preferences(ref).get(channel.id)?.clearedThrough
        return {
          target: target(channel.id, channel.group?.name ?? channel.topic ?? channel.id),
          text: { key: 'group.preference-set', params: { id: channel.id } },
          silent: true,
          inverse: () => ({
            action: 'restoreGroupHistory',
            input: { id: channel.id, ...(before === undefined ? {} : { at: before.at, through: before.id }) },
          }),
          async apply() {
            const message = c.chat.message(ChatMessageId(input.through), ref)
            if (message === undefined || message.channelId !== channel.id) refuse('message.not-found')
            await guard(() => c.chat.markRead(channel.id, message.id, ref))
            await guard(() => c.chat.setPreference(channel.id, {
              clearedThrough: { at: message.createdAt, id: message.id },
            }, ref))
            return { value: null, patches: [bumpPatch(c, GROUP_KIND, channel.id)] }
          },
        }
      },
    }),
    workspace.registerAction('restoreGroupHistory', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Undo clearing a conversation for the acting member.',
      input: sk.object({ id: groupIdField, at: sk.optional(sk.number()), through: sk.optional(sk.string({ min: 1 })) }),
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const { channel } = groupOf(c, input.id, actor)
        return {
          target: target(channel.id, channel.group?.name ?? channel.topic ?? channel.id),
          text: { key: 'group.preference-set', params: { id: channel.id } },
          silent: true,
          async apply() {
            // A later cut-off wins over an earlier one, so the current one is dropped before the previous is set.
            await guard(() => c.chat.setPreference(channel.id, { clearedThrough: undefined }, ref))
            if (input.at !== undefined && input.through !== undefined) {
              const clearedThrough = { at: input.at, id: input.through }
              await guard(() => c.chat.setPreference(channel.id, { clearedThrough }, ref))
            }
            return { value: null, patches: [bumpPatch(c, GROUP_KIND, channel.id)] }
          },
        }
      },
    }),
    workspace.registerAction('markGroupRead', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Mark messages in a conversation as read up to the specified or latest message.',
      input: markReadInput,
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const found = groupOf(c, input.id, actor)
        return {
          target: target(found.channel.id, found.channel.group?.name ?? found.channel.topic ?? found.channel.id),
          text: { key: 'group.read', params: { id: found.channel.id } },
          // Reading a conversation is not a change members review.
          silent: true,
          async apply() {
            const through = input.through !== undefined
              ? ChatMessageId(input.through)
              : c.chat.messages(found.channel.id, ref).at(-1)?.id
            if (through === undefined) {
              return { value: 0, patches: [bumpPatch(c, GROUP_KIND, found.channel.id)] }
            }
            const remaining = await guard(() => c.chat.markRead(found.channel.id, through, ref))
            return { value: remaining, patches: [bumpPatch(c, GROUP_KIND, found.channel.id)] }
          },
        }
      },
    }),
    workspace.registerAction('stopHandoff', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Stop an active peer-agent handoff thread inside a group.',
      input: stopHandoffInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.handoff-stopped', params: { name: channel.group.name } },
          async apply() {
            await guard(() => c.chat.stopHandoff(channel.id, input.threadId, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
        }
      },
    }),
    // No inverse: the thread may already have used the handoffs, and the grant stays on record.
    workspace.registerAction('allowHandoffs', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Let one capped handoff thread continue for two more handoffs. Only a person can do this.',
      input: allowHandoffsInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.handoffs-allowed', params: { name: channel.group.name } },
          // An agent is refused outright, so no approval can raise its own loop limit.
          ...(actor.kind === 'agent' ? { forbid: { key: 'act.never', params: { action: 'allowHandoffs' } } } : {}),
          async apply() {
            await guard(() => c.chat.allowHandoffs(channel.id, input.threadId, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
        }
      },
    }),
    workspace.registerAction('inviteToGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Add an active person or agent to a group conversation.',
      input: inviteInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        if (!isActivePerson(c, input.person)) refuse('group.inactive-person')
        if (channel.members.some(member => idOf(member) === input.person)) refuse('group.already-member')
        const person = nameOf(c, input.person)
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.invited', params: { person, name: channel.group.name } },
          ask: { key: 'group.invite-ask', params: { person, name: channel.group.name } },
          sensitive: actor.kind === 'agent' && personRef(c, input.person).kind === 'human',
          async apply() {
            const member = personRef(c, input.person)
            await guard(() => c.chat.addMember(channel.id, member, refOf(actor)))
            if (input.lead === true && member.kind === 'agent') {
              await guard(() => c.chat.updateGroup(channel.id, { lead: member.resident }, refOf(actor)))
            }
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'leaveGroup', input: { id: channel.id, person: input.person } }),
        }
      },
    }),
    workspace.registerAction('leaveGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Leave a group or remove a member from a group.',
      input: leaveInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        const who = input.person ?? actor.id
        if (!channel.members.some(member => idOf(member) === who)) refuse('group.not-member')
        const person = nameOf(c, who)
        const lead = channel.group.lead === who
        return {
          target: target(channel.id, channel.group.name),
          text: { key: who === actor.id ? 'group.left' : 'group.removed', params: { person, name: channel.group.name } },
          async apply() {
            const member = personRef(c, who)
            if (who === actor.id && member.kind === 'human') await guard(() => c.chat.leaveGroup(channel.id, member))
            else await guard(() => c.chat.removeMember(channel.id, member, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'inviteToGroup', input: { id: channel.id, person: who, ...(lead ? { lead } : {}) } }),
        }
      },
    }),
    workspace.registerAction('renameGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Rename a group conversation.',
      input: renameInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        return {
          target: target(channel.id, input.name),
          text: { key: 'group.renamed', params: { from: channel.group.name, to: input.name } },
          async apply() {
            await guard(() => c.chat.updateGroup(channel.id, { name: input.name }, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'renameGroup', input: { id: channel.id, name: channel.group.name } }),
        }
      },
    }),
    workspace.registerAction('updateGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Change a group name or goal, who replies, or its handoff limit.',
      input: updateInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        const { id: _id, ...patch } = input
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.updated', params: { name: channel.group.name } },
          // Both settings decide how long agents keep answering each other, so only a person sets them.
          ...(actor.kind === 'agent' && (input.maxHops !== undefined || input.replyMode !== undefined)
            ? { forbid: { key: 'act.never', params: { action: 'updateGroup' } } }
            : {}),
          async apply() {
            await guard(() => c.chat.updateGroup(channel.id, patch, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          // Only what this change wrote, so an undo leaves later changes to the other settings alone.
          inverse: () => ({
            action: 'updateGroup',
            input: {
              id: channel.id,
              ...(input.name === undefined ? {} : { name: channel.group.name }),
              ...(input.outcome === undefined ? {} : { outcome: channel.group.outcome }),
              ...(input.replyMode === undefined ? {} : { replyMode: channel.group.replyMode ?? 'lead' }),
              ...(input.maxHops === undefined ? {} : { maxHops: channel.group.maxHops ?? null }),
            },
          }),
        }
      },
    }),
    workspace.registerAction('setGroupLead', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Assign the lead agent or human lead of a group conversation.',
      input: leadInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        if (!channel.members.some(member => idOf(member) === input.lead)) refuse('group.lead-not-member')
        if (!isActivePerson(c, input.lead)) refuse('group.inactive-person')
        const lead = personRef(c, input.lead)
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.lead-set', params: { name: channel.group.name, person: nameOf(c, input.lead) } },
          async apply() {
            const human = (id: string): Extract<MemberRef, { kind: 'human' }> => personRef(c, id) as Extract<MemberRef, { kind: 'human' }>
            const patch = lead.kind === 'agent'
              ? { lead: lead.resident, humanLead: input.humanLead == null ? null : human(input.humanLead) }
              : { humanLead: human(input.lead) }
            await guard(() => c.chat.updateGroup(channel.id, patch, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({
            action: 'setGroupLead',
            input: {
              id: channel.id, lead: channel.group.lead,
              humanLead: channel.group.humanLead === undefined ? null : idOf(channel.group.humanLead),
            },
          }),
        }
      },
    }),
    workspace.registerAction('deleteGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Move a group conversation to trash.',
      input: idInput,
      plan(input, actor) {
        const found = groupOf(c, input.id, actor)
        const channel = groupsOnly(found)
        if (found.trashed) refuse('group.already-deleted')
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.deleted', params: { name: channel.group.name } },
          async apply() {
            await guard(() => c.chat.deleteGroup(channel.id, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'restoreGroup', input: { id: channel.id } }),
        }
      },
    }),
    workspace.registerAction('restoreGroup', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Restore a trashed group conversation.',
      input: idInput,
      plan(input, actor) {
        const found = groupOf(c, input.id, actor)
        const channel = groupsOnly(found)
        if (!found.trashed) refuse('group.not-deleted')
        return {
          target: target(channel.id, channel.group.name),
          text: { key: 'group.restored', params: { name: channel.group.name } },
          async apply() {
            await guard(() => c.chat.restoreGroup(ChannelId(channel.id), refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'deleteGroup', input: { id: channel.id } }),
        }
      },
    }),
    workspace.registerAction('stopChannelAgents', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Stop the running and queued agents and waves in a conversation, or one of its agents.',
      input: stopChannelAgentsInput,
      plan(input, actor) {
        const found = groupOf(c, input.conv, actor)
        const channel = found.channel
        return {
          target: target(channel.id, channel.group?.name ?? channel.id),
          text: { key: 'group.stoppedAgents', params: { name: channel.group?.name ?? channel.id } },
          async apply() {
            const resident = input.resident === undefined ? undefined : ResidentId(input.resident)
            const roundStopped = c.floorController !== undefined
              ? c.floorController.stopChannel(channel.id, resident)
              : actor.kind === 'human' && typeof c.chat.stopAgents === 'function'
                ? await c.chat.stopAgents(channel.id, refOf(actor))
                : []
            // A mission or wave stops as a whole, so one Agent's stop reaches it only while that Agent speaks in it.
            const missionStopped = c.missionScheduler === undefined
              || (resident !== undefined && c.missionScheduler.floorQueue(channel.id)?.speaking !== resident)
              ? []
              : await c.missionScheduler.stopChannel(channel.id)
            return {
              value: { stopped: [...new Set([...roundStopped, ...missionStopped])] },
              patches: [putPatch(c, GROUP_KIND, channel.id)],
            }
          },
        }
      },
    }),
    workspace.registerAction('continueRound', {
      authority: 'routine',
      area: 'comms',
      kind: GROUP_KIND,
      summary: 'Start the interrupted, failed, or stopped agents of a conversation round again.',
      input: continueRoundInput,
      plan(input, actor) {
        const found = groupOf(c, input.conv, actor)
        const channel = found.channel
        return {
          target: target(channel.id, channel.group?.name ?? channel.id),
          text: { key: 'group.continuedAgents', params: { name: channel.group?.name ?? channel.id } },
          async apply() {
            if (c.floorController === undefined) refuse('round.nothing-to-continue')
            const continued = c.floorController.continueRound(
              channel.id, input.round, input.resident === undefined ? undefined : ResidentId(input.resident),
            )
            await c.floorController.flush()
            return {
              value: { continued: [...continued] },
              patches: [putPatch(c, GROUP_KIND, channel.id)],
            }
          },
        }
      },
    }),
  ]
  void whereText
  return () => { for (const dispose of disposers) dispose() }
}
