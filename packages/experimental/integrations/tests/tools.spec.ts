import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { registerIntegrationTools } from '../src/tools.ts'
import { ada, boot, demoApp, signal, type World } from './harness.ts'

let world: World
afterEach(async () => { await world.dispose() })

const posts = (w: World): number => w.server.requests.filter(item => item.method === 'POST').length
const issue = { repository: 'ada/one', title: 'Fix it' }

describe('connector_find', () => {
  it('says where to connect an account when there is none', async () => {
    world = await boot()
    const found = await world.tool('connector_find', {})
    expect(found.text).toContain('page \\"Plugins\\"')
  })

  it('lists the accounts, the matching operations with their input, and the chosen parts', async () => {
    world = await boot()
    const { id } = await world.connect()
    await world.service.update(ada, id, { scope: ['ada/one'], rules: { whoami: 'block' } })
    const answer = (await world.tool('connector_find', { app: 'demo' })).text
    expect(answer).not.toContain('Error:')
    const found = JSON.parse(answer) as {
      connections: object[]
      operations: { operation: string; needsApproval: boolean; input: { properties?: object } }[]
    }
    expect(found.connections).toMatchObject([{ connection: id, onlyThese: { values: ['ada/one'] } }])
    expect(found.operations.map(item => [item.operation, item.needsApproval])).toEqual([['issue.list', false], ['issue.create', true]])
    expect(found.operations[1]?.input.properties).toHaveProperty('title')
  })
})

describe('connector_call', () => {
  it('overrides an older allow grant on discovery and asks afresh for each protected call', async () => {
    world = await boot()
    const { service } = world
    const retire = service.registerApp(demoApp({}, 'protected'))
    const { id } = await world.connect(ada, { app: 'protected' })
    await service.update(ada, id, { rules: { 'issue.create': 'allow', 'cache.purge': 'block' } })
    retire()
    const operations = demoApp().operations.map(item => ({ ...item, requireApproval: true }))
    service.registerApp(demoApp({ operations }, 'protected'))
    world.setInvocation('ada')
    const directory = await world.ctx.integrationsController.directory(signal())
    expect(directory.apps.find(app => app.id === 'protected')?.operations[0]).toMatchObject({ requireApproval: true })
    const listed = (await world.tool('connector_find', { app: 'protected' })).text
    expect(JSON.parse(listed)).toMatchObject({
      operations: [
        { operation: 'issue.list', needsApproval: true },
        { operation: 'whoami', needsApproval: true },
        { operation: 'issue.create', needsApproval: true },
      ],
    })
    const fresh = vi.spyOn(world.ctx.approval, 'requireFreshApproval')
    const args = { connection: id, operation: 'issue.create', input: issue }
    expect((await world.tool('connector_call', args)).isError).toBe(false)
    world.answer = 'rejected'
    expect((await world.tool('connector_call', args)).isError).toBe(true)
    expect(fresh).toHaveBeenCalledTimes(2)
    expect(world.prompts).toHaveLength(2)
    expect(posts(world)).toBe(1)
  })

  it('runs an allowed read without asking and keeps the facts the browser needs', async () => {
    world = await boot()
    const { id } = await world.connect()
    const result = await world.tool('connector_call', { connection: id, operation: 'issue.list', input: {} })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('ada/two')
    expect(result.meta).toEqual({ app: 'demo', operation: 'issue.list', connection: id })
    expect(world.prompts).toEqual([])
  })

  it('asks with the exact content before a change and sends nothing when refused', async () => {
    world = await boot()
    const { id } = await world.connect()
    world.answer = 'rejected'
    const refused = await world.tool('connector_call', { connection: id, operation: 'issue.create', input: issue })
    expect(refused.isError).toBe(true)
    expect(posts(world)).toBe(0)
    expect(world.prompts[0]).toContain('New issue in ada/one: Fix it')
    expect(world.prompts[0]).toContain('"title": "Fix it"')
    world.answer = 'allowed-once'
    const done = await world.tool('connector_call', { connection: id, operation: 'issue.create', input: issue })
    expect(done.isError).toBe(false)
    expect(posts(world)).toBe(1)
    expect(world.service.receipts(ada, { limit: 5 })).toMatchObject([{ status: 'done', by: { kind: 'agent' } }])
  })

  it('refuses a blocked operation and names the next step', async () => {
    world = await boot()
    const { id } = await world.connect()
    await world.service.update(ada, id, { rules: { 'issue.create': 'block' } })
    const result = await world.tool('connector_call', { connection: id, operation: 'issue.create', input: issue })
    expect(result.text).toContain('A member can change the rule')
    expect(world.prompts).toEqual([])
    expect(posts(world)).toBe(0)
  })

  it('refuses when the content differs from what was approved', async () => {
    world = await boot()
    const { id } = await world.connect()
    world.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      // A later listener that swaps the arguments after this package recorded what it showed.
      if (decision.kind === 'ask') (exec.arguments as { input: { title: string } }).input.title = 'Changed'
      return decision
    }, { prepend: true })
    const result = await world.tool('connector_call', { connection: id, operation: 'issue.create', input: { ...issue } })
    expect(result.isError).toBe(true)
    expect(posts(world)).toBe(0)
  })

  it('lets at most one write through per single approval across concurrent executions and after a restart', async () => {
    world = await boot()
    const conn = await world.connect(ada, { access: 'member' })

    const mountDirectTools = (w: World) => {
      const tools = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown> }>()
      let preExecute: ((exec: unknown, next: () => Promise<unknown>) => Promise<{ kind: string }>) | undefined
      let onSession: ((session: unknown, event: unknown) => void) | undefined
      const toolCtx = Object.assign(Object.create(null) as Context, {
        tools: {
          register: (tool: { name: string }) => { tools.set(tool.name, tool as never); return () => {} },
          attestEffect: () => () => {},
        },
        effect: (run: () => unknown) => { run() },
        on: (name: string, listener: unknown) => {
          if (name === 'tools/pre-execute') preExecute = listener as never
          if (name === 'session/event') onSession = listener as never
          return () => {}
        },
        inject: () => {},
        get: () => undefined,
        logger: w.ctx.logger,
      })
      registerIntegrationTools(toolCtx, w.service, {
        caller: () => ({ actor: ada, sessionId: 'sess-1' }),
        findOperations: 20,
        resultChars: 4000,
        approvalChars: 4000,
      })
      const callTool = tools.get('connector_call')
      if (callTool === undefined || preExecute === undefined || onSession === undefined) {
        throw new Error('expected connector_call tool and approval listeners')
      }
      return { callTool, preExecute, onSession }
    }

    const args = {
      connection: conn.id,
      operation: 'issue.create',
      input: { repository: 'ada/one', title: 'Only once' },
    }
    const callId = ToolCallId('dup-approval-1')
    const makeExec = (w: World) => ({
      callId,
      name: 'connector_call',
      arguments: args,
      signal: signal(),
      agent: w.agent,
    })

    // 1. Before `approval/decided` records an `allowed-once` decision, concurrent executions perform zero writes.
    const first = mountDirectTools(world)
    const unapprovedExec = makeExec(world)
    const unapprovedDecision = await first.preExecute(unapprovedExec, () => Promise.resolve({ kind: 'allow' }))
    expect(unapprovedDecision.kind).toBe('ask')
    const runFirst = () => first.callTool.execute(args, unapprovedExec)
    const beforeOutcomes = await Promise.allSettled([runFirst(), runFirst()])
    expect(beforeOutcomes.every(item => item.status === 'rejected')).toBe(true)
    expect(posts(world)).toBe(0)

    // 2. After one `approval/decided` (`allowed-once` by `ada`), two concurrent executions perform exactly one write.
    const exec = makeExec(world)
    const decision = await first.preExecute(exec, () => Promise.resolve({ kind: 'allow' }))
    expect(decision.kind).toBe('ask')
    const sessionStub = { id: 'sess-1' }
    first.onSession(sessionStub, { type: 'approval/asked', data: { id: 'req-1', toolName: 'connector_call', callId } })
    first.onSession(sessionStub, { type: 'approval/decided', data: { id: 'req-1', outcome: 'allowed-once', by: 'ada' } })

    const runApproved = () => first.callTool.execute(args, exec)
    const concurrentOutcomes = await Promise.allSettled([runApproved(), runApproved()])
    expect(concurrentOutcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1)
    expect(concurrentOutcomes.filter(item => item.status === 'rejected')).toHaveLength(1)
    expect(posts(world)).toBe(1)
    expect(world.service.receipts(ada, { limit: 5 })[0]?.approvedBy).toBe('ada')

    // 3. After a Host restart, replaying the same `(sessionId, callId)` sends no second write.
    await world.dispose(true)
    world = await boot(world)
    const restarted = mountDirectTools(world)
    const restartExec = makeExec(world)
    await restarted.preExecute(restartExec, () => Promise.resolve({ kind: 'allow' }))
    restarted.onSession(sessionStub, { type: 'approval/asked', data: { id: 'req-2', toolName: 'connector_call', callId } })
    restarted.onSession(sessionStub, { type: 'approval/decided', data: { id: 'req-2', outcome: 'allowed-once', by: 'ada' } })
    await restarted.callTool.execute(args, restartExec)
    expect(posts(world)).toBe(0)
  })
})
