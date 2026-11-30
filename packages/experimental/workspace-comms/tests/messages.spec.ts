import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

async function withConversation(options: { historyWindow?: number } = {}) {
  const host = await setup(options)
  const actor = host.human(host.owner)
  const made = await host.act(actor, 'createGroup', { name: 'Launch', members: [host.member, 'scout'] })
  if (!made.ok) throw new Error('createGroup')
  const conv = made.value as string
  const sent = await host.act(actor, 'sendMessage', { conv, text: 'Hello team' })
  if (!sent.ok) throw new Error(`sendMessage ${JSON.stringify(sent)}`)
  return { host, actor, conv, id: (sent.value as { id: string }).id }
}

describe('message kind', () => {
  it('sends a message and reports the delivery counts', async () => {
    const { host, actor, conv, id } = await withConversation()
    const entity = host.domain.get('message', id as never, actor)
    expect(entity).toMatchObject({ conv, from: host.owner, text: 'Hello team', edited: false, deleted: false, rx: {}, files: [], card: false })
    const sent = await host.act(actor, 'sendMessage', { conv, text: 'More', files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'aGk=' }], route: ['scout'] })
    const counts = { delivered: expect.any(Number) as number, skipped: expect.any(Number) as number, failed: expect.any(Number) as number }
    expect(sent).toMatchObject({ ok: true, value: { deliveries: counts } })
    const second = (sent as { value: Record<string, string> }).value['id']
    expect(host.domain.get('message', second as never, actor)?.['files']).toEqual([{ name: 'a.txt', mediaType: 'text/plain' }])
  })

  it('lists the latest historyWindow messages of a conversation, or of every conversation without a filter', async () => {
    const { host, actor, conv } = await withConversation({ historyWindow: 2 })
    await host.act(actor, 'sendMessage', { conv, text: 'two' })
    await host.act(actor, 'sendMessage', { conv, text: 'three' })
    const page = host.domain.query('message', { where: { conv } }, actor)
    expect(page.items.map(item => item['text'])).toEqual(['two', 'three'])
    const all = host.domain.query('message', {}, actor).items
    expect(all.map(item => item['text'])).toEqual(['two', 'three'])
    expect(host.domain.get('message', 'missing' as never, actor)).toBeUndefined()
  })

  it('replies, edits, deletes, restores, reacts and pins with inverses', async () => {
    const { host, actor, conv, id } = await withConversation()
    const reply = await host.act(actor, 'replyMessage', { id, text: 'Re: hello' })
    const replyId = (reply as { value: Record<string, string> }).value['id']
    expect(host.domain.get('message', replyId as never, actor)?.['replyTo']).toBe(id)
    expect(await host.act(actor, 'replyMessage', { id: 'missing', text: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'message.not-found' } })

    const edit = await host.act(actor, 'editMessage', { id, text: 'Hello all' })
    expect(host.domain.get('message', id as never, actor)).toMatchObject({ text: 'Hello all', edited: true })
    await host.domain.undo((edit as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['text']).toBe('Hello team')

    const del = await host.act(actor, 'deleteMessage', { id })
    expect(host.domain.get('message', id as never, actor)).toMatchObject({ deleted: true, text: '' })
    await host.domain.undo((del as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['deleted']).toBe(false)
    await host.act(actor, 'deleteMessage', { id })
    expect((await host.act(actor, 'restoreMessage', { id })).ok).toBe(true)

    const react = await host.act(actor, 'toggleReaction', { id, emoji: '+1' })
    expect(host.domain.get('message', id as never, actor)?.['rx']).toEqual({ '+1': [host.owner] })
    await host.domain.undo((react as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['rx']).toEqual({})

    const pin = await host.act(actor, 'pinMessage', { id })
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBe(host.owner)
    await host.domain.undo((pin as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBeUndefined()
    await host.act(actor, 'pinMessage', { id, pinned: true })
    await host.act(actor, 'pinMessage', { id })
    expect(host.domain.get('message', id as never, actor)?.['pinnedBy']).toBeUndefined()
    expect(conv).toBeTruthy()
  })

  it('lets an agent member post and refuses a non-member', async () => {
    const { host, conv } = await withConversation()
    expect((await host.act(host.agent('scout'), 'sendMessage', { conv, text: 'On it' })).ok).toBe(true)
    const outsider = await host.act(host.human(host.stranger, host.other.id), 'sendMessage', { conv, text: 'Hi' })
    expect(outsider).toMatchObject({ ok: false, status: 'invalid' })
  })
})
