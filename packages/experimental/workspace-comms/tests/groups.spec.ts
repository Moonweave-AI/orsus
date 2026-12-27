import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId } from '@moonweaveai/orsus-experimental-space-chat'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { createChatReplyBridge } from '../src/chat-reply-bridge.ts'
import type { CommsContext } from '../src/core.ts'
import { registerGroups } from '../src/groups.ts'
import { RevisionBook } from '../src/revisions.ts'
import type { GroupActiveWave, GroupLiveActivity } from '../src/types.ts'
import { setup } from './harness.ts'

async function withGroup() {
  const host = await setup()
  const made = await host.act(host.human(host.owner), 'createGroup', { name: 'Launch', members: [host.member, 'scout'], outcome: 'Ship it' })
  if (!made.ok) throw new Error(`createGroup: ${JSON.stringify(made)}`)
  return { host, id: made.value as string }
}

function messageIdOf(result: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['act']>>): string {
  if (!result.ok || result.value === null || typeof result.value !== 'object' || Array.isArray(result.value) || typeof result.value['id'] !== 'string') {
    throw new Error(`sendMessage: ${JSON.stringify(result)}`)
  }
  return result.value['id']
}

describe('group kind', () => {
  it('creates a group and lists it with per-viewer fields', async () => {
    const { host, id } = await withGroup()
    const page = host.domain.query('group', {}, host.human(host.owner))
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ id, kind: 'group', name: 'Launch', lead: 'scout', sec: 'groups', unread: 0, trashed: false, needs: false })
    expect(host.domain.get('group', id as never, host.human(host.member))?.['members']).toEqual([host.owner, host.member, 'scout'])
    expect(host.domain.get('group', id as never, host.human(host.stranger, host.other.id))).toBeUndefined()
  })

  it('filters deleted groups through where.trashed and pages with a cursor', async () => {
    const { host, id } = await withGroup()
    await host.act(host.human(host.owner), 'deleteGroup', { id })
    const trashed = host.domain.query('group', { where: { trashed: true } }, host.human(host.member))
    expect(trashed.items.map(item => item.id)).toEqual([id])
    expect(host.domain.query('group', { where: { trashed: false } }, host.human(host.owner)).items).toHaveLength(0)
    const first = host.domain.query('group', { limit: 1 }, host.human(host.owner))
    expect(first.nextCursor).toBeNull()
  })

  it('allows human-only groups and agent callers while refusing inactive people', async () => {
    const host = await setup()
    const solo = await host.act(host.human(host.owner), 'createGroup', { name: 'Humans', members: [host.member, host.third] })
    expect(solo.ok).toBe(true)
    const soloId = (solo as { value: string }).value
    expect(host.domain.get('group', soloId as never, host.human(host.owner))).toMatchObject({
      kind: 'group', name: 'Humans', by: host.owner, lead: host.owner,
    })
    const gone = await host.act(host.human(host.owner), 'createGroup', { name: 'Gone', members: [host.member, 'gone'] })
    expect(gone).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    const agent = await host.act(host.agent('scout'), 'createGroup', { name: 'Mine', members: [host.member, 'maker'] })
    expect(agent.ok).toBe(true)
    const agentGroupId = (agent as { value: string }).value
    expect(host.domain.get('group', agentGroupId as never, host.human(host.member))).toMatchObject({
      kind: 'group', name: 'Mine', by: 'scout', lead: 'scout',
    })
  })

  it('takes a human lead named at creation and by setGroupLead, and undoes it', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createGroup', { name: 'Led', members: [host.member, 'scout'], lead: host.member })
    const id = (made as { value: string }).value
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ lead: 'scout', humanLead: host.member })
    const set = await host.act(actor, 'setGroupLead', { id, lead: 'scout', humanLead: null })
    expect(set.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['humanLead']).toBeUndefined()
    const human = await host.act(actor, 'setGroupLead', { id, lead: host.member })
    expect(human.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['humanLead']).toBe(host.member)
    const outside = await host.act(actor, 'setGroupLead', { id, lead: host.third })
    expect(outside).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.lead-not-member' } })
    const undone = await host.domain.undo((human as { undo: { id: string } }).undo.id, actor)
    expect(undone.ok).toBe(true)
  })

  it('opens a direct message, keeps it read-only when the peer retires, and refuses self and inactive peers', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    const id = (dm as { value: string }).value
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ kind: 'dm', name: 'Scout', sec: 'direct', readOnly: false })
    expect(await host.act(actor, 'createDM', { with: host.owner })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.dm-self' } })
    expect(await host.act(actor, 'createDM', { with: 'gone' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    host.resident('scout', 'Scout', 'archived')
    expect(host.domain.get('group', id as never, actor)?.['readOnly']).toBe(true)
  })

  it('invites, removes, leaves, renames, deletes and restores with inverses', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const invite = await host.act(actor, 'inviteToGroup', { id, person: 'maker' })
    expect(invite.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['members']).toContain('maker')
    expect(await host.act(actor, 'inviteToGroup', { id, person: 'maker' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.already-member' } })
    expect(await host.act(actor, 'inviteToGroup', { id, person: 'gone' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.inactive-person' } })
    const removed = await host.act(actor, 'leaveGroup', { id, person: 'maker' })
    expect(removed.ok).toBe(true)
    expect(await host.act(actor, 'leaveGroup', { id, person: 'maker' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-member' } })
    await host.act(actor, 'inviteToGroup', { id, person: host.third })
    const left = await host.act(host.human(host.member), 'leaveGroup', { id })
    expect(left.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['left']).toEqual([host.member])
    expect(host.domain.get('group', id as never, host.human(host.member))?.['members']).not.toContain(host.member)
    const rename = await host.act(actor, 'renameGroup', { id, name: 'Shipped' })
    expect(host.domain.get('group', id as never, actor)?.['name']).toBe('Shipped')
    await host.domain.undo((rename as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)?.['name']).toBe('Launch')
    const del = await host.act(actor, 'deleteGroup', { id })
    expect(host.domain.get('group', id as never, actor)?.['trashed']).toBe(true)
    expect(await host.act(actor, 'deleteGroup', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.already-deleted' } })
    await host.domain.undo((del as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)?.['trashed']).toBe(false)
    expect(await host.act(actor, 'restoreGroup', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-deleted' } })
    await host.act(actor, 'deleteGroup', { id })
    expect((await host.act(actor, 'restoreGroup', { id })).ok).toBe(true)
  })

  it('refuses unknown groups, direct messages for group actions, and a member in none', async () => {
    const { host } = await withGroup()
    const actor = host.human(host.owner)
    expect(await host.act(actor, 'renameGroup', { id: 'missing', name: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-found' } })
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    expect(await host.act(actor, 'renameGroup', { id: (dm as { value: string }).value, name: 'x' })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'group.not-a-group' } })
  })

  it('maps owner-service failures to invalid results', async () => {
    const { host, id } = await withGroup()
    const result = await host.act(host.human(host.owner), 'renameGroup', { id, name: 'x'.repeat(81) })
    expect(result.ok).toBe(false)
    const tooFew = await host.act(host.human(host.owner), 'leaveGroup', { id, person: host.member })
    expect(tooFew).toMatchObject({ ok: false, status: 'invalid', reason: { key: expect.stringMatching(/^chat\./) as string } })
  })

  it('gives the lead back when the removal of a lead is undone', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    await host.act(actor, 'inviteToGroup', { id, person: 'maker' })
    const lead = host.domain.get('group', id as never, actor)?.['lead'] as string
    const removed = await host.act(actor, 'leaveGroup', { id, person: lead })
    expect(host.domain.get('group', id as never, actor)?.['lead']).not.toBe(lead)
    await host.domain.undo((removed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)?.['lead']).toBe(lead)
  })

  it('lets an agent invite an agent routinely but asks before it invites a person', async () => {
    const { host, id } = await withGroup()
    const routine = await host.act(host.agent('scout'), 'inviteToGroup', { id, person: 'maker' })
    expect(routine.ok).toBe(true)
    const sensitive = await host.act(host.agent('scout'), 'inviteToGroup', { id, person: host.third })
    expect(sensitive).toMatchObject({ ok: false, status: 'pending' })
  })

  it('puts a conversation with an open request from its agent in the needs section', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    const id = (dm as { value: string }).value
    await host.inbox.post({ kind: 'approval', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Run it', body: '' })
    const entity = host.domain.get('group', id as never, actor)
    expect(entity).toMatchObject({ needs: true, attn: 'scout', sec: 'needs' })
  })

  it('reports an agent viewer no per-member state', async () => {
    const { host, id } = await withGroup()
    expect(host.domain.get('group', id as never, host.agent('scout'))).toMatchObject({ unread: 0, sec: 'groups' })
  })

  it('undoes createDM by hiding it, projects handoffs and sessionLinks, and supports stopHandoff', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const dm = await host.act(actor, 'createDM', { with: 'scout' })
    expect(dm.ok).toBe(true)
    const dmId = (dm as { value: string }).value
    const undoDm = await host.domain.undo((dm as { undo: { id: string } }).undo.id, actor)
    expect(undoDm.ok).toBe(true)
    expect(host.domain.get('group', dmId as never, actor)?.['sec']).toBe('hidden')

    const pref = await host.act(actor, 'setGroupPreference', { id, pinned: true, muted: true })
    expect(pref.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ sec: 'pinned', muted: true })
    await host.domain.undo((pref as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ sec: 'groups', muted: false })
    expect(await host.act(host.agent('scout'), 'setGroupPreference', { id, hidden: true })).toMatchObject({ ok: false, reason: { key: 'group.human-creator' } })

    await host.ctx.spaceChat.linkSession(id as never, 'sess-99', host.ref(host.owner) as never)
    const thread = await host.ctx.agentBus.openThread({ kind: 'agent', resident: 'scout' as never }, {
      topic: 'Check', participants: [{ kind: 'agent', resident: 'scout' as never }, host.ref(host.owner)], budgetRef: 'b1',
    })
    await host.ctx.agentBus.send({ kind: 'agent', resident: 'scout' as never }, {
      threadId: thread.id, act: 'handoff', to: host.ref(host.owner), content: 'Over to you',
    })
    const entity = host.domain.get('group', id as never, actor)
    expect(entity?.['sessionLinks']).toEqual([{ sessionId: 'sess-99', linkedAt: expect.any(Number) as number, linkedBy: host.owner }])
    expect(Array.isArray(entity?.['handoffs'])).toBe(true)

    const badStop = await host.act(actor, 'stopHandoff', { id, threadId: 'nonexistent-thread' })
    expect(badStop).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('clears group and DM unread counts via markGroupRead and when the human replies', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const sent = await host.act(host.agent('scout'), 'sendMessage', { conv: id, text: 'Status update' })
    expect(sent.ok).toBe(true)
    if (!sent.ok || typeof sent.value !== 'object' || sent.value === null || Array.isArray(sent.value) || typeof sent.value['id'] !== 'string') {
      throw new Error('expected message id in sendMessage result')
    }
    const msgId = sent.value['id']
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(1)

    // Marking read with explicit message id drops unread to 0.
    const read = await host.act(actor, 'markGroupRead', { id, through: msgId })
    expect(read).toMatchObject({ ok: true, value: 0 })
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(0)

    // Another agent message increments unread; markGroupRead without `through` advances to latest.
    await host.act(host.agent('scout'), 'sendMessage', { conv: id, text: 'Second update' })
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(1)
    const readLatest = await host.act(actor, 'markGroupRead', { id })
    expect(readLatest).toMatchObject({ ok: true, value: 0 })
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(0)

    // Sending a human message also advances the read cursor past prior agent messages.
    await host.act(host.agent('scout'), 'sendMessage', { conv: id, text: 'Third update' })
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(1)
    await host.act(actor, 'sendMessage', { conv: id, text: 'Got it' })
    expect(host.domain.get('group', id as never, actor)?.['unread']).toBe(0)

    // Agents cannot mark human read cursors.
    expect(await host.act(host.agent('scout'), 'markGroupRead', { id })).toMatchObject({ ok: false, reason: { key: 'group.human-creator' } })
  })
})

describe('group liveActivities, activeWave, and chat-reply-bridge streaming telemetry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('projects liveActivities and activeWave onto group entities when present and omits them when empty', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    let activities: GroupLiveActivity[] = []
    let wave: GroupActiveWave | undefined
    const registered: { get?: (entityId: string, viewer: typeof actor) => Record<string, unknown> | undefined } = {}
    const stubWorkspace = {
      schemaKit: host.domain.schemaKit,
      registerKind: (kind: string, handler: { get: (entityId: string, viewer: typeof actor) => Record<string, unknown> | undefined }) => {
        if (kind === 'group') registered.get = handler.get
        return () => {}
      },
      registerAction: () => () => {},
      announce: () => {},
    }
    const stubDomain = {
      table: () => ({ entries: () => [], put: () => Promise.resolve(), get: () => undefined }),
    }
    const commsCtx: CommsContext = {
      chat: host.ctx.spaceChat,
      inbox: host.inbox as never,
      allowances: host.allowances as never,
      residents: host.ctx.residents,
      registry: host.registry,
      domain: stubDomain as never,
      revs: new RevisionBook(stubDomain as never, () => {}),
      workspace: stubWorkspace as never,
      deliverAnswer: () => false,
      liveActivities: channelId => channelId === id ? activities : [],
      activeWave: channelId => channelId === id ? wave : undefined,
      now: () => 1_700_000_000_000,
      limits: { sessionExcerptChars: 8192, historyWindow: 50, inboxWindow: 50,
        agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
    }
    const dispose = registerGroups(commsCtx, stubWorkspace as never)
    try {
      const idle = registered.get?.(id, actor)
      expect(idle?.['liveActivities']).toBeUndefined()
      expect(idle?.['activeWave']).toBeUndefined()

      activities = [{
        agentId: 'scout',
        agentName: 'Scout',
        phase: 'tool',
        currentToolLabel: 'web_search',
        updatedAt: 1_700_000_000_123,
      }]
      wave = {
        waveId: 'wave-1',
        mode: 'mixed-human-agent-dag',
        summary: 'Review release checklist',
        status: 'input-required',
        updatedAt: 1_700_000_000_200,
        steps: [
          {
            stepId: 's1',
            title: 'Draft summary',
            assigneeKind: 'agent',
            assigneeId: 'scout',
            assigneeName: 'Scout',
            objective: 'Summarize diffs',
            status: 'done',
            dependsOn: [],
          },
          {
            stepId: 's2',
            title: 'Approve rollout',
            assigneeKind: 'human',
            assigneeId: host.owner,
            assigneeName: 'Ada',
            objective: 'Confirm production launch',
            status: 'input-required',
            humanPrompt: 'Ready to ship v7?',
            dependsOn: ['s1'],
          },
        ],
      }
      const active = registered.get?.(id, actor)
      expect(active?.['liveActivities']).toEqual(activities)
      expect(active?.['activeWave']).toEqual(wave)
    } finally {
      dispose()
    }
  })

  it('tracks turn/tool/stream liveActivities with 120ms debounced announcements and cleans up timers on settle and dispose', async () => {
    const { host, id } = await withGroup()
    vi.useFakeTimers()
    const announcements: string[] = []
    let now = 1_700_000_000_000
    const bridgeCtx = new Context()
    const stubDomain = {
      table: () => ({ entries: () => [], put: () => Promise.resolve(), get: () => undefined }),
    }
    const commsCtx: CommsContext = {
      chat: host.ctx.spaceChat,
      inbox: host.inbox as never,
      allowances: host.allowances as never,
      residents: host.ctx.residents,
      registry: host.registry,
      domain: stubDomain as never,
      revs: new RevisionBook(stubDomain as never, () => {}),
      workspace: {
        announce: (_space: string, patches: readonly { readonly id: string }[]) => {
          for (const p of patches) announcements.push(p.id)
        },
      } as never,
      deliverAnswer: () => false,
      now: () => ++now,
      limits: { sessionExcerptChars: 8192, historyWindow: 50, inboxWindow: 50,
        agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
    }
    const bridge = createChatReplyBridge(bridgeCtx, commsCtx)
    try {
      const channelId = ChannelId(id)
      const residentId = ResidentId('scout')
      const sessionId = SessionId('sess-stream-1')
      bridge.trackDelivery(channelId, residentId, sessionId)
      const fakeSession = { id: sessionId }
      const fakeAgent = { id: sessionId }

      // turn/start sets thinking immediately.
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 1, type: 'turn/start', data: { turn: 1 } } as never)
      expect(bridge.liveActivities(id)).toEqual([
        expect.objectContaining({ agentId: 'scout', agentName: 'Scout', phase: 'thinking' }),
      ])
      expect(announcements.length).toBe(1)

      // tool/start and tool/call set tool phase and label; tool/result returns to thinking.
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 2, type: 'tool/start', data: { name: 'read_file' } } as never)
      expect(bridge.liveActivities(id)[0]).toMatchObject({ phase: 'tool', currentToolLabel: 'read_file' })
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 3, type: 'tool/end', data: {} } as never)
      expect(bridge.liveActivities(id)[0]).toMatchObject({ phase: 'thinking' })
      expect(bridge.liveActivities(id)[0]?.currentToolLabel).toBeUndefined()

      // Rapid assistant/delta + agent/assistant-stream chunks accumulate partialText (capped at 600 chars) and debounce at 120ms.
      const beforeStreamAnnouncements = announcements.length
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 4, type: 'assistant/delta', data: { delta: 'Hello ' } } as never)
      bridgeCtx.emit('agent/assistant-stream', {
        agent: fakeAgent,
        frame: { type: 'chunk', attemptId: 'a1', revision: 1, index: 0, time: now, chunk: { type: 'text-delta', index: 0, text: 'world!' } },
      } as never)
      expect(bridge.liveActivities(id)[0]).toMatchObject({ phase: 'streaming', partialText: 'Hello world!' })
      expect(announcements.length).toBe(beforeStreamAnnouncements)
      vi.advanceTimersByTime(120)
      expect(announcements.length).toBe(beforeStreamAnnouncements + 1)

      // Long streaming text is capped to the trailing 600 characters.
      const longChunk = 'x'.repeat(650)
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 5, type: 'assistant/stream', data: { text: longChunk } } as never)
      expect(bridge.liveActivities(id)[0]?.partialText?.length).toBe(600)

      // assistant/message transitions liveActivity to 'thinking' (clearing partialText while preserving startedAt)
      // and cancels the pending debounce timer; turn/end clears liveActivity completely.
      const beforeMsgAnnouncements = announcements.length
      bridgeCtx.emit('session/event', fakeSession as never, {
        seq: 6,
        type: 'assistant/message',
        data: { message: { id: 'm-final', content: [{ type: 'text', text: 'Final answer' }] } },
      } as never)
      const live = bridge.liveActivities(id)
      expect(live).toHaveLength(1)
      expect(live[0]).toMatchObject({ agentId: 'scout', agentName: 'Scout', phase: 'thinking' })
      expect(typeof live[0]?.startedAt).toBe('number')
      expect(bridge.liveActivities(id)[0]?.partialText).toBeUndefined()
      expect(announcements.length).toBe(beforeMsgAnnouncements + 1)
      vi.advanceTimersByTime(200)
      expect(announcements.length).toBe(beforeMsgAnnouncements + 1)
      bridgeCtx.emit('session/event', fakeSession as never, {
        seq: 6.5,
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      } as never)
      expect(bridge.liveActivities(id)).toEqual([])

      // turn/error and agent/disposed clear liveActivity immediately.
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 7, type: 'turn/start', data: { turn: 2 } } as never)
      expect(bridge.liveActivities(id)).toHaveLength(1)
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 8, type: 'turn/error', data: { turn: 2, error: 'boom' } } as never)
      expect(bridge.liveActivities(id)).toEqual([])

      bridgeCtx.emit('session/event', fakeSession as never, { seq: 9, type: 'assistant/delta', data: { delta: 'pending' } } as never)
      expect(bridge.liveActivities(id)).toHaveLength(1)
      bridgeCtx.emit('agent/disposed', { agent: fakeAgent } as never)
      expect(bridge.liveActivities(id)).toEqual([])

      // dispose clears any pending debounce timer safely.
      bridgeCtx.emit('session/event', fakeSession as never, { seq: 10, type: 'assistant/delta', data: { delta: 'orphan' } } as never)
      const beforeDisposeAnnouncements = announcements.length
      bridge.dispose()
      vi.advanceTimersByTime(300)
      expect(announcements.length).toBe(beforeDisposeAnnouncements)
      expect(bridge.liveActivities(id)).toEqual([])
    } finally {
      bridge.dispose()
    }
  })

  it('excludes channels whose Resident members belong to a different Space from list and get', async () => {
    const host = await setup()
    await host.registry.setMember(host.other.id, host.owner, 'member')
    const inSpaceA = host.human(host.owner, host.space.id)
    const inSpaceB = host.human(host.owner, host.other.id)

    const dmA = await host.act(inSpaceA, 'createDM', { with: 'scout' })
    expect(dmA.ok).toBe(true)
    const dmAId = (dmA as { value: string }).value

    const dmB = await host.act(inSpaceB, 'createDM', { with: 'abroad' })
    expect(dmB.ok).toBe(true)
    const dmBId = (dmB as { value: string }).value

    expect(host.domain.query('group', {}, inSpaceA).items.map(item => item.id)).toEqual([dmAId])
    expect(host.domain.get('group', dmBId as never, inSpaceA)).toBeUndefined()
    expect(host.domain.query('group', {}, inSpaceB).items.map(item => item.id)).toEqual([dmBId])
    expect(host.domain.get('group', dmAId as never, inSpaceB)).toBeUndefined()
  })

  it('exposes maxMembers = 6 and enforces the 6-seat cap on human-only groups without fabricating an AI lead', async () => {
    const host = await setup()
    const extras = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']
    for (const id of extras) await host.registry.setMember(host.space.id, id, 'member')
    const actor = host.human(host.owner)
    const tooMany = await host.act(actor, 'createGroup', { name: 'Too Big', members: extras })
    expect(tooMany).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'chat.members-invalid' } })

    const exactSix = await host.act(actor, 'createGroup', { name: 'Six Humans', members: extras.slice(0, 5) })
    expect(exactSix.ok).toBe(true)
    const id = (exactSix as { value: string }).value
    const entity = host.domain.get('group', id as never, actor)
    expect(entity).toMatchObject({ kind: 'group', maxMembers: 6 })
    expect((entity?.['members'] as readonly string[])).toHaveLength(6)
    expect(entity?.['lead']).toBe(host.owner)
  })
})

describe('group settings and forwarding', () => {
  it('renames through updateGroup', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    expect((await host.act(actor, 'updateGroup', { id, name: 'Renamed' })).ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ name: 'Renamed' })
  })

  it('stores the goal, reply rule, and handoff limit and undoes them', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const set = await host.act(actor, 'updateGroup', { id, outcome: 'Ship Friday', replyMode: 'mention', maxHops: 2 })
    expect(set.ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ outcome: 'Ship Friday', replyMode: 'mention', maxHops: 2 })
    await host.domain.undo((set as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ outcome: 'Ship it', replyMode: 'lead' })
  })

  it('forwards a reference that follows deletion of the original', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const other = await host.act(actor, 'createGroup', { name: 'Other', members: [host.member, 'scout'], outcome: 'Read' })
    const to = (other as { value: string }).value
    const sent = await host.act(actor, 'sendMessage', { conv: id, text: 'Freeze at six' })
    const source = messageIdOf(sent)
    expect((await host.act(actor, 'forwardMessage', { id: source, targets: [to] })).ok).toBe(true)
    const copy = () => host.domain.query('message', { where: { conv: to } }, actor).items[0]
    expect(copy()).toMatchObject({ forwardedFrom: source, text: 'Freeze at six' })
    await host.act(actor, 'deleteMessage', { id: source })
    expect(copy()).toMatchObject({ forwardedFrom: source, text: '', originalDeleted: true })
  })
})

describe('forwarded text and group undo', () => {
  it('keeps the stored text when the copy author can no longer read the original', async () => {
    const { host, id } = await withGroup()
    const owner = host.human(host.owner)
    const member = host.human(host.member)
    const other = await host.act(owner, 'createGroup', { name: 'Other', members: [host.member, 'scout'], outcome: 'Read' })
    const to = (other as { value: string }).value
    const sent = await host.act(owner, 'sendMessage', { conv: id, text: 'Freeze at six' })
    const source = messageIdOf(sent)
    expect((await host.act(member, 'forwardMessage', { id: source, targets: [to] })).ok).toBe(true)
    await host.act(owner, 'editMessage', { id: source, text: 'Freeze at seven' })
    await host.act(owner, 'deleteGroup', { id })
    const copy = host.domain.query('message', { where: { conv: to } }, owner).items[0]
    expect(copy).toMatchObject({ text: 'Freeze at six' })
    expect(copy?.['originalDeleted']).toBeUndefined()
  })

  it('restores an unset handoff limit as unset and never sets one a change did not touch', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    for (const patch of [{ outcome: 'Ship Friday' }, { maxHops: 2 }]) {
      const set = await host.act(actor, 'updateGroup', { id, ...patch })
      expect(await host.domain.undo((set as { undo: { id: string } }).undo.id, actor)).toMatchObject({ ok: true })
      const entity = host.domain.get('group', id as never, actor)
      expect(entity).toMatchObject({ outcome: 'Ship it' })
      expect(entity?.['maxHops']).toBeUndefined()
    }
  })

  it('refuses to undo over a later change to the group', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const set = await host.act(actor, 'updateGroup', { id, maxHops: 2 })
    await host.ctx.spaceChat.updateGroup(id as never, { outcome: 'Changed since' }, host.ref(host.owner))
    expect(await host.domain.undo((set as { undo: { id: string } }).undo.id, actor)).toMatchObject({ ok: false, reason: { key: 'undo.changed-since' } })
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ outcome: 'Changed since', maxHops: 2 })
  })

  it('refuses an agent that tries to allow itself more handoffs', async () => {
    const { host, id } = await withGroup()
    const refused = await host.act(host.agent('scout'), 'allowHandoffs', { id, threadId: 't' })
    expect(refused).toMatchObject({ ok: false, status: 'forbidden' })
  })
})

describe('forward refusals', () => {
  it('refuses to edit a forwarded copy, whose readers are served the original', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const sent = await host.act(actor, 'sendMessage', { conv: id, text: 'Original' })
    if (!sent.ok) throw new Error(sent.reason.key)
    const original = (sent.value as { id: string }).id
    const target = await host.act(actor, 'createGroup', { name: 'Elsewhere', members: [host.member] })
    const conv = (target as { value: string }).value
    expect(await host.act(actor, 'forwardMessage', { id: original, targets: [conv] })).toMatchObject({ ok: true })
    const copy = host.domain.query('message', { where: { conv } }, actor).items[0]!
    expect(await host.act(actor, 'editMessage', { id: copy.id, text: 'Changed' })).toMatchObject({ ok: false })
    expect(host.domain.get('message', copy.id as never, actor)).toMatchObject({ edited: false, text: 'Original' })
  })


  it('refuses a deleted message, its own conversation, and copies the original of a copy', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const other = await host.act(actor, 'createGroup', { name: 'Other', members: [host.member, 'scout'], outcome: 'Read' })
    const to = (other as { value: string }).value
    const sent = await host.act(actor, 'sendMessage', { conv: id, text: 'Freeze at six' })
    const source = messageIdOf(sent)
    expect(await host.act(actor, 'forwardMessage', { id: source, targets: [id] })).toMatchObject({ ok: false, reason: { key: 'message.forward-target' } })
    await host.act(actor, 'forwardMessage', { id: source, targets: [to] })
    const copy = host.domain.query('message', { where: { conv: to } }, actor).items[0]?.id
    expect((await host.act(actor, 'forwardMessage', { id: copy, targets: [id] })).ok).toBe(true)
    expect(host.domain.query('message', { where: { conv: id } }, actor).items.at(-1)).toMatchObject({ forwardedFrom: source })
    await host.act(actor, 'deleteMessage', { id: source })
    expect(await host.act(actor, 'forwardMessage', { id: source, targets: [to] })).toMatchObject({ ok: false, reason: { key: 'message.gone' } })
  })

  it('undoes a reply rule change', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const set = await host.act(actor, 'updateGroup', { id, replyMode: 'mention' })
    await host.domain.undo((set as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ replyMode: 'lead' })
  })

  it('lets a person continue a capped handoff', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    expect((await host.act(actor, 'inviteToGroup', { id, person: 'maker' })).ok).toBe(true)
    expect((await host.act(actor, 'updateGroup', { id, maxHops: 1 })).ok).toBe(true)
    const scout = { kind: 'agent', resident: 'scout' as never } as const
    const maker = { kind: 'agent', resident: 'maker' as never } as const
    const thread = await host.ctx.agentBus.openThread(scout, { topic: 'loop', participants: [scout, maker], budgetRef: 'b' })
    await host.ctx.agentBus.send(scout, { to: maker, act: 'request', content: 'q', threadId: thread.id })
    await host.ctx.agentBus.send(maker, { to: scout, act: 'inform', content: 'a', threadId: thread.id })
    await vi.waitFor(() => { expect(host.ctx.agentBus.thread(thread.id)?.state).toBe('frozen') })
    expect((await host.act(actor, 'allowHandoffs', { id, threadId: thread.id })).ok).toBe(true)
    expect(host.domain.get('group', id as never, actor)?.['handoffs']).toEqual([expect.objectContaining({ cap: 3, granted: 2 })])
  })
})

describe('activity about a deleted message', () => {
  it('serves its rows without the text until it is restored', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const sent = await host.act(actor, 'sendMessage', { conv: id, text: 'Rotate the key' })
    const message = messageIdOf(sent)
    const rows = () => host.domain.activity({ entityKind: 'message', entityId: message as never }, actor).items
    expect(rows()[0]?.text.params).toMatchObject({ excerpt: 'Rotate the key' })
    await host.act(actor, 'deleteMessage', { id: message })
    expect(rows()).toHaveLength(2)
    expect(JSON.stringify(rows())).not.toContain('Rotate the key')
    await host.act(actor, 'restoreMessage', { id: message })
    expect(rows().at(-1)?.text.params).toMatchObject({ excerpt: 'Rotate the key' })
    expect(rows().at(-1)?.target.label).toBe('Rotate the key')
  })

  it('withholds the same text from the team page, which reads the Space ledger itself', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const sent = await host.act(actor, 'sendMessage', { conv: id, text: 'Rotate the key' })
    if (!sent.ok) throw new Error(sent.reason.key)
    const message = (sent.value as { id: string }).id
    const page = () => host.ctx.spaceRegistry.teamActivity({ spaceId: actor.spaceId, actorId: actor.id, limit: 50, cursor: null }).items
    expect(JSON.stringify(page())).toContain('Rotate the key')
    await host.act(actor, 'deleteMessage', { id: message })
    expect(JSON.stringify(page())).not.toContain('Rotate the key')
    await host.act(actor, 'restoreMessage', { id: message })
    expect(JSON.stringify(page())).toContain('Rotate the key')
  })
})

describe('who sets how long agents answer each other', () => {
  it('refuses an agent the handoff limit and reply mode, and leaves it the name and goal', async () => {
    const { host, id } = await withGroup()
    const agent = host.agent('scout')
    for (const patch of [{ maxHops: 9 }, { maxHops: null }, { replyMode: 'mention' }]) {
      expect(await host.act(agent, 'updateGroup', { id, ...patch })).toMatchObject({ ok: false, status: 'forbidden' })
    }
    expect(await host.act(agent, 'updateGroup', { id, name: 'Renamed', outcome: 'Ship' })).toMatchObject({ ok: true })
    expect(host.domain.get('group', id as never, host.human(host.owner))).toMatchObject({ name: 'Renamed', outcome: 'Ship' })
    expect(await host.act(host.human(host.owner), 'updateGroup', { id, maxHops: 1 })).toMatchObject({ ok: true })
  })
})

describe('reading a conversation', () => {
  it('records no activity row', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const read = await host.act(actor, 'markGroupRead', { id })
    expect(read.ok).toBe(true)
    expect((read as { activityId?: string }).activityId).toBeUndefined()
  })
})

describe('undo of a group setting stored before reply modes', () => {
  it('returns the group to lead replies', async () => {
    const { host, id } = await withGroup()
    const actor = host.human(host.owner)
    const channels = host.ctx.storageDomain.get('chat_channel')!.table('channel')
    await channels.update(id, (row) => {
      const stored = row as { group: { replyMode?: string } }
      const { replyMode: _replyMode, ...group } = stored.group
      return { ...stored, group }
    })
    const set = await host.act(actor, 'updateGroup', { id, replyMode: 'mention' })
    expect(await host.domain.undo((set as { undo: { id: string } }).undo.id, actor)).toMatchObject({ ok: true })
    expect(host.domain.get('group', id as never, actor)).toMatchObject({ replyMode: 'lead' })
  })
})
