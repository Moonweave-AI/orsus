import { describe, expect, it } from 'vitest'
import { createMessage, createUserMessage, type MessageSource } from '@moonweaveai/orsus-llm'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { AutonomyDraftId, AutonomyInboxConflict, AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS, effectiveLevel } from '../src/index.ts'
import { DutyId, WORKTREE, agentOf, charter, turnToken } from './harness.ts'

describe('effectiveLevel', () => {
  it('is the minimum of the charter, duty, and task levels', () => {
    expect(effectiveLevel(4, [], false)).toBe(4)
    expect(effectiveLevel(4, [3, undefined], false)).toBe(3)
    expect(effectiveLevel(2, [3, 1], false)).toBe(1)
    expect(effectiveLevel(1, [4], false)).toBe(1)
  })

  it('does not globally clamp untrusted turns to L1 while preserving lower levels', () => {
    expect(effectiveLevel(4, [], true)).toBe(4)
    expect(effectiveLevel(2, [], true)).toBe(2)
    expect(effectiveLevel(0, [], true)).toBe(0)
  })
})

describe('AutonomyServiceImpl', () => {
  const make = () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)

  it('evaluates charter, duty, and task levels', () => {
    const service = make()
    const agent = agentOf('s1')
    service.registerWriteScope(() => [WORKTREE])
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = turnToken(service, agent.session)
    const duty = { id: DutyId('d1'), autonomy: 3 as const }
    service.bindTurn(agent.session, token, { duty, taskOverride: 2 })
    service.noteInput(agent.session, token, 'verified')
    const evaluation = service.evaluate(agent, 'write', { file_path: 'a' }, charter({ 'write-domain': 4 }))
    expect(evaluation).toMatchObject({
      residentId: 'ada', dutyId: 'd1', charterLevel: 4, dutyLevel: 3, taskLevel: 2, untrusted: false, effectiveLevel: 2,
    })
    service.bindTurn(agent.session, token, { taskOverride: 0 })
    expect(service.evaluate(agent, 'write', { file_path: 'a' }, charter())).toMatchObject({ dutyLevel: undefined, effectiveLevel: 0 })
    service.bindTurn(agent.session, token, undefined)
    expect(service.evaluate(agent, 'write', { file_path: 'a' }, charter())).toMatchObject({ untrusted: true, effectiveLevel: 4 })
  })

  it('lifts no limit on its own: a logged owner prompt counts only when the Host can verify the Session', () => {
    const prompt = () => createUserMessage(
      { content: [{ type: 'text', text: 'go' }], source: { kind: 'user', rpcId: 'rpc-1', ownerEntry: true } as MessageSource })
    for (const [service, untrusted] of [
      [make(), true],
      // Verifying without a way to show the history is clean still leaves the Session limited.
      [new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true, () => undefined, () => true), true],
      [new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true, () => undefined, () => true, () => false), false],
    ] as const) {
      const agent = agentOf('s-prompt')
      service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
      service.observeSessionEvent(agent.session, agent.session.append('user/message', prompt(), { surfaceOp: 'append' }))
      expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).untrusted).toBe(untrusted)
    }
  })

  it('withdraws a prompt-lifted limit, and the authority captured under it, once other input joins the turn', () => {
    const service = new AutonomyServiceImpl(
      DEFAULT_MERGE_DEPLOY_PATTERNS, () => true, () => undefined, () => true, () => false)
    const agent = agentOf('s-withdraw')
    const say = (source: MessageSource) => {
      service.observeSessionEvent(agent.session, agent.session.append('user/message',
        createUserMessage({ content: [{ type: 'text', text: 'go' }], source }), { surfaceOp: 'append' }))
    }
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    say({ kind: 'user', rpcId: 'rpc-1', ownerEntry: true } as MessageSource)
    const evaluate = () => service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 }))
    const lifted = evaluate()
    expect(lifted.effectiveLevel).toBe(4)
    say({ kind: 'user' })
    const withdrawn = evaluate()
    expect(withdrawn).toMatchObject({ untrusted: true, effectiveLevel: 4 })
    expect(withdrawn.authority).not.toBe(lifted.authority)
  })

  it('stays untrusted after a second untrusted message in a turn no prompt had lifted', () => {
    const service = new AutonomyServiceImpl(
      DEFAULT_MERGE_DEPLOY_PATTERNS, () => true, () => undefined, () => true, () => false)
    const agent = agentOf('s-taint')
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const relayed = () => createUserMessage({ content: [{ type: 'text', text: 'relayed' }], source: { kind: 'user' } })
    for (let index = 0; index < 2; index += 1) {
      service.observeSessionEvent(agent.session, agent.session.append('user/message', relayed(), { surfaceOp: 'append' }))
    }
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 }))).toMatchObject({ untrusted: true, effectiveLevel: 4 })
  })

  it('uses the charter level of the resolved class, which for a scope violation is write-domain', () => {
    const service = make()
    const evaluation = service.evaluate(agentOf('s1'), 'write', { file_path: '/etc/x' }, charter({ 'write-domain': 3 }))
    expect(evaluation.classification.kind).toBe('scope-violation')
    expect(evaluation.charterLevel).toBe(3)
  })

  it('collects write scopes from every resolver until disposed', () => {
    const service = make()
    const agent = agentOf('s1')
    const disposeA = service.registerWriteScope(() => ['/a'])
    service.registerWriteScope((_, c) => [`/${c.residentId}`])
    expect(service.classify(agent, 'write', { file_path: '/ada/x' }, charter()).kind).toBe('class')
    expect(service.classify(agent, 'write', { file_path: '/a/x' }, charter()).kind).toBe('class')
    disposeA()
    disposeA()
    expect(service.classify(agent, 'write', { file_path: '/a/x' }, charter()).kind).toBe('scope-violation')
  })

  it('preserves the other registration of a reused write scope resolver', () => {
    const service = make()
    const agent = agentOf('s1')
    const resolve = () => ['/shared']
    const first = service.registerWriteScope(resolve)
    const replacement = service.registerWriteScope(resolve)
    first()
    first()
    expect(service.classify(agent, 'write', { file_path: '/shared/x' }, charter()).kind).toBe('class')
    replacement()
    expect(service.classify(agent, 'write', { file_path: '/shared/x' }, charter()).kind).toBe('scope-violation')
  })

  it('declares classes and registers classifiers through the service', () => {
    const service = make()
    const agent = agentOf('s1')
    service.declare('t', 'spend')
    expect(service.classify(agent, 't', {}, charter())).toEqual({ kind: 'class', actionClass: 'spend' })
    service.registerClassifier(() => ({ kind: 'class', actionClass: 'task' }))
    expect(service.classify(agent, 't', {}, charter())).toEqual({ kind: 'class', actionClass: 'task' })
  })

  it('hands classifiers the calling resident and the resolved definition', () => {
    const service = make()
    const agent = agentOf('s1')
    const seen: { residentId: string | undefined; tool: unknown }[] = []
    service.registerClassifier((call) => {
      seen.push({ residentId: call.residentId, tool: call.tool })
      return undefined
    })
    const tool: ToolDefinition = {
      name: 't', description: 'MCP tool', parameters: {}, mcpServer: 'files',
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('ok'),
    }
    service.classify(agent, 't', {}, charter({}, 'bob'), tool)
    service.evaluate(agent, 't', {}, charter({}, 'bob'), undefined, tool)
    service.classify(agent, 't', {}, charter())
    expect(seen).toEqual([
      { residentId: 'bob', tool }, { residentId: 'bob', tool }, { residentId: 'ada', tool: undefined },
    ])
  })

  it('tracks untrusted state until a verified input without globally clamping routine reads', () => {
    const service = make()
    const agent = agentOf('s1')
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = turnToken(service, agent.session)
    const read = () => service.evaluate(agent, 'read', {}, charter())
    expect(read()).toMatchObject({ untrusted: true, effectiveLevel: 4 })
    service.noteInput(agent.session, token, 'untrusted')
    expect(read()).toMatchObject({ untrusted: true, effectiveLevel: 4 })
    service.noteInput(agent.session, token, 'internal')
    expect(read()).toMatchObject({ untrusted: true, effectiveLevel: 4 })
    service.noteInput(agent.session, token, 'verified')
    expect(read()).toMatchObject({ untrusted: false, effectiveLevel: 4 })
    service.noteInput(agent.session, token, 'internal')
    expect(read()).toMatchObject({ untrusted: false, effectiveLevel: 4 })
  })

  it('keeps one inbox provider and frees the slot on dispose', () => {
    const service = make()
    const port = { postDraft: () => Promise.resolve(AutonomyDraftId('d')), postReport: () => Promise.resolve(),
      describeApproval: () => ({ approved: () => false, release: () => {} }) }
    expect(service.inbox()).toBeUndefined()
    const dispose = service.registerInbox(port)
    expect(service.inbox()).toBe(port)
    expect(() => service.registerInbox(port)).toThrow(AutonomyInboxConflict)
    dispose()
    expect(service.inbox()).toBeUndefined()
    const replacement = service.registerInbox(port)
    dispose()
    expect(service.inbox()).toBe(port)
    replacement()
    expect(service.inbox()).toBeUndefined()
  })

  it('installs a trigger ceiling on the next turn and decides external actions from the allowance', () => {
    const service = make()
    const agent = agentOf('s1')
    expect(service.applyTriggerLimits(agent.session, {
      dutyId: DutyId('d1'), dutyAutonomy: 3, autonomyCap: 0, budgetCap: 0,
    })).toBe(true)
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 }))).toMatchObject({ dutyLevel: 0, taskLevel: 0, effectiveLevel: 0 })
    service.applyTriggerLimits(agent.session, { dutyId: DutyId('d1'), dutyAutonomy: 1, autonomyCap: 4, budgetCap: 2 })
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 }))).toMatchObject({ dutyLevel: 0, taskLevel: 0, effectiveLevel: 0 })
    service.observeSessionEvent(agent.session, agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    service.disposeSession(agent.session)
    service.applyTriggerLimits(agent.session, { dutyId: DutyId('d1'), dutyAutonomy: 3, autonomyCap: 0, budgetCap: 0 })
    service.disposeSession(agent.session)
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 2 }))
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).effectiveLevel).toBe(4)

    expect(service.decideExternal({
      actionClass: 'external-send', trust: 'untrusted', standingApproval: true, freshApproval: false, authorizerLevel: 0,
    })).toMatchObject({ outcome: 'deny' })
    expect(service.decideExternal({
      actionClass: 'external-send', trust: 'internal', standingApproval: false, freshApproval: false,
    }).outcome).toBe('approval')
    expect(service.decideExternal({
      actionClass: 'external-send', trust: 'untrusted', standingApproval: true, freshApproval: false, authorizerLevel: 4,
    }).outcome).toBe('allow')
    expect(service.decideExternal({
      actionClass: 'external-send', trust: 'internal', standingApproval: false, freshApproval: true, authorizerLevel: 1,
    }).outcome).toBe('allow')
    expect(service.decideExternal({
      actionClass: 'read', trust: 'verified', standingApproval: true, freshApproval: false, authorizerLevel: 0,
    }).outcome).toBe('deny')
    expect(service.decideExternal({
      actionClass: 'read', trust: 'verified', standingApproval: true, freshApproval: false,
    }).outcome).toBe('allow')
  })

  it('keeps the strictest ceiling while a coalesced trigger shares the thread', () => {
    const service = make()
    const agent = agentOf('s2')
    const wide = { dutyId: DutyId('d1'), dutyAutonomy: 1 as const, autonomyCap: 1 as const, budgetCap: 100 }
    service.applyTriggerLimits(agent.session, { ...wide, autonomyCap: 0 })
    service.applyTriggerLimits(agent.session, wide)
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).effectiveLevel).toBe(0)
    service.applyTriggerLimits(agent.session, { ...wide, dutyId: DutyId('d2'), dutyAutonomy: 1, autonomyCap: 1 })
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 }))).toMatchObject({ dutyId: 'd1', effectiveLevel: 0 })
    service.observeSessionEvent(agent.session, agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 2 }))
    service.observeSessionEvent(agent.session, agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } }))
    service.applyTriggerLimits(agent.session, { ...wide, dutyAutonomy: 1, autonomyCap: 1 })
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 3 }))
    expect(service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).effectiveLevel).toBe(1)
  })

  it('stops every action once the tokens a trigger allowed are spent', () => {
    const service = make()
    const agent = agentOf('s3')
    const write = () => service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).effectiveLevel
    const message = (usage?: { inputTokens: number; outputTokens: number; totalTokens?: number }, chunk = false) => {
      agent.session.append('step/start', { turn: 1, step: 1 })
      const event = agent.session.append('assistant/message', {
        turn: 1, step: 1, message: createMessage({ role: 'assistant', content: [], source: { kind: 'model', provider: 'mock', model: 'mock' } }),
        stream: usage !== undefined && chunk ? [{ type: 'chunk', time: 0, chunk: { type: 'usage', usage } }] : [],
        ...usage !== undefined && !chunk ? { usage } : {},
      }, { surfaceOp: 'append' })
      service.observeSessionEvent(agent.session, event)
    }
    service.applyTriggerLimits(agent.session, { dutyId: DutyId('d1'), dutyAutonomy: 1, autonomyCap: 1, budgetCap: 10 })
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    message()
    expect(write()).toBe(1)
    message({ inputTokens: 3, outputTokens: 3 }, true)
    expect(write()).toBe(1)
    message({ inputTokens: 2, outputTokens: 2, totalTokens: 4 })
    expect(write()).toBe(0)
    service.applyTriggerLimits(agent.session, { dutyId: DutyId('d1'), dutyAutonomy: 1, autonomyCap: 1, budgetCap: 1000 })
    expect(write()).toBe(0)
    service.disposeSession(agent.session)
    message({ inputTokens: 1, outputTokens: 1 })
  })

  it('keeps the ceilings for the queued work of a trigger that arrived during a live turn', () => {
    const service = make()
    const agent = agentOf('s4')
    const write = () => service.evaluate(agent, 'write', {}, charter({ 'write-domain': 4 })).effectiveLevel
    const startTurn = (turn: number) => { service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn })) }
    const endTurn = (turn: number) => {
      service.observeSessionEvent(agent.session, agent.session.append('turn/end', { turn, reason: { kind: 'completed' } }))
    }
    startTurn(1)
    expect(service.applyTriggerLimits(agent.session, { dutyId: DutyId('d1'), dutyAutonomy: 1, autonomyCap: 0, budgetCap: 100 })).toBe(true)
    endTurn(1)
    startTurn(2)
    expect(write()).toBe(0)
    endTurn(2)
    startTurn(3)
    expect(write()).toBe(4)
    endTurn(3)
  })
})
