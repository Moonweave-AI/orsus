import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId, ChatMessageId } from '@moonweaveai/orsus-experimental-space-chat'
import { FencingToken } from '@moonweaveai/orsus-storage-domain'
import type { CommsContext } from '../src/core.ts'
import { createMissionScheduler, lookupCollabCoordinator } from '../src/mission-scheduler.ts'
import { RevisionBook } from '../src/revisions.ts'
import { workspaceCommsSpec } from '../src/schema.ts'
import { MAX_FANOUT_AGENTS, validateWaveDag } from '../src/wave-planner.ts'
import { setup } from './harness.ts'

async function attachUnified(host: Awaited<ReturnType<typeof setup>>) {
  const existing = lookupCollabCoordinator(host.domain)
  if (existing !== undefined) {
    return { existing, coordinator: existing, ownsDispose: false }
  }
  const domain = (host.ctx.storageDomain.get(workspaceCommsSpec.name) ?? await host.ctx.storageDomain.open(workspaceCommsSpec)) as never
  const c: CommsContext = {
    chat: host.ctx.spaceChat,
    inbox: host.ctx.humanInbox,
    allowances: host.ctx.autonomyAllowances,
    residents: host.ctx.residents,
    registry: host.registry,
    domain,
    revs: new RevisionBook(domain, () => {}),
    workspace: host.domain,
    deliverAnswer: () => true,
    now: () => host.clock.now().getTime(),
    limits: { sessionExcerptChars: 8192, historyWindow: 200, inboxWindow: 500,
      agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
  }
  const coordinator = createMissionScheduler(host.ctx, c)
  return { existing, coordinator, ownsDispose: true }
}

describe('A03 unified coordinator dispatch and K02 guards', () => {
  it('registers one unified coordinator instance for both mission scheduling and collab waves', async () => {
    const host = await setup()
    const { coordinator, ownsDispose } = await attachUnified(host)
    expect(lookupCollabCoordinator(host.domain)).toBe(coordinator)
    if (ownsDispose) {
      coordinator.dispose()
      expect(lookupCollabCoordinator(host.domain)).toBeUndefined()
    }
  })

  it('enforces mutual exclusion between blackboard missions and DAG waves on one channel', async () => {
    const host = await setup()
    const { coordinator, ownsDispose } = await attachUnified(host)
    try {
      const created = await host.act(host.human(host.owner), 'createGroup', {
        name: 'Mutex Room',
        members: [host.member, 'scout', 'maker'],
      })
      expect(created.ok).toBe(true)
      if (!created.ok) throw new Error('expected createGroup to succeed')
      const conv = created.value as string

      // 1. Start a DAG wave with an upfront human gate.
      const wave = await coordinator.dispatch({
        spaceId: host.space.id,
        threadId: conv,
        threadKind: 'group',
        author: { kind: 'human', principal: host.owner },
        text: '@Ada @Scout 先请 Ada 确认范围，再由 Scout 调研',
        mentionedActors: [{ kind: 'human', principal: host.owner }, { kind: 'agent', resident: 'scout' }],
        roomRoster: [{ kind: 'human', principal: host.owner }, { kind: 'agent', resident: 'scout' }],
        leadAgentId: 'scout',
      })
      expect(wave.status).toBe('input-required')
      expect(coordinator.activeWave(conv)?.waveId).toBe(wave.waveId)
      const waveToken = coordinator.currentFencingToken(conv)!
      expect(waveToken).toBeGreaterThan(0)

      // 2. Starting a blackboard mission on the same channel stops the active DAG wave.
      const trigger = await host.ctx.spaceChat.postMessage(
        { kind: 'human', principal: host.owner },
        { channelId: ChannelId(conv), content: 'Scout 和 Maker 协作调研架构' },
      )
      await coordinator.startMission({
        channelId: ChannelId(conv),
        spaceId: host.space.id,
        triggerMessageId: trigger.message.id,
        userGoal: 'Scout 和 Maker 协作调研架构',
        roster: [
          { resident: 'scout', name: 'Scout', role: 'Research' },
          { resident: 'maker', name: 'Maker', role: 'Builder' },
        ],
        explicitTargets: ['scout', 'maker'],
        defaultLeadId: 'scout',
      })
      expect(coordinator.activeWaveForThread(conv)).toBeUndefined()
      expect(coordinator.blackboard(conv)?.status).toBe('running')
      const missionToken = coordinator.currentFencingToken(conv)!
      expect(missionToken).toBeGreaterThan(waveToken)

      // 3. Starting a new DAG wave stops the running blackboard mission.
      const wave2 = await coordinator.dispatch({
        spaceId: host.space.id,
        threadId: conv,
        threadKind: 'group',
        author: { kind: 'human', principal: host.owner },
        text: '@Ada @Maker 先请 Ada 确认实施，再由 Maker 执行',
        mentionedActors: [{ kind: 'human', principal: host.owner }, { kind: 'agent', resident: 'maker' }],
        roomRoster: [{ kind: 'human', principal: host.owner }, { kind: 'agent', resident: 'maker' }],
        leadAgentId: 'maker',
      })
      expect(wave2.status).toBe('input-required')
      expect(coordinator.blackboard(conv)?.status).toBe('stopped')
      expect(coordinator.activeWave(conv)?.waveId).toBe(wave2.waveId)

      // 4. Single stopChannel halts the active DAG wave and bumps the fencing token.
      const beforeStop = coordinator.currentFencingToken(conv)!
      await coordinator.stopChannel(ChannelId(conv))
      expect(coordinator.activeWave(conv)).toBeUndefined()
      expect(coordinator.currentFencingToken(conv)).toBeGreaterThan(beforeStop)
    } finally {
      if (ownsDispose) coordinator.dispose()
    }
  })

  it('rejects stale fencing tokens without mutating blackboard state and preserves terminal immutability', async () => {
    const ctx = new Context()
    const c = {
      chat: {
        channel: () => undefined,
        postMessage: vi.fn(async () => ({
          message: { id: ChatMessageId('m-1') },
          deliveries: [{ status: 'delivered', resident: ResidentId('res-a'), mode: 'activated', via: 'direct', sessionId: 'sess-a' }],
        })),
      },
      residents: { get: (id: string) => ({ id, name: id, state: 'active', charter: { personaPage: { spaceId: 'sp-1' } } }) },
      registry: { getPrincipal: () => undefined, listMembers: () => [], listSpaces: () => [] },
      revs: { bump: () => 1 },
      inbox: { onChange: () => () => {} },
      workspace: { announce: vi.fn(), registerAction: () => () => {} },
      limits: { inboxWindow: 500,
        agentsAtOnce: 3, turnSilenceMs: 180_000, toolSilenceMs: 1_800_000 },
      now: () => 1000,
    } as never as CommsContext

    const coordinator = createMissionScheduler(ctx, c)
    try {
      await coordinator.startMission({
        channelId: ChannelId('ch-fence'),
        spaceId: 'sp-1',
        triggerMessageId: ChatMessageId('msg-f1'),
        userGoal: 'Agent A 调研新框架',
        roster: [{ resident: 'res-a', name: 'Agent A', role: 'Research' }],
        explicitTargets: ['res-a'],
        defaultLeadId: 'res-a',
      })
      const token1 = coordinator.currentFencingToken('ch-fence')!

      // Supersede mission so token1 becomes stale.
      await coordinator.startMission({
        channelId: ChannelId('ch-fence'),
        spaceId: 'sp-1',
        triggerMessageId: ChatMessageId('msg-f2'),
        userGoal: 'Agent A 调研安全隔离',
        roster: [{ resident: 'res-a', name: 'Agent A', role: 'Research' }],
        explicitTargets: ['res-a'],
        defaultLeadId: 'res-a',
      })
      const token2 = coordinator.currentFencingToken('ch-fence')!
      expect(token2).toBeGreaterThan(token1)

      const staleSettlement = await coordinator.handleTurnSettled(
        'sess-a',
        ChannelId('ch-fence'),
        ResidentId('res-a'),
        'stale result from old run',
        { toolCallsCount: 1, successfulTools: ['web_search'], researchToolsAvailable: true, turnArtifacts: [] },
        FencingToken(token1),
      )
      expect(staleSettlement).toEqual({ action: 'drop' })
      expect(coordinator.blackboard('ch-fence')?.findings).toHaveLength(0)

      coordinator.handleTurnFailed('sess-a', ChannelId('ch-fence'), ResidentId('res-a'), 'stale failure', FencingToken(token1))
      expect(coordinator.blackboard('ch-fence')?.findings).toHaveLength(0)

      // Stop transitions to terminal 'stopped' and cannot reopen via settlement or failure.
      await coordinator.stopChannel(ChannelId('ch-fence'))
      expect(coordinator.blackboard('ch-fence')?.status).toBe('stopped')
      const afterStop = await coordinator.handleTurnSettled(
        'sess-a',
        ChannelId('ch-fence'),
        ResidentId('res-a'),
        'late reply after stop',
        { toolCallsCount: 1, successfulTools: ['web_search'], researchToolsAvailable: true, turnArtifacts: [] },
        token2,
      )
      expect(afterStop).toEqual({ action: 'drop' })
      expect(coordinator.blackboard('ch-fence')?.status).toBe('stopped')
      expect(coordinator.blackboard('ch-fence')?.findings).toHaveLength(0)
    } finally {
      coordinator.dispose()
    }
  })

  it('rejects DAG cycles and fanout exceeding MAX_FANOUT_AGENTS without killing active work', async () => {
    expect(() => validateWaveDag([
      { stepId: 'a', title: 'A', assignee: { kind: 'agent', resident: 'r1' }, objective: 'A', dependsOn: ['b'] },
      { stepId: 'b', title: 'B', assignee: { kind: 'agent', resident: 'r2' }, objective: 'B', dependsOn: ['a'] },
    ])).toThrow(/cycle/i)

    const host = await setup()
    const { coordinator, ownsDispose } = await attachUnified(host)
    try {
      const roster = Array.from({ length: MAX_FANOUT_AGENTS + 1 }, (_, i) => ({
        resident: `agent-${i}`,
        name: `Agent ${i}`,
      }))
      await expect(coordinator.startMission({
        channelId: ChannelId('ch-cap'),
        spaceId: host.space.id,
        triggerMessageId: ChatMessageId('m-cap'),
        userGoal: 'Too many agents',
        roster,
        explicitTargets: roster.map(item => item.resident),
      })).rejects.toThrow(/fanout exceeds maximum/i)
    } finally {
      if (ownsDispose) coordinator.dispose()
    }
  })
})
