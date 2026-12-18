/**
 * Optional `ctx.memoryEngine` integration for compiled CUA skills: reviewable candidate ingestion,
 * approved procedure discovery with environment fingerprint verification, and audited replay
 * support/counterexample feedback. Gracefully no-ops when `ctx.memoryEngine` is not mounted.
 * @module @moonweaveai/orsus-cua/procedure-memory
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { NativeError } from './native-client.ts'
import { CuaActionIntentSchema } from './protocol.ts'
import {
  compileTraceToSkill,
  type CompiledCuaSkill,
  type CuaTrace,
  type CuaTraceStep,
} from './skill-compiler.ts'
import type { CuaAppIdentity } from './types.ts'

const PROCEDURE_SCHEMA_VERSION = 'cua_procedure.v1' as const
const PROCEDURE_PREDICATE = 'cua_procedure_v1' as const
const PROCEDURE_ENTITY_PREFIX = 'cua_procedure:' as const
const PROCEDURE_TAG = 'cua-procedure' as const
const PROCEDURE_MARKER = '\n[cua_procedure.v1] '
const DEFAULT_DRIFT_COUNTEREXAMPLE_THRESHOLD = 2
const DEFAULT_QUERY_SCAN_LIMIT = 500

/**
 * Guard or approval failure raised by `enforceCuaBeforeAction`.
 * Subclasses {@link NativeError} so existing `NativeError` handlers remain compatible while
 * deterministic replay halts immediately without retrying or escalating fallback tiers.
 */
export class CuaBeforeActionError extends NativeError {
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(code, message, options)
    this.name = 'CuaBeforeActionError'
  }
}

/**
 * Narrow an unknown thrown value to {@link CuaBeforeActionError}.
 * @param error - caught exception from step execution.
 * @returns `true` when the error originated from `enforceCuaBeforeAction`.
 */
export function isCuaBeforeActionError(error: unknown): error is CuaBeforeActionError {
  return error instanceof CuaBeforeActionError
}

/** Normalized host and application environment fingerprint attached to a CUA procedure. */
export interface CuaEnvironmentFingerprint {
  /** Operating system platform identifier (`darwin`, `win32`, `linux`, etc.). */
  readonly os: string
  /** CPU architecture identifier (`arm64`, `x64`, etc.). */
  readonly arch: string
  /** Target application bundle identifier when operating on an application. */
  readonly appBundleId?: string | undefined
  /** Target application display name when known. */
  readonly appName?: string | undefined
  /** Target application version string when known. */
  readonly appVersion?: string | undefined
  /** Logical-to-physical display scale factor when observed. */
  readonly displayScale?: number | undefined
}

/** Review lifecycle state of a stored CUA procedure. */
export type CuaProcedureReviewState = 'candidate' | 'approved' | 'rejected' | 'superseded'

/** One structured replay outcome recorded back into `ctx.memoryEngine`. */
export interface CuaProcedureReplayOutcome {
  /** Whether every step of the deterministic replay succeeded. */
  readonly succeeded: boolean
  /** Zero-based failing or blocked step index when `succeeded === false`. */
  readonly failedStepIndex?: number | undefined
  /** Failure or guard refusal summary when `succeeded === false`. */
  readonly reason?: string | undefined
  /** Live environment fingerprint observed during replay. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Optional UTC ISO timestamp when replay finished. */
  readonly recordedAt?: string | undefined
  /** Optional session identifier executing the replay. */
  readonly sessionId?: string | undefined
  /** `true` when replay halted because `cua/before-action` refused or denied a step. */
  readonly haltedByGuard?: boolean | undefined
  /** Structured guard or approval code when `haltedByGuard === true`. */
  readonly guardCode?: string | undefined
}

/** One environment difference detected between a stored procedure and the live host/app. */
export interface CuaSkillEnvironmentDifference {
  /** Fingerprint field that disagreed. */
  readonly field: 'os' | 'arch' | 'appBundleId' | 'appName' | 'appVersion' | 'displayScale'
  /** `'incompatible'` prevents silent execution; `'warning'` flags non-fatal version or scale drift. */
  readonly severity: 'incompatible' | 'warning'
  /** Value recorded on the stored procedure. */
  readonly procedureValue: string | number | undefined
  /** Value observed on the live host or application. */
  readonly currentValue: string | number | undefined
  /** Actionable description of the mismatch. */
  readonly reason: string
}

/** Compatibility verdict between a procedure's recorded environment and the live environment. */
export interface CuaSkillEnvironmentCompatibility {
  /** `true` only when no `'incompatible'` differences exist. */
  readonly compatible: boolean
  /** `true` when every compared dimension matched with zero warnings or incompatibilities. */
  readonly exactMatch: boolean
  /** Detailed list of all detected differences. */
  readonly differences: readonly CuaSkillEnvironmentDifference[]
}

/** Persisted CUA procedure hydrated from `ctx.memoryEngine`. */
export interface CuaProcedureMemoryRecord {
  /** Stable logical procedure identifier. */
  readonly procedureId: string
  /** Active backing fact identifier in `ctx.memoryEngine`. */
  readonly factId: string
  /** Fact version revision number. */
  readonly revision: number
  /** Backing observation identifier when present. */
  readonly observationId?: string | undefined
  /** Scope layer and id hosting the fact. */
  readonly scope: { readonly layer: string; readonly id: string }
  /** Normalized kebab-case skill name. */
  readonly skillName: string
  /** Human-readable workflow title. */
  readonly title: string
  /** Task description. */
  readonly description: string
  /** Precondition summary. */
  readonly preconditionSummary: string
  /** Environment fingerprint captured when compiled. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Canonical ordered replayable steps. */
  readonly steps: readonly CuaProcedureStoredStep[]
  /** Retry budget per step on assertion drift. */
  readonly maxRetries: number
  /** Originating session, turn, and trace reference. */
  readonly source: {
    readonly sessionId: string
    readonly turnSeq?: number | undefined
    readonly traceId?: string | undefined
  }
  /** Review lifecycle state (`candidate`, `approved`, `rejected`, or `superseded`). */
  readonly reviewState: CuaProcedureReviewState
  /** Trust tier stored on the backing fact (`internal` for candidates, `verified` once approved). */
  readonly trust: 'verified' | 'internal' | 'untrusted'
  /** Reviewer identity when reviewed. */
  readonly reviewedBy?: string | undefined
  /** Review timestamp when reviewed. */
  readonly reviewedAt?: string | undefined
  /** Review rationale when present. */
  readonly reviewReason?: string | undefined
  /** Replacement procedure identifier when superseded. */
  readonly supersededByProcedureId?: string | undefined
  /** Cumulative count of verified supporting replays. */
  readonly supportCount: number
  /** Cumulative count of failed or halted replay counterexamples. */
  readonly counterexampleCount: number
  /** Recorded supporting replay evidence entries. */
  readonly supportEvidence: readonly {
    readonly recordedAt: string
    readonly environmentFingerprint: CuaEnvironmentFingerprint
    readonly sessionId?: string | undefined
  }[]
  /** Recorded counterexample entries. */
  readonly counterexamples: readonly {
    readonly recordedAt: string
    readonly failedStepIndex?: number | undefined
    readonly reason: string
    readonly environmentFingerprint: CuaEnvironmentFingerprint
    readonly sessionId?: string | undefined
    readonly haltedByGuard?: boolean | undefined
    readonly guardCode?: string | undefined
  }[]
  /** Fact lineage identifiers across supersession revisions. */
  readonly factLineageIds: readonly string[]
  /** Active fact validity start ISO timestamp. */
  readonly validFrom: string
  /** Active fact recording ISO timestamp. */
  readonly recordedFrom: string
  /** Initial ingestion ISO timestamp. */
  readonly createdAt: string
  /** Most recent revision ISO timestamp. */
  readonly updatedAt: string
}

/** Canonical step record stored inside a persisted `cua_procedure.v1` payload. */
export type CuaProcedureStoredStep = z.output<typeof StoredStepSchema>

/** One approved CUA skill discovered from `ctx.memoryEngine`, annotated with environment compatibility. */
export interface CuaRecalledSkill {
  /** Hydrated approved procedure record. */
  readonly procedure: CuaProcedureMemoryRecord
  /** Compatibility evaluation against the caller's live environment fingerprint. */
  readonly compatibility: CuaSkillEnvironmentCompatibility
  /** `true` only when approved, verified, and environment-compatible. */
  readonly executable: boolean
  /** Relevance score for ranking recalled skills. */
  readonly score: number
  /** `true` when recorded counterexamples meet or exceed the drift threshold. */
  readonly driftWarning: boolean
}

/** Input options for {@link buildCuaEnvironmentFingerprint}. */
export interface BuildCuaEnvironmentFingerprintOptions {
  /** Override operating system identifier; defaults to `process.platform`. */
  readonly os?: string | undefined
  /** Override CPU architecture identifier; defaults to `process.arch`. */
  readonly arch?: string | undefined
  /** Selected application identity when known. */
  readonly app?: CuaAppIdentity | undefined
  /** Optional explicit application bundle identifier override. */
  readonly appBundleId?: string | undefined
  /** Optional explicit application name override. */
  readonly appName?: string | undefined
  /** Optional application version string. */
  readonly appVersion?: string | undefined
  /** Optional observed display scale factor. */
  readonly displayScale?: number | undefined
}

/** Input payload for {@link ingestCompiledSkillCandidate}. */
export interface IngestCompiledSkillInput {
  /** Owning resident or agent anchor identifier. */
  readonly residentId: string
  /** Compiled deterministic skill produced by `compileTraceToSkill`. */
  readonly skill: CompiledCuaSkill
  /** Source trajectory captured by `CuaTraceRecorder`. */
  readonly trace: CuaTrace
  /** Environment fingerprint captured at compilation time. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Originating session identifier. */
  readonly sessionId: string
  /** Optional turn sequence number within `sessionId`. */
  readonly turnSeq?: number | undefined
  /** Optional explicit precondition summary override. */
  readonly preconditionSummary?: string | undefined
  /** Optional memory scope override; defaults to `{ layer: 'agent', id: residentId }`. */
  readonly scope?: { readonly layer: string; readonly id: string } | undefined
}

/** Result returned by {@link ingestCompiledSkillCandidate}. */
export type IngestCompiledSkillResult =
  | { readonly ingested: false }
  | {
    readonly ingested: true
    readonly record: CuaProcedureMemoryRecord
  }

/** Options for {@link recallCuaSkillsFromMemory}. */
export interface RecallCuaSkillsOptions {
  /** Owning resident or agent anchor identifier. */
  readonly residentId: string
  /** Task description or skill name query (empty string returns all approved skills). */
  readonly query: string
  /** Match a replay target by name or procedure id without invoking evidence search. */
  readonly exact?: boolean | undefined
  /** Live environment fingerprint to match against stored procedures. */
  readonly currentFingerprint: CuaEnvironmentFingerprint
  /** Optional authorized scopes to inspect. */
  readonly scopes?: readonly { readonly layer: string; readonly id: string }[] | undefined
  /** Exclude environment-incompatible procedures when `true`; defaults to `false`. */
  readonly onlyCompatible?: boolean | undefined
  /** Maximum matches returned; defaults to `10`. */
  readonly limit?: number | undefined
  /** Treat `appVersion` mismatch as incompatible when `true`; defaults to `false`. */
  readonly strictAppVersion?: boolean | undefined
  /** Treat `displayScale` mismatch as incompatible when `true`; defaults to `false`. */
  readonly strictDisplayScale?: boolean | undefined
  /** Counterexample threshold flagging `driftWarning`; defaults to `2`. */
  readonly driftCounterexampleThreshold?: number | undefined
}

/** Input payload for {@link recordCompiledSkillReplayOutcome}. */
export interface RecordCompiledSkillOutcomeInput {
  /** Owning resident or agent anchor identifier. */
  readonly residentId: string
  /** Logical procedure identifier recorded during ingestion or recall. */
  readonly procedureId: string
  /** Structured replay outcome (support or counterexample). */
  readonly outcome: CuaProcedureReplayOutcome
  /** Optional authorized scopes containing the procedure. */
  readonly scopes?: readonly { readonly layer: string; readonly id: string }[] | undefined
  /** Repeated counterexample count flagging drift and demotion eligibility; defaults to `2`. */
  readonly driftCounterexampleThreshold?: number | undefined
  /** Automatically demote `'approved'` back to `'candidate'` on drift when `true`; defaults to `false`. */
  readonly demoteOnDrift?: boolean | undefined
}

/** Result returned by {@link recordCompiledSkillReplayOutcome}. */
export type RecordCompiledSkillOutcomeResult =
  | { readonly recorded: false }
  | {
    readonly recorded: true
    readonly procedure: CuaProcedureMemoryRecord
    readonly driftDetected: boolean
    readonly demotionEligible: boolean
    readonly demoted: boolean
  }

interface MemoryEngineRetainReceipt {
  readonly factId: string
  readonly revision: number
  readonly observationId: string
  readonly scope: { readonly layer: string; readonly id: string }
  readonly recordedAt: string
}

interface MemoryEngineFactVersion {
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
  readonly recordedFrom: string
  readonly trust?: 'verified' | 'internal' | 'untrusted' | undefined
  readonly sourceCitations?: readonly { readonly observationId?: string | undefined }[] | undefined
}

interface MemoryEngineAdapterPort {
  retainFact(write: Record<string, unknown>): Promise<MemoryEngineRetainReceipt>
  queryFactsAsOf(
    resident: string,
    options: {
      readonly validAt: string
      readonly subjectId?: string
      readonly predicate?: string
      readonly query?: string
      readonly scopes?: readonly { readonly layer: string; readonly id: string }[] | undefined
      readonly limit?: number | undefined
    },
  ): Promise<{ readonly facts: readonly MemoryEngineFactVersion[] }>
  searchWithEvidenceGaps?(
    resident: string,
    request: {
      readonly query: string
      readonly scopes?: readonly { readonly layer: string; readonly id: string }[] | undefined
      readonly validAt?: string | undefined
    },
  ): Promise<{ readonly candidates: readonly { readonly objectId: string; readonly text: string; readonly score: number }[] }>
}

const FingerprintSchema = z.object({
  os: z.string().trim().min(1),
  arch: z.string().trim().min(1),
  appBundleId: z.string().trim().min(1).optional(),
  appName: z.string().trim().min(1).optional(),
  appVersion: z.string().trim().min(1).optional(),
  displayScale: z.number().positive().optional(),
})

const StepAnchorSchema = z.object({
  shortId: z.string().min(1).optional(),
  role: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  semanticPath: z.string().min(1).optional(),
  ariaRef: z.string().min(1).optional(),
  selector: z.string().min(1).optional(),
})

const PostAssertionSchema = z.object({
  expectedStateHash: z.string().min(1).optional(),
  expectedNodeShortId: z.string().min(1).optional(),
  expectedNodeName: z.string().min(1).optional(),
  expectedRole: z.string().min(1).optional(),
  expectedUrlPattern: z.string().min(1).optional(),
  expectedWindowTitle: z.string().min(1).optional(),
  requireStateChange: z.boolean().optional(),
})

const StoredStepSchema = z.object({
  index: z.number().int().nonnegative(),
  action: z.enum(['click', 'setValue', 'pressKey', 'typeText', 'scroll', 'hover', 'waitForNode']),
  intent: z.string().min(1),
  tier: z.enum(['L0', 'L1', 'L2']),
  semanticAnchor: StepAnchorSchema.optional(),
  fallbackCoords: z.tuple([z.number(), z.number()]).optional(),
  inputValue: z.string().optional(),
  parameterName: z.string().min(1).optional(),
  key: z.string().min(1).optional(),
  declaredIntent: CuaActionIntentSchema.optional(),
  postAssertion: PostAssertionSchema.optional(),
})

const StoredProcedurePayloadSchema = z.object({
  schemaVersion: z.literal(PROCEDURE_SCHEMA_VERSION),
  procedureId: z.string().min(1),
  skillName: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  preconditionSummary: z.string(),
  environmentFingerprint: FingerprintSchema,
  steps: z.array(StoredStepSchema).min(1),
  maxRetries: z.number().int().nonnegative().default(2),
  source: z.object({
    sessionId: z.string().min(1),
    turnSeq: z.number().int().nonnegative().optional(),
    traceId: z.string().min(1).optional(),
  }),
  reviewState: z.enum(['candidate', 'approved', 'rejected', 'superseded']),
  reviewedBy: z.string().min(1).optional(),
  reviewedAt: z.string().min(1).optional(),
  reviewReason: z.string().min(1).optional(),
  supersededByProcedureId: z.string().min(1).optional(),
  supportCount: z.number().int().nonnegative().default(0),
  counterexampleCount: z.number().int().nonnegative().default(0),
  supportEvidence: z.array(z.object({
    recordedAt: z.string().min(1),
    environmentFingerprint: FingerprintSchema,
    sessionId: z.string().min(1).optional(),
  })).default([]),
  counterexamples: z.array(z.object({
    recordedAt: z.string().min(1),
    failedStepIndex: z.number().int().nonnegative().optional(),
    reason: z.string().min(1),
    environmentFingerprint: FingerprintSchema,
    sessionId: z.string().min(1).optional(),
    haltedByGuard: z.boolean().optional(),
    guardCode: z.string().min(1).optional(),
  })).default([]),
  factLineageIds: z.array(z.string().min(1)).default([]),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
})

type StoredProcedurePayload = z.output<typeof StoredProcedurePayloadSchema>

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalizeJson).join(',')}]`
  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalizeJson(entryValue)}`).join(',')}}`
}

function resolveMemoryEngine(ctx: Context): MemoryEngineAdapterPort | undefined {
  const raw: unknown = ctx.get('memoryEngine' as string)
  if (raw === undefined) return undefined
  if (
    typeof raw !== 'object'
    || raw === null
    || !('retainFact' in raw)
    || typeof raw.retainFact !== 'function'
    || !('queryFactsAsOf' in raw)
    || typeof raw.queryFactsAsOf !== 'function'
  ) {
    throw new Error('CUA requires a memory engine with retainFact and queryFactsAsOf')
  }
  return raw as MemoryEngineAdapterPort
}

/**
 * Build a normalized {@link CuaEnvironmentFingerprint} from host platform details and optional
 * selected application and display scale metadata.
 * @param options - optional overrides and live `CuaAppIdentity` / `displayScale`.
 * @returns validated {@link CuaEnvironmentFingerprint}.
 */
export function buildCuaEnvironmentFingerprint(
  options: BuildCuaEnvironmentFingerprintOptions = {},
): CuaEnvironmentFingerprint {
  const os = (options.os ?? process.platform).trim().toLowerCase()
  const arch = (options.arch ?? process.arch).trim().toLowerCase()
  const appBundleId = (options.appBundleId ?? options.app?.bundleId)?.trim()
  const appName = (options.appName ?? options.app?.name)?.trim()
  const appVersion = options.appVersion?.trim()
  const displayScale = options.displayScale !== undefined && Number.isFinite(options.displayScale) && options.displayScale > 0
    ? options.displayScale
    : undefined
  return FingerprintSchema.parse({
    os,
    arch,
    ...(appBundleId ? { appBundleId } : {}),
    ...(appName ? { appName } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(displayScale === undefined ? {} : { displayScale }),
  })
}

/**
 * Evaluate compatibility between a stored CUA procedure's fingerprint and the live host/app environment.
 * OS, architecture, and target application mismatches mark `compatible: false` so procedures are never
 * silently executed across mismatched platforms or apps.
 * @param recorded - environment fingerprint saved on the procedure.
 * @param live - live host and target application fingerprint.
 * @param options - strictness switches for `appVersion` and `displayScale`.
 * @returns structured compatibility result with per-field differences.
 */
export function evaluateCuaSkillEnvironmentCompatibility(
  recorded: CuaEnvironmentFingerprint,
  live: CuaEnvironmentFingerprint,
  options: { readonly strictAppVersion?: boolean | undefined; readonly strictDisplayScale?: boolean | undefined } = {},
): CuaSkillEnvironmentCompatibility {
  const expected = buildCuaEnvironmentFingerprint(recorded)
  const actual = buildCuaEnvironmentFingerprint(live)
  const differences: CuaSkillEnvironmentDifference[] = []
  const push = (
    field: CuaSkillEnvironmentDifference['field'],
    severity: CuaSkillEnvironmentDifference['severity'],
    procedureValue: string | number | undefined,
    currentValue: string | number | undefined,
    reason: string,
  ): void => {
    differences.push({ field, severity, procedureValue, currentValue, reason })
  }

  if (expected.os !== actual.os) {
    push('os', 'incompatible', expected.os, actual.os, `OS mismatch: expected "${expected.os}", current "${actual.os}"`)
  }
  if (expected.arch !== actual.arch) {
    push('arch', 'incompatible', expected.arch, actual.arch, `Architecture mismatch: expected "${expected.arch}", current "${actual.arch}"`)
  }
  if (expected.appBundleId !== undefined) {
    if (actual.appBundleId === undefined || expected.appBundleId.toLowerCase() !== actual.appBundleId.toLowerCase()) {
      push(
        'appBundleId',
        'incompatible',
        expected.appBundleId,
        actual.appBundleId,
        `App bundle mismatch: expected "${expected.appBundleId}", current "${actual.appBundleId ?? 'none'}"`,
      )
    }
  }
  if (expected.appName !== undefined) {
    if (actual.appName === undefined) {
      if (expected.appBundleId === undefined) {
        push('appName', 'incompatible', expected.appName, undefined, `App name mismatch: expected "${expected.appName}", current "none"`)
      }
    } else if (expected.appName.toLowerCase() !== actual.appName.toLowerCase()) {
      push('appName', 'incompatible', expected.appName, actual.appName, `App name mismatch: expected "${expected.appName}", current "${actual.appName}"`)
    }
  }
  if (expected.appVersion !== undefined && actual.appVersion !== undefined && expected.appVersion !== actual.appVersion) {
    push(
      'appVersion',
      options.strictAppVersion === true ? 'incompatible' : 'warning',
      expected.appVersion,
      actual.appVersion,
      `App version drift: expected "${expected.appVersion}", current "${actual.appVersion}"`,
    )
  }
  if (
    expected.displayScale !== undefined
    && actual.displayScale !== undefined
    && Math.abs(expected.displayScale - actual.displayScale) > 1e-6
  ) {
    push(
      'displayScale',
      options.strictDisplayScale === true ? 'incompatible' : 'warning',
      expected.displayScale,
      actual.displayScale,
      `Display scale drift: expected ${expected.displayScale}x, current ${actual.displayScale}x`,
    )
  }

  return {
    compatible: differences.every(diff => diff.severity !== 'incompatible'),
    exactMatch: differences.length === 0,
    differences,
  }
}

function formatFingerprintLine(fp: CuaEnvironmentFingerprint): string {
  const tokens = [`${fp.os}/${fp.arch}`]
  if (fp.appBundleId !== undefined) tokens.push(fp.appBundleId)
  if (fp.appName !== undefined) {
    tokens.push(fp.appVersion === undefined ? fp.appName : `${fp.appName} ${fp.appVersion}`)
  } else if (fp.appVersion !== undefined) {
    tokens.push(`v${fp.appVersion}`)
  }
  if (fp.displayScale !== undefined) tokens.push(`@${fp.displayScale}x`)
  return tokens.join(' ')
}

function encodeProcedureStatement(payload: StoredProcedurePayload): string {
  const stepText = payload.steps.map(step => `${step.index + 1}. ${step.action}: ${step.intent}`).join('; ')
  const header = [
    `CUA procedure "${payload.skillName}" (${payload.reviewState}): ${payload.title} — ${payload.description}`,
    `Preconditions: ${payload.preconditionSummary}`,
    `Environment: ${formatFingerprintLine(payload.environmentFingerprint)}`,
    `Steps: ${stepText}`,
  ].join(' | ')
  return `${header}${PROCEDURE_MARKER}${canonicalizeJson(payload)}`
}

function decodeProcedureStatement(statement: string): StoredProcedurePayload | undefined {
  const idx = statement.lastIndexOf(PROCEDURE_MARKER)
  if (idx < 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(statement.slice(idx + PROCEDURE_MARKER.length).trim())
  } catch {
    return undefined
  }
  const checked = StoredProcedurePayloadSchema.safeParse(parsed)
  return checked.success ? checked.data : undefined
}

function hydrateRecord(fact: MemoryEngineFactVersion): CuaProcedureMemoryRecord | undefined {
  if (fact.predicate !== PROCEDURE_PREDICATE) return undefined
  if (fact.retentionStatus !== 'active' || fact.epistemicStatus !== 'supported' || fact.paused === true) return undefined
  const payload = decodeProcedureStatement(fact.statement)
  if (payload === undefined || fact.subjectId !== `${PROCEDURE_ENTITY_PREFIX}${payload.procedureId}`) return undefined
  const observationId = fact.sourceCitations?.[0]?.observationId
  const { schemaVersion: _schemaVersion, ...fields } = payload
  return {
    ...fields,
    factId: fact.factId,
    revision: fact.revision,
    ...(observationId === undefined ? {} : { observationId }),
    scope: fact.scope,
    trust: fact.trust ?? 'internal',
    factLineageIds: [...new Set([...payload.factLineageIds, fact.factId])],
    validFrom: fact.validFrom,
    recordedFrom: fact.recordedFrom,
  }
}

function toStoredSteps(steps: readonly CuaTraceStep[]): CuaProcedureStoredStep[] {
  return steps.map((step, index) => {
    const anchor = step.semanticAnchor
    const hasAnchor = anchor.shortId !== undefined
      || anchor.role !== undefined
      || anchor.name !== undefined
      || anchor.semanticPath !== undefined
      || anchor.ariaRef !== undefined
      || anchor.selector !== undefined
    const assertion = step.postAssertion
    const hasAssertion = assertion.expectedStateHash !== undefined
      || assertion.expectedNodeShortId !== undefined
      || assertion.expectedNodeName !== undefined
      || assertion.expectedRole !== undefined
      || assertion.expectedUrlPattern !== undefined
      || assertion.expectedWindowTitle !== undefined
      || assertion.requireStateChange !== undefined
    return {
      index,
      action: step.action,
      intent: step.intent,
      tier: step.tier,
      ...(hasAnchor ? { semanticAnchor: anchor } : {}),
      ...(step.fallbackCoords === undefined
        ? {}
        : { fallbackCoords: [step.fallbackCoords[0], step.fallbackCoords[1]] as [number, number] }),
      ...(step.inputValue === undefined ? {} : { inputValue: step.inputValue }),
      ...(step.parameterName === undefined ? {} : { parameterName: step.parameterName }),
      ...(step.key === undefined ? {} : { key: step.key }),
      ...(step.declaredIntent === undefined ? {} : { declaredIntent: step.declaredIntent }),
      ...(hasAssertion ? { postAssertion: assertion } : {}),
    }
  })
}

function summarizePreconditions(trace: CuaTrace, fp: CuaEnvironmentFingerprint): string {
  const parts: string[] = [`Host ${fp.os}/${fp.arch}`]
  if (fp.appName !== undefined || fp.appBundleId !== undefined) {
    parts.push(`Target app ${fp.appName ?? fp.appBundleId}${fp.appBundleId !== undefined && fp.appName !== undefined ? ` (${fp.appBundleId})` : ''}`)
  } else if (trace.appSelector !== undefined) {
    parts.push(`Target selector ${trace.appSelector}`)
  }
  if (trace.targetUrl !== undefined) parts.push(`URL ${trace.targetUrl}`)
  return parts.join('; ')
}

function factEntities(skillName: string, fp: CuaEnvironmentFingerprint): readonly string[] {
  return [...new Set([
    skillName,
    fp.os,
    fp.arch,
    ...(fp.appName === undefined ? [] : [fp.appName]),
    ...(fp.appBundleId === undefined ? [] : [fp.appBundleId]),
  ])]
}

function factTags(state: CuaProcedureReviewState, fp: CuaEnvironmentFingerprint): readonly string[] {
  return [
    PROCEDURE_TAG,
    `state:${state}`,
    `os:${fp.os}`,
    `arch:${fp.arch}`,
    ...(fp.appBundleId === undefined ? [] : [`app:${fp.appBundleId}`]),
  ]
}

function buildSkillSearchCorpus(procedure: CuaProcedureMemoryRecord): string {
  const envValues = Object.values(procedure.environmentFingerprint).filter(
    (entry): entry is string | number => entry !== undefined,
  )
  const stepFragments = procedure.steps.map(step => [step.action, step.intent, step.semanticAnchor?.name].filter(Boolean).join(' '))
  return [
    procedure.procedureId,
    procedure.skillName,
    procedure.title,
    procedure.description,
    procedure.preconditionSummary,
    ...envValues.map(String),
    ...stepFragments,
  ].join(' ').toLowerCase()
}

function recallRankTuple(match: CuaRecalledSkill): readonly [number, number, number, number] {
  return [
    match.executable ? 1 : 0,
    match.compatibility.exactMatch ? 1 : 0,
    match.score,
    match.procedure.supportCount,
  ]
}

function compareRecalledSkills(left: CuaRecalledSkill, right: CuaRecalledSkill): number {
  const a = recallRankTuple(left)
  const b = recallRankTuple(right)
  for (let i = 0; i < a.length; i += 1) {
    const delta = (b[i] ?? 0) - (a[i] ?? 0)
    if (Math.abs(delta) > 1e-9) return delta
  }
  return 0
}

async function waitForNextTimestamp(priorRecordedFrom: string, priorValidFrom: string): Promise<Date> {
  const priorRecMs = Date.parse(priorRecordedFrom)
  const priorValMs = Date.parse(priorValidFrom)
  const floorMs = Math.max(Number.isFinite(priorRecMs) ? priorRecMs : 0, Number.isFinite(priorValMs) ? priorValMs : 0)
  if (Date.now() === priorRecMs) {
    await new Promise<void>((resolve) => { setTimeout(resolve, 1) })
  }
  return new Date(Math.max(Date.now(), floorMs + 1))
}

/**
 * Ingest a compiled verified CUA skill into `ctx.memoryEngine` as a reviewable candidate
 * (`reviewState: 'candidate'`, `trust: 'internal'`). Gracefully returns `{ ingested: false }`
 * when `ctx.memoryEngine` is not mounted.
 * @param ctx - Host Cordis context optionally hosting `ctx.memoryEngine`.
 * @param input - compiled skill, source trace, live environment fingerprint, and session metadata.
 * @returns ingestion result naming the persisted candidate record when `ctx.memoryEngine` is mounted.
 */
export async function ingestCompiledSkillCandidate(
  ctx: Context,
  input: IngestCompiledSkillInput,
): Promise<IngestCompiledSkillResult> {
  const engine = resolveMemoryEngine(ctx)
  if (engine === undefined) return { ingested: false }

  const fp = buildCuaEnvironmentFingerprint(input.environmentFingerprint)
  const procedureId = `cuaproc_${randomUUID().replaceAll('-', '').slice(0, 18)}`
  const nowDate = new Date()
  const nowIso = nowDate.toISOString()
  const preconditionSummary = input.preconditionSummary?.trim() || summarizePreconditions(input.trace, fp)
  const storedSteps = toStoredSteps(input.skill.steps)
  const scope = input.scope ?? { layer: 'agent', id: input.residentId }

  const payload: StoredProcedurePayload = {
    schemaVersion: PROCEDURE_SCHEMA_VERSION,
    procedureId,
    skillName: input.skill.name,
    title: input.trace.name.trim() || input.skill.name,
    description: input.skill.description,
    preconditionSummary,
    environmentFingerprint: fp,
    steps: storedSteps,
    maxRetries: input.skill.maxRetries,
    source: {
      sessionId: input.sessionId,
      ...(input.turnSeq === undefined ? {} : { turnSeq: input.turnSeq }),
      traceId: input.trace.id,
    },
    reviewState: 'candidate',
    supportCount: 0,
    counterexampleCount: 0,
    supportEvidence: [],
    counterexamples: [],
    factLineageIds: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  }

  const receipt = await engine.retainFact({
    resident: input.residentId,
    scope,
    kind: 'procedure',
    statement: encodeProcedureStatement(payload),
    entities: factEntities(input.skill.name, fp),
    entity: `${PROCEDURE_ENTITY_PREFIX}${procedureId}`,
    predicate: PROCEDURE_PREDICATE,
    validFrom: nowDate,
    source: { session: input.sessionId, seq: input.turnSeq ?? 0 },
    trust: 'internal',
    tags: factTags('candidate', fp),
  })

  return {
    ingested: true,
    record: {
      ...payload,
      factId: receipt.factId,
      revision: receipt.revision,
      observationId: receipt.observationId,
      scope: receipt.scope,
      trust: 'internal',
      factLineageIds: [receipt.factId],
      validFrom: nowIso,
      recordedFrom: receipt.recordedAt,
    },
  }
}

/**
 * Query `ctx.memoryEngine` for **approved** CUA skills matching `options.query` and annotate each
 * match with explicit compatibility against `options.currentFingerprint`.
 * Returns `[]` cleanly when `ctx.memoryEngine` is not mounted; never returns unapproved candidates.
 * @param ctx - Host Cordis context optionally hosting `ctx.memoryEngine`.
 * @param options - resident anchor, task/skill query, live fingerprint, and optional filters.
 * @returns ranked approved {@link CuaRecalledSkill} entries.
 */
export async function recallCuaSkillsFromMemory(
  ctx: Context,
  options: RecallCuaSkillsOptions,
): Promise<readonly CuaRecalledSkill[]> {
  const engine = resolveMemoryEngine(ctx)
  if (engine === undefined || options.scopes?.length === 0) return []

  const nowIso = new Date().toISOString()
  const trimmedQuery = options.query.trim()
  const queried = await engine.queryFactsAsOf(options.residentId, {
    validAt: nowIso,
    predicate: PROCEDURE_PREDICATE,
    ...(options.exact !== true ? {} : trimmedQuery.startsWith('cuaproc_')
      ? { subjectId: `${PROCEDURE_ENTITY_PREFIX}${trimmedQuery}` }
      : { query: trimmedQuery }),
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    limit: DEFAULT_QUERY_SCAN_LIMIT,
  })
  const latestById = new Map<string, CuaProcedureMemoryRecord>()
  for (const fact of queried.facts) {
    const rec = hydrateRecord(fact)
    if (rec === undefined) continue
    const prior = latestById.get(rec.procedureId)
    if (prior === undefined || Date.parse(rec.recordedFrom) >= Date.parse(prior.recordedFrom)) {
      latestById.set(rec.procedureId, rec)
    }
  }
  const approved = [...latestById.values()].filter(rec => rec.reviewState === 'approved' && rec.trust === 'verified')
  if (approved.length === 0) return []

  const engineScores = new Map<string, number>()
  if (options.exact !== true && trimmedQuery.length > 0 && typeof engine.searchWithEvidenceGaps === 'function') {
    try {
      const searchRes = await engine.searchWithEvidenceGaps(options.residentId, {
        query: trimmedQuery,
        ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
        validAt: nowIso,
      })
      const byObjectId = new Map<string, string>()
      for (const proc of approved) {
        byObjectId.set(proc.factId, proc.procedureId)
        for (const id of proc.factLineageIds) byObjectId.set(id, proc.procedureId)
        if (proc.observationId !== undefined) byObjectId.set(proc.observationId, proc.procedureId)
      }
      for (const cand of searchRes.candidates) {
        const procId = byObjectId.get(cand.objectId) ?? decodeProcedureStatement(cand.text)?.procedureId
        if (procId === undefined) continue
        engineScores.set(procId, Math.max(engineScores.get(procId) ?? 0, cand.score))
      }
    } catch {
      // Evidence search may be unavailable without a configured LLM; lexical matching continues.
    }
  }

  const queryTerms = trimmedQuery.length === 0 || options.exact === true
    ? []
    : [...new Set(trimmedQuery.toLowerCase().split(/[\s,.;:/\\()[\]{}"'`\-_]+/u).filter(t => t.length > 0))]
  const driftThreshold = options.driftCounterexampleThreshold ?? DEFAULT_DRIFT_COUNTEREXAMPLE_THRESHOLD
  const matches: CuaRecalledSkill[] = []

  for (const procedure of approved) {
    if (options.exact === true && procedure.procedureId !== trimmedQuery && procedure.skillName !== trimmedQuery) continue
    const hay = queryTerms.length > 0 ? buildSkillSearchCorpus(procedure) : ''
    const lexicalScore = queryTerms.length === 0
      ? 1
      : queryTerms.filter(term => hay.includes(term)).length / queryTerms.length
    const engineScore = engineScores.get(procedure.procedureId)
    if (queryTerms.length > 0 && lexicalScore <= 0 && engineScore === undefined) continue

    const compatibility = evaluateCuaSkillEnvironmentCompatibility(
      procedure.environmentFingerprint,
      options.currentFingerprint,
      {
        strictAppVersion: options.strictAppVersion,
        strictDisplayScale: options.strictDisplayScale,
      },
    )
    if (options.onlyCompatible === true && !compatibility.compatible) continue

    matches.push({
      procedure,
      compatibility,
      executable: compatibility.compatible,
      score: engineScore === undefined ? lexicalScore : Math.max(lexicalScore, engineScore),
      driftWarning: procedure.counterexampleCount >= driftThreshold,
    })
  }

  return matches.sort(compareRecalledSkills).slice(0, options.limit ?? 10)
}

/**
 * Reconstruct a runnable {@link CompiledCuaSkill} from a persisted {@link CuaProcedureMemoryRecord}.
 * @param record - approved procedure hydrated from `ctx.memoryEngine`.
 * @returns deterministic {@link CompiledCuaSkill} ready for guarded replay.
 */
export function reconstructCompiledSkillFromProcedure(record: CuaProcedureMemoryRecord): CompiledCuaSkill {
  const steps: CuaTraceStep[] = record.steps.map((step, index) => ({
    index,
    preStateHash: 'recalled',
    postStateHash: 'recalled',
    intent: step.intent,
    action: step.action,
    tier: step.tier,
    semanticAnchor: step.semanticAnchor ?? {},
    ...(step.fallbackCoords === undefined ? {} : { fallbackCoords: step.fallbackCoords }),
    ...(step.inputValue === undefined ? {} : { inputValue: step.inputValue }),
    ...(step.parameterName === undefined ? {} : { parameterName: step.parameterName }),
    ...(step.key === undefined ? {} : { key: step.key }),
    ...(step.declaredIntent === undefined ? {} : { declaredIntent: step.declaredIntent }),
    postAssertion: step.postAssertion ?? { requireStateChange: false },
    latencyMs: 0,
    verified: true,
  }))
  const trace: CuaTrace = {
    id: record.source.traceId ?? record.procedureId,
    name: record.title,
    description: record.description,
    ...(record.environmentFingerprint.appBundleId !== undefined
      ? { appSelector: record.environmentFingerprint.appBundleId }
      : record.environmentFingerprint.appName !== undefined
        ? { appSelector: record.environmentFingerprint.appName }
        : {}),
    startedAt: Date.parse(record.createdAt) || Date.now(),
    finishedAt: Date.parse(record.updatedAt) || Date.now(),
    steps,
  }
  return compileTraceToSkill(trace, {
    skillName: record.skillName,
    description: record.description,
    maxRetries: record.maxRetries,
  })
}

/**
 * Record the audited support or counterexample outcome of one `cua_replay_skill` run back into
 * `ctx.memoryEngine`. Gracefully returns `{ recorded: false }` when `ctx.memoryEngine` is absent
 * or the procedure is not found.
 * @param ctx - Host Cordis context optionally hosting `ctx.memoryEngine`.
 * @param input - resident anchor, procedure id, structured outcome, and drift options.
 * @returns outcome recording result including updated counts and drift/demotion flags.
 */
export async function recordCompiledSkillReplayOutcome(
  ctx: Context,
  input: RecordCompiledSkillOutcomeInput,
): Promise<RecordCompiledSkillOutcomeResult> {
  const engine = resolveMemoryEngine(ctx)
  if (engine === undefined || input.scopes?.length === 0) return { recorded: false }

  const queried = await engine.queryFactsAsOf(input.residentId, {
    validAt: new Date().toISOString(),
    subjectId: `${PROCEDURE_ENTITY_PREFIX}${input.procedureId}`,
    predicate: PROCEDURE_PREDICATE,
    ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
    limit: DEFAULT_QUERY_SCAN_LIMIT,
  })
  let current: CuaProcedureMemoryRecord | undefined
  for (const fact of queried.facts) {
    const rec = hydrateRecord(fact)
    if (rec === undefined || rec.procedureId !== input.procedureId) continue
    if (current === undefined || Date.parse(rec.recordedFrom) >= Date.parse(current.recordedFrom)) {
      current = rec
    }
  }
  if (current?.reviewState !== 'approved' || current.trust !== 'verified') return { recorded: false }

  const effectiveAt = await waitForNextTimestamp(current.recordedFrom, current.validFrom)
  const recordedIso = input.outcome.recordedAt?.trim() || effectiveAt.toISOString()
  const observedEnv = buildCuaEnvironmentFingerprint(input.outcome.environmentFingerprint)
  const sessionId = input.outcome.sessionId?.trim() || current.source.sessionId
  const driftThreshold = input.driftCounterexampleThreshold ?? DEFAULT_DRIFT_COUNTEREXAMPLE_THRESHOLD

  const nextSupportCount = input.outcome.succeeded ? current.supportCount + 1 : current.supportCount
  const nextCounterexampleCount = input.outcome.succeeded ? current.counterexampleCount : current.counterexampleCount + 1
  const nextSupportEvidence = input.outcome.succeeded
    ? [...current.supportEvidence, { recordedAt: recordedIso, environmentFingerprint: observedEnv, sessionId }]
    : current.supportEvidence
  const nextCounterexamples = input.outcome.succeeded
    ? current.counterexamples
    : [
      ...current.counterexamples,
      {
        recordedAt: recordedIso,
        ...(input.outcome.failedStepIndex === undefined ? {} : { failedStepIndex: input.outcome.failedStepIndex }),
        reason: input.outcome.reason?.trim()
          || (input.outcome.failedStepIndex === undefined
            ? 'Replay failed'
            : `Replay failed at step ${input.outcome.failedStepIndex}`),
        environmentFingerprint: observedEnv,
        sessionId,
        ...(input.outcome.haltedByGuard === undefined ? {} : { haltedByGuard: input.outcome.haltedByGuard }),
        ...(input.outcome.guardCode === undefined ? {} : { guardCode: input.outcome.guardCode }),
      },
    ]

  const driftDetected = nextCounterexampleCount >= driftThreshold
  const demotionEligible = driftDetected
  const demoted = input.demoteOnDrift === true && demotionEligible
  const nextReviewState: CuaProcedureReviewState = demoted ? 'candidate' : current.reviewState
  const nextTrust: 'verified' | 'internal' = nextReviewState === 'approved' ? 'verified' : 'internal'

  const payload: StoredProcedurePayload = {
    schemaVersion: PROCEDURE_SCHEMA_VERSION,
    procedureId: current.procedureId,
    skillName: current.skillName,
    title: current.title,
    description: current.description,
    preconditionSummary: current.preconditionSummary,
    environmentFingerprint: current.environmentFingerprint,
    steps: [...current.steps],
    maxRetries: current.maxRetries,
    source: current.source,
    reviewState: nextReviewState,
    ...(current.reviewedBy === undefined ? {} : { reviewedBy: current.reviewedBy }),
    ...(current.reviewedAt === undefined ? {} : { reviewedAt: current.reviewedAt }),
    ...(demoted
      ? { reviewReason: `Demoted to candidate after ${nextCounterexampleCount} replay counterexamples` }
      : current.reviewReason === undefined ? {} : { reviewReason: current.reviewReason }),
    ...(current.supersededByProcedureId === undefined ? {} : { supersededByProcedureId: current.supersededByProcedureId }),
    supportCount: nextSupportCount,
    counterexampleCount: nextCounterexampleCount,
    supportEvidence: [...nextSupportEvidence],
    counterexamples: [...nextCounterexamples],
    factLineageIds: [...current.factLineageIds],
    createdAt: current.createdAt,
    updatedAt: effectiveAt.toISOString(),
  }

  const receipt = await engine.retainFact({
    resident: input.residentId,
    scope: current.scope,
    kind: 'procedure',
    statement: encodeProcedureStatement(payload),
    entities: factEntities(current.skillName, current.environmentFingerprint),
    entity: `${PROCEDURE_ENTITY_PREFIX}${current.procedureId}`,
    predicate: PROCEDURE_PREDICATE,
    validFrom: effectiveAt,
    source: { session: sessionId, seq: (current.source.turnSeq ?? 0) + current.factLineageIds.length + 1 },
    trust: nextTrust,
    tags: factTags(nextReviewState, current.environmentFingerprint),
    supersedes: current.factId,
  })

  return {
    recorded: true,
    driftDetected,
    demotionEligible,
    demoted,
    procedure: {
      ...payload,
      factId: receipt.factId,
      revision: receipt.revision,
      observationId: receipt.observationId,
      scope: receipt.scope,
      trust: nextTrust,
      factLineageIds: [...new Set([...current.factLineageIds, receipt.factId])],
      validFrom: effectiveAt.toISOString(),
      recordedFrom: receipt.recordedAt,
    },
  }
}
