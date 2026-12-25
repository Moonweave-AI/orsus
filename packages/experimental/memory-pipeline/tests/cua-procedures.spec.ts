/**
 * Tests for MM-5 CUA procedural learning, review lifecycle, environment-aware recall,
 * replay support/counterexample feedback, and `forgetWithClosure` purge backed by
 * `OrsusMemoryEnginePlugin` (`ctx.memoryEngine`).
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import {
  CuaTraceRecorder,
  compileTraceToSkill,
  ingestCompiledSkillCandidate,
  recallCuaSkillsFromMemory,
  reconstructCompiledSkillFromProcedure,
  recordCompiledSkillReplayOutcome,
} from '@moonweaveai/orsus-cua'
import { ResidentId, type OrsusMemoryEngineService } from '@moonweaveai/orsus-experimental-memory'
import * as ScreenSession from '@moonweaveai/orsus-experimental-screen-session'
import SessionStore from '@moonweaveai/orsus-session'
import { describe, expect, it, onTestFinished } from 'vitest'
import { OrsusMemoryEnginePlugin } from '../src/cordis-bridge.ts'
import {
  approveCuaProcedure,
  evaluateCuaEnvironmentCompatibility,
  forgetCuaProcedure,
  getCuaProcedure,
  ingestCuaProcedureCandidate,
  listCuaProcedures,
  recallCuaProcedures,
  recordCuaProcedureOutcome,
  rejectCuaProcedure,
  supersedeCuaProcedure,
  type CuaEnvironmentFingerprint,
  type CuaProcedureCandidate,
} from '../src/cua-procedures.ts'

const MAC_MAIL_ENV: CuaEnvironmentFingerprint = {
  os: 'darwin',
  arch: 'arm64',
  appBundleId: 'com.apple.mail',
  appName: 'Mail',
  appVersion: '16.0',
  displayScale: 2,
}

function makeCandidate(overrides: Partial<CuaProcedureCandidate> = {}): CuaProcedureCandidate {
  return {
    skillName: 'export-deck-and-email',
    title: 'Export Keynote deck and email to Yuki',
    description: 'Attach the exported PDF deck in Apple Mail and send to Yuki.',
    preconditionSummary: 'Apple Mail compose window is open with PDF exported on macOS arm64.',
    environmentFingerprint: MAC_MAIL_ENV,
    steps: [
      {
        index: 0,
        action: 'setValue',
        intent: 'Enter recipient address',
        tier: 'L1',
        semanticAnchor: { shortId: 'inp_to', role: 'textbox', name: 'To' },
        inputValue: 'yuki@example.com',
        parameterName: 'recipient',
        postAssertion: { requireStateChange: true },
      },
      {
        index: 1,
        action: 'click',
        intent: 'Click Send button',
        tier: 'L1',
        semanticAnchor: { shortId: 'btn_send', role: 'button', name: 'Send' },
        fallbackCoords: [140, 216],
        declaredIntent: 'send',
        postAssertion: { expectedNodeName: 'Sent' },
      },
    ],
    source: {
      sessionId: 'sess-cua-mm5',
      turnSeq: 4,
      traceId: 'trace-mail-01',
    },
    ...overrides,
  }
}

async function mountEngine(options: { readonly withLlm?: boolean } = {}): Promise<{
  readonly ctx: Context
  readonly engine: OrsusMemoryEngineService
  readonly dir: string
}> {
  const dir = mkdtempSync(join(tmpdir(), 'orsus-cua-proc-'))
  const dbPath = join(dir, 'agent-memory.sqlite')
  const ctx = new Context()
  if (options.withLlm === true) {
    ctx.provide('agentDefaultModel', {
      currentSelection: () => ({ provider: 'google', model: 'gemini-3-flash-preview' }),
    })
    ctx.provide('llm', {
      listProviders: () => [{ id: 'google', name: 'Google' }],
      listModels: () => [{ id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', provider: 'google' }],
      prepareCall: async (input: { readonly provider: string; readonly model: string }) => ({
        config: { provider: input.provider, model: input.model },
        async *stream(request: { readonly messages: readonly { readonly content: readonly { readonly text?: string }[] }[] }) {
          const first = request.messages[0]?.content[0]?.text ?? ''
          const reply = first.includes('resolve_query_time')
            ? { mode: 'longitudinal', start_utc: null, end_utc: null }
            : first.includes('assess_evidence_gap')
              ? { sufficient: true, gap_queries: [] }
              : { episodes: [], assertions: [] }
          yield { type: 'text-delta', text: JSON.stringify(reply) }
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 8 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    })
  }
  const fiber = ctx.plugin(OrsusMemoryEnginePlugin, {
    storageMode: 'embedded',
    path: dbPath,
    tenantId: 'mm5_cua_procedures_test',
  })
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  await fiber
  const engine = ctx.memoryEngine
  if (engine === undefined) throw new Error('Expected ctx.memoryEngine to be mounted')
  return { ctx, engine, dir }
}

describe('MM-5 CUA procedures in orsusMem (memory-pipeline)', () => {
  it('round-trips the CUA compiler through scoped Studio review, replay feedback and revocation', async () => {
    const { ctx, engine } = await mountEngine()
    const sessionId = 'mail-session'
    const residentId = ResidentId(`session:${sessionId}`)
    const scope = { layer: 'session' as const, id: sessionId }
    const recorder = new CuaTraceRecorder()
    const traceId = recorder.startTrace({ name: 'Mail draft', description: 'Enter a message' })
    recorder.recordStep(traceId, {
      preStateHash: 'before', postStateHash: 'after', action: 'typeText', intent: 'Enter message', tier: 'L0',
      semanticAnchor: { name: 'Body', role: 'textbox' }, inputValue: 'test draft', declaredIntent: 'none',
      postAssertion: { requireStateChange: true }, verified: true, latencyMs: 3,
    })
    const trace = recorder.finishTrace(traceId)
    const skill = compileTraceToSkill(trace)
    const saved = await ingestCompiledSkillCandidate(ctx, {
      residentId, scope, sessionId, skill, trace, environmentFingerprint: MAC_MAIL_ENV,
    })
    if (!saved.ingested) throw new Error('The mounted engine did not accept a CUA candidate')
    const { procedureId } = saved.record
    const review = { scope, verifierId: 'reviewer', procedureId }
    const recall = { residentId, scopes: [scope], currentFingerprint: MAC_MAIL_ENV, query: skill.name, exact: true }
    expect(await engine.listProceduralSkills(residentId, [scope])).toMatchObject([{
      procedureId, validationStatus: 'candidate', steps: ['Enter message'],
    }])
    expect(await recallCuaSkillsFromMemory(ctx, recall)).toEqual([])
    await engine.reviewProceduralSkill(residentId, { ...review, decision: 'approve' })
    const [active] = await recallCuaSkillsFromMemory(ctx, recall)
    expect(active?.procedure.procedureId).toBe(procedureId)
    expect(reconstructCompiledSkillFromProcedure(active!.procedure).parameters).toEqual(skill.parameters)
    expect(await recallCuaSkillsFromMemory(ctx, { ...recall, query: procedureId })).toHaveLength(1)
    const outcome = {
      residentId, scopes: [scope], procedureId,
      outcome: { sessionId, succeeded: true, environmentFingerprint: MAC_MAIL_ENV },
    }
    await expect(recordCompiledSkillReplayOutcome(ctx, outcome)).resolves.toMatchObject({ recorded: true })
    expect(await engine.listProceduralSkills(residentId, [scope])).toMatchObject([{ supportRunsCount: 1 }])
    await engine.reviewProceduralSkill(residentId, { ...review, decision: 'deprecate' })
    expect(await recallCuaSkillsFromMemory(ctx, recall)).toEqual([])
    expect(await recordCompiledSkillReplayOutcome(ctx, outcome)).toEqual({ recorded: false })
    await engine.reviewProceduralSkill(residentId, { ...review, decision: 'delete' })
    expect(await engine.listProceduralSkills(residentId, [scope])).toEqual([])
  })

  it('keeps the screen settings slot readable across edits and clears it independently of other pinned facts', async () => {
    const { ctx } = await mountEngine()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ScreenSession, ScreenSession.Config({ preferences: { maxFacts: 1 } }))
    const slot = { key: 'computer-use-settings' }
    const initial = await ctx.screenSession.addPreference('Use the left monitor', slot)
    const other = await ctx.screenSession.addPreference('Keep the window open', { key: 'browser' })
    expect(await ctx.screenSession.listPreferences(slot)).toMatchObject([{ factId: initial.factId }])
    const { preference } = await ctx.screenSession.updatePreference(initial.factId, 'Use the right monitor', slot)
    expect(await ctx.screenSession.listPreferences(slot)).toMatchObject([{
      factId: preference.factId, statement: 'Use the right monitor', pinned: true,
    }])
    await ctx.screenSession.removePreference(preference.factId, slot)
    expect(await ctx.screenSession.listPreferences(slot)).toEqual([])
    expect(await ctx.screenSession.listPreferences()).toMatchObject([{ factId: other.factId }])
  })

  it('lists, reviews, retires and forgets a learned procedure through the same scoped service used by Studio', async () => {
    const { engine } = await mountEngine()
    const resident = ResidentId('resident-studio')
    const owner = ResidentId('space:studio')
    const candidate = await ingestCuaProcedureCandidate(engine, makeCandidate(), { resident })
    const { procedureId, scope } = candidate
    const review = { procedureId, verifierId: 'human-reviewer', scope }
    expect(await engine.listProceduralSkills(owner)).toEqual([])
    expect(await engine.listProceduralSkills(owner, [])).toEqual([])
    const candidates = await engine.listProceduralSkills(owner, [scope])
    expect(candidates[0]?.environmentFingerprint).toContain('com.apple.mail')
    expect(candidates).toMatchObject([{
      procedureId,
      scope,
      backedByCuaFact: true,
      validationStatus: 'candidate',
      goalType: 'export-deck-and-email',
      steps: ['Enter recipient address', 'Click Send button'],
    }])
    await expect(engine.reviewProceduralSkill(owner, {
      ...review, scope: { layer: 'agent', id: 'someone-else' }, decision: 'approve',
    })).rejects.toMatchObject({ code: 'MEMORY_PROCEDURE_NOT_FOUND' })
    await expect(engine.reviewProceduralSkill(owner, { ...review, decision: 'approve' }))
      .resolves.toMatchObject({ procedureId, validationStatus: 'in_use' })
    expect(await getCuaProcedure(engine, resident, procedureId)).toMatchObject({
      reviewState: 'approved', trust: 'verified', reviewedBy: 'human-reviewer',
    })
    await recordCuaProcedureOutcome(engine, resident, procedureId, {
      succeeded: true, environmentFingerprint: MAC_MAIL_ENV,
    })
    expect(await engine.listProceduralSkills(owner, [scope])).toMatchObject([{
      procedureId, validationStatus: 'in_use', supportRunsCount: 1, validatedByPrincipalId: 'human-reviewer',
    }])
    await engine.reviewProceduralSkill(owner, { ...review, decision: 'deprecate' })
    expect(await engine.listProceduralSkills(owner, [scope])).toMatchObject([{ procedureId, validationStatus: 'deprecated' }])
    expect(await recallCuaProcedures(engine, 'export-deck-and-email', MAC_MAIL_ENV, { resident })).toEqual([])
    const deleted = await engine.reviewProceduralSkill(owner, { ...review, decision: 'delete' })
    expect(deleted.deletionReceipt?.purgedFactsCount).toBeGreaterThan(0)
    expect(await engine.listProceduralSkills(owner, [scope])).toEqual([])
  })

  it('ingests compiled trajectories as unapproved candidates carrying environmentFingerprint and excludes them from recall until approved', async () => {
    const { engine } = await mountEngine()
    const resident = ResidentId('resident-cua-1')

    const candidate = await ingestCuaProcedureCandidate(engine, makeCandidate(), { resident })
    expect(candidate.reviewState).toBe('candidate')
    expect(candidate.trust).toBe('internal')
    expect(candidate.environmentFingerprint).toEqual(MAC_MAIL_ENV)
    expect(candidate.steps).toHaveLength(2)
    expect(candidate.steps[1]?.declaredIntent).toBe('send')
    expect(candidate.preconditionSummary).toContain('Apple Mail')
    expect(candidate.source).toEqual({ sessionId: 'sess-cua-mm5', turnSeq: 4, traceId: 'trace-mail-01' })
    expect(candidate.supportCount).toBe(0)
    expect(candidate.counterexampleCount).toBe(0)

    const listedCandidates = await listCuaProcedures(engine, resident, { states: ['candidate'] })
    expect(listedCandidates).toHaveLength(1)
    expect(listedCandidates[0]?.procedureId).toBe(candidate.procedureId)

    // Candidate MUST NOT be recalled for execution before explicit human/verifier approval.
    const recalledBeforeApproval = await recallCuaProcedures(engine, 'email deck to Yuki', MAC_MAIL_ENV, {
      resident,
    })
    expect(recalledBeforeApproval).toEqual([])

    const approved = await approveCuaProcedure(engine, resident, candidate.procedureId, {
      reviewerId: 'human-reviewer',
      reason: 'Verified steps and Mail recipient parameter',
    })
    expect(approved.reviewState).toBe('approved')
    expect(approved.trust).toBe('verified')
    expect(approved.reviewedBy).toBe('human-reviewer')
    expect(approved.factId).not.toBe(candidate.factId)
    expect(approved.factLineageIds).toContain(candidate.factId)
    expect(approved.factLineageIds).toContain(approved.factId)

    const recalledAfterApproval = await recallCuaProcedures(engine, 'email deck to Yuki', MAC_MAIL_ENV, {
      resident,
    })
    expect(recalledAfterApproval).toHaveLength(1)
    expect(recalledAfterApproval[0]).toMatchObject({
      executable: true,
      driftWarning: false,
      compatibility: {
        compatible: true,
        exactMatch: true,
        differences: [],
      },
      procedure: {
        procedureId: candidate.procedureId,
        reviewState: 'approved',
        trust: 'verified',
      },
    })
  })

  it('surfaces OS, architecture, app, version, and displayScale mismatches explicitly on recall and respects onlyCompatible', async () => {
    const { engine } = await mountEngine()
    const resident = ResidentId('resident-cua-env')

    const candidate = await ingestCuaProcedureCandidate(engine, makeCandidate(), { resident })
    await approveCuaProcedure(engine, resident, candidate.procedureId, { reviewerId: 'reviewer-1' })

    // Cross-OS + cross-arch + cross-app mismatch MUST be surfaced as incompatible and executable: false.
    const linuxEnv: CuaEnvironmentFingerprint = {
      os: 'linux',
      arch: 'x64',
      appBundleId: 'org.mozilla.thunderbird',
      appName: 'Thunderbird',
      displayScale: 1,
    }
    const mismatchedRecall = await recallCuaProcedures(engine, 'export-deck-and-email', linuxEnv, { resident })
    expect(mismatchedRecall).toHaveLength(1)
    expect(mismatchedRecall[0]?.executable).toBe(false)
    expect(mismatchedRecall[0]?.compatibility.compatible).toBe(false)
    const mismatchFields = mismatchedRecall[0]?.compatibility.differences.map(d => d.field) ?? []
    expect(mismatchFields).toEqual(expect.arrayContaining(['os', 'arch', 'appBundleId', 'appName', 'displayScale']))
    expect(
      mismatchedRecall[0]?.compatibility.differences.filter(d => d.severity === 'incompatible').map(d => d.field),
    ).toEqual(expect.arrayContaining(['os', 'arch', 'appBundleId', 'appName']))

    // onlyCompatible: true filters out mismatched platform procedures completely.
    const onlyCompatible = await recallCuaProcedures(engine, 'export-deck-and-email', linuxEnv, {
      resident,
      onlyCompatible: true,
    })
    expect(onlyCompatible).toEqual([])

    // Version and displayScale drift warn by default (compatible: true, exactMatch: false) and fail under strict flags.
    const driftedScaleEnv: CuaEnvironmentFingerprint = {
      ...MAC_MAIL_ENV,
      appVersion: '16.2',
      displayScale: 1,
    }
    const softCompat = evaluateCuaEnvironmentCompatibility(MAC_MAIL_ENV, driftedScaleEnv)
    expect(softCompat.compatible).toBe(true)
    expect(softCompat.exactMatch).toBe(false)
    expect(softCompat.differences.every(diff => diff.severity === 'warning')).toBe(true)

    const strictCompat = evaluateCuaEnvironmentCompatibility(MAC_MAIL_ENV, driftedScaleEnv, {
      strictAppVersion: true,
      strictDisplayScale: true,
    })
    expect(strictCompat.compatible).toBe(false)
    expect(strictCompat.differences.every(diff => diff.severity === 'incompatible')).toBe(true)
  })

  it('supports reject, supersede (ingesting replacement strictly as candidate), and forgetWithClosure with tombstone non-resurrection', async () => {
    const { engine } = await mountEngine()
    const resident = ResidentId('resident-cua-lifecycle')

    const first = await ingestCuaProcedureCandidate(engine, makeCandidate({ skillName: 'mail-send-v1' }), { resident })
    await approveCuaProcedure(engine, resident, first.procedureId, { reviewerId: 'alice' })

    // Supersede v1 with a new v2 candidate; v1 leaves recall and v2 stays unapproved until reviewed.
    const supersededRes = await supersedeCuaProcedure(engine, resident, first.procedureId, {
      reviewerId: 'alice',
      reason: 'Updated Send toolbar layout',
      replacement: makeCandidate({ skillName: 'mail-send-v2', title: 'Export deck v2' }),
    })
    expect(supersededRes.superseded.reviewState).toBe('superseded')
    expect(supersededRes.superseded.supersededByProcedureId).toBe(supersededRes.replacement?.procedureId)
    expect(supersededRes.replacement?.reviewState).toBe('candidate')
    expect(supersededRes.replacement?.trust).toBe('internal')

    expect(await recallCuaProcedures(engine, 'mail-send', MAC_MAIL_ENV, { resident })).toEqual([])

    // Reject v2 and verify it is excluded from recall.
    const v2Id = supersededRes.replacement?.procedureId
    if (v2Id === undefined) throw new Error('Expected replacement procedure')
    const rejected = await rejectCuaProcedure(engine, resident, v2Id, {
      reviewerId: 'alice',
      reason: 'Flaky selector',
    })
    expect(rejected.reviewState).toBe('rejected')
    expect(await recallCuaProcedures(engine, 'mail-send-v2', MAC_MAIL_ENV, { resident })).toEqual([])

    // Backup -> forgetWithClosure -> restoreBackup MUST NOT resurrect the forgotten procedure.
    const backup = await engine.createBackup?.()
    expect(backup?.ok).toBe(true)
    const forgotten = await forgetCuaProcedure(engine, resident, first.procedureId, {
      reason: 'Remove obsolete Mail procedure',
    })
    expect(forgotten.forgottenFactIds.length).toBeGreaterThanOrEqual(2)
    expect(forgotten.receipt.deletionEpoch).toBeGreaterThanOrEqual(1)
    expect(await getCuaProcedure(engine, resident, first.procedureId)).toBeUndefined()

    if (backup !== undefined) {
      const restored = await engine.restoreBackup?.({ backupPath: backup.backupPath, replayTombstones: true })
      expect(restored?.ok).toBe(true)
      expect(await getCuaProcedure(engine, resident, first.procedureId)).toBeUndefined()
    }
  }, 20_000)

  it('records structured replay support and counterexamples, surfacing drift/demotion eligibility and optional demoteOnDrift', async () => {
    const { engine } = await mountEngine()
    const resident = ResidentId('resident-cua-feedback')

    const candidate = await ingestCuaProcedureCandidate(engine, makeCandidate(), { resident })
    await approveCuaProcedure(engine, resident, candidate.procedureId, { reviewerId: 'alice' })

    const support = await recordCuaProcedureOutcome(engine, resident, candidate.procedureId, {
      succeeded: true,
      environmentFingerprint: MAC_MAIL_ENV,
      sessionId: 'sess-replay-1',
    })
    expect(support.procedure.supportCount).toBe(1)
    expect(support.procedure.counterexampleCount).toBe(0)
    expect(support.procedure.supportEvidence).toHaveLength(1)
    expect(support.driftDetected).toBe(false)
    expect(support.demotionEligible).toBe(false)
    expect(support.demoted).toBe(false)

    const firstFailure = await recordCuaProcedureOutcome(engine, resident, candidate.procedureId, {
      succeeded: false,
      failedStepIndex: 1,
      reason: 'Expected node named "Sent" was absent',
      environmentFingerprint: MAC_MAIL_ENV,
      sessionId: 'sess-replay-2',
    })
    expect(firstFailure.procedure.counterexampleCount).toBe(1)
    expect(firstFailure.procedure.counterexamples[0]).toMatchObject({
      failedStepIndex: 1,
      reason: 'Expected node named "Sent" was absent',
    })
    expect(firstFailure.driftDetected).toBe(false)
    expect(firstFailure.demotionEligible).toBe(false)

    // Second counterexample crosses the default threshold (2) and flags drift & demotion eligibility.
    const secondFailure = await recordCuaProcedureOutcome(engine, resident, candidate.procedureId, {
      succeeded: false,
      failedStepIndex: 1,
      reason: 'Toolbar button moved after Mail update',
      environmentFingerprint: { ...MAC_MAIL_ENV, appVersion: '16.1' },
      sessionId: 'sess-replay-3',
    })
    expect(secondFailure.procedure.counterexampleCount).toBe(2)
    expect(secondFailure.driftDetected).toBe(true)
    expect(secondFailure.demotionEligible).toBe(true)
    expect(secondFailure.demoted).toBe(false)
    expect(secondFailure.procedure.reviewState).toBe('approved')

    const recalledWithDrift = await recallCuaProcedures(engine, 'export-deck-and-email', MAC_MAIL_ENV, { resident })
    expect(recalledWithDrift[0]?.driftWarning).toBe(true)

    // Optional demoteOnDrift returns the drifting procedure to 'candidate' and removes it from active recall.
    const thirdFailure = await recordCuaProcedureOutcome(
      engine,
      resident,
      candidate.procedureId,
      {
        succeeded: false,
        failedStepIndex: 1,
        reason: 'Still failing after update',
        environmentFingerprint: { ...MAC_MAIL_ENV, appVersion: '16.1' },
      },
      { demoteOnDrift: true },
    )
    expect(thirdFailure.demoted).toBe(true)
    expect(thirdFailure.procedure.reviewState).toBe('candidate')
    expect(thirdFailure.procedure.trust).toBe('internal')
    expect(await recallCuaProcedures(engine, 'export-deck-and-email', MAC_MAIL_ENV, { resident })).toEqual([])
  })

  it('uses engine searchWithEvidenceGaps when an LLM is mounted and validates malformed inputs cleanly', async () => {
    const { engine } = await mountEngine({ withLlm: true })
    const resident = ResidentId('resident-cua-search')

    const candidate = await ingestCuaProcedureCandidate(engine, makeCandidate(), { resident })
    await approveCuaProcedure(engine, resident, candidate.procedureId, { reviewerId: 'alice' })

    const recalled = await recallCuaProcedures(engine, 'Apple Mail export PDF Yuki', MAC_MAIL_ENV, {
      resident,
      useEngineSearch: true,
    })
    expect(recalled).toHaveLength(1)
    expect(recalled[0]?.matchedByEngineSearch).toBe(true)
    expect(recalled[0]?.executable).toBe(true)

    await expect(
      ingestCuaProcedureCandidate(engine, makeCandidate({ steps: [] }), { resident }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      ingestCuaProcedureCandidate(
        engine,
        makeCandidate({ environmentFingerprint: { os: '', arch: 'arm64' } }),
        { resident },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    await expect(
      recordCuaProcedureOutcome(engine, resident, 'missing-proc-id', {
        succeeded: true,
        environmentFingerprint: MAC_MAIL_ENV,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
