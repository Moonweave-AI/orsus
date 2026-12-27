import { describe, expect, it } from 'vitest'
import { ChannelId, SpaceChat, type SpaceChatService } from '@moonweaveai/orsus-experimental-space-chat'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import type { CollabWaveSnapshot, CollabWaveStep } from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  createMissionScheduler,
  lookupCollabCoordinator,
} from '../src/mission-scheduler.ts'
import {
  planCollabWave,
  splitRequestIntoSlices,
  toGroupActiveWave,
  validateWaveDag,
  waveRequestActivity,
} from '../src/wave-planner.ts'
import type { CommsContext } from '../src/core.ts'
import { RevisionBook } from '../src/revisions.ts'
import { workspaceCommsSpec } from '../src/schema.ts'
import { setup, type Host } from './harness.ts'

async function attachCoordinator(host: Host) {
  const existing = lookupCollabCoordinator(host.domain)
  if (existing !== undefined) {
    return {
      coordinator: existing,
      dispose: () => {},
    }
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
  return {
    coordinator,
    dispose: () => {
      coordinator.dispose()
    },
  }
}

function deliveredTextsOf(host: Host): string[] {
  return host.delivered.map((msg) => {
    const rec = msg as { readonly content?: readonly { readonly text?: string }[] }
    return rec.content?.map(block => block.text ?? '').join('\n') ?? ''
  })
}

describe('WavePlanner pure planning and DAG validation', () => {
  it('shows recorded step and wave times, and none for a step that never started', () => {
    const step = (stepId: string, times: { startedAt?: number; endedAt?: number }) => ({
      stepId, title: stepId, assignee: { kind: 'agent' as const, resident: ResidentId('r2') }, objective: stepId,
      dependsOn: [], status: 'todo' as const, ...times,
    })
    const view = toGroupActiveWave({
      waveId: 'w', spaceId: 's', threadId: 't', sourceKind: 'group', sourceId: 't', sourceLabel: 'Room', mode: 'parallel-split',
      coordinatorAgentId: 'r2', summary: 'sum', synthesisMode: 'per-member', status: 'running', createdAt: 10, updatedAt: 40,
      steps: [step('a', { startedAt: 20, endedAt: 30 }), step('b', {})],
    })
    expect(view.startedAt).toBe(10)
    expect(view.steps[0]).toMatchObject({ startedAt: 20, endedAt: 30 })
    expect(view.steps[1]).not.toHaveProperty('startedAt')
    expect(view.steps[1]).not.toHaveProperty('endedAt')
  })

  it('types the planner wordings of a person step and keeps a written prompt as it is', () => {
    const gate = waveRequestActivity('Human gate: Mira', 'Please review and confirm before proceeding: ship it', 'Mira', [])
    expect(gate).toEqual({ verb: 'waveGate', actor: 'Mira', title: 'ship it' })
    expect(waveRequestActivity('Human confirmation: Mira', 'Review findings from Ada, Scout and confirm next steps.', 'Mira', [{ who: 'Ada', summary: 'done' }]))
      .toEqual({ verb: 'waveReview', actor: 'Mira', title: 'Ada, Scout', slices: [{ who: 'Ada', summary: 'done' }] })
    expect(waveRequestActivity('Human confirmation: Mira', 'Pick a date', 'Mira', [])?.verb).toBe('waveRequest')
    expect(waveRequestActivity('Sign off', 'Pick a date', 'Mira', [])).toBeUndefined()
  })

  it('uses the 1-node direct-single fast path when targeting one agent with no human gates', () => {
    const plan = planCollabWave({
      spaceId: 'sp-1',
      threadId: 'ch-1',
      threadKind: 'group',
      author: { kind: 'human', principal: 'u-1' },
      text: '@Scout check the release notes',
      mentionedActors: [{ kind: 'agent', resident: 'scout' }],
      roomRoster: [
        { kind: 'human', principal: 'u-1' },
        { kind: 'agent', resident: 'scout' },
        { kind: 'agent', resident: 'maker' },
      ],
      leadAgentId: 'scout',
    })
    expect(plan.mode).toBe('direct-single')
    expect(plan.synthesisMode).toBe('per-member')
    expect(plan.steps).toHaveLength(1)
    expect(plan.steps[0]?.assignee).toEqual({ kind: 'agent', resident: 'scout' })
    expect(plan.steps[0]?.dependsOn).toEqual([])
  })

  it('splits multi-agent Chinese and English topic lists into mutually exclusive slices', () => {
    const zhPlan = planCollabWave(
      {
        spaceId: 'sp-1',
        threadId: 'ch-1',
        threadKind: 'group',
        author: { kind: 'human', principal: 'u-chika' },
        text: '@chikakomari @test role 2 @test role 3 分别调研自然语言处理、计算机视觉、三维重建，并请 chikakomari 确认',
        mentionedActors: [
          { kind: 'human', principal: 'u-chika' },
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
        ],
        roomRoster: [
          { kind: 'human', principal: 'u-chika' },
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
        ],
        leadAgentId: 'r2',
      },
      {
        resolveName: actor => actor.kind === 'human'
          ? 'chikakomari'
          : actor.resident === 'r2' ? 'test role 2' : 'test role 3',
      },
    )

    expect(zhPlan.mode).toBe('mixed-human-agent-dag')
    expect(zhPlan.synthesisMode).toBe('coordinator-synthesis')
    expect(zhPlan.steps).toHaveLength(4)

    const [step1, step2, humanStep, synthStep] = zhPlan.steps
    expect(step1?.assignee).toEqual({ kind: 'agent', resident: 'r2' })
    expect(step2?.assignee).toEqual({ kind: 'agent', resident: 'r3' })
    expect(step1?.objective).toContain('自然语言处理')
    expect(step1?.objective).toContain('计算机视觉')
    expect(step1?.objective).not.toContain('三维重建')
    expect(step2?.objective).toContain('三维重建')
    expect(step2?.objective).not.toContain('自然语言处理')
    expect(step2?.objective).not.toContain('计算机视觉')

    expect(humanStep?.assignee).toEqual({ kind: 'human', principal: 'u-chika' })
    expect(humanStep?.dependsOn).toEqual([step1!.stepId, step2!.stepId])
    expect(humanStep?.humanPrompt).toContain('确认')

    expect(synthStep?.assignee).toEqual({ kind: 'agent', resident: 'r2' })
    expect(synthStep?.dependsOn).toEqual([humanStep!.stepId])

    const numbered = splitRequestIntoSlices('@Alice @Bob 1. Audit auth 2. Benchmark SQL 3. Review cache', 2, ['Alice', 'Bob'])
    expect(numbered.slices).toEqual(['Audit auth, Benchmark SQL', 'Review cache'])
  })

  it('plans upfront human gates ahead of dependent agent steps', () => {
    const plan = planCollabWave(
      {
        spaceId: 'sp-1',
        threadId: 'ch-1',
        threadKind: 'group',
        author: { kind: 'human', principal: 'u-chika' },
        text: '@chikakomari @Scout 先请 chikakomari 确认发布范围，再由 Scout 起草公告',
        mentionedActors: [
          { kind: 'human', principal: 'u-chika' },
          { kind: 'agent', resident: 'scout' },
        ],
        roomRoster: [
          { kind: 'human', principal: 'u-chika' },
          { kind: 'agent', resident: 'scout' },
        ],
        leadAgentId: 'scout',
      },
      { resolveName: actor => actor.kind === 'human' ? 'chikakomari' : 'Scout' },
    )
    expect(plan.mode).toBe('mixed-human-agent-dag')
    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0]?.assignee).toEqual({ kind: 'human', principal: 'u-chika' })
    expect(plan.steps[0]?.dependsOn).toEqual([])
    expect(plan.steps[1]?.assignee).toEqual({ kind: 'agent', resident: 'scout' })
    expect(plan.steps[1]?.dependsOn).toEqual([plan.steps[0]!.stepId])
  })

  it('rejects dependency cycles, self-dependencies, and unknown dependencies in validateWaveDag', () => {
    const step = (stepId: string, dependsOn: string[]): CollabWaveStep => ({
      stepId,
      title: stepId,
      assignee: { kind: 'agent', resident: 'scout' },
      objective: stepId,
      dependsOn,
    })
    expect(() => validateWaveDag([step('a', ['a'])])).toThrow(/cannot depend on itself/)
    expect(() => validateWaveDag([step('a', ['missing'])])).toThrow(/unknown step/)
    expect(() => validateWaveDag([step('a', ['b']), step('b', ['a'])])).toThrow(/cycle/)
    expect(() => validateWaveDag([step('a', []), step('a', [])])).toThrow(/Duplicate/)
  })
})

describe('CollabCoordinator end-to-end mixed human-agent execution', () => {
  it('executes parallel slices concurrently, pauses on human gate, and resumes synthesis via respondCollabStep', async () => {
    const host = await setup()
    host.resident('r2', 'test role 2')
    host.resident('r3', 'test role 3')

    // Give each resident its own distinct session id so turn/end events settle steps individually.
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never

    const attached = await attachCoordinator(host)
    try {
      const updates: CollabWaveSnapshot[] = []
      const stopWatch = attached.coordinator.onWaveChange(snap => updates.push(snap))
      const actor = host.human(host.owner)
      const made = await host.act(actor, 'createGroup', {
        name: 'Research Room',
        members: [host.member, 'r2', 'r3'],
        lead: 'r2',
      })
      if (!made.ok) throw new Error('createGroup')
      const conv = made.value as string

      // Post a prior public message so <room_blackboard> captures it.
      await host.act(actor, 'sendMessage', { conv, text: 'We are kicking off Q4 research' })
      host.delivered.length = 0

      // Send a mixed human + 2-agent prompt mentioning Ada (self) + test role 2 + test role 3.
      const sent = await host.act(actor, 'sendMessage', {
        conv,
        text: '@Ada @test role 2 @test role 3 分别调研自然语言处理、计算机视觉、三维重建，并请 Ada 确认',
      })
      expect(sent.ok).toBe(true)

      const active = attached.coordinator.activeWaveForThread(conv)
      expect(active).toBeDefined()
      expect(active?.mode).toBe('mixed-human-agent-dag')
      expect(active?.status).toBe('running')
      expect(active?.steps.map(step => step.status)).toEqual(['running', 'running', 'todo', 'todo'])

      // Exactly 2 isolated deliveries (one per agent), each with <wave_assignment>, <wave_ledger>, and <room_blackboard>.
      const texts = deliveredTextsOf(host)
      expect(texts).toHaveLength(2)
      expect(texts[0]).toContain('<room_blackboard>')
      expect(texts[0]).toContain('[Human: Ada] We are kicking off Q4 research')
      expect(texts[0]).toContain('<wave_assignment>')
      expect(texts[0]).toContain('<wave_ledger>')
      expect(texts[0]).toContain('自然语言处理')
      expect(texts[0]).toContain('计算机视觉')
      expect(texts[1]).toContain('三维重建')
      expect(texts[1]).not.toContain('Assigned exclusive slice: 调研：自然语言处理')

      // Settle step-1 via session/event: human gate stays 'todo' while step-2 is still running.
      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 1,
        type: 'assistant/message',
        data: { message: { content: 'NLP and CV benchmarks complete.' } },
      } as never)
      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 2,
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      } as never)
      await host.settle()

      const afterFirst = attached.coordinator.activeWaveForThread(conv)
      expect(afterFirst?.steps.map(step => step.status)).toEqual(['done', 'running', 'todo', 'todo'])

      // Settle step-2: human confirmation gate unlocks into 'input-required' and posts elicitation + inbox item.
      host.ctx.emit('session/event', { id: SessionId('sess-r3') } as never, {
        seq: 1,
        type: 'assistant/message',
        data: { message: { content: '3D reconstruction survey complete.' } },
      } as never)
      host.ctx.emit('session/event', { id: SessionId('sess-r3') } as never, {
        seq: 2,
        type: 'turn/end',
        data: { turn: 1, reason: { kind: 'completed' } },
      } as never)
      await host.settle()

      const waiting = attached.coordinator.activeWaveForThread(conv)
      expect(waiting?.status).toBe('input-required')
      expect(waiting?.steps.map(step => step.status)).toEqual(['done', 'done', 'input-required', 'todo'])
      const humanStep = waiting!.steps[2]!

      // Elicitation card posted into channel with signal ref `elicitation:<waveId>:<stepId>`.
      const channelMsgs = host.ctx.spaceChat.messages(ChannelId(conv), host.ref(host.owner))
      const elicitationMsg = channelMsgs.find(msg =>
        msg.refs.some(ref => ref.kind === 'signal' && ref.id === `elicitation:${waiting!.waveId}:${humanStep.stepId}`))
      expect(elicitationMsg).toBeDefined()
      expect(elicitationMsg?.content).toContain('@Ada')

      // Open humanInbox item posted with basis.trigger `collab-wave:<waveId>:<stepId>`.
      const inboxItem = host.inbox.items.find(item =>
        item.basis.trigger === `collab-wave:${waiting!.waveId}:${humanStep.stepId}`)
      expect(inboxItem).toBeDefined()
      expect(inboxItem?.state).toBe('open')

      // Resume via workspace action `respondCollabStep`.
      host.delivered.length = 0
      const responded = await host.act(actor, 'respondCollabStep', {
        waveId: waiting!.waveId,
        stepId: humanStep.stepId,
        verdict: 'confirm',
        note: 'Looks great, focus synthesis on 3D + Vision convergence',
      })
      expect(responded.ok).toBe(true)

      const resuming = attached.coordinator.activeWaveForThread(conv)
      expect(resuming?.status).toBe('running')
      expect(resuming?.steps[2]?.status).toBe('done')
      expect(resuming?.steps[2]?.humanDecision?.verdict).toBe('confirm')
      expect(resuming?.steps[3]?.status).toBe('running')
      expect(resuming?.steps[3]?.objective).toContain('[Human Confirmation from Ada]')
      expect(resuming?.steps[3]?.objective).toContain('3D + Vision convergence')

      // Synthesis step was delivered with the human confirmation injected.
      const synthDelivered = deliveredTextsOf(host)
      expect(synthDelivered).toHaveLength(1)
      expect(synthDelivered[0]).toContain('[Human Confirmation from Ada]')

      // Complete synthesis turn -> wave settles as 'done'.
      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 3,
        type: 'turn/end',
        data: { turn: 2, reason: { kind: 'completed' } },
      } as never)
      await host.settle()

      expect(attached.coordinator.activeWaveForThread(conv)).toBeUndefined()
      const finalSnap = attached.coordinator.listWaves(host.space.id).find(item => item.waveId === waiting!.waveId)
      expect(finalSnap?.status).toBe('done')
      expect(finalSnap?.steps.every(step => step.status === 'done')).toBe(true)
      expect(finalSnap?.steps.every(step => step.startedAt !== undefined && step.endedAt !== undefined)).toBe(true)
      expect(updates.length).toBeGreaterThanOrEqual(4)
      stopWatch()
    } finally {
      attached.dispose()
    }
  })

  it('automatically resumes a waiting human gate from a plain channel reply and supports aborting a wave', async () => {
    const host = await setup()
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never

    const attached = await attachCoordinator(host)
    try {
      const actor = host.human(host.owner)
      const made = await host.act(actor, 'createGroup', {
        name: 'Gate Room',
        members: [host.member, 'scout', 'maker'],
        lead: 'scout',
      })
      if (!made.ok) throw new Error('createGroup')
      const conv = made.value as string

      // Upfront human gate blocks Scout until Ada confirms by replying in chat.
      const sent = await host.act(actor, 'sendMessage', {
        conv,
        text: '@Ada @Scout 先请 Ada 确认发布范围，再由 Scout 生成发布说明',
      })
      expect(sent.ok).toBe(true)
      expect(host.delivered).toHaveLength(0)

      const waiting = attached.coordinator.activeWaveForThread(conv)
      expect(waiting?.status).toBe('input-required')
      expect(waiting?.steps[0]?.status).toBe('input-required')
      expect(waiting?.steps[1]?.status).toBe('todo')

      // Ada posts a plain reply in the channel -> automatically resumes human gate and dispatches Scout!
      const reply = await host.act(actor, 'sendMessage', { conv, text: '确认范围：仅包含 v7 协同内核' })
      expect(reply.ok).toBe(true)

      const resumed = attached.coordinator.activeWaveForThread(conv)
      expect(resumed?.status).toBe('running')
      expect(resumed?.steps[0]?.status).toBe('done')
      expect(resumed?.steps[1]?.status).toBe('running')
      expect(host.delivered).toHaveLength(1)
      expect(deliveredTextsOf(host)[0]).toContain('[Human Confirmation from Ada]')

      // Start a second upfront gate wave and abort it via respondCollabStep.
      const second = await attached.coordinator.dispatch({
        spaceId: host.space.id,
        threadId: conv,
        threadKind: 'group',
        author: { kind: 'human', principal: host.owner },
        text: '@Ada @Maker 先请 Ada 确认迁移计划，再由 Maker 执行',
        mentionedActors: [
          { kind: 'human', principal: host.owner },
          { kind: 'agent', resident: 'maker' },
        ],
        roomRoster: [
          { kind: 'human', principal: host.owner },
          { kind: 'agent', resident: 'maker' },
        ],
        leadAgentId: 'maker',
      })
      expect(second.status).toBe('input-required')

      const aborted = await host.act(actor, 'respondCollabStep', {
        waveId: second.waveId,
        stepId: second.steps[0]!.stepId,
        verdict: 'abort',
        note: 'Postpone until next sprint',
      })
      expect(aborted.ok).toBe(true)
      const settled = attached.coordinator.listWaves(host.space.id).find(item => item.waveId === second.waveId)
      expect(settled?.status).toBe('stopped')
      expect(settled?.steps.every(step => step.status === 'stopped')).toBe(true)
    } finally {
      attached.dispose()
    }
  })

  it('tracks task and goal waves uniformly through executeWorkNode', async () => {
    const host = await setup()
    const attached = await attachCoordinator(host)
    try {
      const taskWave = await attached.coordinator.executeWorkNode({
        spaceId: host.space.id,
        sourceKind: 'task',
        sourceId: 'task-42',
        sourceLabel: 'Ship Wave Kernel',
        title: 'Ship Wave Kernel',
        objective: 'Implement planner, coordinator, and tests',
        author: { kind: 'human', principal: host.owner },
        assignees: [{ kind: 'agent', resident: 'scout' }, { kind: 'agent', resident: 'maker' }],
        leadAgentId: 'scout',
      })
      expect(taskWave.sourceKind).toBe('task')
      expect(taskWave.sourceId).toBe('task-42')
      expect(taskWave.sourceLabel).toBe('Ship Wave Kernel')
      expect(taskWave.mode).toBe('parallel-split')
      expect(taskWave.steps).toHaveLength(2)

      const listed = attached.coordinator.listWaves(host.space.id)
      expect(listed.some(item => item.waveId === taskWave.waveId && item.sourceKind === 'task')).toBe(true)
      expect(host.ctx.spaceChat).toBeInstanceOf(SpaceChat)
    } finally {
      attached.dispose()
    }
  })

  it('advances downstream human gate on partial parallel failure and cascades failure when all upstream steps fail', async () => {
    const host = await setup()
    host.resident('r2', 'test role 2')
    host.resident('r3', 'test role 3')
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never

    const attached = await attachCoordinator(host)
    try {
      const actor = host.human(host.owner)
      const made = await host.act(actor, 'createGroup', {
        name: 'Resilience Room',
        members: [host.owner, 'r2', 'r3'],
        lead: 'r2',
      })
      if (!made.ok) throw new Error('createGroup')
      const conv = made.value as string

      // Case 1: r2 succeeds, r3 fails -> human gate activates cleanly instead of deadlocking.
      const partial = await attached.coordinator.dispatch({
        spaceId: host.space.id,
        threadId: conv,
        threadKind: 'group',
        author: { kind: 'human', principal: host.owner },
        text: '@test role 2 @test role 3 分别汇报进度，并请 @Ada 确认',
        mentionedActors: [
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
          { kind: 'human', principal: host.owner },
        ],
        roomRoster: [
          { kind: 'human', principal: host.owner },
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
        ],
        leadAgentId: 'r2',
      })
      expect(partial.status).toBe('running')

      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 1,
        type: 'assistant/message',
        timestamp: host.clock.now().toISOString(),
        data: { message: { role: 'assistant', content: [{ type: 'text', text: 'r2 finished cleanly.' }] } },
      } as never)
      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 2,
        type: 'turn/end',
        timestamp: host.clock.now().toISOString(),
        data: { turn: 1, reason: { kind: 'completed' } },
      } as never)
      host.ctx.emit('session/event', { id: SessionId('sess-r3') } as never, {
        seq: 3,
        type: 'turn/end',
        timestamp: host.clock.now().toISOString(),
        data: { turn: 1, reason: { kind: 'error', error: 'Connection error.' } },
      } as never)
      await host.settle()

      const afterPartial = attached.coordinator.activeWaveForThread(conv)
      expect(afterPartial?.status).toBe('input-required')
      expect(afterPartial?.steps.find(step => step.assignee.kind === 'human')?.status).toBe('input-required')

      // Abort the partial wave so we can start Case 2 cleanly.
      const gateStep = afterPartial!.steps.find(step => step.assignee.kind === 'human')!
      await host.act(actor, 'respondCollabStep', { waveId: partial.waveId, stepId: gateStep.stepId, verdict: 'abort' })
      await host.settle()

      // Case 2: BOTH parallel slices fail -> downstream human gate & synthesis cascade to failed (no deadlock).
      const totalFail = await attached.coordinator.dispatch({
        spaceId: host.space.id,
        threadId: conv,
        threadKind: 'group',
        author: { kind: 'human', principal: host.owner },
        text: '@test role 2 @test role 3 再次汇报，并请 @Ada 确认',
        mentionedActors: [
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
          { kind: 'human', principal: host.owner },
        ],
        roomRoster: [
          { kind: 'human', principal: host.owner },
          { kind: 'agent', resident: 'r2' },
          { kind: 'agent', resident: 'r3' },
        ],
        leadAgentId: 'r2',
      })
      host.ctx.emit('session/event', { id: SessionId('sess-r2') } as never, {
        seq: 4,
        type: 'turn/end',
        timestamp: host.clock.now().toISOString(),
        data: { turn: 2, reason: { kind: 'error', error: 'Network down' } },
      } as never)
      host.ctx.emit('session/event', { id: SessionId('sess-r3') } as never, {
        seq: 5,
        type: 'turn/end',
        timestamp: host.clock.now().toISOString(),
        data: { turn: 2, reason: { kind: 'error', error: 'Network down' } },
      } as never)
      await host.settle()

      expect(attached.coordinator.activeWaveForThread(conv)).toBeUndefined()
      const failedSnap = attached.coordinator.listWaves(host.space.id).find(item => item.waveId === totalFail.waveId)
      expect(failedSnap?.status).toBe('failed')
      expect(failedSnap?.steps.every(step => step.status === 'failed')).toBe(true)
    } finally {
      attached.dispose()
    }
  })

  it('asks a person with their own step wording through a chat provider other than SpaceChat', async () => {
    const posts: { content: string; notice?: unknown }[] = []
    // A provider that is not the SpaceChat class, forwarding every call to it.
    const host = await setup({
      chat: inner => new Proxy({} as SpaceChatService, {
        get: (_target, key): unknown => {
          if (key === 'postMessage') {
            return (...args: Parameters<SpaceChatService['postMessage']>) => {
              posts.push(args[1])
              return inner.postMessage(...args)
            }
          }
          const value: unknown = Reflect.get(inner, key)
          return typeof value === 'function' ? value.bind(inner) : value
        },
      }),
    })
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never
    const attached = await attachCoordinator(host)
    try {
      const made = await host.act(host.human(host.owner), 'createGroup', { name: 'Gate', members: ['scout', 'maker'], lead: 'scout' })
      const conv = (made as { value: string }).value
      const wave = (title: string, sourceId: string) => attached.coordinator.executeWorkNode({
        spaceId: host.space.id,
        sourceKind: 'task',
        sourceId,
        sourceLabel: 'Gate',
        threadId: conv,
        title,
        objective: title,
        author: { kind: 'human', principal: host.owner },
        assignees: [],
        steps: [
          { stepId: 'a', title: 'Draft', assignee: { kind: 'agent', resident: 'scout' }, objective: 'Draft it', dependsOn: [] },
          { stepId: 'm', title: 'Check', assignee: { kind: 'agent', resident: 'maker' }, objective: 'Check it', dependsOn: [] },
          { stepId: 'b', title, assignee: { kind: 'human', principal: host.owner }, objective: 'Pick the date', dependsOn: ['a', 'm'] },
        ],
      })
      const fail = async (seq: number) => {
        const emit = (resident: string, type: string, data: unknown) => {
          host.ctx.emit('session/event', { id: SessionId(`sess-${resident}`) } as never, { seq, type, data } as never)
        }
        emit('scout', 'turn/end', { turn: seq, reason: { kind: 'error', error: '' } })
        emit('maker', 'assistant/message', { message: { content: 'Checked.' } })
        emit('maker', 'turn/end', { turn: seq, reason: { kind: 'completed' } })
        await host.settle()
      }
      await wave('Sign off', 'custom')
      await fail(1)
      expect(posts.at(-1)?.content).toBe('@Ada Pick the date\n\nCompleted slices:\n- Scout (failed): failed\n- Maker: Checked.')
      expect(posts.at(-1)?.notice).toBeUndefined()
      expect(host.inbox.items.at(-1)).toMatchObject({ kind: 'approval', title: 'Sign off' })
      expect(host.inbox.items.at(-1)?.activity).toBeUndefined()

      await wave('Human gate: Ada', 'planned')
      await fail(2)
      expect(posts.at(-1)?.notice).toMatchObject({ verb: 'waveRequest', actor: 'Ada', title: 'Pick the date' })
    } finally {
      attached.dispose()
    }
  })

  it('lists only teammates who reported something when it asks a person', async () => {
    const host = await setup()
    host.ctx.residents.openThread = ((id: ResidentId) => Promise.resolve({
      id: SessionId(`sess-${id}`),
      status: 'idle',
      cancel: () => {},
      steer: (message: unknown) => { host.delivered.push(message) },
      followup: (message: unknown) => { host.delivered.push(message) },
    })) as never
    const attached = await attachCoordinator(host)
    try {
      const made = await host.act(host.human(host.owner), 'createGroup', { name: 'Gate', members: ['scout', 'maker'], lead: 'scout' })
      const conv = (made as { value: string }).value
      await attached.coordinator.executeWorkNode({
        spaceId: host.space.id,
        sourceKind: 'task',
        sourceId: 'quiet',
        sourceLabel: 'Gate',
        threadId: conv,
        title: 'Sign off',
        objective: 'Sign off',
        author: { kind: 'human', principal: host.owner },
        assignees: [],
        steps: [
          { stepId: 'a', title: 'Draft', assignee: { kind: 'agent', resident: 'scout' }, objective: 'Draft it', dependsOn: [] },
          { stepId: 'm', title: 'Check', assignee: { kind: 'agent', resident: 'maker' }, objective: 'Check it', dependsOn: [] },
          { stepId: 'b', title: 'Sign off', assignee: { kind: 'human', principal: host.owner }, objective: 'Pick a date', dependsOn: ['a', 'm'] },
        ],
      })
      const emit = (resident: string, type: string, data: unknown) => {
        host.ctx.emit('session/event', { id: SessionId(`sess-${resident}`) } as never, { seq: 1, type, data } as never)
      }
      emit('scout', 'assistant/message', { message: { content: 'Drafted.' } })
      emit('scout', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
      emit('maker', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
      await host.settle()
      const posted = host.ctx.spaceChat.messages(ChannelId(conv), host.ref(host.owner)).at(-1)
      expect(posted?.content).toBe('@Ada Pick a date\n\nCompleted slices:\n- Scout: Drafted.')
      expect(posted?.notice).toBeUndefined()
    } finally {
      attached.dispose()
    }
  })
})
