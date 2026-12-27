import { describe, expect, it } from 'vitest'
import { setup } from './harness.ts'

describe('change announcements', () => {
  it('announces group, message, read, and preference changes to the Space of the members', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Launch', members: [host.member, 'scout'] })
    const conv = (made as { value: string }).value
    await host.settle()
    const before = host.changes.length
    await host.ctx.spaceChat.postMessage(host.ref(host.member), { channelId: conv as never, content: 'Direct from chat' })
    await host.settle()
    const patches = host.changes.slice(before).flatMap(change => change.patches)
    expect(patches.map(patch => patch.kind)).toEqual(expect.arrayContaining(['message', 'group']))
    expect(host.domain.get('group', conv as never, actor)?.['unread']).toBe(1)

    const marked = host.changes.length
    const latest = host.ctx.spaceChat.messages(conv as never, host.ref(host.owner)).at(-1)!
    await host.ctx.spaceChat.markRead(conv as never, latest.id, host.ref(host.owner) as never)
    await host.ctx.spaceChat.setPreference(conv as never, { pinned: true, muted: true }, host.ref(host.owner) as never)
    await host.settle()
    expect(host.changes.slice(marked).flatMap(change => change.patches).filter(patch => patch.kind === 'group').length).toBeGreaterThan(0)
    expect(host.domain.get('group', conv as never, actor)).toMatchObject({ unread: 0, sec: 'pinned', muted: true })
    await host.ctx.spaceChat.setPreference(conv as never, { pinned: false, hidden: true }, host.ref(host.owner) as never)
    expect(host.domain.get('group', conv as never, actor)?.['sec']).toBe('hidden')
  })

  it('announces an Inbox item and an allowance change when the owner services change them', async () => {
    const host = await setup()
    const before = host.changes.length
    await host.inbox.post({ kind: 'mention', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Hey', body: '' })
    await host.allowances.grant({ scope: 'hour', residentId: 'scout' as never, toolName: 'bash', grantedBy: host.owner, approvalRef: 'x' })
    host.ctx.emit('autonomy/allowance-changed', { kind: 'granted', allowance: host.allowances.records[0]! })
    await host.settle()
    const kinds = host.changes.slice(before).flatMap(change => change.patches.map(patch => patch.kind))
    expect(kinds).toEqual(expect.arrayContaining(['inbox', 'allowance']))
  })

  it('ignores a message whose channel is gone and an unrelated domain', async () => {
    const host = await setup()
    const before = host.changes.length
    host.ctx.emit('domain/changed', { domain: 'chat_message', table: 'message', key: 'm', operation: 'put', value: { id: 'm', channelId: 'nope', author: host.ref(host.owner) } })
    host.ctx.emit('domain/changed', { domain: 'other', table: 't', key: 'k', operation: 'put', value: 1 })
    host.ctx.emit('domain/changed', { domain: 'chat_channel', table: 'channel', key: 'k', operation: 'deleted' })
    await host.settle()
    expect(host.changes.length).toBe(before)
  })

  it('announces group patches for DMs when a resident is archived or reactivated', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    const dmId = (dm as { value: string }).value
    await host.settle()
    const before = host.changes.length
    const archived = host.resident('scout', 'Scout', 'archived')
    host.emitResidentChange('provisioned', archived)
    expect(host.changes.length).toBe(before)
    host.emitResidentChange('archived', archived)
    await host.settle()
    expect(host.changes.slice(before).flatMap(change => change.patches)).toContainEqual(
      expect.objectContaining({ kind: 'group', id: dmId }),
    )
    expect(host.domain.get('group', dmId as never, actor)?.['readOnly']).toBe(true)
    const afterArchive = host.changes.length
    const restored = host.resident('scout', 'Scout', 'active')
    host.emitResidentChange('reactivated', restored)
    await host.settle()
    expect(host.changes.slice(afterArchive).flatMap(change => change.patches)).toContainEqual(
      expect.objectContaining({ kind: 'group', id: dmId }),
    )
    expect(host.domain.get('group', dmId as never, actor)?.['readOnly']).toBe(false)
  })
})

describe('revisions', () => {
  it('count every change of an entity and keep counting after a reopen', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Launch', members: [host.member, 'scout'] })
    const conv = (made as { value: string }).value
    const first = host.domain.get('group', conv as never, actor)!.rev
    await host.act(actor, 'renameGroup', { id: conv, name: 'Renamed' })
    expect(host.domain.get('group', conv as never, actor)!.rev).toBeGreaterThan(first)
  })

  it('keeps one rising counter per entity, above every per-Space row an earlier version stored', async () => {
    const entries = new Map<string, number>([['group:ch', 2], ['spc-a\0group:ch', 9], ['spc-b\0group:ch', 4]])
    const stubDomain = {
      table: () => ({
        entries: () => entries.entries(),
        put: (k: string, v: number) => { entries.set(k, v); return Promise.resolve() },
      }),
    }
    const { RevisionBook } = await import('../src/revisions.ts')
    const book = new RevisionBook(stubDomain as never, () => {})
    // A client that last saw 9 in one Space must see every later change as newer.
    expect(book.current('group', 'ch')).toBe(9)
    expect(book.bump('group', 'ch')).toBe(10)
    expect(book.current('group', 'ch')).toBe(10)
    await book.flush()
    expect(entries.get('group:ch')).toBe(10)
  })
})
