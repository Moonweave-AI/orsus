/**
 * Change sources of the communication kinds. space-chat, human-inbox, and autonomy keep no revision and publish no
 * entity patches, so this module turns their change notifications into revision bumps and announced patches.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/sync
 */

import type { Context } from '@moonweaveai/cordis'
import type { ChatChannel, ChatMessage } from '@moonweaveai/cantilune-experimental-space-chat'
import type { EntityPatch } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { ALLOWANCE_KIND } from './allowances.ts'
import { bumpPatch, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import { INBOX_KIND, itemSpaceId } from './inbox.ts'
import { MESSAGE_KIND } from './messages.ts'

function announceScoped(
  c: CommsContext,
  spaces: readonly string[],
  build: (spaceId: string) => readonly EntityPatch[],
): void {
  for (const space of spaces) c.workspace.announce(space, build(space))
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
        announceScoped(c, spacesOf(c, channel.members), space => [bumpPatch(c, GROUP_KIND, channel.id, 'put', space)])
      } else if (change.domain === 'chat_message' && change.table === 'message' && change.operation === 'put') {
        const message = change.value as ChatMessage
        const channel = c.chat.channel(message.channelId, message.author)
        if (channel === undefined) return
        announceScoped(c, spacesOf(c, channel.members), space => [
          bumpPatch(c, MESSAGE_KIND, message.id, 'put', space),
          bumpPatch(c, GROUP_KIND, channel.id, 'put', space),
        ])
      } else if ((change.domain === 'chat_read' || change.domain === 'chat_preference') && change.operation === 'put') {
        const [channelId, principal] = JSON.parse(change.key) as [string, string]
        announceScoped(c, spacesOf(c, [{ kind: 'human', principal }]), space => [bumpPatch(c, GROUP_KIND, channelId, 'put', space)])
      }
    }),
    c.inbox.onChange((change) => {
      const space = itemSpaceId(c, change.item)
      const spaces = space !== undefined
        ? [space]
        : spacesOf(c, change.item.to.map(principal => ({ kind: 'human' as const, principal })))
      announceScoped(c, spaces, targetSpace => [bumpPatch(c, INBOX_KIND, change.item.id, 'put', targetSpace)])
    }),
    ctx.on('autonomy/allowance-changed', (change) => {
      announceScoped(
        c,
        spacesOf(c, [{ kind: 'agent', resident: change.allowance.residentId }]),
        space => [bumpPatch(c, ALLOWANCE_KIND, change.allowance.id, 'put', space)],
      )
    }),
    ...(c.residents.onChange === undefined ? [] : [
      c.residents.onChange((change) => {
        if (change.kind !== 'archived' && change.kind !== 'reactivated') return
        const directs = c.chat.directs({ kind: 'agent', resident: change.resident.id })
        for (const direct of directs) {
          announceScoped(c, spacesOf(c, direct.channel.members), space => [bumpPatch(c, GROUP_KIND, direct.channel.id, 'put', space)])
        }
      }),
    ]),
  ]
  return () => { for (const stop of stops) stop() }
}
