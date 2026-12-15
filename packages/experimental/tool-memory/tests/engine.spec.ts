/**
 * Integration tests for `tool-memory` wired onto the real embedded `OrsusMemoryEngineService`
 * (`ctx.memoryEngine`), `user-approval` (`ctx.approval`), and `human-inbox` (`ctx.humanInbox`).
 */

import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import AgentLoop from '@moonweaveai/orsus-agent-loop'
import {
  createFakeClock, MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain,
} from '@moonweaveai/orsus-agent-loop-testkit'
import { FactId, ResidentId } from '@moonweaveai/orsus-experimental-memory'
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
    tenantId: 'default',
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
        charter: {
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
        createdAt: NOW,
        updatedAt: NOW,
      } as ReturnType<ResidentService['get']>),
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
    const { ctx, agent } = await setupEngine({ mountHumanInbox: true })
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
      at: NOW,
      requestId: 'approve-forget-1',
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
    const { ctx, agent } = await setupEngine({ mountHumanInbox: true })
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
      at: NOW,
      requestId: 'reject-forget-1',
    })
    const forgetResult = await forgetPromise
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    expect(forgetResult.isError).toBe(true)
    expect(forgetResult.error?.info?.code).toBe('MEMORY_TOOL_FORGET_DENIED')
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
