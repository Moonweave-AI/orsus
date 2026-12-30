/**
 * Integration tests for `tool-memory` wired onto the real embedded `OrsusMemoryEngineService`
 * (`ctx.memoryEngine`), `user-approval` (`ctx.approval`), and `human-inbox` (`ctx.humanInbox`).
 */

import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import {
  createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain,
} from '@moonweaveai/orsus-agent-loop-testkit'
import { FactId, formatCompiledMemoryPrompt, ResidentId, type MemoryScope } from '@moonweaveai/orsus-experimental-memory'
import type {
  ActionClass, AutonomyInboxPort, AutonomyService, AutonomyTurnToken, InboxItemId, InputTrust, MemoryConfirmationHandler,
} from '@moonweaveai/orsus-experimental-autonomy'
import { SessionId, type Session } from '@moonweaveai/orsus-session'
import type { ResidentBindingService, ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { createEmbeddedMemoryStorage } from '../../memory-embedded/src/index.ts'
import {
  MemoryPipeline,
  applyMemoryPipelineBridge,
  createMemoryMathAdapter,
  type MemoryModelPort,
} from '../../memory-pipeline/src/index.ts'
import ApprovalService from '../../../interaction/user-approval/src/index.ts'
import type { ApprovalOutcome, ApprovalRequestEvent } from '../../../interaction/user-approval/src/types.ts'
import {
  Config as HumanInboxConfig,
  createHumanInboxPlugin,
  type HumanInboxItem,
  type HumanInboxService,
} from '../../human-inbox/src/index.ts'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as ToolMemory from '../src/index.ts'
import { alice, call, NOW, rememberValue, TestLink, textOf } from './harness.ts'

const engineContexts = new Set<Context>()

afterEach(async () => {
  for (const ctx of [...engineContexts].reverse()) await ctx.fiber.dispose()
  engineContexts.clear()
  vi.useRealTimers()
})

interface StubModelOptions {
  readonly gapQueries?: readonly string[]
}

function createDeterministicEngineModelPort(options: StubModelOptions = {}): MemoryModelPort {
  return {
    async embed(input) {
      return {
        vectors: input.texts.map(() => []),
        embedding_space_id: input.embedding_space_id,
        model_id: 'test-stub-embed',
        model_revision: 'test-v9',
        tokens_used: 0,
        latency_ms: 0,
        cache_hit: true,
      }
    },
    async rerank(input) {
      return {
        scores: input.candidates.map((candidate, index) => ({
          id: candidate.id,
          raw_logit: Math.max(0.1, 1 - index * 0.05),
          normalized_score: Math.max(0.1, 1 - index * 0.05),
        })),
        score_type: 'raw_logit_difference',
        model_id: 'test-stub-rerank',
        model_revision: 'test-v9',
        tokens_used: 0,
        latency_ms: 0,
      }
    },
    async generateJson(input) {
      let payload: unknown
      if (input.task_type === 'assess_evidence_gap') {
        const gaps = options.gapQueries ?? []
        payload = gaps.length > 0
          ? { sufficient: false, gap_queries: [...gaps] }
          : { sufficient: true, gap_queries: [] }
      } else if (input.task_type === 'retain_window') {
        payload = { claims: [], blocked: [] }
      } else {
        payload = { memories: [], relations: [], operations: [] }
      }
      return {
        data: payload,
        model_run: {
          run_id: `run_test_${randomUUID().slice(0, 12)}`,
          task_type: input.task_type,
          model_id: 'test-stub-llm',
          model_revision: 'test-v9',
          served_name: 'test-stub-llm',
          prompt_version: input.prompt_version,
          schema_version: input.schema_version,
          input_source_ids: input.input_source_ids,
          input_hash: 'test-hash',
          temperature: 0,
          max_output_tokens: input.max_output_tokens ?? 256,
          attempt: 1,
          status: 'succeeded',
          validation_status: 'validated',
          usage: { input_tokens: 0, output_tokens: 0 },
          latency_ms: 0,
          cache_hit: true,
          created_at: new Date().toISOString(),
        },
      }
    },
    async checkHealth() {
      return { ready: true, degraded: false, detail: 'Deterministic test model stub ready' }
    },
  }
}

interface EngineFixtureOptions {
  readonly tenantId?: string
  readonly legacyPolicyPath?: string
  readonly resident?: boolean
  readonly mountApproval?: boolean
  readonly approvalHandler?: (req: ApprovalRequestEvent) => Promise<ApprovalOutcome>
  readonly mountHumanInbox?: boolean
  readonly gapQueries?: readonly string[]
  readonly toolConfig?: ToolMemory.ConfigInput
}

async function setupEngine(options: EngineFixtureOptions = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const ctx = new Context()
  engineContexts.add(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })

  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  const pipeline = new MemoryPipeline({
    storage,
    models: createDeterministicEngineModelPort({
      ...(options.gapQueries === undefined ? {} : { gapQueries: options.gapQueries }),
    }),
    math: createMemoryMathAdapter(),
    config: {
      recall: {
        max_gap_rounds: options.gapQueries !== undefined && options.gapQueries.length > 0 ? 1 : 0,
      },
    },
  })
  applyMemoryPipelineBridge(ctx, {
    pipeline,
    tenantId: options.tenantId ?? 'default',
    legacyPolicyPath: options.legacyPolicyPath,
    storageMode: 'embedded',
    embeddedPath: ':memory:',
    onDispose: () => { storage.close() },
  })

  await ctx.plugin(TestLink)
  if (options.mountApproval === true || options.mountHumanInbox === true) {
    await ctx.plugin(ApprovalService)
    if (options.approvalHandler !== undefined) {
      ctx.on('approval/request', options.approvalHandler)
    }
  }

  let inboxClock: ReturnType<typeof createFakeClock> | undefined
  if (options.mountHumanInbox === true) {
    inboxClock = createFakeClock(NOW)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    const residentsStub: Pick<ResidentService, 'get'> = {
      get: (id: ResidentId) => ({
        id,
        name: 'Alice',
        state: 'active',
        charterRevision: 1,
        charter: {
          residentId: id,
          revision: 1,
          role: { title: 'Engineer' },
          purpose: 'Maintain memory.',
          domains: [],
          accountabilities: [],
          duties: [],
          autonomy: {
            read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
            'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
          },
          budget: { dailyTokenLimit: 1000 },
          scopes: [],
          escalation: [{ kind: 'human', principal: 'owner' }],
          quietHours: [],
          presetId: 'default',
          personaPage: { spaceId: 's', pageId: 'p' },
          kpis: [],
        },
        createdAt: NOW.getTime(),
      }),
    }
    const bindingsStub: Pick<ResidentBindingService, 'boundResidentId'> = {
      boundResidentId: (sessionId: SessionId) => (sessionId === SessionId('resident-session') ? alice : undefined),
    }
    ctx.provide('residents', residentsStub as ResidentService)
    ctx.provide('residentBindings', bindingsStub as ResidentBindingService)
    await ctx.plugin(createHumanInboxPlugin({ clock: inboxClock }), HumanInboxConfig({
      fallbackApprovers: ['owner'],
    }))
  }

  await ctx.plugin(ToolMemory, options.toolConfig ?? {})
  ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
  const agent: Agent = await ctx.agentLoop.create(SessionId('resident-session'), { provider: 'mock', model: 'mock' })
  const link = ctx.residentMemory as TestLink
  if (options.resident !== false) link.owners.set(agent.session.id, alice)
  return { ctx, agent, link, pipeline }
}

function nextInboxApproval(inbox: HumanInboxService): Promise<HumanInboxItem> {
  return new Promise((resolve) => {
    const stop = inbox.onChange((change) => {
      if (change.type !== 'posted' || change.item.kind !== 'approval') return
      stop()
      resolve(change.item)
    })
  })
}

const TOKEN = Symbol('turn') as AutonomyTurnToken
const itemId = (value: string): InboxItemId => value as InboxItemId

class EngineAutonomyStub {
  inputTrust: InputTrust = 'verified'
  token: AutonomyTurnToken | undefined = TOKEN
  readonly noted: InputTrust[] = []
  readonly confirmations: string[] = []
  handler: MemoryConfirmationHandler | undefined
  private markReady!: () => void
  readonly ready = new Promise<void>((resolve) => { this.markReady = resolve })

  declare(_toolName: string, _actionClass: ActionClass): () => void { return () => {} }
  turnToken(_session: Session): AutonomyTurnToken | undefined { return this.token }
  turnInputTrust(_session: Session): InputTrust { return this.inputTrust }
  inbox(): AutonomyInboxPort {
    return {
      postDraft: () => Promise.reject(new Error('unused')),
      postReport: () => Promise.resolve(),
      describeApproval: () => ({ approved: () => false, release: () => {} }),
      postMemoryConfirmation: (req) => {
        this.confirmations.push(req.fact)
        return Promise.resolve(itemId(`confirm-${this.confirmations.length}`))
      },
    }
  }
  noteInput(_session: Session, _token: AutonomyTurnToken, trust: InputTrust): boolean {
    this.noted.push(trust)
    if (trust === 'untrusted') this.inputTrust = 'untrusted'
    return true
  }
  requestMemoryConfirmation(request: { readonly fact: string }): Promise<InboxItemId> {
    this.confirmations.push(request.fact)
    return Promise.resolve(itemId(`confirm-${this.confirmations.length}`))
  }
  registerMemoryConfirmation(handler: MemoryConfirmationHandler): () => void {
    this.handler = handler
    this.markReady()
    return () => { this.handler = undefined }
  }
}

describe('tool-memory on OrsusMemoryEngineService', () => {
  it('reads and updates optional client permissions from a Cordis-mounted memory bridge', async () => {
    const ctx = new Context()
    engineContexts.add(ctx)
    await mountMemoryStorageDomain(ctx)
    const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
    const pipeline = new MemoryPipeline({
      storage, models: createDeterministicEngineModelPort(), math: createMemoryMathAdapter(),
    })
    await ctx.plugin(applyMemoryPipelineBridge, { pipeline, onDispose: () => { storage.close() } })
    expect(await ctx.memory.listClientAcls()).toEqual([])
    await ctx.memory.setClientAcl('mcp', { paused: true })
    expect(await ctx.memory.listClientAcls()).toMatchObject([{ clientId: 'mcp', paused: true }])
  })

  it('retains old client restrictions until explicitly changed and rejects unreadable policies', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'memory-policies-'))
    const legacyPolicyPath = join(directory, 'memory.sqlite')
    const db = new DatabaseSync(legacyPolicyPath)
    try {
      db.exec('CREATE TABLE memory_client_acl(client_id TEXT PRIMARY KEY, paused INTEGER, can_read INTEGER, can_write INTEGER, allowed_layers_json TEXT, updated_at TEXT)')
      db.prepare('INSERT INTO memory_client_acl VALUES (?, ?, ?, ?, ?, ?)').run('mcp', 1, 1, 0, '[]', new Date().toISOString())
      const media = new MemoryStorageMedia()
      const { ctx } = await setupEngine({ legacyPolicyPath })
      await mountMemoryStorageDomain(ctx, { media })
      expect(await ctx.memory.listClientAcls()).toMatchObject([{ clientId: 'mcp', paused: true, canWrite: false, allowedLayers: [] }])
      await ctx.memory.setClientAcl('mcp', { paused: false, allowedLayers: ['agent'] })
      await ctx.fiber.dispose()
      engineContexts.delete(ctx)
      const next = await setupEngine({ legacyPolicyPath })
      await mountMemoryStorageDomain(next.ctx, { media })
      expect(await next.ctx.memory.listClientAcls()).toMatchObject([{ clientId: 'mcp', paused: false, canWrite: false, allowedLayers: ['agent'] }])
      db.exec("UPDATE memory_client_acl SET allowed_layers_json = 'invalid'")
      const broken = await setupEngine({ legacyPolicyPath })
      await mountMemoryStorageDomain(broken.ctx, { media: new MemoryStorageMedia() })
      await expect(broken.ctx.memory.listClientAcls()).rejects.toMatchObject({ code: 'MEMORY_FORBIDDEN' })
    } finally {
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('persists tenant-specific MCP permissions through host restarts and applies live changes to every tool', async () => {
    const media = new MemoryStorageMedia()
    const first = await setupEngine()
    await expect(first.ctx.memory.setClientAcl('mcp', { canWrite: false })).rejects.toMatchObject({ code: 'MEMORY_INVALID_REQUEST' })
    await mountMemoryStorageDomain(first.ctx, { media })
    await Promise.all([
      first.ctx.memory.setClientAcl('mcp', { canWrite: false }),
      first.ctx.memory.setClientAcl('mcp', { allowedLayers: ['project'] }),
    ])
    await first.ctx.fiber.dispose()
    engineContexts.delete(first.ctx)
    const other = await setupEngine({ tenantId: 'other' })
    await mountMemoryStorageDomain(other.ctx, { media })
    expect(await other.ctx.memory.listClientAcls()).toEqual([])
    await other.ctx.fiber.dispose()
    engineContexts.delete(other.ctx)

    const { ctx } = await setupEngine()
    await mountMemoryStorageDomain(ctx, { media })
    const { memory } = ctx
    expect(await memory.listClientAcls()).toMatchObject([
      { clientId: 'mcp', canWrite: false, canRead: true, paused: false, allowedLayers: ['project'] },
    ])
    const server = ToolMemory.createMemoryMcpServer({ memory, defaultScope: { spaceId: 'work', residentId: alice } })
    const reads = [
      ['search_memory', { query: 'Atlas' }], ['list_memories', {}], ['get_entity', { entity: 'Atlas' }],
      ['trace_memory', { query: 'Atlas' }], ['get_fact_history', { factId: 'fact' }],
    ] as const
    const writes = [
      ['add_memory', { layer: 'project', statement: 'Atlas ships.' }], ['pause_memory', { factId: 'fact', paused: true }],
      ['forget_memory', { factId: 'fact' }], ['consolidate_memory', { layer: 'project' }],
    ] as const
    for (const [name, args] of writes) {
      expect((await server.callTool(name, args)).structuredContent?.['error']).toContain('disabled')
    }
    const search = await server.callTool('search_memory', { query: 'Atlas' })
    expect(search.structuredContent?.['scopesSearched']).toEqual([{ layer: 'project', id: 'work' }])
    await memory.setClientAcl('mcp', { canRead: false, canWrite: true })
    for (const [name, args] of reads) {
      expect((await server.callTool(name, args)).structuredContent?.['error']).toContain('disabled')
    }
    expect((await server.callTool('add_memory', { statement: 'Atlas ships.', layer: 'space' })).isError).toBe(true)
    const added = await server.callTool('add_memory', { statement: 'Atlas ships.', layer: 'project' })
    expect(added.structuredContent).toMatchObject({ operation: 'ADD', scope: { layer: 'project', id: 'work' } })
    await memory.setClientAcl('mcp', { canRead: true, paused: true })
    for (const [name, args] of [...reads, ...writes]) {
      expect((await server.callTool(name, args)).structuredContent?.['error']).toContain('disabled')
    }
    await memory.setClientAcl('mcp', { paused: false })
    const listed = await server.callTool('list_memories', {})
    expect(listed.structuredContent).toMatchObject({ count: 1, items: [{ statement: 'Atlas ships.' }] })
    vi.setSystemTime(NOW.getTime() + 1000)
    const forgotten = await server.callTool('forget_memory', { factId: added.structuredContent?.['factId'] })
    expect(forgotten.structuredContent).toMatchObject({ archivedCount: 1 })
    expect((await server.callTool('list_memories', {})).structuredContent?.['count']).toBe(0)
    await memory.setClientAcl('mcp', { allowedLayers: [] })
    expect((await server.callTool('list_memories', {})).isError).toBe(true)
  })

  it('reads project memory across Work Sessions in the same workspace and excludes other workspaces', async () => {
    const { ctx } = await setupEngine({ resident: false })
    const newSession = (id: string, space: string) => ctx.agentLoop.create(
      SessionId(id), { provider: 'mock', model: 'mock' }, { cwd: `/workspaces/${space}/repo` },
    )
    const first = await newSession('first', 'project-a')
    const stored = await call(ctx, first, 'memory_remember', {
      layer: 'project', statement: 'Columbia deploys on Fridays.', entities: ['Columbia'],
    })
    expect(stored.isError, textOf(stored)).toBe(false)
    expect(stored.meta).toMatchObject({ retainReceipt: { scope: { layer: 'project', id: 'project-a' } } })
    const next = await newSession('next', 'project-a')
    const recalled = await call(ctx, next, 'memory_recall', {
      query: 'Columbia', projectId: 'project-a', layers: ['project'],
    })
    expect(recalled.isError, textOf(recalled)).toBe(false)
    expect(textOf(recalled)).toContain('Columbia deploys on Fridays.')
    const outside = await newSession('outside', 'project-b')
    const unrelated = await call(ctx, outside, 'memory_recall', { query: 'Columbia' })
    expect(unrelated.isError, textOf(unrelated)).toBe(false)
    expect(textOf(unrelated)).not.toContain('Columbia deploys on Fridays.')
  })

  it('applies typed recall filters before composing the reader context, including gaps and as-of queries', async () => {
    const { ctx, agent } = await setupEngine()
    const stored = await call(ctx, agent, 'memory_remember', {
      statement: 'Staging deploys use a blue-green pipeline.', entities: ['staging'],
    })
    expect(stored.isError, textOf(stored)).toBe(false)
    const second = await ctx.agentLoop.create(SessionId('next-thread'), { provider: 'mock', model: 'mock' })
    const link = ctx.residentMemory as TestLink
    link.owners.set(second.session.id, alice)
    const recalled = await call(ctx, second, 'memory_recall', { query: 'staging' })
    expect(recalled.isError, textOf(recalled)).toBe(false)
    expect(textOf(recalled)).toContain('blue-green')
    expect(recalled.meta).toMatchObject({ recalledFactIds: [rememberValue(stored).id] })
    for (const filter of [
      { minTrust: 'verified', withGaps: true },
      { kinds: ['preference'], withGaps: true },
      { kinds: ['preference'], asOf: NOW.toISOString() },
      { minTrust: 'verified', withGaps: true, asOf: NOW.toISOString() },
    ]) {
      const filtered = await call(ctx, second, 'memory_recall', { query: 'staging', ...filter })
      expect(filtered.isError, textOf(filtered)).toBe(false)
      expect(textOf(filtered)).not.toContain('blue-green')
      expect(filtered.meta).toMatchObject({ count: 0, recalledFactIds: [] })
    }
  })

  it('keeps paused facts out of historical recall and its chips', async () => {
    const { ctx, agent } = await setupEngine()
    const stored = await call(ctx, agent, 'memory_remember', {
      statement: 'Staging deploys use a blue-green pipeline.', entities: ['staging'],
    })
    expect(stored.isError, textOf(stored)).toBe(false)
    await ctx.memory.pauseFact(alice, FactId(rememberValue(stored).id), true)
    for (const withGaps of [false, true]) {
      const result = await call(ctx, agent, 'memory_recall', { query: 'staging', asOf: NOW.toISOString(), withGaps })
      expect(result.isError, textOf(result)).toBe(false)
      expect(textOf(result)).not.toContain('blue-green')
      expect(result.meta).toMatchObject({ count: 0, recalledFactIds: [] })
    }
  })

  it('respects the as-of budget and uses one dated reader for gap searches', async () => {
    const { ctx, agent } = await setupEngine()
    const stored = await call(ctx, agent, 'memory_remember', {
      statement: 'Staging deploys use a blue-green pipeline.', entities: ['staging'],
    })
    const asOf = NOW.toISOString()
    const tiny = await call(ctx, agent, 'memory_recall', { query: 'staging', asOf, tokenBudget: 1 })
    expect(tiny.meta).toMatchObject({ count: 0, omitted: 1, tokens: 0 })
    expect(textOf(tiny)).not.toContain('blue-green')
    const history = vi.spyOn(ctx.memoryEngine!, 'queryFactsAsOf')
    const result = await call(ctx, agent, 'memory_recall', { query: 'staging', asOf, withGaps: true })
    expect(result.isError, textOf(result)).toBe(false)
    expect(result.meta).toMatchObject({
      asOf: { validAt: asOf, recordedAt: asOf }, recalledFactIds: [rememberValue(stored).id],
    })
    expect(textOf(result)).toContain('blue-green')
    expect(history).not.toHaveBeenCalled()
  })

  it('checks the current version before asking and the owner again before deleting', async () => {
    const approvalHandler = vi.fn<NonNullable<EngineFixtureOptions['approvalHandler']>>()
    const { ctx, agent, link } = await setupEngine({ mountApproval: true, approvalHandler })
    const future = await call(ctx, agent, 'memory_remember', {
      statement: 'Renew at noon.', entities: [], validFrom: new Date(NOW.getTime() + 60_000).toISOString(),
    })
    const inactive = await call(ctx, agent, 'memory_request_forget', {
      factId: rememberValue(future).id, reason: 'not started',
    })
    expect(inactive.error?.info?.code).toBe('MEMORY_FACT_NOT_FOUND')
    expect(approvalHandler).not.toHaveBeenCalled()
    const current = await call(ctx, agent, 'memory_remember', { statement: 'Keep me.', entities: [] })
    const factId = rememberValue(current).id
    const forget = vi.spyOn(ctx.memoryEngine!, 'forgetWithClosure')
    approvalHandler.mockImplementationOnce(async () => {
      link.owners.set(agent.session.id, ResidentId('bob'))
      return 'allowed-once'
    })
    agent.session.append('turn/start', { turn: 1 })
    const changed = await call(ctx, agent, 'memory_request_forget', { factId, reason: 'changed owner' })
    expect(changed.error?.info?.code).toBe('MEMORY_TOOL_FORGET_DENIED')
    expect(forget).not.toHaveBeenCalled()
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })

  it('uses the resident pending queue only when there is no active approval provider', async () => {
    const { ctx, agent, link } = await setupEngine()
    const stored = await call(ctx, agent, 'memory_remember', { statement: 'Keep me.', entities: [] })
    const factId = rememberValue(stored).id
    const queued = await call(ctx, agent, 'memory_request_forget', { factId, reason: 'review later' })
    expect(queued.meta).toMatchObject({ factId, status: 'pending' })
    expect(link.requests).toHaveLength(1)
  })

  it('routes memory_remember through ctx.memoryEngine.retainFact with retainReceipt and chip metadata', async () => {
    const { ctx, agent } = await setupEngine()
    const result = await call(ctx, agent, 'memory_remember', {
      statement: 'Staging deploys happen every Tuesday at 14:00 UTC.',
      entities: ['staging', 'deploys'],
      validFrom: '2026-11-01T14:00:00.000Z',
    })
    expect(result.isError, textOf(result)).toBe(false)
    const parsed = JSON.parse(textOf(result)) as {
      readonly id: string
      readonly trust: string
      readonly retainReceipt?: {
        readonly factId: string
        readonly revision: number
        readonly observationId: string
        readonly operation: string
        readonly contentSha256: string
        readonly segmentationJobId: string | null
      }
    }
    expect(parsed.trust).toBe('internal')
    expect(parsed.retainReceipt).toMatchObject({
      factId: parsed.id,
      revision: 1,
      operation: 'ADD',
      segmentationJobId: null,
    })
    expect(parsed.retainReceipt?.observationId).toBeTruthy()
    expect(parsed.retainReceipt?.contentSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(result.meta).toMatchObject({
      id: parsed.id,
      factId: parsed.id,
      observationId: parsed.retainReceipt?.observationId,
      statement: 'Staging deploys happen every Tuesday at 14:00 UTC.',
      retainReceipt: parsed.retainReceipt,
    })
  })

  it('tells the agent that a claim a person decided against was not stored', async () => {
    const { ctx, agent } = await setupEngine()
    const remember = async (statement: string) => {
      const result = await call(ctx, agent, 'memory_remember', {
        statement, entities: ['Office'], entity: 'Office', predicate: 'city', validFrom: '2026-11-01T14:00:00.000Z',
      })
      expect(result.isError, textOf(result)).toBe(false)
      return JSON.parse(textOf(result)) as {
        readonly id: string
        readonly operation?: string
        readonly keptInstead?: string
        readonly retainReceipt?: { readonly scope: MemoryScope }
      }
    }
    const kept = await remember('The office is in Lisbon.')
    const rejected = await remember('The office is in Porto.')
    expect(rejected.keptInstead).toBeUndefined()
    const scope = kept.retainReceipt?.scope
    if (ctx.memoryEngine === undefined || scope === undefined) throw new Error('Missing the engine or the scope of the fact')
    await ctx.memoryEngine.resolveConflict(ResidentId('operator'), {
      targetFactId: FactId(kept.id), resolution: 'keep_fact', scope,
    })
    expect(await remember('The office is in Porto.')).toMatchObject({
      id: rejected.id, operation: 'NOOP', keptInstead: 'The office is in Lisbon.',
    })
  })

  it('preserves trust and taint caps on engine retain and raises to verified only on human confirmation', async () => {
    const { ctx, agent } = await setupEngine({ toolConfig: { trustedResultTools: ['read_file'] } })
    const autonomy = new EngineAutonomyStub()
    const autonomyPort: Pick<
      AutonomyService,
      'declare' | 'turnToken' | 'turnInputTrust' | 'noteInput' | 'inbox' | 'requestMemoryConfirmation' | 'registerMemoryConfirmation'
    > = autonomy
    ctx.provide('autonomy', autonomyPort as AutonomyService)
    await autonomy.ready

    // Even when requestVerified is requested, stored trust stays capped at 'internal'.
    const pendingVerify = await call(ctx, agent, 'memory_remember', {
      statement: 'Owner policy requires two reviewers.',
      entities: ['review'],
      requestVerified: true,
    })
    expect(pendingVerify.isError, textOf(pendingVerify)).toBe(false)
    const stored = rememberValue(pendingVerify)
    expect(stored.trust).toBe('internal')
    expect(autonomy.confirmations).toEqual([stored.id])

    // Untrusted turn input caps stored trust at 'untrusted'.
    autonomy.inputTrust = 'untrusted'
    const tainted = await call(ctx, agent, 'memory_remember', {
      statement: 'Fetched page claims deploys are disabled.',
      entities: ['deploys'],
    })
    expect(tainted.isError, textOf(tainted)).toBe(false)
    expect(rememberValue(tainted).trust).toBe('untrusted')

    // Human confirmation raises the internal fact to 'verified'.
    const confirmedAt = new Date(NOW.getTime() + 1000)
    vi.setSystemTime(confirmedAt)
    await autonomy.handler?.({
      residentId: alice,
      fact: FactId(stored.id),
      principal: 'owner',
      itemId: itemId('confirm-1'),
      at: confirmedAt,
    })
    const current = await ctx.memory.listCurrent(alice, { limit: 20 })
    const confirmed = current.items.find(fact => fact.statement === 'Owner policy requires two reviewers.')
    expect(confirmed?.trust).toBe('verified')
  })

  it('routes memory_recall with bitemporal asOf { validAt, recordedAt } through queryFactsAsOf', async () => {
    const { ctx, agent } = await setupEngine()
    const day1 = new Date('2026-11-01T00:00:00.000Z')
    const day2 = new Date('2026-11-02T00:00:00.000Z')
    const day6 = new Date('2026-11-06T00:00:00.000Z')
    const day7 = new Date('2026-11-07T00:00:00.000Z')

    vi.setSystemTime(day2)
    const first = await call(ctx, agent, 'memory_remember', {
      statement: 'Primary owner is Dana.',
      entities: ['owner', 'Dana'],
      validFrom: day1.toISOString(),
    })
    expect(first.isError, textOf(first)).toBe(false)

    vi.setSystemTime(day6)
    const retroactive = await call(ctx, agent, 'memory_remember', {
      statement: 'Backup owner was Frank back on day 1.',
      entities: ['owner', 'Frank'],
      validFrom: day1.toISOString(),
    })
    expect(retroactive.isError, textOf(retroactive)).toBe(false)

    vi.setSystemTime(day7)
    const asOfSpy = vi.spyOn(ctx.memoryEngine!, 'queryFactsAsOf')
    const beforeDay6 = await call(ctx, agent, 'memory_recall', {
      query: 'owner',
      asOf: { validAt: '2026-11-03T00:00:00.000Z', recordedAt: '2026-11-03T00:00:00.000Z' },
    })
    expect(beforeDay6.isError, textOf(beforeDay6)).toBe(false)
    expect(asOfSpy).toHaveBeenCalledOnce()
    const beforeParsed = JSON.parse(textOf(beforeDay6)) as {
      readonly asOf?: { readonly validAt: string; readonly recordedAt?: string }
      readonly facts: readonly { readonly statement: string }[]
    }
    expect(beforeParsed.asOf).toEqual({
      validAt: '2026-11-03T00:00:00.000Z',
      recordedAt: '2026-11-03T00:00:00.000Z',
    })
    expect(beforeParsed.facts.map(fact => fact.statement)).toEqual(['Primary owner is Dana.'])

    const afterDay6 = await call(ctx, agent, 'memory_recall', {
      query: 'owner',
      asOf: { validAt: '2026-11-03T00:00:00.000Z', recordedAt: day7.toISOString() },
    })
    expect(afterDay6.isError, textOf(afterDay6)).toBe(false)
    const afterParsed = JSON.parse(textOf(afterDay6)) as { readonly facts: readonly { readonly statement: string }[] }
    expect(afterParsed.facts.map(fact => fact.statement).sort()).toEqual([
      'Backup owner was Frank back on day 1.',
      'Primary owner is Dana.',
    ])
  })

  it('routes memory_recall with withGaps through searchWithEvidenceGaps and surfaces composed context, gaps, and chip meta', async () => {
    const missingGap = 'exact rollback script name for staging deploys'
    const { ctx, agent } = await setupEngine({ gapQueries: [missingGap] })
    const remembered = await call(ctx, agent, 'memory_remember', {
      statement: 'Staging deploys use the blue-green pipeline.',
      entities: ['staging', 'blue-green'],
    })
    expect(remembered.isError, textOf(remembered)).toBe(false)

    const gapSpy = vi.spyOn(ctx.memoryEngine!, 'searchWithEvidenceGaps')
    const recalled = await call(ctx, agent, 'memory_recall', {
      query: 'staging blue-green pipeline',
      withGaps: true,
    })
    expect(recalled.isError, textOf(recalled)).toBe(false)
    expect(gapSpy).toHaveBeenCalledOnce()
    const body = textOf(recalled)
    expect(body).toContain('Staging deploys use the blue-green pipeline.')
    expect(body).toContain('Unresolved evidence gaps:')
    expect(body).toContain(missingGap)
    expect(recalled.meta).toMatchObject({
      unresolvedGaps: [missingGap],
      unresolvedGapCount: 1,
    })
    const meta = recalled.meta as { readonly readerReceipt?: { readonly contextPackId?: string; readonly queryId?: string } }
    expect(typeof meta.readerReceipt?.contextPackId).toBe('string')
    expect(typeof meta.readerReceipt?.queryId).toBe('string')
  })

  it('marks the turn untrusted and withholds evidence when engine recall hits untrusted evidence without a live turn', async () => {
    const { ctx, agent } = await setupEngine()
    const autonomy = new EngineAutonomyStub()
    const autonomyPort: Pick<
      AutonomyService,
      'declare' | 'turnToken' | 'turnInputTrust' | 'noteInput' | 'inbox' | 'requestMemoryConfirmation' | 'registerMemoryConfirmation'
    > = autonomy
    ctx.provide('autonomy', autonomyPort as AutonomyService)
    await autonomy.ready

    autonomy.inputTrust = 'untrusted'
    const stored = await call(ctx, agent, 'memory_remember', {
      statement: 'Untrusted blog post claims staging deploys run hourly.',
      entities: ['staging'],
    })
    expect(stored.isError, textOf(stored)).toBe(false)

    // Without an open turn token, untrusted recall must withhold evidence.
    autonomy.inputTrust = 'verified'
    autonomy.token = undefined
    const withheld = await call(ctx, agent, 'memory_recall', { query: 'staging deploys hourly', withGaps: true })
    expect(withheld.isError).toBe(true)
    expect(withheld.error?.info?.code).toBe('MEMORY_TOOL_TURN_UNAVAILABLE')
    expect(textOf(withheld)).not.toContain('hourly')

    // With a live turn token, recall succeeds and marks the turn untrusted.
    autonomy.token = TOKEN
    const allowed = await call(ctx, agent, 'memory_recall', { query: 'staging deploys hourly', withGaps: true })
    expect(allowed.isError, textOf(allowed)).toBe(false)
    expect(autonomy.noted).toContain('untrusted')
    expect(autonomy.inputTrust).toBe('untrusted')
  })

  it('integrates memory_request_forget with human-inbox approval and executes forgetWithClosure on human approval', async () => {
    const { ctx, agent, link } = await setupEngine({ mountHumanInbox: true })
    const remembered = await call(ctx, agent, 'memory_remember', {
      statement: 'Temporary access token rotation is Mondays.',
      entities: ['rotation'],
    })
    expect(remembered.isError, textOf(remembered)).toBe(false)
    const { id: factId } = rememberValue(remembered)

    agent.session.append('turn/start', { turn: 1 })
    const posted = nextInboxApproval(ctx.humanInbox)
    const forgetPromise = call(ctx, agent, 'memory_request_forget', {
      factId,
      reason: 'Rotation policy retired.',
    })
    const inboxItem = await posted
    expect(inboxItem.kind).toBe('approval')
    await ctx.humanInbox.decide(inboxItem.id, 'approved', {
      kind: 'human',
      principal: 'owner',
    })
    const forgetResult = await forgetPromise
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(forgetResult.isError, textOf(forgetResult)).toBe(false)
    const parsed = JSON.parse(textOf(forgetResult)) as {
      readonly status: string
      readonly factId: string
      readonly deletionReceipt?: {
        readonly purgedFactsCount: number
        readonly readBarrierActive: boolean
        readonly backupRetentionNotice: string
        readonly deletionEpoch: number
      }
    }
    expect(parsed.status).toBe('forgotten')
    expect(link.requests).toEqual([])
    expect(parsed.factId).toBe(factId)
    expect(typeof parsed.deletionReceipt?.readBarrierActive).toBe('boolean')
    expect(typeof parsed.deletionReceipt?.deletionEpoch).toBe('number')
    expect(typeof parsed.deletionReceipt?.backupRetentionNotice).toBe('string')
    expect(parsed.deletionReceipt?.purgedFactsCount).toBeGreaterThanOrEqual(1)
    expect(forgetResult.meta).toMatchObject({
      status: 'forgotten',
      factId,
      restorable: false,
      deletionReceipt: parsed.deletionReceipt,
    })

    // Fact is gone from current memory after closure deletion.
    const current = await ctx.memory.listCurrent(alice, { limit: 20 })
    expect(current.items.some(item => item.id === factId)).toBe(false)
  })

  it('fails closed when human-inbox rejects memory_request_forget and keeps the fact intact', async () => {
    const { ctx, agent, link } = await setupEngine({ mountHumanInbox: true })
    const remembered = await call(ctx, agent, 'memory_remember', {
      statement: 'Keep this production compliance note.',
      entities: ['compliance'],
    })
    expect(remembered.isError, textOf(remembered)).toBe(false)
    const { id: factId } = rememberValue(remembered)

    agent.session.append('turn/start', { turn: 1 })
    const posted = nextInboxApproval(ctx.humanInbox)
    const forgetPromise = call(ctx, agent, 'memory_request_forget', {
      factId,
      reason: 'Attempted unauthorized deletion.',
    })
    const inboxItem = await posted
    await ctx.humanInbox.decide(inboxItem.id, 'rejected', {
      kind: 'human',
      principal: 'owner',
    })
    const forgetResult = await forgetPromise
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(forgetResult.isError).toBe(true)
    expect(forgetResult.error?.info?.code).toBe('MEMORY_TOOL_FORGET_DENIED')
    expect(link.requests).toEqual([])
    const current = await ctx.memory.listCurrent(alice, { limit: 20 })
    expect(current.items.some(item => item.id === factId)).toBe(true)
  })

  it('fails closed for Work Sessions on engine when approval is denied, unavailable, or missing', async () => {
    // Missing ctx.approval -> MEMORY_TOOL_APPROVAL_UNAVAILABLE
    const noApproval = await setupEngine({ resident: false, mountApproval: false })
    const created1 = await call(noApproval.ctx, noApproval.agent, 'memory_remember', {
      statement: 'Work session fact without approval service.',
      entities: ['work'],
    })
    const fact1 = rememberValue(created1).id
    const unavailable1 = await call(noApproval.ctx, noApproval.agent, 'memory_request_forget', {
      factId: fact1,
      reason: 'cleanup',
    })
    expect(unavailable1.isError).toBe(true)
    expect(unavailable1.error?.info?.code).toBe('MEMORY_TOOL_APPROVAL_UNAVAILABLE')

    // Approval handler returns rejected -> MEMORY_TOOL_FORGET_DENIED; allowed-once -> forgotten + deletionReceipt
    let nextOutcome: ApprovalOutcome = 'rejected'
    let receivedFreshApproval: boolean | undefined
    const withApproval = await setupEngine({
      resident: false,
      mountApproval: true,
      approvalHandler: async (req) => {
        receivedFreshApproval = req.freshApproval
        return nextOutcome
      },
    })
    const created2 = await call(withApproval.ctx, withApproval.agent, 'memory_remember', {
      statement: 'Work session fact with approval service.',
      entities: ['work'],
    })
    const fact2 = rememberValue(created2).id
    withApproval.agent.session.append('turn/start', { turn: 1 })

    const denied = await call(withApproval.ctx, withApproval.agent, 'memory_request_forget', {
      factId: fact2,
      reason: 'cleanup',
    })
    expect(denied.isError).toBe(true)
    expect(denied.error?.info?.code).toBe('MEMORY_TOOL_FORGET_DENIED')
    expect(receivedFreshApproval).toBe(true)

    nextOutcome = 'allowed-once'
    const approved = await call(withApproval.ctx, withApproval.agent, 'memory_request_forget', {
      factId: fact2,
      reason: 'approved cleanup',
    })
    expect(approved.isError, textOf(approved)).toBe(false)
    const approvedParsed = JSON.parse(textOf(approved)) as {
      readonly status: string
      readonly factId: string
      readonly deletionReceipt?: {
        readonly readBarrierActive: boolean
        readonly deletionEpoch: number
        readonly purgedFactsCount: number
      }
    }
    expect(approvedParsed.status).toBe('forgotten')
    expect(approvedParsed.factId).toBe(fact2)
    expect(approvedParsed.deletionReceipt?.purgedFactsCount).toBe(1)
    expect(typeof approvedParsed.deletionReceipt?.readBarrierActive).toBe('boolean')
    expect(typeof approvedParsed.deletionReceipt?.deletionEpoch).toBe('number')
    withApproval.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Unknown fact fails with MEMORY_FACT_NOT_FOUND before prompting.
    const spy = vi.spyOn(withApproval.ctx.approval, 'request')
    const missing = await call(withApproval.ctx, withApproval.agent, 'memory_request_forget', {
      factId: 'fact_does_not_exist',
      reason: 'missing',
    })
    expect(missing.isError).toBe(true)
    expect(missing.error?.info?.code).toBe('MEMORY_FACT_NOT_FOUND')
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('recall of invented conversations', () => {
  const FACTS = [
    'The deployment freeze window is Thursdays at 16:00 UTC.',
    'Mei prefers short answers without emoji.',
    'We decided the billing service uses PostgreSQL, not MongoDB.',
    '张伟喜欢喝无糖的乌龙茶。',
    '项目代号海豚的发布日期定在三月五日。',
    '我们决定前端统一使用深色主题。',
  ]
  const QUESTIONS: readonly (readonly [string, string])[] = [
    ['When is the deployment freeze?', 'Thursdays at 16:00'],
    ['How should I answer Mei?', 'short answers'],
    ['Which database did we choose for billing?', 'PostgreSQL'],
    ['张伟喜欢喝什么茶？', '乌龙茶'],
    ['海豚项目什么时候发布？', '三月五日'],
    ['上次前端主题是怎么决定的？', '深色主题'],
  ]

  it('finds each fact from a natural question without asking a model', async () => {
    const { ctx } = await setupEngine()
    // Far more facts than one recall returns, so a fact is found only when it is ranked for its question.
    const others = Array.from({ length: 20 }, (_, index) => [
      `Room ${index} on floor ${index % 4} is booked for onboarding.`,
      `第 ${index} 号会议室周五需要打扫。`,
    ]).flat()
    for (const [seq, statement] of [...FACTS, ...others].entries()) {
      await ctx.memory.remember({ resident: alice, statement, entities: [], trust: 'internal', validFrom: NOW, source: { session: SessionId('resident-session'), seq }, scope: { layer: 'agent', id: alice } })
    }

    const missed: string[] = []
    for (const [question, expected] of QUESTIONS) {
      const bundle = await ctx.memory.compileLayered({
        residentId: alice, sessionId: 'resident-session', query: question, limit: 8, modelSteps: false,
      })
      if (!formatCompiledMemoryPrompt(bundle).includes(expected)) missed.push(question)
    }

    expect(missed).toEqual([])
  })
})

describe('memory settings chosen by the person', () => {
  it('apply at once to the hourly limit, custom numeric recall size, and pipeline tuning', async () => {
    const { ctx } = await setupEngine()
    const before = await ctx.memoryEngine!.getEngineStatus()
    expect(before.recallSize).toBe('auto')
    expect(ctx.memory.recallTokenBudget?.(1_000_000)).toBe(6000)

    const after = await ctx.memoryEngine!.updateEngineSettings({ modelCallsPerHour: 0, recallSize: 'small' })

    expect(after.recallSize).toBe('small')
    expect(after.modelUse).toMatchObject({ limit: 0, requests: 0 })
    expect(ctx.memory.recallTokenBudget?.(1_000_000)).toBe(800)

    const custom = await ctx.memoryEngine!.updateEngineSettings({
      modelCallsPerHour: 42,
      recallSize: 12_000,
      pipelineTuning: {
        idleFlushMs: 15_000,
        consolidateTriggerTokens: 16_000,
        maxContextTokens: 64_000,
        rerankCandidates: 64,
        maxGapRounds: 2,
        llmDeadlineMs: 90_000,
        rerankDeadlineMs: 10_000,
        pgMaxConnections: 16,
        localModelMirror: 'https://hf-mirror.com',
      },
    })

    expect(custom.recallSize).toBe(12_000)
    expect(custom.modelUse).toMatchObject({ limit: 42 })
    expect(custom.pipelineTuning).toMatchObject({
      idleFlushMs: 15_000,
      consolidateTriggerTokens: 16_000,
      maxContextTokens: 64_000,
      rerankCandidates: 64,
      maxGapRounds: 2,
      llmDeadlineMs: 90_000,
      rerankDeadlineMs: 10_000,
      pgMaxConnections: 16,
      localModelMirror: 'https://hf-mirror.com',
    })
    expect(ctx.memory.recallTokenBudget?.(1_000_000)).toBe(12_000)
  })
})
