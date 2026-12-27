/** Edit, delete and restore, reactions, pins, and agent references on stored messages. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChatMessageId } from '../src/index.ts'
import type { SpaceChat } from '../src/service.ts'
import { setup, type ChatHarness } from './harness.ts'

const hosts: ChatHarness[] = []
afterEach(async () => { await Promise.all(hosts.splice(0).map(host => host.ctx.fiber.dispose())) })

const bo = { kind: 'human', principal: 'bo' } as const
const lead = ResidentId('resident-a')
const NOTICE = { verb: 'waveRequest', actor: 'Ada', title: 'Check the draft' } as const

async function boot() {
  const h = await setup({ duties: true })
  hosts.push(h)
  const channel = await h.chat.createGroup(h.human, { name: 'Launch', outcome: 'x', lead, members: [h.agentA, h.agentB, bo] })
  const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'draft one' })
  return { h, channel, message: posted.message }
}

describe('message', () => {
  it('reads one message for a reader, redacts a deleted one, and hides it from strangers, other channels, and later joiners', async () => {
    const { h, channel, message } = await boot()
    expect(h.chat.message(message.id, h.human)).toMatchObject({ id: message.id, content: 'draft one' })
    expect(h.chat.message(message.id, h.agentA)).toMatchObject({ id: message.id })
    expect(h.chat.message(message.id, { kind: 'human', principal: 'stranger' })).toBeUndefined()
    expect(h.chat.message(ChatMessageId('missing'), h.human)).toBeUndefined()
    await h.chat.deleteMessage(message.id, h.human)
    expect(h.chat.message(message.id, h.human)).toMatchObject({ content: '', deleted: { by: h.human } })
    await h.chat.leaveGroup(channel.id, bo)
    expect(h.chat.message(message.id, bo)).toMatchObject({ id: message.id })
    await h.clock.advance(5)
    const later = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'after' })).message
    expect(h.chat.message(later.id, bo)).toBeUndefined()
    await h.chat.deleteGroup(channel.id, h.human)
    expect(h.chat.message(message.id, h.human)).toBeUndefined()
  })
})

describe('postMessage', () => {
  it('stores a notice with the message it explains', async () => {
    const { h, channel } = await boot()
    const { message } = await h.chat.postMessage(h.agentA, { channelId: channel.id, content: 'Stopped', notice: NOTICE })
    expect(h.chat.message(message.id, h.human)?.notice).toEqual(NOTICE)
  })
})

describe('editMessage', () => {
  it('replaces the author text, keeps the earlier text, and ignores an unchanged text', async () => {
    const { h, message } = await boot()
    await h.clock.advance(5)
    const edited = await h.chat.editMessage(message.id, 'draft two', h.human)
    expect(edited).toMatchObject({ content: 'draft two', editedAt: h.clock.now().getTime(), edits: [{ content: 'draft one' }] })
    expect(await h.chat.editMessage(message.id, 'draft two', h.human)).toEqual(edited)
    expect((await h.chat.editMessage(message.id, 'draft three', h.human)).edits).toHaveLength(2)
  })

  it('refuses another author, a bus card, a blank text, and a deleted message', async () => {
    const { h, channel, message } = await boot()
    await expect(h.chat.editMessage(message.id, 'x', bo)).rejects.toMatchObject({ code: 'message-forbidden' })
    await expect(h.chat.editMessage(message.id, '  ', h.human)).rejects.toMatchObject({ code: 'content-invalid' })
    await expect(h.chat.editMessage(ChatMessageId('missing'), 'x', h.human)).rejects.toMatchObject({ code: 'message-not-found' })
    const files = await h.chat.postMessage(h.human, { channelId: channel.id, content: '', attachments: [{ fileName: 'a.txt', mediaType: 'text/plain', data: 'YQ==' }] })
    expect((await h.chat.editMessage(files.message.id, '', h.human)).content).toBe('')
    const card = await h.chat.createChannel({ scope: { kind: 'space', ref: 's' }, members: [h.human, h.agentA] })
    const store = h.ctx.storageDomain.get('chat_message')!.table('message')
    await store.put(ChatMessageId('card'), { ...message, id: ChatMessageId('card'), channelId: card.id, envelopeId: 'env-1' as never })
    await expect(h.chat.editMessage(ChatMessageId('card'), 'x', h.human)).rejects.toMatchObject({ code: 'message-forbidden' })
    await expect(h.chat.deleteMessage(ChatMessageId('card'), h.human)).rejects.toMatchObject({ code: 'message-forbidden' })
    await h.chat.deleteMessage(message.id, h.human)
    await expect(h.chat.editMessage(message.id, 'x', h.human)).rejects.toMatchObject({ code: 'message-deleted' })
  })
})

describe('deleteMessage', () => {
  it('returns a tombstone to readers, lets the author or the group creator delete, and restores', async () => {
    const { h, channel, message } = await boot()
    const second = (await h.chat.postMessage(bo, { channelId: channel.id, content: 'secret', attachments: [{ fileName: 'a.txt', mediaType: 'text/plain', data: 'YQ==' }] })).message
    await h.chat.toggleReaction(second.id, '👍', h.human)
    await h.chat.setPinned(second.id, true, h.human)
    await expect(h.chat.deleteMessage(message.id, bo)).rejects.toMatchObject({ code: 'message-forbidden' })
    await expect(h.chat.deleteMessage(second.id, bo)).resolves.toMatchObject({ deleted: { by: bo } })
    await expect(h.chat.deleteMessage(second.id, h.human)).rejects.toMatchObject({ code: 'message-deleted' })
    await h.chat.deleteMessage(message.id, h.human)
    const read = h.chat.messages(channel.id, h.human)
    expect(read[0]).toMatchObject({ id: message.id, content: '', refs: [], deleted: { by: h.human } })
    expect(read[1]).toMatchObject({ id: second.id, content: '' })
    expect(read[1]).not.toHaveProperty('attachments')
    expect(read[1]).not.toHaveProperty('reactions')
    expect(read[1]).not.toHaveProperty('pinned')
    expect(h.chat.latestMessages(h.human).get(channel.id)?.content).toBe('')
    await expect(h.chat.restoreMessage(second.id, h.agentA)).rejects.toMatchObject({ code: 'message-forbidden' })
    const restored = await h.chat.restoreMessage(second.id, h.human)
    expect(restored.deleted).toBeUndefined()
    expect(restored.content).toBe('secret')
    expect(h.chat.messages(channel.id, h.human)[1]).toMatchObject({ content: 'secret', reactions: [{ emoji: '👍' }], pinned: { by: h.human } })
    await expect(h.chat.restoreMessage(message.id, bo)).rejects.toMatchObject({ code: 'message-forbidden' })
    expect((await h.chat.restoreMessage(message.id, h.human)).content).toBe('draft one')
    expect(await h.chat.restoreMessage(message.id, h.human)).toMatchObject({ content: 'draft one' })
  })

  it('lets only the author delete in a channel without group rules', async () => {
    const { h } = await boot()
    const channel = await h.chat.createChannel({ scope: { kind: 'space', ref: 's' }, members: [h.human, bo] })
    const message = (await h.chat.postMessage(bo, { channelId: channel.id, content: 'x' })).message
    await expect(h.chat.deleteMessage(message.id, h.human)).rejects.toMatchObject({ code: 'message-forbidden' })
  })
})

describe('toggleReaction', () => {
  it('adds and removes one reaction per member and emoji, and bounds the distinct emoji', async () => {
    const { h, message } = await boot()
    const added = await h.chat.toggleReaction(message.id, ' 👍 ', h.human)
    expect(added.reactions).toEqual([{ emoji: '👍', by: h.human }])
    const both = await h.chat.toggleReaction(message.id, '👍', h.agentA)
    expect(both.reactions).toHaveLength(2)
    expect((await h.chat.toggleReaction(message.id, '👍', h.human)).reactions).toEqual([{ emoji: '👍', by: h.agentA }])
    await expect(h.chat.toggleReaction(message.id, '', h.human)).rejects.toMatchObject({ code: 'reaction-invalid' })
    await expect(h.chat.toggleReaction(message.id, 'x'.repeat(17), h.human)).rejects.toMatchObject({ code: 'reaction-invalid' })
    for (const emoji of ['1', '2', '3', '4', '5', '6', '7']) await h.chat.toggleReaction(message.id, emoji, h.human)
    await expect(h.chat.toggleReaction(message.id, '9', h.human)).rejects.toMatchObject({ code: 'reaction-invalid' })
    expect((await h.chat.toggleReaction(message.id, '7', bo)).reactions?.filter(item => item.emoji === '7')).toHaveLength(2)
    await expect(h.chat.toggleReaction(message.id, '👍', { kind: 'human', principal: 'zed' })).rejects.toMatchObject({ code: 'not-member' })
  })
})

describe('setPinned', () => {
  it('pins for the channel, keeps the first pin, and unpins', async () => {
    const { h, message } = await boot()
    const pinned = await h.chat.setPinned(message.id, true, h.agentA)
    expect(pinned.pinned?.by).toEqual(h.agentA)
    expect((await h.chat.setPinned(message.id, true, h.human)).pinned?.by).toEqual(h.agentA)
    expect((await h.chat.setPinned(message.id, false, h.human)).pinned).toBeUndefined()
    expect((await h.chat.setPinned(message.id, false, h.human)).pinned).toBeUndefined()
  })
})

describe('agent references', () => {
  it('accepts an agent reference on a posted message', async () => {
    const { h, channel } = await boot()
    const posted = await h.chat.postMessage(h.human, { channelId: channel.id, content: 'see', refs: [{ kind: 'agent', id: h.agentB.resident }] })
    expect(posted.message.refs).toEqual([{ kind: 'agent', id: h.agentB.resident }])
  })
})

describe('withdrawing a message', () => {
  it('removes the author’s own message and refuses anyone else', async () => {
    const { h, message } = await boot()
    await expect(h.chat.withdrawMessage(message.id, bo)).rejects.toMatchObject({ code: 'message-forbidden' })
    await h.chat.withdrawMessage(message.id, h.human)
    expect(h.chat.message(message.id, h.human)).toBeUndefined()
    await expect(h.chat.withdrawMessage(message.id, h.human)).resolves.toBeUndefined()
  })

  it('moves a read position off the removed message, so the channel does not turn unread again', async () => {
    const { h, channel, message } = await boot()
    await h.clock.advance(5)
    const second = (await h.chat.postMessage(h.human, { channelId: channel.id, content: 'draft two' })).message
    await h.chat.markRead(channel.id, second.id, bo)
    await h.chat.withdrawMessage(second.id, h.human)
    expect(h.chat.unreadCounts(bo).get(channel.id)).toBe(0)
    // With no earlier message the position is dropped.
    await h.chat.withdrawMessage(message.id, h.human)
    expect(h.chat.unreadCounts(bo).get(channel.id)).toBe(0)
    await h.clock.advance(5)
    await h.chat.postMessage(h.human, { channelId: channel.id, content: 'draft three' })
    expect(h.chat.unreadCounts(bo).get(channel.id)).toBe(1)
  })

  it('refuses a bus card', async () => {
    const { h, message } = await boot()
    const store = h.ctx.storageDomain.get('chat_message')!.table('message')
    await store.put(ChatMessageId('card'), { ...message, id: ChatMessageId('card'), envelopeId: 'env-1' as never })
    await expect(h.chat.withdrawMessage(ChatMessageId('card'), h.human)).rejects.toMatchObject({ code: 'message-forbidden' })
  })
})

describe('agent memory', () => {
  it('replaces the delivery of a deleted message and strips quotes of it', async () => {
    const { h, channel, message } = await boot()
    await h.chat.deleteMessage(message.id, h.human)
    const source = { kind: 'chat', messageId: message.id, channelId: channel.id }
    const append = vi.fn()
    ;(h.chat as SpaceChat).redactDeleted({
      surface: { nodes: [1] },
      deriveMessages: () => [{ id: 'delivered', role: 'user', source, content: [{ type: 'text', text: 'draft one' }] }],
      append,
    } as never, [{ seq: 1, message: 'delivered', channelId: channel.id, messageId: message.id }])
    expect(append).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(append.mock.calls[0])).toContain('This message was deleted')
    expect(JSON.stringify(append.mock.calls[0])).not.toContain('draft one')
  })
})
