/**
 * The `group` kind and its actions. A group entity is a direct message or a group as one member sees it, projected from
 * the channels, read positions, and preferences that space-chat owns and from the member's open Inbox items.
 * @module @moonweaveai/dsh-experimental-workspace-comms/groups
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { MemberRef } from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ChannelId, ChatMessageId, type ChatChannel, type ChatPreference } from '@moonweaveai/dsh-experimental-space-chat'
import {
  EntityId, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { lookupCollabCoordinator } from './collab-coordinator.ts'
import {
  entityOf, guard, idOf, isActivePerson, isRetired, nameOf, pageOf, personRef, plain, putPatch, refOf, refuse, whereText, type CommsContext,
} from './core.ts'
import type { GroupSection } from './types.ts'

/** Kind name. */
export const GROUP_KIND = 'group'

const target = (id: string, label: string) => ({ kind: GROUP_KIND, id: EntityId(id), label })

/** What one viewer's group entities are computed from. Built once per query. */
interface View {
  readonly ref: MemberRef
  readonly prefs: ReadonlyMap<string, ChatPreference>
  readonly unread: ReadonlyMap<string, number>
  /** Resident ids with an open Inbox item addressed to the viewer. */
  readonly waiting: ReadonlySet<string>
}

function viewOf(c: CommsContext, viewer: WorkspaceActor): View {
  const ref = refOf(viewer)
  if (ref.kind === 'agent') return { ref, prefs: new Map(), unread: new Map(), waiting: new Set() }
  const open = c.inbox.list(ref.principal, undefined, { limit: c.limits.inboxWindow, states: ['open'] }).items
  return {
    ref,
    prefs: c.chat.preferences(ref),
    unread: c.chat.unreadCounts(ref),
    waiting: new Set(open.flatMap(item => item.from.kind === 'agent' ? [item.from.resident] : [])),
  }
}

function peerOf(channel: ChatChannel, viewer: MemberRef): MemberRef {
  return channel.members.find(member => idOf(member) !== idOf(viewer)) ?? channel.members[0] as MemberRef
}

function groupEntity(c: CommsContext, channel: ChatChannel, view: View, trashed: boolean): WorkspaceEntity {
  const dm = channel.scope.kind === 'dm'
  const peer = dm ? peerOf(channel, view.ref) : undefined
  const attn = peer !== undefined && peer.kind === 'agent' && view.waiting.has(peer.resident) ? peer.resident : undefined
  const pref = view.prefs.get(channel.id)
  const section: GroupSection = attn !== undefined ? 'needs' : pref?.hidden === true ? 'hidden' : pref?.pinned === true ? 'pinned' : dm ? 'direct' : 'groups'
  const group = channel.group
  const firstMember = channel.members[0] === undefined ? undefined : idOf(channel.members[0])
  const live = !trashed && c.chat.channel(channel.id, view.ref) !== undefined
  const handoffs = live && !dm
    ? plain(c.chat.handoffs(channel.id, view.ref).map(h => ({
      threadId: h.threadId, from: h.from, to: h.to, state: h.state, hops: h.hops,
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
  return entityOf(c, GROUP_KIND, channel.id, {
    kind: dm ? 'dm' : 'group',
    name: group?.name ?? channel.topic ?? (peer === undefined ? channel.id : nameOf(c, idOf(peer))),
    members: channel.members.map(idOf),
    lead: group?.lead ?? (group?.humanLead !== undefined ? idOf(group.humanLead) : (!dm ? firstMember : undefined)),
    humanLead: group?.humanLead === undefined ? undefined : idOf(group.humanLead),
    outcome: group?.outcome,
    by: group?.createdBy !== undefined ? idOf(group.createdBy) : (!dm ? firstMember : undefined),
    replyMode: group?.replyMode ?? (group === undefined ? undefined : 'lead'),
    maxHops: group?.maxHops,
    left: (channel.left ?? []).map(item => idOf(item.member)),
    trashed,
    readOnly: peer !== undefined && isRetired(c, idOf(peer)),
    sec: section,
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

/** Channels one viewer reads as groups or direct messages, with deleted groups last. */
function conversations(c: CommsContext, view: View): { channel: ChatChannel; trashed: boolean }[] {
  const directs = new Set(c.chat.directs(view.ref).map(direct => direct.channel.id))
  const live = c.chat.channels(view.ref)
    .filter(channel => channel.projectionOf === undefined && (channel.scope.kind === 'group' || (channel.scope.kind === 'dm' && directs.has(channel.id))))
    .map(channel => ({ channel, trashed: false }))
  const removed = c.chat.deletedGroups(view.ref).map(item => ({ channel: item.channel, trashed: true }))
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

const idInput = z.object({ id: z.string().min(1) })
const createInput = z.object({
  name: z.string().trim().min(1).max(80),
  members: z.array(z.string().min(1)).min(1),
  lead: z.string().min(1).optional(),
  outcome: z.string().trim().min(1).max(280).optional(),
})
const dmInput = z.object({ with: z.string().min(1) })
const inviteInput = z.object({ id: z.string().min(1), person: z.string().min(1) })
const leaveInput = z.object({ id: z.string().min(1), person: z.string().min(1).optional() })
const renameInput = z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(80) })
const leadInput = z.object({ id: z.string().min(1), lead: z.string().min(1), humanLead: z.string().min(1).nullable().optional() })
const stopHandoffInput = z.object({ id: z.string().min(1), threadId: z.string().min(1) })
const preferenceInput = z.object({
  id: z.string().min(1),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
  muted: z.boolean().optional(),
})
const markReadInput = z.object({
  id: z.string().min(1),
  through: z.string().min(1).optional(),
})
const stopChannelAgentsInput = z.object({
  conv: z.string().min(1),
})

/**
 * Register the `group` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerGroups(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const disposers = [
    workspace.registerKind(GROUP_KIND, {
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
    }),
    workspace.registerAction('createGroup', {
      authority: 'routine',
      input: createInput,
      plan(input, actor) {
        for (const person of input.members) if (!isActivePerson(c, person)) refuse('group.inactive-person')
        const people = [...new Set(input.members.filter(person => person !== actor.id))]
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
    } satisfies ActionDefinition<z.infer<typeof createInput>, string>),
    workspace.registerAction('createDM', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof dmInput>, string>),
    workspace.registerAction('setGroupPreference', {
      authority: 'routine',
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
            return { value: null, patches: [putPatch(c, GROUP_KIND, found.channel.id)] }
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
    } satisfies ActionDefinition<z.infer<typeof preferenceInput>, null>),
    workspace.registerAction('markGroupRead', {
      authority: 'routine',
      input: markReadInput,
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const found = groupOf(c, input.id, actor)
        return {
          target: target(found.channel.id, found.channel.group?.name ?? found.channel.topic ?? found.channel.id),
          text: { key: 'group.read', params: { id: found.channel.id } },
          async apply() {
            const through = input.through !== undefined
              ? ChatMessageId(input.through)
              : c.chat.messages(found.channel.id, ref).at(-1)?.id
            if (through === undefined) {
              return { value: 0, patches: [putPatch(c, GROUP_KIND, found.channel.id)] }
            }
            const remaining = await guard(() => c.chat.markRead(found.channel.id, through, ref))
            return { value: remaining, patches: [putPatch(c, GROUP_KIND, found.channel.id)] }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof markReadInput>, number>),
    workspace.registerAction('stopHandoff', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof stopHandoffInput>, null>),
    workspace.registerAction('inviteToGroup', {
      authority: 'routine',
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
            await guard(() => c.chat.addMember(channel.id, personRef(c, input.person), refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'leaveGroup', input: { id: channel.id, person: input.person } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof inviteInput>, null>),
    workspace.registerAction('leaveGroup', {
      authority: 'routine',
      input: leaveInput,
      plan(input, actor) {
        const channel = groupsOnly(groupOf(c, input.id, actor))
        const who = input.person ?? actor.id
        if (!channel.members.some(member => idOf(member) === who)) refuse('group.not-member')
        const person = nameOf(c, who)
        return {
          target: target(channel.id, channel.group.name),
          text: { key: who === actor.id ? 'group.left' : 'group.removed', params: { person, name: channel.group.name } },
          async apply() {
            const member = personRef(c, who)
            if (who === actor.id && member.kind === 'human') await guard(() => c.chat.leaveGroup(channel.id, member))
            else await guard(() => c.chat.removeMember(channel.id, member, refOf(actor)))
            return { value: null, patches: [putPatch(c, GROUP_KIND, channel.id)] }
          },
          inverse: () => ({ action: 'inviteToGroup', input: { id: channel.id, person: who } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof leaveInput>, null>),
    workspace.registerAction('renameGroup', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof renameInput>, null>),
    workspace.registerAction('setGroupLead', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof leadInput>, null>),
    workspace.registerAction('deleteGroup', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreGroup', {
      authority: 'routine',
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
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('stopChannelAgents', {
      authority: 'routine',
      input: stopChannelAgentsInput,
      plan(input, actor) {
        const found = groupOf(c, input.conv, actor)
        const channel = found.channel
        return {
          target: target(channel.id, channel.group?.name ?? channel.id),
          text: { key: 'group.stoppedAgents', params: { name: channel.group?.name ?? channel.id } },
          async apply() {
            const floorStopped = c.floorController !== undefined
              ? await c.floorController.stopChannel(channel.id, refOf(actor))
              : actor.kind === 'human' && typeof c.chat.stopAgents === 'function'
                ? await c.chat.stopAgents(channel.id, refOf(actor))
                : []
            const missionStopped = c.missionScheduler === undefined
              ? []
              : await c.missionScheduler.stopChannel(channel.id)
            const stopped = [...new Set([...floorStopped, ...missionStopped])]
            lookupCollabCoordinator(c.workspace)?.abortThreadWave(channel.id, 'Stopped by user.')
            return {
              value: { stopped: [...stopped] },
              patches: [putPatch(c, GROUP_KIND, channel.id)],
            }
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof stopChannelAgentsInput>, { readonly stopped: readonly string[] }>),
  ]
  void whereText
  return () => { for (const dispose of disposers) dispose() }
}
