/**
 * Direct Message (1:1 chat) helper: ensures a dedicated DM thread exists inside the unified
 * Messages surface (`#/chat/dm-<targetId>`) for any Agent or Human member, keeping 1:1 chats
 * unified with Channels rather than polluting native DSH Work Sessions.
 */
import { navigate } from '../../app/router.ts'
import { store, type Channel, type Id } from '../../store/index.ts'

export function isDmChannel(c: Channel): boolean {
  const raw = typeof c.name === 'string' ? c.name : c.name.en
  return c.id.startsWith('dm-') || raw.startsWith('dm-')
}

export function dmPartnerIdOf(c: Channel, meId: Id): Id | undefined {
  if (c.id.startsWith('dm-')) return c.id.slice(3)
  return c.memberIds.find((m) => m !== meId)
}

export function ensureDirectMessage(targetId: Id): Channel {
  const spaceId = store.state.currentSpaceId ?? 'sp-moonloom'
  const meId = store.state.meId
  const dmId = `dm-${targetId}`
  const existing = store.state.c.channels.find((c) => c.id === dmId && !c.deletedAt)
  if (existing) return existing
  const now = Date.now()
  return store.insert('channels', {
    id: dmId,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    spaceId,
    name: dmId,
    topic: { en: 'Direct message', zh: '私聊对话' },
    memberIds: [meId, targetId],
    unread: 0,
  }, 'channel', { en: 'Started direct message', zh: '发起了私聊' })
}

export function openDirectMessage(targetId: Id): void {
  const ch = ensureDirectMessage(targetId)
  navigate(`/chat/${ch.id}`)
}
