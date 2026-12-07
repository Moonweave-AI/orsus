/** Edge-case and disposal coverage for workspace-comms kinds, actions, revisions, and helpers. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/cantilune-experimental-workspace-domain'
import { workspaceCommsSpec } from '../src/schema.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})

async function mk(options?: Parameters<typeof setup>[0]) {
  const host = await setup(options)
  hosts.push(host)
  return host
}

describe('workspace-comms edge branches and disposal', () => {
  it('reloads stored revisions, logs write-behind failures, and disposes cleanly', async () => {
    const host = await mk({
      beforeComms: async (ctx) => {
        const seeded = await ctx.storageDomain.open(workspaceCommsSpec)
        await seeded.transaction((tx) => { tx.table('rev').put('session:seed', 7) })
        await seeded.close()

        const realOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
        vi.spyOn(ctx.storageDomain, 'open').mockImplementationOnce(async (spec, migration) => {
          const domain = await realOpen(spec, migration)
          const revTable = domain.table('rev')
          vi.spyOn(revTable, 'put').mockRejectedValueOnce(new Error('rev-disk'))
          return domain
        })
      },
    })
    const actor = host.human(host.owner)
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => undefined)
    await host.act(actor, 'createSession', { agent: 'scout', title: 'One' })
    await host.settle()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('revision write failed'))
  })

  it('covers operation-matcher allowances, multi-session sorting, pagination, unexpected guard errors, and unknown names/spaces', async () => {
    const host = await mk()
    const actor = host.human(host.owner)
    const s1 = await host.act(actor, 'createSession', { agent: 'scout', title: 'First', sessionId: 'sess-1' })
    await host.clock.advance(10)
    await host.act(actor, 'createSession', { agent: 'scout', title: 'Second', sessionId: 'sess-2' })
    const noSid = await host.act(actor, 'createSession', { agent: 'scout', title: 'NoSid' })
    expect(s1.ok && noSid.ok).toBe(true)

    // Pagination: limit < items.length produces nextCursor, and cursor advances.
    const page1 = host.domain.query('session', { limit: 1 }, actor)
    expect(page1.nextCursor).toBe('1')
    const page2 = host.domain.query('session', { limit: 1, cursor: page1.nextCursor! }, actor)
    expect(page2.items).toHaveLength(1)

    // Close a session without a product sessionId.
    if (noSid.ok) expect((await host.act(actor, 'closeSession', { id: noSid.value as string })).ok).toBe(true)

    // Settling a session-scoped approval with 2 open sessions invokes the newest-first sort comparator.
    const pending = await host.act(host.agent('scout'), 'useCapability', { capability: 'run-code', label: 'Run' })
    const itemId = (pending as { itemId: string }).itemId
    await host.inbox.decide(itemId, 'approved', host.ref(host.owner), undefined, undefined, 'session')
    await host.settle()
    expect(['sess-1', 'sess-2']).toContain(host.allowances.records[0]?.sessionId)

    // Operation-matcher allowance renders `toolName: value`.
    const opRecord = await host.allowances.grant({
      scope: 'hour',
      residentId: 'scout' as never,
      toolName: 'email',
      grantedBy: host.owner,
      approvalRef: 'item-op',
    })
    const idx = host.allowances.records.findIndex(r => r.id === opRecord.id)
    host.allowances.records[idx] = { ...opRecord, matcher: { kind: 'operation', field: 'action', value: 'send' } }
    expect(host.domain.get('allowance', EntityId(opRecord.id), actor)).toMatchObject({ capability: 'email: send' })

    // Unexpected error inside guard() is rethrown.
    vi.spyOn(host.allowances, 'revoke').mockRejectedValueOnce(new Error('unexpected-revoke'))
    await expect(host.act(actor, 'revokeAllowance', { id: opRecord.id })).rejects.toThrow('unexpected-revoke')

    // Allowance change for an unknown resident exercises spacesOf() with undefined space.
    host.ctx.emit('autonomy/allowance-changed', { allowance: { id: 'a-ghost', residentId: 'ghost' } } as never)
  })

  it('covers group projection fallbacks, explicit agent lead, inactive lead refusal, and humanLead update', async () => {
    const host = await mk()
    const actor = host.human(host.owner)

    // Open inbox item from a human exercises groups.ts waiting filter for non-agent senders.
    await host.inbox.post({ kind: 'brief', to: [host.owner], from: host.ref(host.member), title: 'FYI', body: '' })

    // Explicit agent lead in createGroup and agent+humanLead in setGroupLead.
    const created = await host.act(actor, 'createGroup', { name: 'Ops', members: ['scout', 'maker', host.member], lead: 'scout' })
    expect(created.ok).toBe(true)
    const groupId = created.ok ? (created.value as string) : ''
    expect((await host.act(actor, 'setGroupLead', { id: groupId, lead: 'scout', humanLead: host.member })).ok).toBe(true)

    // Archived resident who is still a member cannot become group lead.
    Object.assign(host.residents.get('maker')!, { state: 'archived' })
    expect(await host.act(actor, 'setGroupLead', { id: groupId, lead: 'maker' })).toMatchObject({ ok: false, reason: { key: 'group.inactive-person' } })

    // Projection fallbacks: self-DM peerOf fallback, nameless non-DM channel, group without replyMode, unknown peer name.
    const selfDm = { id: 'dm-self', scope: { kind: 'dm' }, members: [host.ref(host.owner)], left: [] }
    const ghostDm = { id: 'dm-ghost', scope: { kind: 'dm' }, members: [host.ref(host.owner), host.ref('unknown-principal')], left: [] }
    const bareGroup = { id: 'grp-bare', scope: { kind: 'group' }, members: [host.ref(host.owner)], left: [] }
    const noModeGroup = {
      id: 'grp-nomode',
      scope: { kind: 'group' },
      members: [host.ref(host.owner)],
      left: [],
      group: { name: 'Plain', lead: 'scout' },
    }
    vi.spyOn(host.ctx.spaceChat, 'directs').mockReturnValue([{ channel: selfDm }, { channel: ghostDm }] as never)
    vi.spyOn(host.ctx.spaceChat, 'channels').mockReturnValue([selfDm, ghostDm, bareGroup, noModeGroup] as never)
    const listed = host.domain.query('group', {}, actor).items
    expect(listed.find(item => item.id === 'dm-self')).toMatchObject({ kind: 'dm', name: 'Ada' })
    expect(listed.find(item => item.id === 'dm-ghost')).toMatchObject({ kind: 'dm', name: 'unknown-principal' })
    expect(listed.find(item => item.id === 'grp-bare')).toMatchObject({ kind: 'group', name: 'grp-bare' })
    expect(listed.find(item => item.id === 'grp-nomode')).toMatchObject({ kind: 'group', replyMode: 'lead' })
  })

  it('covers inbox default kind, human sender, default scope, optionless questions, snooze closed, and dismiss without completion', async () => {
    const host = await mk()
    const actor = host.human(host.owner)

    // Unknown kind falls through default to 'info'; human sender uses idOf(item.from).
    const custom = await host.inbox.post({ kind: 'custom' as never, to: [host.owner], from: host.ref(host.member), title: 'Custom', body: '' })
    expect(host.domain.get('inbox', EntityId(custom.id), actor)).toMatchObject({ kind: 'info', agent: host.member })

    // allowRequest with omitted scope defaults to 'once'.
    const req = await host.inbox.post({ kind: 'approval', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Approve', body: '' })
    expect((await host.act(actor, 'allowRequest', { id: req.id })).ok).toBe(true)

    // snoozeInbox on a closed item refuses with inbox.not-open.
    expect(await host.act(actor, 'snoozeInbox', { id: req.id, until: host.clock.now().getTime() + 60_000 }))
      .toMatchObject({ ok: false, reason: { key: 'inbox.not-open' } })

    // Question without options answered with text and an unmatched choice exercises options??[], selected:[], and answerOf without choice.
    const q = await host.inbox.post({
      kind: 'question',
      to: [host.owner],
      from: { kind: 'agent', resident: 'scout' as never },
      title: 'Why?',
      body: '',
      question: {
        call: { sessionId: 'sess-1' as never, callId: 'call-1' },
        questions: [{ id: 'q1', question: 'Explain' }],
      } as never,
    })
    expect((await host.act(actor, 'answerInbox', { id: q.id, text: 'Because', choice: 'other' })).ok).toBe(true)
    expect(host.domain.get('inbox', EntityId(q.id), actor)).toMatchObject({ answer: { text: 'Because' } })
    expect((host.domain.get('inbox', EntityId(q.id), actor)?.['answer'] as Record<string, unknown>)['choice']).toBeUndefined()

    // dismissInbox when settled.completion is undefined returns null and its inverse omits completion.
    const note = await host.inbox.post({ kind: 'brief', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Note', body: '' })
    const realDecide = host.inbox.decide.bind(host.inbox)
    vi.spyOn(host.inbox, 'decide').mockImplementationOnce(async (...args) => {
      const res = await realDecide(...args)
      return { ...res, completion: undefined }
    })
    const dismissed = await host.act(actor, 'dismissInbox', { id: note.id })
    expect(dismissed).toMatchObject({ ok: true, value: null })
    if (dismissed.ok && dismissed.undo !== undefined) {
      await host.domain.undo(dismissed.undo.id, actor)
    }
  })

  it('covers long message excerpts and unfiltered message listing across DMs', async () => {
    const host = await mk()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    expect(dm.ok).toBe(true)
    const conv = dm.ok ? (dm.value as string) : ''
    const longText = 'This message is definitely longer than forty characters in total.'
    const sent = await host.act(actor, 'sendMessage', { conv, text: longText })
    expect(sent.ok).toBe(true)
    const listed = host.domain.query('message', {}, actor).items
    expect(listed.some(item => item['text'] === longText)).toBe(true)
  })
})
