/**
 * The `message` kind and its actions. A message entity is one chat message of a group or direct message as the
 * viewing member reads it; space-chat owns the rows, the order, and the delivery to agents.
 * @module @moonweaveai/dsh-experimental-workspace-comms/messages
 */

import { z } from 'zod'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { ChannelId, ChatMessageId, type ChatDelivery, type ChatMessage } from '@moonweaveai/dsh-experimental-space-chat'
import {
  EntityId, type ActionDefinition, type EntityFilter, type EntityPage, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { entityOf, guard, idOf, pageOf, putPatch, refOf, refuse, whereText, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'

/** Kind name. */
export const MESSAGE_KIND = 'message'

const target = (id: string, label: string) => ({ kind: MESSAGE_KIND, id: EntityId(id), label })
const excerpt = (text: string): string => text.length > 40 ? `${text.slice(0, 40)}...` : text

/** Delivery results of one sent message, counted by outcome. */
export interface DeliveryCounts {
  readonly delivered: number
  readonly skipped: number
  readonly failed: number
}

function countDeliveries(deliveries: readonly ChatDelivery[]): DeliveryCounts {
  const count = (status: ChatDelivery['status']) => deliveries.filter(delivery => delivery.status === status).length
  return { delivered: count('delivered'), skipped: count('skipped'), failed: count('failed') }
}

function messageEntity(c: CommsContext, message: ChatMessage): WorkspaceEntity {
  const rx: Record<string, string[]> = {}
  for (const reaction of message.reactions ?? []) (rx[reaction.emoji] ??= []).push(idOf(reaction.by))
  const replyTo = message.refs.find(ref => ref.kind === 'message')?.id
  return entityOf(c, MESSAGE_KIND, message.id, {
    conv: message.channelId,
    from: idOf(message.author),
    text: message.deleted === undefined ? message.content : '',
    at: message.createdAt,
    edited: message.editedAt !== undefined,
    deleted: message.deleted !== undefined,
    rx,
    pinnedBy: message.pinned === undefined ? undefined : idOf(message.pinned.by),
    replyTo,
    files: (message.attachments ?? []).map(file => ({ name: file.fileName, mediaType: file.mediaType })),
    card: message.envelopeId !== undefined,
  })
}

function messageOf(c: CommsContext, id: string, actor: WorkspaceActor): ChatMessage {
  const message = c.chat.message(ChatMessageId(id), refOf(actor))
  if (message === undefined) refuse('message.not-found')
  return message
}

const fileInput = z.object({ name: z.string().min(1), mediaType: z.string().min(1), data: z.string().min(1) })
const sendInput = z.object({
  conv: z.string().min(1),
  text: z.string().trim().min(1),
  replyTo: z.string().min(1).optional(),
  route: z.array(z.string().min(1)).optional(),
  files: z.array(fileInput).optional(),
})
const replyInput = z.object({ id: z.string().min(1), text: z.string().trim().min(1) })
const editInput = z.object({ id: z.string().min(1), text: z.string().trim().min(1) })
const idInput = z.object({ id: z.string().min(1) })
const reactInput = z.object({ id: z.string().min(1), emoji: z.string().min(1).max(16) })
const pinInput = z.object({ id: z.string().min(1), pinned: z.boolean().optional() })

/**
 * Register the `message` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerMessages(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const send = (actor: WorkspaceActor, conv: string, text: string, extra: Partial<z.infer<typeof sendInput>>) => ({
    target: target('new', excerpt(text)),
    text: { key: 'message.sent', params: { excerpt: excerpt(text) } },
    async apply() {
      const posted = await guard(() => c.chat.postMessage(refOf(actor), {
        channelId: ChannelId(conv),
        content: text,
        ...(extra.replyTo === undefined ? {} : { refs: [{ kind: 'message' as const, id: extra.replyTo }] }),
        ...(extra.route === undefined ? {} : { route: extra.route.map(id => ResidentId(id)) }),
        ...(extra.files === undefined ? {} : {
          attachments: extra.files.map(file => ({ fileName: file.name, mediaType: file.mediaType, data: file.data })),
        }),
      }))
      const id = posted.message.id
      return {
        value: { id, deliveries: countDeliveries(posted.deliveries) },
        patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
      }
    },
  })
  const disposers = [
    workspace.registerKind(MESSAGE_KIND, {
      list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
        const ref = refOf(viewer)
        const named = whereText(filter, 'conv')
        const conversations = named === undefined
          ? c.chat.channels(ref).filter(channel => channel.scope.kind === 'group' || channel.scope.kind === 'dm').map(channel => channel.id)
          : [ChannelId(named)]
        const items = conversations.flatMap(conv => c.chat.messages(conv, ref).slice(-c.limits.historyWindow))
          .map(message => messageEntity(c, message))
        return pageOf(items, filter)
      },
      get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
        const message = c.chat.message(ChatMessageId(id), refOf(viewer))
        return message === undefined ? undefined : messageEntity(c, message)
      },
    }),
    workspace.registerAction('sendMessage', {
      authority: 'routine',
      input: sendInput,
      plan: (input, actor) => send(actor, input.conv, input.text, input),
    } satisfies ActionDefinition<z.infer<typeof sendInput>, { id: string; deliveries: DeliveryCounts }>),
    workspace.registerAction('replyMessage', {
      authority: 'routine',
      input: replyInput,
      plan(input, actor) {
        const parent = messageOf(c, input.id, actor)
        return send(actor, parent.channelId, input.text, { replyTo: parent.id })
      },
    } satisfies ActionDefinition<z.infer<typeof replyInput>, { id: string; deliveries: DeliveryCounts }>),
    workspace.registerAction('editMessage', {
      authority: 'routine',
      input: editInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(input.text)),
          text: { key: 'message.edited', params: { excerpt: excerpt(input.text) } },
          async apply() {
            await guard(() => c.chat.editMessage(message.id, input.text, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'editMessage', input: { id: message.id, text: message.content } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof editInput>, null>),
    workspace.registerAction('deleteMessage', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.deleted', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.deleteMessage(message.id, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'restoreMessage', input: { id: message.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('restoreMessage', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.restored', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.restoreMessage(message.id, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'deleteMessage', input: { id: message.id } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, null>),
    workspace.registerAction('toggleReaction', {
      authority: 'routine',
      input: reactInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.reacted', params: { emoji: input.emoji } },
          async apply() {
            await guard(() => c.chat.toggleReaction(message.id, input.emoji, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'toggleReaction', input }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof reactInput>, null>),
    workspace.registerAction('pinMessage', {
      authority: 'routine',
      input: pinInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        const pinned = input.pinned ?? message.pinned === undefined
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: pinned ? 'message.pinned' : 'message.unpinned', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.setPinned(message.id, pinned, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'pinMessage', input: { id: message.id, pinned: !pinned } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof pinInput>, null>),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
