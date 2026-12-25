/**
 * End-to-end tests for MM-5 CUA procedural memory integration in `@moonweaveai/orsus-cua`:
 * candidate ingestion with `environmentFingerprint`, candidate-not-recalled-until-approved,
 * approved recall & cross-platform/app refusal, mandatory `cua/before-action` guard enforcement
 * on every replayed step (including refusal, approval denial/allow, and L2 fallback), and
 * support/counterexample feedback recording.
 */

import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import LocalAttachmentStore from '@moonweaveai/orsus-attachment-local'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import { LlmAdapter, ToolCallId, type LlmResolvedModelInfo, type StreamChunk } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Subprocess from '@moonweaveai/orsus-subprocess'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CuaConfig,
  buildCuaEnvironmentFingerprint,
  installCua,
  recallCuaSkillsFromMemory,
  type CuaBeforeAction,
  type CuaBeforeActionResult,
} from '../src/index.ts'
import type { NativeChannel, NativeChannelFactory } from '../src/native-client.ts'

interface RecordedNativeCall {
  readonly id: string
  readonly method: string
  readonly params: Record<string, unknown>
}

interface StoredFactRow {
  readonly factId: string
  readonly subjectId: string
  readonly paused?: boolean
  readonly revision: number
  readonly statement: string
  readonly predicate: string
  readonly scope: { readonly layer: string; readonly id: string }
  readonly epistemicStatus: string
  readonly retentionStatus: string
  readonly validFrom: string
  readonly validTo: string | null
  readonly recordedFrom: string
  readonly trust: 'verified' | 'internal' | 'untrusted'
  readonly sourceCitations: readonly { readonly observationId: string }[]
}

/** In-memory stub implementing the exact `ctx.memoryEngine` contract used by CUA procedural helpers. */
class FakeMemoryEngine {
  readonly rows: StoredFactRow[] = []
  readonly searchWithEvidenceGaps = vi.fn(async () => ({ candidates: [] }))
  private seq = 0

  async retainFact(write: Record<string, unknown>): Promise<{
    readonly factId: string
    readonly revision: number
    readonly observationId: string
    readonly scope: { readonly layer: string; readonly id: string }
    readonly recordedAt: string
  }> {
    this.seq += 1
    const factId = `fact_${String(this.seq)}`
    const observationId = `obs_${String(this.seq)}`
    const nowIso = new Date(Date.now() + this.seq * 5).toISOString()
    const supersedes = typeof write['supersedes'] === 'string' ? write['supersedes'] : undefined
    if (supersedes !== undefined) {
      const priorIdx = this.rows.findIndex(row => row.factId === supersedes)
      if (priorIdx >= 0) {
        const prior = this.rows[priorIdx]
        if (prior !== undefined) {
          this.rows[priorIdx] = { ...prior, validTo: nowIso }
        }
      }
    }
    const rawScope = write['scope']
    const residentStr = typeof write['resident'] === 'string' ? write['resident'] : 'default'
    const scope = typeof rawScope === 'object' && rawScope !== null && 'layer' in rawScope && 'id' in rawScope
      ? { layer: String(rawScope.layer), id: String(rawScope.id) }
      : { layer: 'agent', id: residentStr }
    const validFrom = write['validFrom'] instanceof Date ? write['validFrom'].toISOString() : nowIso
    const trustRaw = write['trust']
    const trust: 'verified' | 'internal' | 'untrusted' =
      trustRaw === 'verified' || trustRaw === 'internal' || trustRaw === 'untrusted' ? trustRaw : 'internal'
    const statement = typeof write['statement'] === 'string' ? write['statement'] : ''
    const predicate = typeof write['predicate'] === 'string' ? write['predicate'] : 'statement'
    this.rows.push({
      factId,
      subjectId: String(write['entity']),
      revision: 1,
      statement,
      predicate,
      scope,
      epistemicStatus: 'supported',
      retentionStatus: 'active',
      validFrom,
      validTo: null,
      recordedFrom: nowIso,
      trust,
      sourceCitations: [{ observationId }],
    })
    return { factId, revision: 1, observationId, scope, recordedAt: nowIso }
  }

  async queryFactsAsOf(
    _resident: string,
    options: {
      readonly validAt: string
      readonly subjectId?: string
      readonly predicate?: string
      readonly scopes?: readonly { readonly layer: string; readonly id: string }[] | undefined
      readonly limit?: number | undefined
    },
  ): Promise<{ readonly facts: readonly StoredFactRow[] }> {
    return {
      facts: this.rows.filter(row => row.validTo === null && row.retentionStatus === 'active'
        && (options.subjectId === undefined || row.subjectId === options.subjectId)
        && (options.predicate === undefined || row.predicate === options.predicate)
        && (options.scopes === undefined || options.scopes.some(s => s.layer === row.scope.layer && s.id === row.scope.id)))
        .slice(0, options.limit),
    }
  }

  /** Approve one stored candidate fact using the exact `cua_procedure.v1` envelope contract. */
  async approveProcedureInEngine(procedureId: string, reviewerId = 'human-reviewer'): Promise<void> {
    const marker = '\n[cua_procedure.v1] '
    const current = this.rows.find(row => row.validTo === null && row.statement.includes(`"procedureId":"${procedureId}"`))
    if (current === undefined) throw new Error(`Missing procedure ${procedureId}`)
    const idx = current.statement.lastIndexOf(marker)
    const parsed = JSON.parse(current.statement.slice(idx + marker.length)) as Record<string, unknown>
    const updatedAt = new Date(Date.now() + 100).toISOString()
    const nextPayload = {
      ...parsed,
      reviewState: 'approved',
      reviewedBy: reviewerId,
      reviewedAt: updatedAt,
      updatedAt,
      factLineageIds: [...new Set([...(Array.isArray(parsed['factLineageIds']) ? parsed['factLineageIds'] as string[] : []), current.factId])],
    }
    const prefix = current.statement.slice(0, idx).replace('(candidate)', '(approved)')
    await this.retainFact({
      resident: current.scope.id,
      scope: current.scope,
      entity: current.subjectId,
      kind: 'procedure',
      statement: `${prefix}${marker}${JSON.stringify(nextPayload)}`,
      predicate: current.predicate,
      trust: 'verified',
      supersedes: current.factId,
    })
  }

  readLatestProcedurePayload(procedureId: string): Record<string, unknown> | undefined {
    const marker = '\n[cua_procedure.v1] '
    const current = this.rows.find(row => row.validTo === null && row.statement.includes(`"procedureId":"${procedureId}"`))
    if (current === undefined) return undefined
    const idx = current.statement.lastIndexOf(marker)
    if (idx < 0) return undefined
    return JSON.parse(current.statement.slice(idx + marker.length)) as Record<string, unknown>
  }
}

class ImageFixtureAdapter extends LlmAdapter {
  stream(): AsyncIterable<StreamChunk> { return (async function* () {})() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text', 'image'] })
  }
}

function createFakeChannel(
  handler: (call: RecordedNativeCall) => JsonValue,
): { createChannel: NativeChannelFactory; calls: RecordedNativeCall[] } {
  const calls: RecordedNativeCall[] = []
  const createChannel: NativeChannelFactory = (): NativeChannel => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    let closed = false
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => { resolveDone = resolve })
    let buffer = ''
    stdin.setEncoding('utf8')
    stdin.on('data', (chunk: string) => {
      buffer += chunk
      for (;;) {
        const idx = buffer.indexOf('\n')
        if (idx === -1) break
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        const msg = JSON.parse(line) as { id?: string; type?: string; method?: string; params?: Record<string, unknown> }
        if (msg.type === 'cancel') continue
        const call: RecordedNativeCall = {
          id: msg.id ?? '',
          method: msg.method ?? '',
          params: msg.params ?? {},
        }
        calls.push(call)
        try {
          const result = handler(call)
          stdout.write(`${JSON.stringify({ id: call.id, result })}\n`)
        } catch (error) {
          const err = error as { code?: string; message?: string }
          stdout.write(`${JSON.stringify({ id: call.id, error: { code: err.code ?? 'NATIVE_ERROR', message: err.message ?? String(error) } })}\n`)
        }
      }
    })
    const close = () => {
      if (closed) return
      closed = true
      stdin.end()
      stdout.end()
      resolveDone()
    }
    return { stdin, stdout, done, close, waitForClose: () => done }
  }
  return { createChannel, calls }
}

const MAIL_GRANT = { id: 'a'.repeat(64), name: 'Mail', executablePath: '/Applications/Mail.app/Contents/MacOS/Mail' }
const SAFARI_GRANT = { id: 'c'.repeat(64), name: 'Safari', executablePath: '/Applications/Safari.app/Contents/MacOS/Safari' }

async function setupCuaHarness(options: {
  readonly memoryEngine?: FakeMemoryEngine | undefined
  readonly residentId?: string | undefined
  readonly withAttachments?: boolean | undefined
  readonly nativeHandler?: ((call: RecordedNativeCall) => JsonValue) | undefined
} = {}) {
  const ctx = new Context()
  const persistDir = await mkdtemp(join(tmpdir(), 'orsus-cua-mm5-skills-'))
  const attachmentRoot = options.withAttachments ? await mkdtemp(join(tmpdir(), 'orsus-cua-mm5-att-')) : undefined
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(persistDir, { recursive: true, force: true })
    if (attachmentRoot !== undefined) await rm(attachmentRoot, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(Subprocess, [])
  await ctx.plugin(UserQuestions)
  if (attachmentRoot !== undefined) {
    ctx.llm.registerAdapter(['fixture'], new ImageFixtureAdapter())
    await ctx.plugin(LocalAttachmentStore, { orsusHome: attachmentRoot })
  }
  if (options.residentId !== undefined) {
    ctx.provide('residentBindings' as never, {
      boundResidentId: () => options.residentId,
    } as never)
  }
  if (options.memoryEngine !== undefined) {
    ctx.provide('memoryEngine' as never, options.memoryEngine as never)
  }

  const png = await sharp({
    create: { width: 80, height: 60, channels: 4, background: { r: 20, g: 30, b: 40, alpha: 1 } },
  }).png().toBuffer()

  const defaultHandler = (call: RecordedNativeCall): JsonValue => {
    switch (call.method) {
      case 'getApp':
        if (call.params['selector'] === 'Safari') {
          return {
            appHandle: 'app-safari',
            pid: 5151,
            name: 'Safari',
            bundleId: 'com.apple.Safari',
            authorization: { ...SAFARI_GRANT, persistable: true },
          }
        }
        return {
          appHandle: 'app-mail',
          pid: 4242,
          name: 'Mail',
          bundleId: 'com.apple.mail',
          authorization: { ...MAIL_GRANT, persistable: true },
        }
      case 'getState':
        return {
          appHandle: typeof call.params['appHandle'] === 'string' ? call.params['appHandle'] : 'app-mail',
          pid: call.params['appHandle'] === 'app-safari' ? 5151 : 4242,
          windowId: 10,
          focusedWindowId: 10,
          snapshotId: 'snap-1',
          tree: '[0] AXWindow "Compose" @0,0,800,600\n  [1] AXButton "Send" @100,200,80,32',
          windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Compose', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
          truncated: false,
        }
      case 'screenshot':
        return {
          mimeType: 'image/png',
          data: png.toString('base64'),
          pixelWidth: 80,
          pixelHeight: 60,
          windowId: 10,
          scaleFactor: 2,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          coordinateSpace: 'window-points',
        }
      default:
        return { dispatched: true, verified: false }
    }
  }

  const fake = createFakeChannel(options.nativeHandler ?? defaultHandler)
  installCua(ctx, CuaConfig({ allowedApps: [MAIL_GRANT, SAFARI_GRANT] }), {
    helperPath: '/fixture/orsus-cua-native',
    createChannel: fake.createChannel,
    guidance: 'fixture guidance',
    description: 'fixture description',
    scope: 'host',
  })
  const handle = await ctx.agents.create({
    sessionId: SessionId('mm5-cua-session'),
    agentOptions: { provider: 'fixture', model: 'vision' },
  })
  const agent = handle.agent
  let callIndex = 0
  const execTool = (name: string, args: Record<string, unknown>) => ctx.tools.execute({
    agent,
    signal: new AbortController().signal,
    callId: ToolCallId(`mm5-call-${++callIndex}`),
    name,
    arguments: args,
  })
  return { ctx, agent, fake, persistDir, execTool }
}

describe('MM-5 CUA procedural integration, guarded replay, and memoryEngine feedback', () => {
  it('compiles an unbound Agent’s active routine for review in its session only', async () => {
    const engine = new FakeMemoryEngine()
    const h = await setupCuaHarness({ memoryEngine: engine })
    const other = (await h.ctx.agents.create({
      sessionId: SessionId('other-session'),
      agentOptions: { provider: 'fixture', model: 'vision' },
    })).agent
    const signal = new AbortController().signal
    await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })
    await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })
    await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'hello' } })
    expect(await h.ctx.cuaSkillStore.compileRoutine(other, null, signal)).toMatchObject({ stepCount: 0 })
    expect(engine.rows).toHaveLength(0)
    expect(await h.ctx.cuaSkillStore.compileRoutine(h.agent, 'Draft Mail', signal)).toEqual({
      skillName: 'draft-mail', stepCount: 1, pendingReview: true,
    })
    expect(engine.rows[0]?.scope).toEqual({ layer: 'session', id: h.agent.id })
    expect(await h.ctx.cuaSkillStore.compileRoutine(h.agent, null, signal)).toMatchObject({ stepCount: 0 })
    expect(engine.rows).toHaveLength(1)
  })

  it('replays both recorded scroll deltas after memory approval', async () => {
    const engine = new FakeMemoryEngine()
    const h = await setupCuaHarness({ memoryEngine: engine, withAttachments: true })
    await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })
    const target = { appHandle: 'app-mail', windowId: 10 }
    await h.execTool('cua', { method: 'getState', params: target })
    await h.execTool('cua', { method: 'screenshot', params: target })
    const params = { ...target, x: 8, y: 8, deltaLinesX: -2, deltaLinesY: 5 }
    const scroll = await h.execTool('cua', { method: 'scroll', params })
    expect(scroll.isError, JSON.stringify(scroll.content)).toBe(false)
    const saved = await h.execTool('cua_compile_skill', { skillName: 'scroll-message', persistDir: h.persistDir })
    const procedureId = (saved.value as { procedureId: string }).procedureId
    await engine.approveProcedureInEngine(procedureId)
    const replay = await h.execTool('cua_replay_skill', { skillName: procedureId })
    expect(replay.value).toMatchObject({ ok: true, outcomeRecorded: true })
    const calls = h.fake.calls.filter(call => call.method === 'scroll')
    expect(calls).toHaveLength(2)
    expect(calls[1]?.params).toEqual(calls[0]?.params)
  })

  it('gracefully no-ops memory ingestion and recall when ctx.memoryEngine is absent', async () => {
    const h = await setupCuaHarness()
    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'hello' } })).isError).toBe(false)

    const compiled = await h.execTool('cua_compile_skill', {
      skillName: 'mail-draft-local',
      persistDir: h.persistDir,
    })
    expect(compiled.isError, JSON.stringify(compiled.content)).toBe(false)
    expect(compiled.value).toMatchObject({
      name: 'mail-draft-local',
      ingestedInMemory: false,
      environmentFingerprint: {
        os: process.platform,
        arch: process.arch,
        appBundleId: 'com.apple.mail',
        appName: 'Mail',
      },
    })

    const recalled = await recallCuaSkillsFromMemory(h.ctx, {
      residentId: String(h.agent.id),
      query: 'mail-draft-local',
      currentFingerprint: buildCuaEnvironmentFingerprint({ appBundleId: 'com.apple.mail', appName: 'Mail' }),
    })
    expect(recalled).toEqual([])

    const replayed = await h.execTool('cua_replay_skill', { skillName: 'mail-draft-local' })
    expect(replayed.isError, JSON.stringify(replayed.content)).toBe(false)
    h.ctx.provide('environmentBindings' as never, { current: () => ({ data: { isolation: 'container' } }) } as never)
    const callsBefore = h.fake.calls.length
    const blocked = await h.execTool('cua_replay_skill', { skillName: 'mail-draft-local' })
    expect(blocked.isError).toBe(true)
    expect(JSON.stringify(blocked.content)).toContain('COMPUTER_ENV_UNSUPPORTED')
    expect(h.fake.calls).toHaveLength(callsBefore)
    expect(replayed.value).toMatchObject({ ok: true, skillName: 'mail-draft-local', tokensUsed: 0 })
  })

  it('ingests compiled trajectory as an unapproved candidate with environmentFingerprint, blocks recall until approved, and refuses mismatched environments', async () => {
    const engine = new FakeMemoryEngine()
    const residentId = 'resident-mm5'
    const h = await setupCuaHarness({ memoryEngine: engine, residentId, withAttachments: true })

    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'screenshot', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'Hi Yuki' } })).isError).toBe(false)
    expect((await h.execTool('cua', {
      method: 'click',
      params: { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' },
    })).isError).toBe(false)

    const compiled = await h.execTool('cua_compile_skill', {
      skillName: 'send-mail-note',
      description: 'Type note and send in Mail',
      persistDir: h.persistDir,
    })
    expect(compiled.isError, JSON.stringify(compiled.content)).toBe(false)
    const compiledVal = compiled.value as {
      readonly procedureId: string
      readonly reviewState: string
      readonly ingestedInMemory: boolean
      readonly environmentFingerprint: Record<string, unknown>
    }
    expect(compiledVal.ingestedInMemory).toBe(true)
    expect(compiled.value).toMatchObject({ registeredInCatalog: false })
    expect(await readdir(h.persistDir)).toEqual([])
    expect(compiledVal.reviewState).toBe('candidate')
    expect(compiledVal.environmentFingerprint).toEqual({
      os: process.platform,
      arch: process.arch,
      appBundleId: 'com.apple.mail',
      appName: 'Mail',
      displayScale: 2,
    })

    const storedCandidate = engine.readLatestProcedurePayload(compiledVal.procedureId)
    expect(storedCandidate?.['reviewState']).toBe('candidate')
    expect(Array.isArray(storedCandidate?.['steps'])).toBe(true)
    expect((storedCandidate?.['steps'] as Array<Record<string, unknown>>)[1]?.['declaredIntent']).toBe('send')

    const matchingEnv = buildCuaEnvironmentFingerprint({
      appBundleId: 'com.apple.mail',
      appName: 'Mail',
      displayScale: 2,
    })
    // Candidate MUST NOT be recalled until approved!
    expect(await recallCuaSkillsFromMemory(h.ctx, {
      residentId,
      query: 'send-mail-note',
      currentFingerprint: matchingEnv,
    })).toEqual([])
    const callsAtCompile = h.fake.calls.length
    expect((await h.execTool('cua_replay_skill', { skillName: 'send-mail-note' })).isError).toBe(true)
    expect(h.fake.calls).toHaveLength(callsAtCompile)

    // Fresh CUA runtime cannot discover or replay an unapproved candidate from memoryEngine.
    const freshBeforeApprove = await setupCuaHarness({ memoryEngine: engine, residentId })
    expect((await freshBeforeApprove.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    const unapprovedReplay = await freshBeforeApprove.execTool('cua_replay_skill', { skillName: 'send-mail-note' })
    expect(unapprovedReplay.isError).toBe(true)
    expect(JSON.stringify(unapprovedReplay.content)).toContain('Unknown compiled CUA skill')

    // Approve in memoryEngine -> recall returns executable match on same platform/app and incompatible on wrong OS/app!
    await engine.approveProcedureInEngine(compiledVal.procedureId)

    const recalledMatching = await recallCuaSkillsFromMemory(h.ctx, {
      residentId,
      query: 'send-mail-note',
      currentFingerprint: matchingEnv,
    })
    expect(recalledMatching).toHaveLength(1)
    expect(recalledMatching[0]?.executable).toBe(true)
    expect(recalledMatching[0]?.compatibility.exactMatch).toBe(true)

    const wrongOsRecalled = await recallCuaSkillsFromMemory(h.ctx, {
      residentId,
      query: 'send-mail-note',
      currentFingerprint: buildCuaEnvironmentFingerprint({
        os: process.platform === 'linux' ? 'win32' : 'linux',
        arch: 'x64',
        appBundleId: 'com.apple.Safari',
        appName: 'Safari',
      }),
    })
    expect(wrongOsRecalled).toHaveLength(1)
    expect(wrongOsRecalled[0]?.executable).toBe(false)
    expect(wrongOsRecalled[0]?.compatibility.compatible).toBe(false)

    // Replaying in a fresh runtime against a mismatched app (Safari instead of Mail) refuses loudly with ZERO input dispatches!
    const freshMismatch = await setupCuaHarness({ memoryEngine: engine, residentId })
    expect((await freshMismatch.execTool('cua', { method: 'getApp', params: { selector: 'Safari' } })).isError).toBe(false)
    const callsBeforeMismatch = freshMismatch.fake.calls.length
    const mismatchedReplay = await freshMismatch.execTool('cua_replay_skill', {
      skillName: 'send-mail-note',
      appHandle: 'app-safari',
    })
    expect(mismatchedReplay.isError).toBe(true)
    expect(JSON.stringify(mismatchedReplay.content)).toContain('ENVIRONMENT_FINGERPRINT_MISMATCH')
    expect(freshMismatch.fake.calls.length).toBe(callsBeforeMismatch)

    // Replaying in a fresh runtime against matching Mail discovers the approved procedure, runs it, and records support!
    engine.searchWithEvidenceGaps.mockClear()
    const freshMatching = await setupCuaHarness({ memoryEngine: engine, residentId })
    expect((await freshMatching.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    const okReplay = await freshMatching.execTool('cua_replay_skill', { skillName: 'send-mail-note' })
    expect(okReplay.isError, JSON.stringify(okReplay.content)).toBe(false)
    expect(okReplay.value).toMatchObject({
      ok: true,
      stepsExecuted: 2,
      tokensUsed: 0,
      procedureId: compiledVal.procedureId,
      outcomeRecorded: true,
      supportCount: 1,
      counterexampleCount: 0,
      driftDetected: false,
    })
    expect(engine.readLatestProcedurePayload(compiledVal.procedureId)?.['supportCount']).toBe(1)
    expect(engine.searchWithEvidenceGaps).not.toHaveBeenCalled()
    const last = engine.rows.length - 1
    engine.rows[last] = { ...engine.rows[last]!, paused: true }
    const callsBeforePause = freshMatching.fake.calls.length
    expect((await freshMatching.execTool('cua_replay_skill', { skillName: compiledVal.procedureId })).isError).toBe(true)
    expect(freshMatching.fake.calls).toHaveLength(callsBeforePause)
  }, 20_000)

  it('enforces cua/before-action on every replayed step (refusal halts immediately with 0 retries and 0 driver dispatches, approval gates ask, and L2 fallback keeps target metadata)', async () => {
    const engine = new FakeMemoryEngine()
    const residentId = 'resident-guard'
    const h = await setupCuaHarness({ memoryEngine: engine, residentId })

    // Record a 2-step trajectory: typeText + click "Send" with intent: 'send'.
    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'Ship it' } })).isError).toBe(false)
    expect((await h.execTool('cua', {
      method: 'click',
      params: { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' },
    })).isError).toBe(false)

    const compiled = await h.execTool('cua_compile_skill', {
      skillName: 'guarded-send',
      maxRetries: 3,
      persistDir: h.persistDir,
    })
    expect(compiled.isError).toBe(false)
    const procedureId = (compiled.value as { readonly procedureId: string }).procedureId
    await engine.approveProcedureInEngine(procedureId)

    // 1. Refuse step 1 via cua/before-action: step 0 executes once, step 1 MUST halt immediately with 0 retries & 0 native click calls!
    const guardObserved: CuaBeforeAction[] = []
    let guardMode: 'refuse' | 'ask' = 'refuse'
    h.ctx.on('cua/before-action', async (action, next): Promise<CuaBeforeActionResult> => {
      guardObserved.push(action)
      if (action.action === 'click' && action.declaredIntent === 'send') {
        if (guardMode === 'refuse') {
          return { kind: 'refuse', code: 'NEVER_OPERATE_SEND', message: 'Sending blocked by policy' }
        }
        return { kind: 'ask', approval: { reason: 'Confirm sending Mail message', riskLevel: 'high' } }
      }
      return next()
    })

    const clickCallsBeforeRefuse = h.fake.calls.filter(c => c.method === 'click').length
    const refusedReplay = await h.execTool('cua_replay_skill', { skillName: 'guarded-send' })
    expect(refusedReplay.isError).toBe(true)
    expect(JSON.stringify(refusedReplay.content)).toContain('NEVER_OPERATE_SEND')
    // Guard saw step 0 (typeText) and step 1 (click) ONCE each — NO retries on refused step!
    expect(guardObserved.map(a => a.action)).toEqual(['typeText', 'click'])
    expect(guardObserved[1]).toMatchObject({
      action: 'click',
      declaredIntent: 'send',
      residentId,
      target: {
        role: 'button',
        title: 'Send',
        app: { bundleId: 'com.apple.mail', name: 'Mail' },
      },
    })
    // Driver MUST NOT receive the refused click!
    expect(h.fake.calls.filter(c => c.method === 'click').length).toBe(clickCallsBeforeRefuse)
    // Counterexample MUST be recorded in memoryEngine!
    const afterRefusePayload = engine.readLatestProcedurePayload(procedureId)
    expect(afterRefusePayload?.['counterexampleCount']).toBe(1)
    expect((afterRefusePayload?.['counterexamples'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      failedStepIndex: 1,
      haltedByGuard: true,
      guardCode: 'NEVER_OPERATE_SEND',
    })

    // 2. Ask mode with no approval service fails closed (0 retries, 0 clicks) and records 2nd counterexample (drift eligible!).
    guardMode = 'ask'
    guardObserved.length = 0
    const unavailableReplay = await h.execTool('cua_replay_skill', { skillName: 'guarded-send' })
    expect(unavailableReplay.isError).toBe(true)
    expect(JSON.stringify(unavailableReplay.content)).toContain('APPROVAL_UNAVAILABLE')
    expect(guardObserved.map(a => a.action)).toEqual(['typeText', 'click'])
    expect(h.fake.calls.filter(c => c.method === 'click').length).toBe(clickCallsBeforeRefuse)
    expect(engine.readLatestProcedurePayload(procedureId)?.['counterexampleCount']).toBe(2)

    // 3. Mount approval service: 'rejected' halts without dispatch; 'allowed-once' executes and records support!
    const requestApproval = vi.fn<(req: Record<string, unknown>) => Promise<string>>()
    h.ctx.provide('approval' as never, { request: requestApproval } as never)

    requestApproval.mockResolvedValueOnce('rejected')
    guardObserved.length = 0
    const deniedReplay = await h.execTool('cua_replay_skill', { skillName: 'guarded-send' })
    expect(deniedReplay.isError).toBe(true)
    expect(JSON.stringify(deniedReplay.content)).toContain('APPROVAL_DENIED')
    expect(guardObserved.map(a => a.action)).toEqual(['typeText', 'click'])
    expect(requestApproval).toHaveBeenCalledTimes(1)
    expect(h.fake.calls.filter(c => c.method === 'click').length).toBe(clickCallsBeforeRefuse)

    requestApproval.mockResolvedValueOnce('allowed-once')
    guardObserved.length = 0
    const approvedReplay = await h.execTool('cua_replay_skill', { skillName: 'guarded-send' })
    expect(approvedReplay.isError, JSON.stringify(approvedReplay.content)).toBe(false)
    expect(h.fake.calls.filter(c => c.method === 'click').length).toBe(clickCallsBeforeRefuse + 1)
    expect(approvedReplay.value).toMatchObject({
      ok: true,
      procedureId,
      outcomeRecorded: true,
      supportCount: 1,
      counterexampleCount: 3,
      driftDetected: true,
      demotionEligible: true,
    })
  })

  it('preserves semantic target metadata and declaredIntent through L2 coordinate fallback so guard checks remain effective', async () => {
    const engine = new FakeMemoryEngine()
    const residentId = 'resident-l2-guard'
    const png = await sharp({
      create: { width: 800, height: 600, channels: 4, background: { r: 15, g: 25, b: 35, alpha: 1 } },
    }).png().toBuffer()
    let omitSendButton = false
    const h = await setupCuaHarness({
      memoryEngine: engine,
      residentId,
      withAttachments: true,
      nativeHandler: (call) => {
        if (call.method === 'getApp') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            name: 'Mail',
            bundleId: 'com.apple.mail',
            authorization: { ...MAIL_GRANT, persistable: true },
          }
        }
        if (call.method === 'screenshot') {
          return {
            mimeType: 'image/png',
            data: png.toString('base64'),
            pixelWidth: 800,
            pixelHeight: 600,
            windowId: 10,
            scaleFactor: 1,
            bounds: { x: 0, y: 0, width: 800, height: 600 },
            coordinateSpace: 'window-points',
          }
        }
        if (call.method === 'getState') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            windowId: 10,
            focusedWindowId: 10,
            snapshotId: omitSendButton ? 'snap-2' : 'snap-1',
            tree: omitSendButton
              ? '[0] AXWindow "Compose" @0,0,800,600'
              : '[0] AXWindow "Compose" @0,0,800,600\n  [1] AXButton "Send" @100,200,80,32',
            windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Compose', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
            truncated: false,
          }
        }
        return { dispatched: true, verified: false }
      },
    })

    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'screenshot', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', {
      method: 'click',
      params: { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1, intent: 'send' },
    })).isError).toBe(false)

    const compiled = await h.execTool('cua_compile_skill', {
      skillName: 'fallback-send',
      maxRetries: 2,
      persistDir: h.persistDir,
    })
    expect(compiled.isError).toBe(false)
    await engine.approveProcedureInEngine((compiled.value as { readonly procedureId: string }).procedureId)

    // Remove the AX button from subsequent snapshots so L1 throws STALE_SNAPSHOT and escalates to L2 coords!
    omitSendButton = true
    const observed: CuaBeforeAction[] = []
    h.ctx.on('cua/before-action', async (action, next): Promise<CuaBeforeActionResult> => {
      observed.push(action)
      if (action.target.title === 'Send' && action.declaredIntent === 'send') {
        return { kind: 'refuse', code: 'L2_GUARD_CAUGHT_SEND', message: 'Send blocked on L2 fallback' }
      }
      return next()
    })

    const clicksBefore = h.fake.calls.filter(c => c.method === 'click').length
    const res = await h.execTool('cua_replay_skill', { skillName: 'fallback-send' })
    expect(res.isError).toBe(true)
    expect(JSON.stringify(res.content)).toContain('L2_GUARD_CAUGHT_SEND')
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({
      action: 'click',
      declaredIntent: 'send',
      target: { role: 'button', title: 'Send' },
    })
    expect(h.fake.calls.filter(c => c.method === 'click').length).toBe(clicksBefore)
  })

  it('records repeated non-guard UI drift failures as counterexamples and surfaces driftDetected and demotionEligible', async () => {
    const engine = new FakeMemoryEngine()
    const residentId = 'resident-drift'
    let failClick = false
    const h = await setupCuaHarness({
      memoryEngine: engine,
      residentId,
      nativeHandler: (call) => {
        if (call.method === 'getApp') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            name: 'Mail',
            bundleId: 'com.apple.mail',
            authorization: { ...MAIL_GRANT, persistable: true },
          }
        }
        if (call.method === 'getState') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            windowId: 10,
            focusedWindowId: 10,
            snapshotId: 'snap-1',
            tree: failClick
              ? '[0] AXWindow "Compose" @0,0,800,600'
              : '[0] AXWindow "Compose" @0,0,800,600\n  [1] AXButton "Send" @100,200,80,32',
            windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Compose', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true }],
            truncated: false,
          }
        }
        return { dispatched: true, verified: false }
      },
    })

    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', {
      method: 'click',
      params: { appHandle: 'app-mail', snapshotId: 'snap-1', elementIndex: 1 },
    })).isError).toBe(false)

    const compiled = await h.execTool('cua_compile_skill', {
      skillName: 'drift-check-skill',
      maxRetries: 1,
      persistDir: h.persistDir,
    })
    expect(compiled.isError).toBe(false)
    const procedureId = (compiled.value as { readonly procedureId: string }).procedureId
    await engine.approveProcedureInEngine(procedureId)

    // Cause UI drift: button disappears and no screenshot exists for fallback coords.
    failClick = true
    const firstDrift = await h.execTool('cua_replay_skill', { skillName: 'drift-check-skill' })
    expect(firstDrift.isError).toBe(false)
    expect(firstDrift.value).toMatchObject({
      ok: false,
      procedureId,
      outcomeRecorded: true,
      counterexampleCount: 1,
      driftDetected: false,
      demotionEligible: false,
    })

    const secondDrift = await h.execTool('cua_replay_skill', { skillName: 'drift-check-skill' })
    expect(secondDrift.isError).toBe(false)
    expect(secondDrift.value).toMatchObject({
      ok: false,
      procedureId,
      outcomeRecorded: true,
      counterexampleCount: 2,
      driftDetected: true,
      demotionEligible: true,
    })
  })

  it('Q02-05: forwards focused secure-field state, rawRole, and axIdentifier on direct typeText/paste and omits unverified focus', async () => {
    let tree = '[0] AXWindow "Sign In" @0,0,400,300\n  [1] AXSecureTextField "Password" id:login-password {focused} @20,80,200,28'
    const observed: CuaBeforeAction[] = []
    const h = await setupCuaHarness({
      nativeHandler: (call) => {
        if (call.method === 'getApp') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            name: 'Mail',
            bundleId: 'com.apple.mail',
            authorization: { ...MAIL_GRANT, persistable: true },
          }
        }
        if (call.method === 'getState') {
          return {
            appHandle: 'app-mail',
            pid: 4242,
            windowId: 10,
            focusedWindowId: 10,
            snapshotId: 'snap-focus',
            tree,
            windows: [{ windowId: 10, pid: 4242, appName: 'Mail', title: 'Sign In', bounds: { x: 0, y: 0, width: 400, height: 300 }, isOnScreen: true, onCurrentSpace: true }],
            truncated: false,
          }
        }
        return { dispatched: true, verified: false }
      },
    })
    h.ctx.on('cua/before-action', async (action, next): Promise<CuaBeforeActionResult> => {
      observed.push(action)
      return next()
    })

    expect((await h.execTool('cua', { method: 'getApp', params: { selector: 'Mail' } })).isError).toBe(false)
    // Direct typeText before any getState omits role/axIdentifier/isSecureField so the guard fails closed.
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'abc' } })).isError).toBe(false)
    expect(observed[0]?.target.role).toBeUndefined()
    expect(observed[0]?.target.axIdentifier).toBeUndefined()
    expect(observed[0]?.target.isSecureField).toBeUndefined()

    // Focused AXSecureTextField forwards rawRole, axIdentifier, and isSecureField: true for both typeText and paste.
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'secret' } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'paste', params: { appHandle: 'app-mail', text: 'secret' } })).isError).toBe(false)
    expect(observed[1]?.target).toMatchObject({ role: 'AXSecureTextField', axIdentifier: 'login-password', isSecureField: true })
    expect(observed[2]?.target).toMatchObject({ role: 'AXSecureTextField', axIdentifier: 'login-password', isSecureField: true })

    // Focused normal AXTextField reports non-secure metadata.
    tree = '[0] AXWindow "Compose" @0,0,400,300\n  [1] AXTextField "Subject" id:subject-line {focused} @20,80,200,28'
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'Hello' } })).isError).toBe(false)
    expect(observed[3]?.target).toMatchObject({ role: 'AXTextField', axIdentifier: 'subject-line', isSecureField: false })

    // Stale cached routine focus after mutating input (no fresh getState) omits focus metadata so guard fails closed.
    expect((await h.execTool('cua', { method: 'typeText', params: { appHandle: 'app-mail', text: 'World' } })).isError).toBe(false)
    expect(observed[4]?.target.role).toBeUndefined()
    expect(observed[4]?.target.axIdentifier).toBeUndefined()
    expect(observed[4]?.target.isSecureField).toBeUndefined()

    // Focused Swift AXTextFormatter subrole=AXSecureTextField line sets isSecureField: true and axIdentifier.
    tree = '- [0] AXWindow "Vault" bounds=[0,0,400,300]\n  - [1] AXTextField subrole=AXSecureTextField focused valueWritable=true selectionWritable=true "PIN" value="" id="vault-pin"'
    expect((await h.execTool('cua', { method: 'getState', params: { appHandle: 'app-mail', windowId: 10 } })).isError).toBe(false)
    expect((await h.execTool('cua', { method: 'paste', params: { appHandle: 'app-mail', text: '1234' } })).isError).toBe(false)
    expect(observed[5]?.target).toMatchObject({ role: 'AXTextField', axIdentifier: 'vault-pin', isSecureField: true })
  })
})
