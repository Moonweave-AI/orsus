/**
 * Change sources of the communication kinds. space-chat, human-inbox, and autonomy keep no revision and publish no
 * entity patches, so this module turns their change notifications into revision bumps and announced patches.
 * @module @moonweaveai/dsh-experimental-workspace-comms/sync
 */

import type { Context } from '@moonweaveai/cordis'
import type { ChatChannel, ChatMessage } from '@moonweaveai/dsh-experimental-space-chat'
import type { EntityPatch } from '@moonweaveai/dsh-experimental-workspace-domain'
import { ALLOWANCE_KIND } from './allowances.ts'
import { bumpPatch, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import { INBOX_KIND } from './inbox.ts'
import { MESSAGE_KIND } from './messages.ts'

function announce(c: CommsContext, spaces: readonly string[], patches: readonly EntityPatch[]): void {
  for (const space of spaces) c.workspace.announce(space, patches)
}

/**
 * Watch the owner services and announce every change of a group, message, Inbox item, or allowance.
 * @param ctx - Host context carrying the change events.
 * @param c - communication context.
 * @returns a disposer that stops every listener.
 */
export function watchChanges(ctx: Context, c: CommsContext): () => void {
  const stops = [
    ctx.on('domain/changed', (change) => {
      if (change.domain === 'chat_channel' && change.table === 'channel' && change.operation === 'put') {
        const channel = change.value as ChatChannel
        announce(c, spacesOf(c, channel.members), [bumpPatch(c, GROUP_KIND, channel.id)])
      } else if (change.domain === 'chat_message' && change.table === 'message' && change.operation === 'put') {
        const message = change.value as ChatMessage
        const channel = c.chat.channel(message.channelId, message.author)
        if (channel === undefined) return
        announce(c, spacesOf(c, channel.members), [bumpPatch(c, MESSAGE_KIND, message.id), bumpPatch(c, GROUP_KIND, channel.id)])
      } else if ((change.domain === 'chat_read' || change.domain === 'chat_preference') && change.operation === 'put') {
        const [channelId, principal] = JSON.parse(change.key) as [string, string]
        announce(c, spacesOf(c, [{ kind: 'human', principal }]), [bumpPatch(c, GROUP_KIND, channelId)])
      }
    }),
    c.inbox.onChange((change) => {
      const recipients = change.item.to.map(principal => ({ kind: 'human' as const, principal }))
      announce(c, spacesOf(c, recipients), [bumpPatch(c, INBOX_KIND, change.item.id)])
    }),
    ctx.on('autonomy/allowance-changed', (change) => {
      announce(c, spacesOf(c, [{ kind: 'agent', resident: change.allowance.residentId }]), [bumpPatch(c, ALLOWANCE_KIND, change.allowance.id)])
    }),
    ...(c.residents.onChange === undefined ? [] : [
      c.residents.onChange((change) => {
        if (change.kind !== 'archived' && change.kind !== 'reactivated') return
        const directs = c.chat.directs({ kind: 'agent', resident: change.resident.id })
        for (const direct of directs) {
          announce(c, spacesOf(c, direct.channel.members), [bumpPatch(c, GROUP_KIND, direct.channel.id)])
        }
      }),
    ]),
  ]
  return () => { for (const stop of stops) stop() }
}
