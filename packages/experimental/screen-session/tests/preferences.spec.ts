/**
 * Unit and agent-loop integration tests for MM-4 ("How you like things done" global pinned
 * preference CRUD + session-open logged runtime-context recall) in `@moonweaveai/orsus-experimental-screen-session`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  createFakeClock,
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  type FakeClock,
} from '@moonweaveai/orsus-agent-loop-testkit'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  EngineBitemporalFactVersion,
  EngineBitemporalHistoryResult,
  EngineConflictResolutionRequest,
  EngineDeletionClosureReceipt,
  EngineDeletionClosureRequest,
  EngineFactsAsOfResult,
  EngineMentalModelItem,
  EngineRetainReceipt,
  FactId,
  MemoryScope,
  MemoryWrite,
  OrsusMemoryEngineService,
  ResidentId,
} from '@moonweaveai/orsus-experimental-memory/types'
import {
  createUserMessage,
  LlmAdapter,
  type GenerateOptions,
  type LlmModelInfo,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import {
  Config,
  createScreenSessionPlugin,
  FakeDisplayProvider,
  formatScreenPreferencesContext,
  SCREEN_PREFERENCES_CONTEXT_NAME,
  SCREEN_PREFERENCE_SUBJECT,
  validateConfigAtLoad,
  type ScreenSessionActor,
} from '../src/index.ts'

const HUMAN_ACTOR: ScreenSessionActor = { kind: 'human', id: 'human-1' }

function factId(value: string): FactId {
  return brandString<FactId>(value)
}

interface StoredFactVersion extends EngineBitemporalFactVersion {
  mutable?: never
}

/**
 * Contract-faithful in-memory `OrsusMemoryEngineService` modeling bitemporal supersession,
 * pinned global preference facts, `D_closure` deletion receipts, and profile Mental Models.
 */
class InMemoryBitemporalEngine implements Partial<OrsusMemoryEngineService> {
  readonly versions: StoredFactVersion[] = []
  readonly profileModels: EngineMentalModelItem[] = []
  readonly forgetCalls: Array<{ readonly resident: ResidentId; readonly request: EngineDeletionClosureRequest }> = []
  readonly resolveCalls: Array<{ readonly resident: ResidentId; readonly request: EngineConflictResolutionRequest }> = []
  readonly retainCalls: MemoryWrite[] = []
  failQueries = false
  failProfile = false

  private factSeq = 0
  private deletionEpoch = 0

  constructor(private readonly clock: FakeClock) {}

  addUnrelatedGlobalFact(statement: string, scopeId = 'default'): string {
    const id = `fact_other_${String(++this.factSeq)}`
    const nowIso = this.clock.now().toISOString()
    this.versions.push({
      factId: id,
      revision: 1,
      statement,
      subjectId: 'user:profile',
      predicate: 'timezone',
      scope: { layer: 'global', id: scopeId },
      epistemicKind: 'observed_fact',
      epistemicStatus: 'supported',
      retentionStatus: 'active',
      validFrom: nowIso,
      validTo: null,
      recordedFrom: nowIso,
      recordedTo: null,
      supersedesFactId: null,
      pinned: true,
      paused: false,
      mandatoryConstraint: true,
      trust: 'verified',
      sourceCitations: [],
    })
    return id
  }

  retainFact(write: MemoryWrite): Promise<EngineRetainReceipt> {
    this.retainCalls.push(write)
    const id = `fact_pref_${String(++this.factSeq)}`
    const nowIso = this.clock.now().toISOString()
    const scope: MemoryScope = write.scope ?? { layer: 'agent', id: String(write.resident) }
    this.versions.push({
      factId: id,
      revision: 1,
      statement: write.statement,
      subjectId: write.entity ?? write.entities[0] ?? String(write.resident),
      predicate: write.predicate ?? 'statement',
      scope,
      epistemicKind: write.trust === 'verified' ? 'observed_fact' : 'reported_fact',
      epistemicStatus: 'supported',
      retentionStatus: 'active',
      validFrom: write.validFrom.toISOString(),
      validTo: null,
      recordedFrom: nowIso,
      recordedTo: null,
      supersedesFactId: write.supersedes === undefined ? null : String(write.supersedes),
      pinned: write.pinned === true,
      paused: false,
      mandatoryConstraint: write.pinned === true,
      trust: write.trust,
      sourceCitations: [],
    })
    return Promise.resolve({
      factId: factId(id),
      revision: 1,
      observationId: `obs_${String(this.factSeq)}`,
      scope,
      operation: write.supersedes === undefined ? 'ADD' : 'UPDATE',
      recordedAt: nowIso,
      contentSha256: `sha_${String(this.factSeq)}`,
      segmentationJobId: null,
    })
  }

  queryFactsAsOf(
    _resident: ResidentId,
    options: {
      readonly validAt: string
      readonly recordedAt?: string | undefined
      readonly query?: string | undefined
      readonly subjectId?: string | undefined
      readonly predicate?: string | undefined
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly limit?: number | undefined
    },
  ): Promise<EngineFactsAsOfResult> {
    if (this.failQueries) {
      return Promise.reject(new Error('simulated memory storage offline'))
    }
    const recordedAt = options.recordedAt ?? this.clock.now().toISOString()
    const matching = this.versions.filter((row) => {
      if (row.retentionStatus !== 'active') return false
      if (options.subjectId !== undefined && options.subjectId !== row.subjectId) return false
      if (options.predicate !== undefined && options.predicate !== row.predicate) return false
      if (row.validTo !== null && row.validTo <= options.validAt) return false
      if (row.recordedTo !== null && row.recordedTo <= recordedAt) return false
      if (options.scopes !== undefined && options.scopes.length > 0) {
        const inScope = options.scopes.some(s => s.layer === row.scope.layer && s.id === row.scope.id)
        if (!inScope) return false
      }
      return true
    })
    return Promise.resolve({
      validAt: options.validAt,
      recordedAt,
      facts: matching.slice(0, options.limit ?? 100),
    })
  }

  getBitemporalHistory(_resident: ResidentId, targetFactId: string): Promise<EngineBitemporalHistoryResult> {
    const chain = this.versions.filter(
      v => v.factId === targetFactId || v.supersedesFactId === targetFactId,
    )
    return Promise.resolve({
      factId: targetFactId,
      versions: chain,
      sourceObservations: [],
    })
  }

  resolveConflict(
    resident: ResidentId,
    request: EngineConflictResolutionRequest,
  ): Promise<{ readonly ok: true; readonly factId?: string | undefined }> {
    this.resolveCalls.push({ resident, request })
    const idx = this.versions.findIndex(v => v.factId === request.targetFactId && v.recordedTo === null && v.retentionStatus === 'active')
    if (idx < 0) {
      return Promise.reject(new Error(`fact ${request.targetFactId} not found`))
    }
    const prior = this.versions[idx]!
    const nowIso = this.clock.now().toISOString()
    if (request.resolution === 'supersede_with_statement') {
      // Close the prior version without mutating its statement (preserving temporal history).
      this.versions[idx] = {
        ...prior,
        epistemicStatus: 'superseded',
        validTo: nowIso,
        recordedTo: nowIso,
      }
      const nextId = `fact_pref_${String(++this.factSeq)}`
      this.versions.push({
        ...prior,
        factId: nextId,
        revision: prior.revision + 1,
        statement: request.statement ?? prior.statement,
        epistemicStatus: 'supported',
        validFrom: nowIso,
        validTo: null,
        recordedFrom: nowIso,
        recordedTo: null,
        supersedesFactId: prior.factId,
      })
      return Promise.resolve({ ok: true, factId: nextId })
    }
    return Promise.resolve({ ok: true, factId: prior.factId })
  }

  forgetWithClosure(
    resident: ResidentId,
    request: EngineDeletionClosureRequest,
  ): Promise<EngineDeletionClosureReceipt> {
    this.forgetCalls.push({ resident, request })
    const targets = new Set(request.factIds ?? [])
    let purgedFactsCount = 0
    for (let i = 0; i < this.versions.length; i += 1) {
      const row = this.versions[i]!
      if (targets.has(row.factId) && row.retentionStatus === 'active') {
        this.versions[i] = { ...row, retentionStatus: 'purged' }
        purgedFactsCount += 1
      }
    }
    this.deletionEpoch += 1
    return Promise.resolve({
      deletionReceiptId: `del_${String(this.deletionEpoch)}`,
      deletionEpoch: this.deletionEpoch,
      readBarrierActive: true,
      purgedFactsCount,
      purgedEpisodesCount: 0,
      purgedChunksCount: 0,
      purgedEdgesCount: 0,
      purgedObservationsCount: purgedFactsCount,
      revalidatedFactIds: [],
      purgedProjections: ['bm25_index', 'vector_index'],
      backupRetentionNotice: 'Tombstones prevent resurrection on backup restore.',
      completedAt: this.clock.now().toISOString(),
    })
  }

  listMentalModels(
    _resident: ResidentId,
    options?: {
      readonly scopes?: readonly MemoryScope[] | undefined
      readonly kind?: 'profile' | 'entity' | 'topic' | 'timeline' | 'environment' | undefined
      readonly limit?: number | undefined
    },
  ): Promise<readonly EngineMentalModelItem[]> {
    if (this.failProfile) return Promise.reject(new Error('Profile unavailable'))
    const filtered = this.profileModels.filter((model) => {
      if (options?.kind !== undefined && model.modelKind !== options.kind) return false
      if (options?.scopes !== undefined && options.scopes.length > 0) {
        return options.scopes.some(s => s.layer === model.scope.layer && s.id === model.scope.id)
      }
      return true
    })
    return Promise.resolve(filtered.slice(0, options?.limit ?? 10))
  }
}

class CapturingLlmAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{
      provider,
      id: 'test-vision',
      name: 'test-vision',
      inputModalities: ['text', 'image'],
    }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      inputModalities: ['text', 'image'],
    })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Noted your preferences.' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Noted your preferences.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

describe('MM-4 "How you like things done" global pinned preferences', () => {
  const disposables: Context[] = []

  afterEach(async () => {
    while (disposables.length > 0) {
      const ctx = disposables.pop()
      if (ctx !== undefined) await ctx.fiber.dispose()
    }
  })

  it('rejects invalid preferences config values at load', () => {
    const base = Config({})
    expect(() => {
      validateConfigAtLoad(Object.assign({}, base, {
        preferences: Object.assign({}, base.preferences, { scopeId: '   ' }),
      }))
    }).toThrow(/preferences\.scopeId/)
    expect(() => {
      validateConfigAtLoad(Object.assign({}, base, {
        preferences: Object.assign({}, base.preferences, { maxFacts: 0 }),
      }))
    }).toThrow(/preferences\.maxFacts/)
    expect(() => {
      validateConfigAtLoad(Object.assign({}, base, {
        preferences: Object.assign({}, base.preferences, { bogus: true }),
      }))
    }).toThrow(/unknown config key "preferences\.bogus"/)
  })

  it('fails with typed SCREEN_MEMORY_UNAVAILABLE when ctx.memoryEngine is not mounted', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    await ctx.plugin(SessionStore)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))

    await expect(ctx.screenSession.listPreferences()).rejects.toMatchObject({ code: 'SCREEN_MEMORY_UNAVAILABLE' })
    await expect(ctx.screenSession.addPreference('Always save PDFs to Documents')).rejects.toMatchObject({
      code: 'SCREEN_MEMORY_UNAVAILABLE',
    })
    await expect(ctx.screenSession.updatePreference(factId('f1'), 'Updated')).rejects.toMatchObject({
      code: 'SCREEN_MEMORY_UNAVAILABLE',
    })
    await expect(ctx.screenSession.removePreference(factId('f1'))).rejects.toMatchObject({
      code: 'SCREEN_MEMORY_UNAVAILABLE',
    })
    await expect(ctx.screenSession.clearPreferences()).rejects.toMatchObject({
      code: 'SCREEN_MEMORY_UNAVAILABLE',
    })
  })

  it('shares concurrent reads per resident and refreshes a stale session startup after a preference change', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    const engine = new InMemoryBitemporalEngine(clock)
    const reads = vi.spyOn(engine, 'queryFactsAsOf')
    const profiles = vi.spyOn(engine, 'listMentalModels')
    await ctx.plugin(SessionStore)
    ctx.provide('memoryEngine', engine as Partial<OrsusMemoryEngineService> as OrsusMemoryEngineService)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))
    const open = () => ctx.screenSession.open(ctx.screenSession.resolve({}), HUMAN_ACTOR)
    const handles = await Promise.all([open(), open(), open()])
    expect(reads).toHaveBeenCalledTimes(1)
    expect(profiles).toHaveBeenCalledTimes(1)
    const deferred = Promise.withResolvers<EngineFactsAsOfResult>()
    reads.mockReturnValueOnce(deferred.promise)
    const pending = open()
    expect(reads).toHaveBeenCalledTimes(2)
    const pref = await ctx.screenSession.addPreference('Use the left display')
    expect(reads).toHaveBeenCalledTimes(3)
    const now = clock.now().toISOString()
    deferred.resolve({ validAt: now, recordedAt: now, facts: [] })
    for (const handle of [...handles, await pending]) {
      expect(handle.snapshot()?.recalledPreferences).toMatchObject([{ factId: pref.factId }])
    }
  })

  it('reads one slot independently of the recall limit, explicit unpins and unrelated global facts', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    const engine = new InMemoryBitemporalEngine(clock)
    engine.addUnrelatedGlobalFact('First unrelated fact')
    await ctx.plugin(SessionStore)
    ctx.provide('memoryEngine', engine as Partial<OrsusMemoryEngineService> as OrsusMemoryEngineService)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({ preferences: { maxFacts: 1 } }))
    const first = await ctx.screenSession.addPreference('Mail rule', { key: 'mail' })
    const slot = { key: 'computer-use-settings' }
    const second = await ctx.screenSession.addPreference('Browser rule', slot)
    expect((await ctx.screenSession.listPreferences()).map(p => p.factId)).toEqual([first.factId])
    expect((await ctx.screenSession.listPreferences(slot)).map(p => p.factId)).toEqual([second.factId])
    const edited = await ctx.screenSession.updatePreference(second.factId, 'Updated browser rule', slot)
    const index = engine.versions.findIndex(v => v.factId === edited.preference.factId)
    engine.versions[index] = { ...engine.versions[index]!, pinned: false }
    expect(await ctx.screenSession.listPreferences(slot)).toEqual([])
    engine.versions[index] = { ...engine.versions[index], pinned: true, trust: 'untrusted' }
    expect(await ctx.screenSession.listPreferences(slot)).toEqual([])
  })

  it('stores global pinned preferences, supersedes on edit without in-place mutation, and runs forgetWithClosure on remove/clear', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    const engine = new InMemoryBitemporalEngine(clock)
    const unrelatedFactId = engine.addUnrelatedGlobalFact('User timezone is Asia/Tokyo')

    await ctx.plugin(SessionStore)
    ctx.provide('memoryEngine', engine as Partial<OrsusMemoryEngineService> as OrsusMemoryEngineService)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))

    // Add two global pinned preferences.
    const pref1 = await ctx.screenSession.addPreference('Export PDFs to ~/Documents', { key: 'export-dir' })
    expect(pref1.pinned).toBe(true)
    expect(pref1.scope).toEqual({ layer: 'global', id: 'default' })
    expect(pref1.key).toBe('export-dir')
    expect(engine.retainCalls[0]).toMatchObject({
      scope: { layer: 'global', id: 'default' },
      kind: 'preference',
      pinned: true,
      trust: 'verified',
      entity: SCREEN_PREFERENCE_SUBJECT,
    })

    await clock.advance(1000)
    const pref2 = await ctx.screenSession.addPreference('Always CC Sam on client emails', { key: 'mail-cc' })

    const listed = await ctx.screenSession.listPreferences()
    expect(listed.map(p => p.statement)).toEqual([
      'Export PDFs to ~/Documents',
      'Always CC Sam on client emails',
    ])

    // Edit pref1 -> supersedes via resolveConflict, preserving temporal history (never mutating in place).
    await clock.advance(2000)
    const updated = await ctx.screenSession.updatePreference(
      pref1.factId,
      'Export PDFs to ~/Documents/Exports',
      { reason: 'Settings edit' },
    )
    expect(updated.superseded).toBe(true)
    expect(updated.previousFactId).toBe(pref1.factId)
    expect(updated.preference.factId).not.toBe(pref1.factId)
    expect(updated.preference.supersedesFactId).toBe(String(pref1.factId))
    expect(updated.preference.statement).toBe('Export PDFs to ~/Documents/Exports')
    expect(updated.preference.pinned).toBe(true)
    expect(engine.resolveCalls).toHaveLength(1)
    expect(engine.resolveCalls[0]?.request).toMatchObject({
      targetFactId: String(pref1.factId),
      resolution: 'supersede_with_statement',
      statement: 'Export PDFs to ~/Documents/Exports',
    })

    // Original version remains intact in bitemporal history as superseded.
    const history = await engine.getBitemporalHistory(brandString<ResidentId>('default'), String(pref1.factId))
    expect(history.versions).toHaveLength(2)
    expect(history.versions.find(v => v.factId === String(pref1.factId))).toMatchObject({
      statement: 'Export PDFs to ~/Documents',
      epistemicStatus: 'superseded',
    })

    // Removing a non-preference or missing fact id fails loudly with SCREEN_PREFERENCE_NOT_FOUND.
    await expect(ctx.screenSession.removePreference(factId(unrelatedFactId))).rejects.toMatchObject({
      code: 'SCREEN_PREFERENCE_NOT_FOUND',
    })
    await expect(ctx.screenSession.updatePreference(factId('missing'), 'X')).rejects.toMatchObject({
      code: 'SCREEN_PREFERENCE_NOT_FOUND',
    })

    // Remove pref2 -> runs forgetWithClosure and returns receipt.
    const removeReceipt = await ctx.screenSession.removePreference(pref2.factId, { reason: 'No longer needed' })
    expect(removeReceipt.purgedFactsCount).toBe(1)
    expect(removeReceipt.readBarrierActive).toBe(true)
    expect((await ctx.screenSession.listPreferences()).map(p => p.factId)).toEqual([updated.preference.factId])

    // Clear remaining preferences -> runs forgetWithClosure ONLY for preference fact ids, leaving unrelated global facts intact!
    const cleared = await ctx.screenSession.clearPreferences({ reason: 'User cleared settings' })
    expect(cleared.clearedCount).toBe(1)
    expect(cleared.clearedFactIds).toEqual([updated.preference.factId])
    expect(cleared.receipt?.purgedFactsCount).toBe(1)
    expect(await ctx.screenSession.listPreferences()).toEqual([])

    // Unrelated global fact survived untouched.
    const allGlobal = await engine.queryFactsAsOf(brandString<ResidentId>('default'), {
      validAt: clock.now().toISOString(),
      scopes: [{ layer: 'global', id: 'default' }],
    })
    expect(allGlobal.facts.map(f => f.factId)).toEqual([unrelatedFactId])

    // Clearing when empty is a clean no-op with zero extra forgetWithClosure calls.
    const forgetCountBefore = engine.forgetCalls.length
    expect(await ctx.screenSession.clearPreferences()).toEqual({ clearedCount: 0, clearedFactIds: [] })
    expect(engine.forgetCalls.length).toBe(forgetCountBefore)
  })

  it('recalls active global preferences and profile summary at screen-session open into logged turn-1 runtime context', async () => {
    const ctx = new Context()
    disposables.push(ctx)
    const clock = createFakeClock(new Date('2026-12-16T12:00:00Z'))
    const engine = new InMemoryBitemporalEngine(clock)
    engine.profileModels.push({
      modelId: 'mm-profile-1',
      modelKey: 'scope_profile',
      modelKind: 'profile',
      title: 'Profile Summary',
      content: 'Prefers concise confirmation messages and Apple Mail for external replies.',
      scope: { layer: 'global', id: 'default' },
      sourceFactIds: [],
      sourceObservationIds: [],
      version: 1,
      dirty: false,
      updatedAt: clock.now().toISOString(),
    })

    const adapter = new CapturingLlmAdapter()
    await mountAgentLoopTestDependencies(ctx)
    ctx.llm.registerAdapter(['test-provider'], adapter)
    ctx.provide('memoryEngine', engine as Partial<OrsusMemoryEngineService> as OrsusMemoryEngineService)
    await ctx.plugin(createScreenSessionPlugin({ clock }), Config({}))
    const loop = await mountAgentLoopTestHarness(ctx)
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))

    const pref = await ctx.screenSession.addPreference('Always save exported PDFs to ~/Documents')
    expect(formatScreenPreferencesContext([pref])).toContain('Always save exported PDFs to ~/Documents')

    const agent = await loop.create(SessionId('screen-pref-turn-1'), {
      provider: 'test-provider',
      model: 'test-vision',
    })
    const spec = ctx.screenSession.resolve({ session: agent.session.id })
    const handle = await ctx.screenSession.open(spec, HUMAN_ACTOR)
    expect(handle.snapshot()?.recalledPreferences?.map(p => p.statement)).toEqual([
      'Always save exported PDFs to ~/Documents',
    ])

    const session = agent.session
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Export this slide deck as PDF' }],
      source: { kind: 'user' },
    }))
    await agent.whenIdle()

    // Verify the model received `screen-session:preferences` on turn 1 AND every byte is logged in the Session.
    const runtimeMessages = []
    for (let seq = 0; seq < session.seq; seq += 1) {
      const ev = session.eventAt(SessionSeq(seq))
      if (ev?.type === 'user/message' && ev.data.source.kind === 'runtime-context' && ev.data.source.form === 'snapshot') {
        runtimeMessages.push(ev.data)
      }
    }
    expect(runtimeMessages).toHaveLength(1)
    const prefSection = runtimeMessages[0]!.source.kind === 'runtime-context' && runtimeMessages[0]!.source.form === 'snapshot'
      ? runtimeMessages[0]!.source.sections.find(s => s.name === SCREEN_PREFERENCES_CONTEXT_NAME)
      : undefined
    expect(prefSection).toBeDefined()
    expect(prefSection?.text).toContain('Always save exported PDFs to ~/Documents')
    expect(prefSection?.text).toContain('Prefers concise confirmation messages and Apple Mail')

    // Confirm the LLM request actually saw that exact logged context text.
    const requestText = JSON.stringify(adapter.requests[0]?.messages ?? [])
    expect(requestText).toContain('Always save exported PDFs to ~/Documents')
    expect(requestText).toContain('Prefers concise confirmation messages and Apple Mail')

    engine.failProfile = true
    await ctx.screenSession.updatePreference(pref.factId, 'Save PDFs to ~/Desktop/Review')
    expect(handle.snapshot()?.preferencesContextDegraded).toBe(true)
    expect(handle.snapshot()?.recalledPreferences?.map(p => p.statement)).toEqual([
      'Save PDFs to ~/Desktop/Review',
    ])

    // Degraded memory read at open() does not block screen session startup and marks degraded flag cleanly.
    engine.failQueries = true
    const spec2 = ctx.screenSession.resolve({})
    const handle2 = await ctx.screenSession.open(spec2, HUMAN_ACTOR)
    expect(handle2.snapshot()?.preferencesContextDegraded).toBe(true)
    expect(handle2.snapshot()?.recalledPreferences).toBeUndefined()
  })
})
