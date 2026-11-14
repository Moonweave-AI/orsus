import { describe, expect, it } from 'vitest'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import { AutonomyDraftId, AutonomyInboxConflict, AutonomyServiceImpl, DEFAULT_MERGE_DEPLOY_PATTERNS, effectiveLevel } from '../src/index.ts'
import { DutyId, WORKTREE, agentOf, charter, turnToken } from './harness.ts'

describe('effectiveLevel', () => {
  it('is the minimum of the charter, duty, and task levels', () => {
    expect(effectiveLevel(4, [], false)).toBe(4)
    expect(effectiveLevel(4, [3, undefined], false)).toBe(3)
    expect(effectiveLevel(2, [3, 1], false)).toBe(1)
    expect(effectiveLevel(1, [4], false)).toBe(1)
  })

  it('caps untrusted turns at L1 without raising lower levels', () => {
    expect(effectiveLevel(4, [], true)).toBe(1)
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
    expect(service.evaluate(agent, 'write', { file_path: 'a' }, charter()).effectiveLevel).toBe(1)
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
    const seen: { residentId: string; tool: unknown }[] = []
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
    service.evaluate(agent, 't', {}, charter({}, 'bob'), false, tool)
    service.classify(agent, 't', {}, charter())
    expect(seen).toEqual([
      { residentId: 'bob', tool }, { residentId: 'bob', tool }, { residentId: 'ada', tool: undefined },
    ])
  })

  it('caps after an untrusted input until a verified one, ignoring internal inputs', () => {
    const service = make()
    const agent = agentOf('s1')
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = turnToken(service, agent.session)
    const level = () => service.evaluate(agent, 'read', {}, charter()).effectiveLevel
    expect(level()).toBe(1)
    service.noteInput(agent.session, token, 'untrusted')
    expect(level()).toBe(1)
    service.noteInput(agent.session, token, 'internal')
    expect(level()).toBe(1)
    service.noteInput(agent.session, token, 'verified')
    expect(level()).toBe(4)
    service.noteInput(agent.session, token, 'internal')
    expect(level()).toBe(4)
  })

  it('keeps read leases tied to exact registrations and their original execution function', () => {
    const service = make()
    const definition: ToolDefinition = {
      name: 'inspect', description: 'Inspect local state', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('original'),
    }
    const first = service.registerReadTool(definition)
    const firstLease = service.readToolLease(definition)
    const replacement = service.registerReadTool(definition)
    const nextLease = service.readToolLease(definition)
    expect(nextLease).toBeDefined()
    expect(nextLease).not.toBe(firstLease)
    first()
    expect(service.readToolLease(definition)).toBe(nextLease)
    expect(service.readToolLease({ ...definition })).toBeUndefined()
    definition.execute = () => Promise.resolve('changed')
    expect(service.readToolLease(definition)).toBeUndefined()
    replacement()
    expect(service.readToolLease(definition)).toBeUndefined()
    expect(() => service.registerReadTool({ ...definition, get execute() { return definition.execute } })).toThrow(TypeError)
  })

  it('keeps one inbox provider and frees the slot on dispose', () => {
    const service = make()
    const port = { postDraft: () => Promise.resolve(AutonomyDraftId('d')), postReport: () => Promise.resolve() }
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
})
