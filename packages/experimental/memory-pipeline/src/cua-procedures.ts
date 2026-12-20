/**
 * CUA procedural learning, review lifecycle, environment-aware recall, and replay outcome
 * feedback backed by {@link OrsusMemoryEngineService} (`ctx.memoryEngine`).
 *
 * Procedures learned from verified CUA trajectories are stored as structured `kind: 'procedure'`
 * bitemporal facts carrying an explicit {@link CuaEnvironmentFingerprint}, canonical steps,
 * precondition summary, and source session reference. Candidates start in `reviewState: 'candidate'`
 * with `trust: 'internal'` and are never auto-promoted or recalled for execution until approved.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/cua-procedures
 */

import { randomUUID } from 'node:crypto'
import {
  FactId,
  ResidentId,
  defaultScopeForResident,
  type EngineBitemporalFactVersion,
  type EngineDeletionClosureReceipt,
  type EngineProceduralSkillItem,
  type EngineRetainReceipt,
  type MemoryScope,
  type OrsusMemoryEngineService,
} from '@moonweaveai/orsus-experimental-memory'
import { SessionId } from '@moonweaveai/orsus-session'
import { MemoryPipelineError } from './errors.ts'
import { canonicalJson, compareStringsDeterministic } from './utils.ts'

/** Wire schema version embedded in persisted CUA procedural facts. */
export const CUA_PROCEDURE_SCHEMA_VERSION = 'cua_procedure.v1' as const

/** Fact predicate identifying structured CUA procedural records in `ctx.memoryEngine`. */
export const CUA_PROCEDURE_PREDICATE = 'cua_procedure_v1' as const

/** Fact subject prefix (`cua_procedure:<procedureId>`) for single-slot procedure versioning. */
export const CUA_PROCEDURE_ENTITY_PREFIX = 'cua_procedure:' as const

/** Tag applied to CUA procedural facts for explorer filtering. */
export const CUA_PROCEDURE_TAG = 'cua-procedure' as const

/** Default repeated-counterexample count at which a procedure becomes eligible for drift demotion. */
export const DEFAULT_CUA_DRIFT_COUNTEREXAMPLE_THRESHOLD = 2

/** Default maximum number of active facts inspected per procedural list or recall query. */
export const DEFAULT_CUA_PROCEDURE_QUERY_LIMIT = 500

const PAYLOAD_MARKER = '\n[cua_procedure.v1] '

/** Normalized host and application environment fingerprint for a CUA procedure. */
export interface CuaEnvironmentFingerprint {
  /** Operating system platform identifier (for example `darwin`, `win32`, `linux`). */
  readonly os: string
  /** CPU architecture identifier (for example `arm64`, `x64`). */
  readonly arch: string
  /** Target application bundle identifier when targeting an application surface. */
  readonly appBundleId?: string | undefined
  /** Target application display name when known. */
  readonly appName?: string | undefined
  /** Target application version string when known. */
  readonly appVersion?: string | undefined
  /** Display scale factor observed during recording or replay (for example `2`). */
  readonly displayScale?: number | undefined
}

/** Human or verifier review lifecycle state of a stored CUA procedure. */
export type CuaProcedureReviewState = 'candidate' | 'approved' | 'rejected' | 'superseded'

/** Semantic UI anchor stored on a canonical CUA procedure step for deterministic replay. */
export interface CuaProcedureStepAnchor {
  /** Stable short identifier from compressed accessibility snapshots. */
  readonly shortId?: string | undefined
  /** Canonical accessibility role. */
  readonly role?: string | undefined
  /** Accessible name or control label. */
  readonly name?: string | undefined
  /** Hierarchical semantic path within the accessibility tree. */
  readonly semanticPath?: string | undefined
  /** ARIA reference captured over CDP when available. */
  readonly ariaRef?: string | undefined
  /** CSS or DOM selector captured over CDP when available. */
  readonly selector?: string | undefined
}

/** Post-step UI state assertion carried by a canonical CUA procedure step. */
export interface CuaProcedurePostAssertion {
  /** Expected canonical tree hash after the step executes. */
  readonly expectedStateHash?: string | undefined
  /** Expected stable short ID in the post-step tree. */
  readonly expectedNodeShortId?: string | undefined
  /** Expected accessible node name in the post-step tree. */
  readonly expectedNodeName?: string | undefined
  /** Expected role paired with `expectedNodeName`. */
  readonly expectedRole?: string | undefined
  /** Expected URL substring after browser navigation. */
  readonly expectedUrlPattern?: string | undefined
  /** Expected window title substring after the step. */
  readonly expectedWindowTitle?: string | undefined
  /** Require the post-step tree hash to differ from the pre-step hash. */
  readonly requireStateChange?: boolean | undefined
}

/** Supported action verbs recorded in canonical CUA procedure steps. */
export type CuaProcedureStepAction =
  | 'click'
  | 'setValue'
  | 'pressKey'
  | 'typeText'
  | 'scroll'
  | 'hover'
  | 'waitForNode'

/** Execution tier observed during trajectory recording (`L0`, `L1`, or `L2`). */
export type CuaProcedureStepTier = 'L0' | 'L1' | 'L2'

/** Model-declared committing intent preserved on a recorded CUA step for guard checks on replay. */
export type CuaProcedureActionIntent = 'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'

/** Canonical serializable specification for one step inside a CUA procedure. */
export interface CuaProcedureStepSpec {
  /** Zero-based step order inside the procedure. */
  readonly index: number
  /** Dispatched GUI action verb. */
  readonly action: CuaProcedureStepAction
  /** Human-readable semantic goal of the step. */
  readonly intent: string
  /** Winning execution tier observed when recorded. */
  readonly tier: CuaProcedureStepTier
  /** Semantic anchor used to relocate the control during replay. */
  readonly semanticAnchor?: CuaProcedureStepAnchor | undefined
  /** Optional coordinate fallback `[x, y]`. */
  readonly fallbackCoords?: readonly [number, number] | undefined
  /** Optional default input value observed during recording. */
  readonly inputValue?: string | undefined
  /** Optional parameter name substituting `inputValue` during parameterized replay. */
  readonly parameterName?: string | undefined
  /** Optional key chord when `action === 'pressKey'`. */
  readonly key?: string | undefined
  /** Optional model-declared committing intent forwarded to `cua/before-action` on replay. */
  readonly declaredIntent?: CuaProcedureActionIntent | undefined
  /** Optional post-step UI verification assertion. */
  readonly postAssertion?: CuaProcedurePostAssertion | undefined
}

/** Session and trajectory reference identifying where a CUA procedure candidate originated. */
export interface CuaProcedureSourceRef {
  /** Session identifier where the trajectory was recorded. */
  readonly sessionId: string
  /** Optional turn sequence number within {@link sessionId}; defaults to `0`. */
  readonly turnSeq?: number | undefined
  /** Optional CUA trace identifier produced by `CuaTraceRecorder`. */
  readonly traceId?: string | undefined
}

/** Input payload for ingesting a compiled verified CUA trajectory as a reviewable candidate. */
export interface CuaProcedureCandidate {
  /** Optional caller-supplied stable procedure identifier; generated automatically when omitted. */
  readonly procedureId?: string | undefined
  /** Normalized kebab-case skill name. */
  readonly skillName: string
  /** Concise human-readable title describing the procedure. */
  readonly title: string
  /** Detailed description of the task accomplished by the procedure. */
  readonly description: string
  /** Summary of required preconditions before running the procedure. */
  readonly preconditionSummary: string
  /** Host OS, CPU architecture, application identity, and display scale captured at recording time. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Canonical ordered step specifications from the verified trajectory. */
  readonly steps: readonly CuaProcedureStepSpec[]
  /** Maximum retries per step on UI assertion drift during deterministic replay. */
  readonly maxRetries?: number | undefined
  /** Session, turn, and trace reference for auditability. */
  readonly source: CuaProcedureSourceRef
}

/** Outcome reported after one `cua_replay_skill` run completes (success or failure). */
export interface CuaProcedureReplayOutcome {
  /** `true` when every replayed step succeeded and passed verification. */
  readonly succeeded: boolean
  /** Zero-based index of the step that failed or was blocked when `succeeded === false`. */
  readonly failedStepIndex?: number | undefined
  /** Diagnostic explanation of why replay failed or halted. */
  readonly reason?: string | undefined
  /** Live environment fingerprint observed during the replay run. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Optional ISO timestamp for when the replay ended; defaults to current UTC time. */
  readonly recordedAt?: string | undefined
  /** Optional session identifier executing the replay. */
  readonly sessionId?: string | undefined
  /** `true` when replay halted because `cua/before-action` refused or denied a step. */
  readonly haltedByGuard?: boolean | undefined
  /** Structured guard or approval error code when `haltedByGuard === true`. */
  readonly guardCode?: string | undefined
}

/** One persisted supporting replay evidence entry attached to a CUA procedure record. */
export interface CuaProcedureSupportEvidence {
  /** UTC ISO timestamp when the successful replay was recorded. */
  readonly recordedAt: string
  /** Environment fingerprint observed during the successful replay. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Optional session identifier that executed the replay. */
  readonly sessionId?: string | undefined
}

/** One persisted counterexample entry recorded after a failed or halted replay. */
export interface CuaProcedureCounterexample {
  /** UTC ISO timestamp when the failed replay was recorded. */
  readonly recordedAt: string
  /** Zero-based step index where replay failed or halted when known. */
  readonly failedStepIndex?: number | undefined
  /** Diagnostic failure or guard refusal summary. */
  readonly reason: string
  /** Environment fingerprint observed during the failed replay. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Optional session identifier that executed the replay. */
  readonly sessionId?: string | undefined
  /** `true` when replay was halted by `cua/before-action`. */
  readonly haltedByGuard?: boolean | undefined
  /** Guard or approval code when `haltedByGuard === true`. */
  readonly guardCode?: string | undefined
}

/** Complete structured CUA procedure stored in and reconstructed from `ctx.memoryEngine`. */
export interface CuaProcedureRecord {
  /** Schema version tag (`cua_procedure.v1`). */
  readonly schemaVersion: typeof CUA_PROCEDURE_SCHEMA_VERSION
  /** Stable logical procedure identifier preserved across review and outcome revisions. */
  readonly procedureId: string
  /** Active fact identifier backing this revision inside `ctx.memoryEngine`. */
  readonly factId: string
  /** Fact version revision number reported by `ctx.memoryEngine`. */
  readonly revision: number
  /** Backing observation identifier when returned by a write receipt or citation. */
  readonly observationId?: string | undefined
  /** Memory scope where this procedure resides. */
  readonly scope: MemoryScope
  /** Normalized kebab-case skill name. */
  readonly skillName: string
  /** Concise human-readable title. */
  readonly title: string
  /** Detailed task description. */
  readonly description: string
  /** Required precondition summary. */
  readonly preconditionSummary: string
  /** Environment fingerprint recorded with this procedure. */
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  /** Canonical ordered replayable steps. */
  readonly steps: readonly CuaProcedureStepSpec[]
  /** Configured per-step retry budget on assertion drift. */
  readonly maxRetries: number
  /** Originating session, turn, and trace reference. */
  readonly source: CuaProcedureSourceRef
  /** Current review lifecycle state (`candidate` until explicitly reviewed). */
  readonly reviewState: CuaProcedureReviewState
  /** Trust level persisted on the backing fact (`internal` for candidates, `verified` once approved). */
  readonly trust: 'verified' | 'internal' | 'untrusted'
  /** Identifier of the human or trusted reviewer who last reviewed this procedure. */
  readonly reviewedBy?: string | undefined
  /** UTC ISO timestamp of the latest review decision. */
  readonly reviewedAt?: string | undefined
  /** Optional explanation supplied with the latest review decision. */
  readonly reviewReason?: string | undefined
  /** Replacement procedure identifier when `reviewState === 'superseded'`. */
  readonly supersededByProcedureId?: string | undefined
  /** Cumulative count of verified successful replay runs. */
  readonly supportCount: number
  /** Cumulative count of failed or halted replay runs. */
  readonly counterexampleCount: number
  /** Recorded supporting replay evidence entries (most recent last). */
  readonly supportEvidence: readonly CuaProcedureSupportEvidence[]
  /** Recorded counterexample entries (most recent last). */
  readonly counterexamples: readonly CuaProcedureCounterexample[]
  /** All fact identifiers across this procedure's supersession lineage for complete `forgetWithClosure`. */
  readonly factLineageIds: readonly string[]
  /** UTC ISO valid-from timestamp of this active fact revision. */
  readonly validFrom: string
  /** UTC ISO recording timestamp of this active fact revision. */
  readonly recordedFrom: string
  /** UTC ISO creation timestamp when the candidate was first ingested. */
  readonly createdAt: string
  /** UTC ISO timestamp of the most recent revision. */
  readonly updatedAt: string
}

/** One detected environment discrepancy between a procedure's fingerprint and the live host/app. */
export interface CuaFingerprintDifference {
  /** Environment dimension that differed. */
  readonly field: 'os' | 'arch' | 'appBundleId' | 'appName' | 'appVersion' | 'displayScale'
  /** `'incompatible'` blocks silent execution; `'warning'` flags non-fatal version or scale drift. */
  readonly severity: 'incompatible' | 'warning'
  /** Value recorded on the procedure, or `undefined` when unconstrained. */
  readonly procedureValue: string | number | undefined
  /** Value observed in the caller's live environment, or `undefined` when absent. */
  readonly currentValue: string | number | undefined
  /** Concrete human-readable explanation of the difference. */
  readonly reason: string
}

/** Structured compatibility verdict between a procedure's fingerprint and the caller's environment. */
export interface CuaEnvironmentCompatibility {
  /** `true` only when zero `'incompatible'` differences exist. */
  readonly compatible: boolean
  /** `true` when zero differences of any severity exist. */
  readonly exactMatch: boolean
  /** Every detected difference across OS, arch, app identity, version, and display scale. */
  readonly differences: readonly CuaFingerprintDifference[]
}

/** Options controlling environment fingerprint compatibility evaluation. */
export interface EvaluateCuaEnvironmentOptions {
  /** Treat differing `appVersion` values as incompatible rather than a drift warning; defaults to `false`. */
  readonly strictAppVersion?: boolean | undefined
  /** Treat differing `displayScale` values as incompatible rather than a drift warning; defaults to `false`. */
  readonly strictDisplayScale?: boolean | undefined
}

/** One recalled approved CUA procedure paired with explicit environment compatibility metadata. */
export interface CuaProcedureRecallMatch {
  /** Recalled approved procedure record. */
  readonly procedure: CuaProcedureRecord
  /** Compatibility evaluation against the caller's live {@link CuaEnvironmentFingerprint}. */
  readonly compatibility: CuaEnvironmentCompatibility
  /** `true` only when approved, verified, and environment-compatible for execution. */
  readonly executable: boolean
  /** Query relevance score combining engine evidence hits and normalized token coverage. */
  readonly score: number
  /** `true` when the memory engine's search pipeline directly matched this procedure's evidence. */
  readonly matchedByEngineSearch: boolean
  /** `true` when recorded counterexamples meet or exceed the drift threshold. */
  readonly driftWarning: boolean
}

/**
 * Narrow structural subset of {@link OrsusMemoryEngineService} required by CUA procedural helpers.
 * Any live `ctx.memoryEngine` instance satisfies this interface directly.
 */
export type CuaProcedureEnginePort = Pick<
  OrsusMemoryEngineService,
  'queryFactsAsOf' | 'forgetWithClosure' | 'getBitemporalHistory'
> & {
  /** Retain one structured fact version through the memory engine. */
  readonly retainFact?: OrsusMemoryEngineService['retainFact']
  /** Optional evidence search over authorized scopes for query relevance ranking. */
  readonly searchWithEvidenceGaps?: OrsusMemoryEngineService['searchWithEvidenceGaps']
}

/** Options for {@link ingestCuaProcedureCandidate}. */
export interface IngestCuaProcedureOptions {
  /** Owning resident or scope anchor. */
  readonly resident: ResidentId | string
  /** Optional target scope; defaults to `{ layer: 'agent', id: resident }`. */
  readonly scope?: MemoryScope | undefined
  /** Optional explicit UTC clock for deterministic tests. */
  readonly now?: (() => Date) | undefined
}

/** Options for {@link listCuaProcedures} and {@link getCuaProcedure}. */
export interface ListCuaProceduresOptions {
  /** Optional authorized scopes to inspect; defaults to the resident's agent scope. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Optional review state filter (omit to list all states). */
  readonly states?: readonly CuaProcedureReviewState[] | undefined
  /** Optional exact kebab-case skill name filter. */
  readonly skillName?: string | undefined
  /** Optional exact logical procedure identifier filter. */
  readonly procedureId?: string | undefined
  /** Optional point-in-time reality instant (ISO-8601); defaults to current UTC time. */
  readonly asOf?: string | undefined
  /** Optional point-in-time knowledge recording cutoff (ISO-8601). */
  readonly recordedAt?: string | undefined
  /** Maximum number of active facts scanned per query; defaults to {@link DEFAULT_CUA_PROCEDURE_QUERY_LIMIT}. */
  readonly limit?: number | undefined
}

/** Options for {@link reviewCuaProcedure}, {@link approveCuaProcedure}, and {@link rejectCuaProcedure}. */
export interface ReviewCuaProcedureOptions {
  /** Identifier of the human or trusted verifier recording the review decision. */
  readonly reviewerId: string
  /** Optional rationale recorded with the review decision. */
  readonly reason?: string | undefined
  /** Optional replacement procedure id when transitioning to `'superseded'`. */
  readonly supersededByProcedureId?: string | undefined
  /** Optional scope containing the procedure. */
  readonly scope?: MemoryScope | undefined
  /** Optional authorized scopes searched to locate the procedure. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Optional explicit UTC clock for deterministic tests. */
  readonly now?: (() => Date) | undefined
}

/** Options for {@link supersedeCuaProcedure}. */
export interface SupersedeCuaProcedureOptions {
  /** Identifier of the reviewer or workflow superseding the prior procedure. */
  readonly reviewerId: string
  /** Optional reason explaining why the prior procedure was superseded. */
  readonly reason?: string | undefined
  /** Optional existing replacement procedure identifier when not ingesting a new candidate. */
  readonly supersededByProcedureId?: string | undefined
  /** Optional new candidate trajectory to ingest as `'candidate'` and link as the successor. */
  readonly replacement?: CuaProcedureCandidate | undefined
  /** Optional scope containing the procedure. */
  readonly scope?: MemoryScope | undefined
  /** Optional authorized scopes searched to locate the procedure. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Optional explicit UTC clock for deterministic tests. */
  readonly now?: (() => Date) | undefined
}

/** Result returned by {@link supersedeCuaProcedure}. */
export interface SupersedeCuaProcedureResult {
  /** Updated prior procedure record now in `'superseded'` state. */
  readonly superseded: CuaProcedureRecord
  /** Newly ingested replacement candidate when `replacement` was supplied. */
  readonly replacement?: CuaProcedureRecord | undefined
}

/** Options for {@link forgetCuaProcedure}. */
export interface ForgetCuaProcedureOptions {
  /** Optional scope containing the procedure. */
  readonly scope?: MemoryScope | undefined
  /** Optional authorized scopes searched to locate the procedure. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Audit reason forwarded to `forgetWithClosure`. */
  readonly reason?: string | undefined
}

/** Receipt returned by {@link forgetCuaProcedure} after recursive `D_closure` purge. */
export interface ForgetCuaProcedureResult {
  /** Forgotten logical procedure identifier. */
  readonly procedureId: string
  /** Complete set of lineage fact identifiers passed to `forgetWithClosure`. */
  readonly forgottenFactIds: readonly string[]
  /** Authoritative `D_closure` deletion receipt from `ctx.memoryEngine`. */
  readonly receipt: EngineDeletionClosureReceipt
}

/** Options for {@link recallCuaProcedures}. */
export interface RecallCuaProceduresOptions extends EvaluateCuaEnvironmentOptions {
  /** Owning resident or scope anchor. */
  readonly resident: ResidentId | string
  /** Optional authorized scopes to search; defaults to the resident's agent scope. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /** Maximum recalled procedures returned; defaults to `10`. */
  readonly limit?: number | undefined
  /** Exclude environment-incompatible procedures when `true`; defaults to `false` (annotate instead). */
  readonly onlyCompatible?: boolean | undefined
  /** Counterexample count at which `driftWarning` becomes `true`; defaults to {@link DEFAULT_CUA_DRIFT_COUNTEREXAMPLE_THRESHOLD}. */
  readonly driftCounterexampleThreshold?: number | undefined
  /** Query `engine.searchWithEvidenceGaps` for semantic/BM25 relevance when available; defaults to `true`. */
  readonly useEngineSearch?: boolean | undefined
  /** Optional point-in-time reality instant (ISO-8601). */
  readonly asOf?: string | undefined
  /** Optional point-in-time knowledge recording cutoff (ISO-8601). */
  readonly recordedAt?: string | undefined
  /** Maximum underlying facts scanned from `queryFactsAsOf`; defaults to {@link DEFAULT_CUA_PROCEDURE_QUERY_LIMIT}. */
  readonly scanLimit?: number | undefined
}

/** Options for {@link recordCuaProcedureOutcome}. */
export interface RecordCuaProcedureOutcomeOptions {
  /** Optional scope containing the procedure. */
  readonly scope?: MemoryScope | undefined
  /** Optional authorized scopes searched to locate the procedure. */
  readonly scopes?: readonly MemoryScope[] | undefined
  /**
   * Repeated counterexample count flagging drift and demotion eligibility;
   * defaults to {@link DEFAULT_CUA_DRIFT_COUNTEREXAMPLE_THRESHOLD}.
   */
  readonly driftCounterexampleThreshold?: number | undefined
  /** Automatically demote an `'approved'` procedure back to `'candidate'` when `demotionEligible` holds; defaults to `false`. */
  readonly demoteOnDrift?: boolean | undefined
  /** Optional explicit UTC clock for deterministic tests. */
  readonly now?: (() => Date) | undefined
}

/** Result returned by {@link recordCuaProcedureOutcome}. */
export interface CuaProcedureOutcomeResult {
  /** Updated persisted CUA procedure record reflecting the recorded support or counterexample. */
  readonly procedure: CuaProcedureRecord
  /** `true` when cumulative counterexamples meet or exceed the configured drift threshold. */
  readonly driftDetected: boolean
  /** `true` when the procedure is approved and eligible for demotion or re-review due to repeated counterexamples. */
  readonly demotionEligible: boolean
  /** `true` when this call demoted the procedure from `'approved'` back to `'candidate'`. */
  readonly demoted: boolean
  /** Retain receipt for the superseding fact version persisted in `ctx.memoryEngine`. */
  readonly receipt: EngineRetainReceipt
}

interface SerializedCuaProcedurePayload {
  readonly schemaVersion: typeof CUA_PROCEDURE_SCHEMA_VERSION
  readonly procedureId: string
  readonly skillName: string
  readonly title: string
  readonly description: string
  readonly preconditionSummary: string
  readonly environmentFingerprint: CuaEnvironmentFingerprint
  readonly steps: readonly CuaProcedureStepSpec[]
  readonly maxRetries: number
  readonly source: CuaProcedureSourceRef
  readonly reviewState: CuaProcedureReviewState
  readonly reviewedBy?: string | undefined
  readonly reviewedAt?: string | undefined
  readonly reviewReason?: string | undefined
  readonly supersededByProcedureId?: string | undefined
  readonly supportCount: number
  readonly counterexampleCount: number
  readonly supportEvidence: readonly CuaProcedureSupportEvidence[]
  readonly counterexamples: readonly CuaProcedureCounterexample[]
  readonly factLineageIds: readonly string[]
  readonly createdAt: string
  readonly updatedAt: string
}

const VALID_REVIEW_STATES: ReadonlySet<string> = new Set(['candidate', 'approved', 'rejected', 'superseded'])
const VALID_STEP_ACTIONS: ReadonlySet<string> = new Set([
  'click',
  'setValue',
  'pressKey',
  'typeText',
  'scroll',
  'hover',
  'waitForNode',
])
const VALID_STEP_TIERS: ReadonlySet<string> = new Set(['L0', 'L1', 'L2'])
const VALID_ACTION_INTENTS: ReadonlySet<string> = new Set(['send', 'submit', 'delete', 'publish', 'pay', 'none'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalNonEmptyString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOptionalFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readOptionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key]
  return typeof value === 'boolean' ? value : undefined
}

function isStepAction(value: unknown): value is CuaProcedureStepAction {
  return typeof value === 'string' && VALID_STEP_ACTIONS.has(value)
}

function isStepTier(value: unknown): value is CuaProcedureStepTier {
  return typeof value === 'string' && VALID_STEP_TIERS.has(value)
}

function isActionIntent(value: unknown): value is CuaProcedureActionIntent {
  return typeof value === 'string' && VALID_ACTION_INTENTS.has(value)
}

function isReviewState(value: unknown): value is CuaProcedureReviewState {
  return typeof value === 'string' && VALID_REVIEW_STATES.has(value)
}

function toResidentId(resident: ResidentId | string): ResidentId {
  const trimmed = String(resident).trim()
  if (trimmed.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CUA procedure operations require a non-empty resident identifier',
    })
  }
  return ResidentId(trimmed)
}

function requireRetainFact(engine: CuaProcedureEnginePort): NonNullable<OrsusMemoryEngineService['retainFact']> {
  if (typeof engine.retainFact !== 'function') {
    throw new MemoryPipelineError({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Mounted memory engine does not implement retainFact required for CUA procedural persistence',
    })
  }
  return engine.retainFact.bind(engine)
}

function resolveDriftThreshold(threshold: number | undefined): number {
  const resolved = threshold ?? DEFAULT_CUA_DRIFT_COUNTEREXAMPLE_THRESHOLD
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'driftCounterexampleThreshold must be a positive safe integer',
    })
  }
  return resolved
}

/**
 * Validate and normalize a {@link CuaEnvironmentFingerprint}, trimming string fields and rejecting
 * empty OS/architecture identifiers or non-positive display scale factors.
 * @param fingerprint - raw environment fingerprint from host, app, or persisted payload.
 * @returns normalized immutable {@link CuaEnvironmentFingerprint}.
 * @throws {MemoryPipelineError} `VALIDATION_FAILED` when required `os`/`arch` are empty or `displayScale` is invalid.
 */
export function normalizeCuaEnvironmentFingerprint(
  fingerprint: CuaEnvironmentFingerprint,
): CuaEnvironmentFingerprint {
  const os = fingerprint.os.trim().toLowerCase()
  const arch = fingerprint.arch.trim().toLowerCase()
  if (os.length === 0 || arch.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CuaEnvironmentFingerprint requires non-empty os and arch fields',
    })
  }
  const appBundleId = fingerprint.appBundleId?.trim()
  const appName = fingerprint.appName?.trim()
  const appVersion = fingerprint.appVersion?.trim()
  const displayScale = fingerprint.displayScale
  if (displayScale !== undefined && (!Number.isFinite(displayScale) || displayScale <= 0)) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CuaEnvironmentFingerprint displayScale must be a positive finite number when specified',
    })
  }
  return {
    os,
    arch,
    ...(appBundleId !== undefined && appBundleId.length > 0 ? { appBundleId } : {}),
    ...(appName !== undefined && appName.length > 0 ? { appName } : {}),
    ...(appVersion !== undefined && appVersion.length > 0 ? { appVersion } : {}),
    ...(displayScale === undefined ? {} : { displayScale }),
  }
}

/**
 * Format a {@link CuaEnvironmentFingerprint} as a compact deterministic summary string.
 * @param fingerprint - normalized or raw environment fingerprint.
 * @returns human-readable environment descriptor such as `darwin/arm64 com.apple.mail (Mail 16.0) @2x`.
 */
export function formatCuaEnvironmentFingerprint(fingerprint: CuaEnvironmentFingerprint): string {
  const norm = normalizeCuaEnvironmentFingerprint(fingerprint)
  const parts = [`${norm.os}/${norm.arch}`]
  if (norm.appBundleId !== undefined) parts.push(norm.appBundleId)
  if (norm.appName !== undefined) {
    parts.push(norm.appVersion !== undefined ? `${norm.appName} ${norm.appVersion}` : norm.appName)
  } else if (norm.appVersion !== undefined) {
    parts.push(`v${norm.appVersion}`)
  }
  if (norm.displayScale !== undefined) parts.push(`@${String(norm.displayScale)}x`)
  return parts.join(' ')
}

/**
 * Evaluate compatibility between a stored procedure's {@link CuaEnvironmentFingerprint} and the
 * caller's live environment, surfacing every OS, architecture, application, version, and scale mismatch explicitly.
 * @param procedureFingerprint - environment fingerprint recorded when the procedure was compiled.
 * @param currentFingerprint - live host and target application environment fingerprint.
 * @param options - strictness overrides for `appVersion` and `displayScale`.
 * @returns structured compatibility verdict with `compatible`, `exactMatch`, and per-field `differences`.
 */
export function evaluateCuaEnvironmentCompatibility(
  procedureFingerprint: CuaEnvironmentFingerprint,
  currentFingerprint: CuaEnvironmentFingerprint,
  options: EvaluateCuaEnvironmentOptions = {},
): CuaEnvironmentCompatibility {
  const expected = normalizeCuaEnvironmentFingerprint(procedureFingerprint)
  const actual = normalizeCuaEnvironmentFingerprint(currentFingerprint)
  const differences: CuaFingerprintDifference[] = []

  if (expected.os !== actual.os) {
    differences.push({
      field: 'os',
      severity: 'incompatible',
      procedureValue: expected.os,
      currentValue: actual.os,
      reason: `OS mismatch: procedure requires "${expected.os}", live host is "${actual.os}"`,
    })
  }

  if (expected.arch !== actual.arch) {
    differences.push({
      field: 'arch',
      severity: 'incompatible',
      procedureValue: expected.arch,
      currentValue: actual.arch,
      reason: `Architecture mismatch: procedure requires "${expected.arch}", live host is "${actual.arch}"`,
    })
  }

  const bundleChecked = expected.appBundleId !== undefined
  if (bundleChecked) {
    if (actual.appBundleId === undefined) {
      differences.push({
        field: 'appBundleId',
        severity: 'incompatible',
        procedureValue: expected.appBundleId,
        currentValue: undefined,
        reason: `Application bundle mismatch: procedure targets "${expected.appBundleId}", live context has no appBundleId`,
      })
    } else if (expected.appBundleId.toLowerCase() !== actual.appBundleId.toLowerCase()) {
      differences.push({
        field: 'appBundleId',
        severity: 'incompatible',
        procedureValue: expected.appBundleId,
        currentValue: actual.appBundleId,
        reason: `Application bundle mismatch: procedure targets "${expected.appBundleId}", live app is "${actual.appBundleId}"`,
      })
    }
  }

  if (expected.appName !== undefined) {
    if (actual.appName === undefined) {
      if (!bundleChecked) {
        differences.push({
          field: 'appName',
          severity: 'incompatible',
          procedureValue: expected.appName,
          currentValue: undefined,
          reason: `Application name mismatch: procedure targets "${expected.appName}", live context has no appName`,
        })
      }
    } else if (expected.appName.toLowerCase() !== actual.appName.toLowerCase()) {
      differences.push({
        field: 'appName',
        severity: 'incompatible',
        procedureValue: expected.appName,
        currentValue: actual.appName,
        reason: `Application name mismatch: procedure targets "${expected.appName}", live app is "${actual.appName}"`,
      })
    }
  }

  if (expected.appVersion !== undefined && actual.appVersion !== undefined && expected.appVersion !== actual.appVersion) {
    differences.push({
      field: 'appVersion',
      severity: options.strictAppVersion === true ? 'incompatible' : 'warning',
      procedureValue: expected.appVersion,
      currentValue: actual.appVersion,
      reason: `Application version differs: procedure recorded on "${expected.appVersion}", live app is "${actual.appVersion}"`,
    })
  }

  if (
    expected.displayScale !== undefined
    && actual.displayScale !== undefined
    && Math.abs(expected.displayScale - actual.displayScale) > 1e-6
  ) {
    differences.push({
      field: 'displayScale',
      severity: options.strictDisplayScale === true ? 'incompatible' : 'warning',
      procedureValue: expected.displayScale,
      currentValue: actual.displayScale,
      reason: `Display scale differs: procedure recorded at ${String(expected.displayScale)}x, live display is ${String(actual.displayScale)}x`,
    })
  }

  const compatible = differences.every(diff => diff.severity !== 'incompatible')
  return {
    compatible,
    exactMatch: differences.length === 0,
    differences,
  }
}

function parseFingerprintRecord(raw: unknown): CuaEnvironmentFingerprint | null {
  if (!isPlainRecord(raw)) return null
  const os = readOptionalNonEmptyString(raw, 'os')
  const arch = readOptionalNonEmptyString(raw, 'arch')
  if (os === undefined || arch === undefined) return null
  const appBundleId = readOptionalNonEmptyString(raw, 'appBundleId')
  const appName = readOptionalNonEmptyString(raw, 'appName')
  const appVersion = readOptionalNonEmptyString(raw, 'appVersion')
  const displayScale = readOptionalFiniteNumber(raw, 'displayScale')
  if (displayScale !== undefined && displayScale <= 0) return null
  return {
    os: os.toLowerCase(),
    arch: arch.toLowerCase(),
    ...(appBundleId === undefined ? {} : { appBundleId }),
    ...(appName === undefined ? {} : { appName }),
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(displayScale === undefined ? {} : { displayScale }),
  }
}

function parseAnchorRecord(raw: unknown): CuaProcedureStepAnchor | undefined {
  if (!isPlainRecord(raw)) return undefined
  const shortId = readOptionalNonEmptyString(raw, 'shortId')
  const role = readOptionalNonEmptyString(raw, 'role')
  const name = readOptionalNonEmptyString(raw, 'name')
  const semanticPath = readOptionalNonEmptyString(raw, 'semanticPath')
  const ariaRef = readOptionalNonEmptyString(raw, 'ariaRef')
  const selector = readOptionalNonEmptyString(raw, 'selector')
  if (
    shortId === undefined
    && role === undefined
    && name === undefined
    && semanticPath === undefined
    && ariaRef === undefined
    && selector === undefined
  ) {
    return undefined
  }
  return {
    ...(shortId === undefined ? {} : { shortId }),
    ...(role === undefined ? {} : { role }),
    ...(name === undefined ? {} : { name }),
    ...(semanticPath === undefined ? {} : { semanticPath }),
    ...(ariaRef === undefined ? {} : { ariaRef }),
    ...(selector === undefined ? {} : { selector }),
  }
}

function parsePostAssertionRecord(raw: unknown): CuaProcedurePostAssertion | undefined {
  if (!isPlainRecord(raw)) return undefined
  const expectedStateHash = readOptionalNonEmptyString(raw, 'expectedStateHash')
  const expectedNodeShortId = readOptionalNonEmptyString(raw, 'expectedNodeShortId')
  const expectedNodeName = readOptionalNonEmptyString(raw, 'expectedNodeName')
  const expectedRole = readOptionalNonEmptyString(raw, 'expectedRole')
  const expectedUrlPattern = readOptionalNonEmptyString(raw, 'expectedUrlPattern')
  const expectedWindowTitle = readOptionalNonEmptyString(raw, 'expectedWindowTitle')
  const requireStateChange = readOptionalBoolean(raw, 'requireStateChange')
  if (
    expectedStateHash === undefined
    && expectedNodeShortId === undefined
    && expectedNodeName === undefined
    && expectedRole === undefined
    && expectedUrlPattern === undefined
    && expectedWindowTitle === undefined
    && requireStateChange === undefined
  ) {
    return undefined
  }
  return {
    ...(expectedStateHash === undefined ? {} : { expectedStateHash }),
    ...(expectedNodeShortId === undefined ? {} : { expectedNodeShortId }),
    ...(expectedNodeName === undefined ? {} : { expectedNodeName }),
    ...(expectedRole === undefined ? {} : { expectedRole }),
    ...(expectedUrlPattern === undefined ? {} : { expectedUrlPattern }),
    ...(expectedWindowTitle === undefined ? {} : { expectedWindowTitle }),
    ...(requireStateChange === undefined ? {} : { requireStateChange }),
  }
}

function parseFallbackCoords(raw: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(raw) || raw.length !== 2) return undefined
  const x: unknown = raw[0]
  const y: unknown = raw[1]
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined
  }
  return [x, y]
}

function parseStepSpec(raw: unknown): CuaProcedureStepSpec | null {
  if (!isPlainRecord(raw)) return null
  const index = raw['index']
  const action = raw['action']
  const intent = readOptionalNonEmptyString(raw, 'intent')
  const tier = raw['tier']
  if (
    typeof index !== 'number'
    || !Number.isSafeInteger(index)
    || index < 0
    || !isStepAction(action)
    || intent === undefined
    || !isStepTier(tier)
  ) {
    return null
  }
  const semanticAnchor = parseAnchorRecord(raw['semanticAnchor'])
  const fallbackCoords = parseFallbackCoords(raw['fallbackCoords'])
  const inputValue = typeof raw['inputValue'] === 'string' ? raw['inputValue'] : undefined
  const parameterName = readOptionalNonEmptyString(raw, 'parameterName')
  const key = readOptionalNonEmptyString(raw, 'key')
  const declaredIntent = isActionIntent(raw['declaredIntent']) ? raw['declaredIntent'] : undefined
  const postAssertion = parsePostAssertionRecord(raw['postAssertion'])
  return {
    index,
    action,
    intent,
    tier,
    ...(semanticAnchor === undefined ? {} : { semanticAnchor }),
    ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
    ...(inputValue === undefined ? {} : { inputValue }),
    ...(parameterName === undefined ? {} : { parameterName }),
    ...(key === undefined ? {} : { key }),
    ...(declaredIntent === undefined ? {} : { declaredIntent }),
    ...(postAssertion === undefined ? {} : { postAssertion }),
  }
}

function parseSourceRef(raw: unknown): CuaProcedureSourceRef | null {
  if (!isPlainRecord(raw)) return null
  const sessionId = readOptionalNonEmptyString(raw, 'sessionId')
  if (sessionId === undefined) return null
  const turnSeq = readOptionalFiniteNumber(raw, 'turnSeq')
  const traceId = readOptionalNonEmptyString(raw, 'traceId')
  return {
    sessionId,
    ...(turnSeq !== undefined && Number.isSafeInteger(turnSeq) && turnSeq >= 0 ? { turnSeq } : {}),
    ...(traceId === undefined ? {} : { traceId }),
  }
}

function parseSupportEvidenceList(raw: unknown): readonly CuaProcedureSupportEvidence[] {
  if (!Array.isArray(raw)) return []
  const out: CuaProcedureSupportEvidence[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) continue
    const recordedAt = readOptionalNonEmptyString(item, 'recordedAt')
    const env = parseFingerprintRecord(item['environmentFingerprint'])
    if (recordedAt === undefined || env === null) continue
    const sessionId = readOptionalNonEmptyString(item, 'sessionId')
    out.push({
      recordedAt,
      environmentFingerprint: env,
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  return out
}

function parseCounterexampleList(raw: unknown): readonly CuaProcedureCounterexample[] {
  if (!Array.isArray(raw)) return []
  const out: CuaProcedureCounterexample[] = []
  for (const item of raw) {
    if (!isPlainRecord(item)) continue
    const recordedAt = readOptionalNonEmptyString(item, 'recordedAt')
    const reason = readOptionalNonEmptyString(item, 'reason')
    const env = parseFingerprintRecord(item['environmentFingerprint'])
    if (recordedAt === undefined || reason === undefined || env === null) continue
    const failedStepIndex = readOptionalFiniteNumber(item, 'failedStepIndex')
    const sessionId = readOptionalNonEmptyString(item, 'sessionId')
    const haltedByGuard = readOptionalBoolean(item, 'haltedByGuard')
    const guardCode = readOptionalNonEmptyString(item, 'guardCode')
    out.push({
      recordedAt,
      ...(failedStepIndex !== undefined && Number.isSafeInteger(failedStepIndex) && failedStepIndex >= 0
        ? { failedStepIndex }
        : {}),
      reason,
      environmentFingerprint: env,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(haltedByGuard === undefined ? {} : { haltedByGuard }),
      ...(guardCode === undefined ? {} : { guardCode }),
    })
  }
  return out
}

function parseStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) out.push(item.trim())
  }
  return out
}

/**
 * Serialize a structured CUA procedural record into a searchable human-readable summary plus a
 * canonical `cua_procedure.v1` JSON envelope stored as the fact statement in `ctx.memoryEngine`.
 * @param payload - structured CUA procedure fields to encode.
 * @returns statement string accepted by `engine.retainFact` and reversible via {@link parseCuaProcedureStatement}.
 */
export function serializeCuaProcedureStatement(
  payload: Omit<
    CuaProcedureRecord,
    'factId' | 'revision' | 'observationId' | 'scope' | 'trust' | 'validFrom' | 'recordedFrom'
  >,
): string {
  const envSummary = formatCuaEnvironmentFingerprint(payload.environmentFingerprint)
  const stepSummary = payload.steps.map(step => `${String(step.index + 1)}. ${step.action}: ${step.intent}`).join('; ')
  const summaryLine = [
    `CUA procedure "${payload.skillName}" (${payload.reviewState}): ${payload.title} — ${payload.description}`,
    `Preconditions: ${payload.preconditionSummary}`,
    `Environment: ${envSummary}`,
    `Steps: ${stepSummary}`,
  ].join(' | ')
  const canonicalPayload: SerializedCuaProcedurePayload = {
    schemaVersion: CUA_PROCEDURE_SCHEMA_VERSION,
    procedureId: payload.procedureId,
    skillName: payload.skillName,
    title: payload.title,
    description: payload.description,
    preconditionSummary: payload.preconditionSummary,
    environmentFingerprint: normalizeCuaEnvironmentFingerprint(payload.environmentFingerprint),
    steps: payload.steps,
    maxRetries: payload.maxRetries,
    source: payload.source,
    reviewState: payload.reviewState,
    ...(payload.reviewedBy === undefined ? {} : { reviewedBy: payload.reviewedBy }),
    ...(payload.reviewedAt === undefined ? {} : { reviewedAt: payload.reviewedAt }),
    ...(payload.reviewReason === undefined ? {} : { reviewReason: payload.reviewReason }),
    ...(payload.supersededByProcedureId === undefined ? {} : { supersededByProcedureId: payload.supersededByProcedureId }),
    supportCount: payload.supportCount,
    counterexampleCount: payload.counterexampleCount,
    supportEvidence: payload.supportEvidence,
    counterexamples: payload.counterexamples,
    factLineageIds: payload.factLineageIds,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt,
  }
  return `${summaryLine}${PAYLOAD_MARKER}${canonicalJson(canonicalPayload)}`
}

/**
 * Parse a persisted CUA procedural fact statement produced by {@link serializeCuaProcedureStatement}.
 * Returns `null` when the statement is not a valid `cua_procedure.v1` envelope.
 * @param statement - raw fact statement text retrieved from `ctx.memoryEngine`.
 * @returns validated structured payload, or `null` for non-procedure or malformed statements.
 */
export function parseCuaProcedureStatement(
  statement: string,
): Omit<
  CuaProcedureRecord,
  'factId' | 'revision' | 'observationId' | 'scope' | 'trust' | 'validFrom' | 'recordedFrom'
> | null {
  const markerIndex = statement.lastIndexOf(PAYLOAD_MARKER)
  if (markerIndex < 0) return null
  const jsonText = statement.slice(markerIndex + PAYLOAD_MARKER.length).trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed)) return null
  if (parsed['schemaVersion'] !== CUA_PROCEDURE_SCHEMA_VERSION) return null
  const procedureId = readOptionalNonEmptyString(parsed, 'procedureId')
  const skillName = readOptionalNonEmptyString(parsed, 'skillName')
  const title = readOptionalNonEmptyString(parsed, 'title')
  const description = readOptionalNonEmptyString(parsed, 'description')
  const preconditionSummary = typeof parsed['preconditionSummary'] === 'string'
    ? parsed['preconditionSummary'].trim()
    : undefined
  const environmentFingerprint = parseFingerprintRecord(parsed['environmentFingerprint'])
  const source = parseSourceRef(parsed['source'])
  const reviewState = parsed['reviewState']
  const createdAt = readOptionalNonEmptyString(parsed, 'createdAt')
  const updatedAt = readOptionalNonEmptyString(parsed, 'updatedAt')
  const rawSteps = parsed['steps']
  if (
    procedureId === undefined
    || skillName === undefined
    || title === undefined
    || description === undefined
    || preconditionSummary === undefined
    || environmentFingerprint === null
    || source === null
    || !isReviewState(reviewState)
    || createdAt === undefined
    || updatedAt === undefined
    || !Array.isArray(rawSteps)
    || rawSteps.length === 0
  ) {
    return null
  }
  const steps: CuaProcedureStepSpec[] = []
  for (const rawStep of rawSteps) {
    const step = parseStepSpec(rawStep)
    if (step === null) return null
    steps.push(step)
  }
  const maxRetriesRaw = readOptionalFiniteNumber(parsed, 'maxRetries')
  const maxRetries = maxRetriesRaw !== undefined && Number.isSafeInteger(maxRetriesRaw) && maxRetriesRaw >= 0
    ? maxRetriesRaw
    : 2
  const supportCountRaw = readOptionalFiniteNumber(parsed, 'supportCount')
  const counterexampleCountRaw = readOptionalFiniteNumber(parsed, 'counterexampleCount')
  const supportEvidence = parseSupportEvidenceList(parsed['supportEvidence'])
  const counterexamples = parseCounterexampleList(parsed['counterexamples'])
  const supportCount = supportCountRaw !== undefined && Number.isSafeInteger(supportCountRaw) && supportCountRaw >= 0
    ? supportCountRaw
    : supportEvidence.length
  const counterexampleCount = counterexampleCountRaw !== undefined
    && Number.isSafeInteger(counterexampleCountRaw)
    && counterexampleCountRaw >= 0
    ? counterexampleCountRaw
    : counterexamples.length
  const reviewedBy = readOptionalNonEmptyString(parsed, 'reviewedBy')
  const reviewedAt = readOptionalNonEmptyString(parsed, 'reviewedAt')
  const reviewReason = readOptionalNonEmptyString(parsed, 'reviewReason')
  const supersededByProcedureId = readOptionalNonEmptyString(parsed, 'supersededByProcedureId')
  const factLineageIds = parseStringArray(parsed['factLineageIds'])

  return {
    schemaVersion: CUA_PROCEDURE_SCHEMA_VERSION,
    procedureId,
    skillName,
    title,
    description,
    preconditionSummary,
    environmentFingerprint,
    steps,
    maxRetries,
    source,
    reviewState,
    ...(reviewedBy === undefined ? {} : { reviewedBy }),
    ...(reviewedAt === undefined ? {} : { reviewedAt }),
    ...(reviewReason === undefined ? {} : { reviewReason }),
    ...(supersededByProcedureId === undefined ? {} : { supersededByProcedureId }),
    supportCount,
    counterexampleCount,
    supportEvidence,
    counterexamples,
    factLineageIds,
    createdAt,
    updatedAt,
  }
}

function hydrateProcedureFromFact(fact: EngineBitemporalFactVersion): CuaProcedureRecord | null {
  if (fact.predicate !== CUA_PROCEDURE_PREDICATE) return null
  if (fact.retentionStatus !== 'active' || fact.epistemicStatus !== 'supported' || fact.paused) return null
  const parsed = parseCuaProcedureStatement(fact.statement)
  if (parsed === null || fact.subjectId !== `${CUA_PROCEDURE_ENTITY_PREFIX}${parsed.procedureId}`) return null
  const lineage = [...new Set([...parsed.factLineageIds, fact.factId])]
  const observationId = fact.sourceCitations[0]?.observationId
  return {
    ...parsed,
    factId: fact.factId,
    revision: fact.revision,
    ...(observationId === undefined ? {} : { observationId }),
    scope: fact.scope,
    trust: fact.trust ?? 'internal',
    factLineageIds: lineage,
    validFrom: fact.validFrom,
    recordedFrom: fact.recordedFrom,
  }
}

function buildFactEntities(
  skillName: string,
  fingerprint: CuaEnvironmentFingerprint,
): readonly string[] {
  const entities = new Set<string>([skillName, fingerprint.os, fingerprint.arch])
  if (fingerprint.appName !== undefined) entities.add(fingerprint.appName)
  if (fingerprint.appBundleId !== undefined) entities.add(fingerprint.appBundleId)
  return [...entities]
}

function buildFactTags(
  reviewState: CuaProcedureReviewState,
  fingerprint: CuaEnvironmentFingerprint,
): readonly string[] {
  const tags = [
    CUA_PROCEDURE_TAG,
    `state:${reviewState}`,
    `os:${fingerprint.os}`,
    `arch:${fingerprint.arch}`,
  ]
  if (fingerprint.appBundleId !== undefined) tags.push(`app:${fingerprint.appBundleId}`)
  return tags
}

async function ensureMonotonicUpdateTimestamp(
  priorRecordedFrom: string,
  priorValidFrom: string,
  now: (() => Date) | undefined,
): Promise<Date> {
  const priorRecordedMs = Date.parse(priorRecordedFrom)
  const priorValidMs = Date.parse(priorValidFrom)
  const floorMs = Math.max(
    Number.isFinite(priorRecordedMs) ? priorRecordedMs : 0,
    Number.isFinite(priorValidMs) ? priorValidMs : 0,
  )
  // Wait out same-millisecond clock ties against the wall clock used inside pipeline.proposeFacts.
  if (Date.now() === priorRecordedMs) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1)
    })
  }
  const candidateMs = (now ? now() : new Date()).getTime()
  return new Date(Math.max(candidateMs, floorMs + 1))
}

function validateCandidateSteps(steps: readonly CuaProcedureStepSpec[]): readonly CuaProcedureStepSpec[] {
  if (steps.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CUA procedure candidate requires at least one canonical step',
    })
  }
  return steps.map((step, index) => {
    const intent = step.intent.trim()
    if (intent.length === 0) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `CUA procedure step ${String(index)} requires a non-empty intent`,
      })
    }
    return {
      ...step,
      index,
      intent,
    }
  })
}

/**
 * Ingest a compiled verified CUA trajectory into `ctx.memoryEngine` as a reviewable procedural
 * candidate (`reviewState: 'candidate'`, `trust: 'internal'`). Candidates are never auto-promoted
 * to active/approved status and will not be recalled for execution until reviewed and approved.
 * @param engine - mounted `ctx.memoryEngine` service supporting `retainFact`.
 * @param candidate - compiled trajectory metadata, canonical steps, environment fingerprint, and source reference.
 * @param options - owning resident, optional scope, and optional clock override.
 * @returns persisted {@link CuaProcedureRecord} in `'candidate'` state.
 * @throws {MemoryPipelineError} `VALIDATION_FAILED` for missing required fields or `DEPENDENCY_UNAVAILABLE` when `retainFact` is absent.
 */
export async function ingestCuaProcedureCandidate(
  engine: CuaProcedureEnginePort,
  candidate: CuaProcedureCandidate,
  options: IngestCuaProcedureOptions,
): Promise<CuaProcedureRecord> {
  const retainFact = requireRetainFact(engine)
  const resident = toResidentId(options.resident)
  const skillName = candidate.skillName.trim()
  const title = candidate.title.trim()
  const description = candidate.description.trim()
  const sessionId = candidate.source.sessionId.trim()
  if (skillName.length === 0 || title.length === 0 || description.length === 0 || sessionId.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CUA procedure candidate requires non-empty skillName, title, description, and source.sessionId',
    })
  }
  const steps = validateCandidateSteps(candidate.steps)
  const environmentFingerprint = normalizeCuaEnvironmentFingerprint(candidate.environmentFingerprint)
  const maxRetries = candidate.maxRetries ?? 2
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CUA procedure candidate maxRetries must be a non-negative safe integer',
    })
  }
  const nowDate = options.now ? options.now() : new Date()
  const nowIso = nowDate.toISOString()
  const procedureId = candidate.procedureId?.trim().length
    ? candidate.procedureId.trim()
    : `cuaproc_${randomUUID().replaceAll('-', '').slice(0, 18)}`
  const preconditionSummary = candidate.preconditionSummary.trim()
  const source: CuaProcedureSourceRef = {
    sessionId,
    ...(candidate.source.turnSeq === undefined ? {} : { turnSeq: candidate.source.turnSeq }),
    ...(candidate.source.traceId === undefined ? {} : { traceId: candidate.source.traceId }),
  }
  const scope = options.scope ?? defaultScopeForResident(resident)

  const payloadWithoutFact = {
    schemaVersion: CUA_PROCEDURE_SCHEMA_VERSION,
    procedureId,
    skillName,
    title,
    description,
    preconditionSummary,
    environmentFingerprint,
    steps,
    maxRetries,
    source,
    reviewState: 'candidate' as const,
    supportCount: 0,
    counterexampleCount: 0,
    supportEvidence: [],
    counterexamples: [],
    factLineageIds: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  }
  const statement = serializeCuaProcedureStatement(payloadWithoutFact)
  const receipt = await retainFact({
    resident,
    scope,
    kind: 'procedure',
    statement,
    entities: buildFactEntities(skillName, environmentFingerprint),
    entity: `${CUA_PROCEDURE_ENTITY_PREFIX}${procedureId}`,
    predicate: CUA_PROCEDURE_PREDICATE,
    validFrom: nowDate,
    source: { session: SessionId(sessionId), seq: source.turnSeq ?? 0 },
    trust: 'internal',
    tags: buildFactTags('candidate', environmentFingerprint),
  })

  return {
    ...payloadWithoutFact,
    factId: String(receipt.factId),
    revision: receipt.revision,
    observationId: receipt.observationId,
    scope: receipt.scope,
    trust: 'internal',
    factLineageIds: [String(receipt.factId)],
    validFrom: nowIso,
    recordedFrom: receipt.recordedAt,
  }
}

/**
 * List structured CUA procedures stored in `ctx.memoryEngine` across authorized scopes.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param options - optional scopes, review states, skill/procedure filters, bitemporal cutoffs, and scan limit.
 * @returns matching active {@link CuaProcedureRecord} entries ordered newest-updated first.
 */
export async function listCuaProcedures(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  options: ListCuaProceduresOptions = {},
): Promise<readonly CuaProcedureRecord[]> {
  const owner = toResidentId(resident)
  const validAt = options.asOf ?? new Date().toISOString()
  const idFilter = options.procedureId?.trim()
  if (options.scopes?.length === 0) return []
  const result = await engine.queryFactsAsOf(owner, {
    validAt,
    predicate: CUA_PROCEDURE_PREDICATE,
    ...(idFilter ? { subjectId: `${CUA_PROCEDURE_ENTITY_PREFIX}${idFilter}` } : {}),
    ...(options.recordedAt === undefined ? {} : { recordedAt: options.recordedAt }),
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    limit: options.limit ?? DEFAULT_CUA_PROCEDURE_QUERY_LIMIT,
  })

  const stateFilter = options.states !== undefined && options.states.length > 0
    ? new Set<CuaProcedureReviewState>(options.states)
    : undefined
  const skillFilter = options.skillName?.trim().toLowerCase()

  const latestByProcedureId = new Map<string, CuaProcedureRecord>()
  for (const fact of result.facts) {
    const record = hydrateProcedureFromFact(fact)
    if (record === null) continue
    const key = JSON.stringify([record.scope.layer, record.scope.id, record.procedureId])
    const prior = latestByProcedureId.get(key)
    if (prior === undefined || Date.parse(record.recordedFrom) >= Date.parse(prior.recordedFrom)) {
      latestByProcedureId.set(key, record)
    }
  }

  const matches: CuaProcedureRecord[] = []
  for (const record of latestByProcedureId.values()) {
    if (stateFilter !== undefined && !stateFilter.has(record.reviewState)) continue
    if (skillFilter !== undefined && skillFilter.length > 0 && record.skillName.toLowerCase() !== skillFilter) continue
    if (idFilter !== undefined && idFilter.length > 0 && record.procedureId !== idFilter) continue
    matches.push(record)
  }

  return matches.sort((left, right) =>
    compareStringsDeterministic(right.updatedAt, left.updatedAt) || compareStringsDeterministic(left.procedureId, right.procedureId),
  )
}

/**
 * Present a retained computer-use procedure for review without exposing its serialized execution data.
 * @param record - current trajectory revision.
 * @returns the review status, readable actions, verifier and replay counts shown in Memory.
 */
export function describeCuaProcedure(record: CuaProcedureRecord): EngineProceduralSkillItem {
  const validationStatus = record.reviewState === 'candidate'
    ? 'candidate'
    : record.reviewState === 'approved' && record.trust === 'verified'
      ? 'in_use'
      : 'deprecated'
  return {
    procedureId: record.procedureId,
    backedByCuaFact: true,
    revision: record.revision,
    scope: record.scope,
    goalType: record.skillName,
    preconditions: [record.preconditionSummary].filter(Boolean),
    steps: record.steps.map(step => step.intent),
    postconditions: record.steps.flatMap(({ postAssertion }) =>
      [postAssertion?.expectedNodeName, postAssertion?.expectedWindowTitle, postAssertion?.expectedUrlPattern]
        .filter((item): item is string => item !== undefined)),
    failureSignals: record.counterexamples.map(item => item.reason),
    recovery: [],
    environmentFingerprint: JSON.stringify(record.environmentFingerprint),
    validationStatus,
    validatedByPrincipalId: record.reviewedBy ?? null,
    supportRunsCount: record.supportCount,
    counterexamplesCount: record.counterexampleCount,
    sourceCitations: record.observationId === undefined ? [] : [{
      ref: `O:${record.observationId}#1`,
      observationId: record.observationId,
      excerpt: record.description,
      recordedAt: record.recordedFrom,
    }],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

/**
 * Look up one active CUA procedure by its logical {@link procedureId}.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - stable logical procedure identifier.
 * @param options - optional scopes and bitemporal query options.
 * @returns matching {@link CuaProcedureRecord}, or `undefined` when absent.
 */
export async function getCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  options: Omit<ListCuaProceduresOptions, 'procedureId' | 'states'> = {},
): Promise<CuaProcedureRecord | undefined> {
  const rows = await listCuaProcedures(engine, resident, { ...options, procedureId })
  return rows[0]
}

async function persistProcedureRevision(
  engine: CuaProcedureEnginePort,
  resident: ResidentId,
  current: CuaProcedureRecord,
  nextPayload: Omit<
    CuaProcedureRecord,
    'factId' | 'revision' | 'observationId' | 'scope' | 'trust' | 'validFrom' | 'recordedFrom'
  >,
  nextTrust: 'verified' | 'internal',
  validFrom: Date,
  sourceSessionId: string,
  sourceSeq: number,
): Promise<{ readonly record: CuaProcedureRecord; readonly receipt: EngineRetainReceipt }> {
  const retainFact = requireRetainFact(engine)
  const statement = serializeCuaProcedureStatement(nextPayload)
  const receipt = await retainFact({
    resident,
    scope: current.scope,
    kind: 'procedure',
    statement,
    entities: buildFactEntities(nextPayload.skillName, nextPayload.environmentFingerprint),
    entity: `${CUA_PROCEDURE_ENTITY_PREFIX}${current.procedureId}`,
    predicate: CUA_PROCEDURE_PREDICATE,
    validFrom,
    source: { session: SessionId(sourceSessionId), seq: sourceSeq },
    trust: nextTrust,
    tags: buildFactTags(nextPayload.reviewState, nextPayload.environmentFingerprint),
    supersedes: FactId(current.factId),
  })
  const factId = String(receipt.factId)
  const factLineageIds = [...new Set([...nextPayload.factLineageIds, factId])]
  return {
    receipt,
    record: {
      ...nextPayload,
      factId,
      revision: receipt.revision,
      observationId: receipt.observationId,
      scope: receipt.scope,
      trust: nextTrust,
      factLineageIds,
      validFrom: validFrom.toISOString(),
      recordedFrom: receipt.recordedAt,
    },
  }
}

async function requireExistingProcedure(
  engine: CuaProcedureEnginePort,
  owner: ResidentId,
  procedureId: string,
  options: { readonly scope?: MemoryScope | undefined; readonly scopes?: readonly MemoryScope[] | undefined },
): Promise<CuaProcedureRecord> {
  const scopes = options.scopes ?? (options.scope === undefined ? undefined : [options.scope])
  const current = await getCuaProcedure(engine, owner, procedureId, {
    ...(scopes === undefined ? {} : { scopes }),
  })
  if (current === undefined) {
    throw new MemoryPipelineError({
      code: 'NOT_FOUND',
      message: `CUA procedure "${procedureId}" not found`,
    })
  }
  return current
}

function immutableProcedureFields(current: CuaProcedureRecord) {
  return {
    schemaVersion: CUA_PROCEDURE_SCHEMA_VERSION,
    procedureId: current.procedureId,
    skillName: current.skillName,
    title: current.title,
    description: current.description,
    preconditionSummary: current.preconditionSummary,
    environmentFingerprint: current.environmentFingerprint,
    steps: current.steps,
    maxRetries: current.maxRetries,
    source: current.source,
    factLineageIds: current.factLineageIds,
    createdAt: current.createdAt,
  }
}

/**
 * Transition a CUA procedure's review state (`'approved'`, `'rejected'`, or `'superseded'`)
 * by committing a bitemporal superseding fact revision in `ctx.memoryEngine`.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - logical procedure identifier to review.
 * @param decision - target review state (`'approved'`, `'rejected'`, or `'superseded'`).
 * @param options - reviewer identity, optional rationale, replacement id, scope, and clock override.
 * @returns updated {@link CuaProcedureRecord}.
 * @throws {MemoryPipelineError} `NOT_FOUND` when the procedure does not exist or `VALIDATION_FAILED` for invalid inputs.
 */
export async function reviewCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  decision: Exclude<CuaProcedureReviewState, 'candidate'>,
  options: ReviewCuaProcedureOptions,
): Promise<CuaProcedureRecord> {
  const owner = toResidentId(resident)
  const reviewerId = options.reviewerId.trim()
  if (reviewerId.length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'Reviewing a CUA procedure requires a non-empty reviewerId',
    })
  }
  const current = await requireExistingProcedure(engine, owner, procedureId, options)
  const effectiveAt = await ensureMonotonicUpdateTimestamp(current.recordedFrom, current.validFrom, options.now)
  const effectiveIso = effectiveAt.toISOString()
  const reason = options.reason?.trim()
  const supersededBy = options.supersededByProcedureId?.trim()
  const nextTrust: 'verified' | 'internal' = decision === 'approved' ? 'verified' : 'internal'
  const nextSeq = (current.source.turnSeq ?? 0) + current.factLineageIds.length

  const { record } = await persistProcedureRevision(
    engine,
    owner,
    current,
    {
      ...immutableProcedureFields(current),
      reviewState: decision,
      reviewedBy: reviewerId,
      reviewedAt: effectiveIso,
      ...(reason !== undefined && reason.length > 0 ? { reviewReason: reason } : {}),
      ...(decision === 'superseded' && supersededBy !== undefined && supersededBy.length > 0
        ? { supersededByProcedureId: supersededBy }
        : {}),
      supportCount: current.supportCount,
      counterexampleCount: current.counterexampleCount,
      supportEvidence: current.supportEvidence,
      counterexamples: current.counterexamples,
      updatedAt: effectiveIso,
    },
    nextTrust,
    effectiveAt,
    current.source.sessionId,
    nextSeq,
  )
  return record
}

/**
 * Approve a CUA procedural candidate so it enters `'approved'` (`trust: 'verified'`) state
 * and becomes eligible for environment-checked recall.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - logical procedure identifier to approve.
 * @param options - reviewer identity, optional rationale, scope, and clock override.
 * @returns approved {@link CuaProcedureRecord}.
 */
export async function approveCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  options: Omit<ReviewCuaProcedureOptions, 'supersededByProcedureId'>,
): Promise<CuaProcedureRecord> {
  return reviewCuaProcedure(engine, resident, procedureId, 'approved', options)
}

/**
 * Reject a CUA procedural candidate or active procedure so it is excluded from recall.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - logical procedure identifier to reject.
 * @param options - reviewer identity, optional rationale, scope, and clock override.
 * @returns rejected {@link CuaProcedureRecord}.
 */
export async function rejectCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  options: Omit<ReviewCuaProcedureOptions, 'supersededByProcedureId'>,
): Promise<CuaProcedureRecord> {
  return reviewCuaProcedure(engine, resident, procedureId, 'rejected', options)
}

/**
 * Mark an existing CUA procedure `'superseded'`, optionally ingesting a replacement trajectory
 * as a new `'candidate'` (never auto-promoted) and linking it via `supersededByProcedureId`.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - existing logical procedure identifier to supersede.
 * @param options - reviewer identity, optional replacement candidate or id, scope, and clock override.
 * @returns superseded prior procedure and optional newly ingested replacement candidate.
 */
export async function supersedeCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  options: SupersedeCuaProcedureOptions,
): Promise<SupersedeCuaProcedureResult> {
  const owner = toResidentId(resident)
  let replacement: CuaProcedureRecord | undefined
  let successorId = options.supersededByProcedureId
  if (options.replacement !== undefined) {
    replacement = await ingestCuaProcedureCandidate(engine, options.replacement, {
      resident: owner,
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.now === undefined ? {} : { now: options.now }),
    })
    successorId = replacement.procedureId
  }
  const superseded = await reviewCuaProcedure(engine, owner, procedureId, 'superseded', {
    reviewerId: options.reviewerId,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
    ...(successorId === undefined ? {} : { supersededByProcedureId: successorId }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  return {
    superseded,
    ...(replacement === undefined ? {} : { replacement }),
  }
}

/**
 * Permanently forget a CUA procedure and its entire supersession lineage through `forgetWithClosure`,
 * ensuring tombstones prevent resurrection across backup restores.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - logical procedure identifier to forget.
 * @param options - optional scope and audit deletion reason.
 * @returns forgotten lineage fact IDs and the authoritative `D_closure` deletion receipt.
 * @throws {MemoryPipelineError} `NOT_FOUND` when the procedure does not exist.
 */
export async function forgetCuaProcedure(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  options: ForgetCuaProcedureOptions = {},
): Promise<ForgetCuaProcedureResult> {
  const owner = toResidentId(resident)
  const current = await requireExistingProcedure(engine, owner, procedureId, options)
  // An imported statement can name arbitrary fact IDs. Only the store's own links authorize deletion.
  const lineageIds = new Set<string>()
  let next: string | null = current.factId
  while (next !== null && !lineageIds.has(next)) {
    const history = await engine.getBitemporalHistory(owner, next, { scope: current.scope })
    const prior: EngineBitemporalFactVersion | undefined = history.versions.find(version =>
      version.factId === next && version.predicate === CUA_PROCEDURE_PREDICATE
      && version.subjectId === `${CUA_PROCEDURE_ENTITY_PREFIX}${procedureId}`)
    if (prior === undefined) {
      throw new MemoryPipelineError({ code: 'VERSION_CONFLICT', message: 'The learned procedure history is unavailable' })
    }
    lineageIds.add(next)
    next = prior.supersedesFactId
  }
  const forgottenFactIds = [...lineageIds]
  const receipt = await engine.forgetWithClosure(owner, {
    scope: current.scope,
    factIds: forgottenFactIds,
    reason: options.reason ?? `Forget CUA procedure "${current.skillName}" (${procedureId})`,
  })
  return {
    procedureId,
    forgottenFactIds,
    receipt,
  }
}

function tokenizeQueryText(text: string): readonly string[] {
  const normalized = text.trim().toLowerCase()
  if (normalized.length === 0) return []
  const parts = normalized.split(/[\s,.;:/\\()[\]{}"'`\-_]+/u).filter(part => part.length > 0)
  return [...new Set(parts)]
}

function procedureSearchableText(procedure: CuaProcedureRecord): string {
  const parts = [
    procedure.skillName,
    procedure.title,
    procedure.description,
    procedure.preconditionSummary,
    procedure.environmentFingerprint.os,
    procedure.environmentFingerprint.arch,
    procedure.environmentFingerprint.appName ?? '',
    procedure.environmentFingerprint.appBundleId ?? '',
    ...procedure.steps.map(step => `${step.action} ${step.intent} ${step.semanticAnchor?.name ?? ''}`),
  ]
  return parts.join(' ').toLowerCase()
}

function computeTokenCoverageScore(queryTokens: readonly string[], haystack: string): number {
  if (queryTokens.length === 0) return 1
  let hits = 0
  for (const token of queryTokens) {
    if (haystack.includes(token)) hits += 1
  }
  return hits / queryTokens.length
}

/**
 * Recall **approved** CUA procedural facts from `ctx.memoryEngine` matching a task query and
 * evaluate compatibility against the caller's live {@link CuaEnvironmentFingerprint}.
 * Candidates, rejected procedures, and superseded procedures are strictly excluded.
 * Platform or application mismatches are surfaced explicitly as incompatibility metadata so callers
 * never silently execute a procedure across mismatched environments.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param query - natural-language task description or skill name query (empty string matches all approved procedures).
 * @param fingerprint - caller's live host OS, architecture, application identity, and display scale.
 * @param options - resident, scopes, compatibility strictness, `onlyCompatible` filter, and limit.
 * @returns ranked approved {@link CuaProcedureRecallMatch} entries annotated with compatibility and drift metadata.
 */
export async function recallCuaProcedures(
  engine: CuaProcedureEnginePort,
  query: string,
  fingerprint: CuaEnvironmentFingerprint,
  options: RecallCuaProceduresOptions,
): Promise<readonly CuaProcedureRecallMatch[]> {
  const owner = toResidentId(options.resident)
  const currentEnv = normalizeCuaEnvironmentFingerprint(fingerprint)
  const driftThreshold = resolveDriftThreshold(options.driftCounterexampleThreshold)
  const limit = options.limit ?? 10
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'recallCuaProcedures limit must be a positive safe integer',
    })
  }

  const approved = await listCuaProcedures(engine, owner, {
    ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
    states: ['approved'],
    ...(options.asOf === undefined ? {} : { asOf: options.asOf }),
    ...(options.recordedAt === undefined ? {} : { recordedAt: options.recordedAt }),
    limit: options.scanLimit ?? DEFAULT_CUA_PROCEDURE_QUERY_LIMIT,
  })
  const verifiedApproved = approved.filter(proc => proc.reviewState === 'approved' && proc.trust === 'verified')
  if (verifiedApproved.length === 0) return []

  const trimmedQuery = query.trim()
  const engineScoreByProcedureId = new Map<string, number>()
  if (
    trimmedQuery.length > 0
    && options.useEngineSearch !== false
    && typeof engine.searchWithEvidenceGaps === 'function'
  ) {
    try {
      const searchResult = await engine.searchWithEvidenceGaps(owner, {
        query: trimmedQuery,
        ...(options.scopes === undefined ? {} : { scopes: options.scopes }),
        ...(options.asOf === undefined ? {} : { validAt: options.asOf }),
        ...(options.recordedAt === undefined ? {} : { recordedAt: options.recordedAt }),
      })
      const factToProcedure = new Map<string, string>()
      const obsToProcedure = new Map<string, string>()
      for (const proc of verifiedApproved) {
        factToProcedure.set(proc.factId, proc.procedureId)
        for (const id of proc.factLineageIds) factToProcedure.set(id, proc.procedureId)
        if (proc.observationId !== undefined) obsToProcedure.set(proc.observationId, proc.procedureId)
      }
      for (const candidate of searchResult.candidates) {
        const directProcId = factToProcedure.get(candidate.objectId)
          ?? obsToProcedure.get(candidate.objectId)
          ?? parseCuaProcedureStatement(candidate.text)?.procedureId
        if (directProcId === undefined) continue
        const prior = engineScoreByProcedureId.get(directProcId) ?? 0
        if (candidate.score > prior) engineScoreByProcedureId.set(directProcId, candidate.score)
      }
    } catch {
      // Evidence search may reject when no LLM route is configured; lexical coverage over verified facts remains active.
    }
  }

  const queryTokens = tokenizeQueryText(trimmedQuery)
  const matches: CuaProcedureRecallMatch[] = []
  for (const procedure of verifiedApproved) {
    const engineScore = engineScoreByProcedureId.get(procedure.procedureId)
    const tokenScore = computeTokenCoverageScore(queryTokens, procedureSearchableText(procedure))
    const matchedByEngineSearch = engineScore !== undefined
    if (queryTokens.length > 0 && tokenScore <= 0 && !matchedByEngineSearch) continue

    const compatibility = evaluateCuaEnvironmentCompatibility(
      procedure.environmentFingerprint,
      currentEnv,
      {
        strictAppVersion: options.strictAppVersion,
        strictDisplayScale: options.strictDisplayScale,
      },
    )
    if (options.onlyCompatible === true && !compatibility.compatible) continue

    const score = matchedByEngineSearch ? Math.max(tokenScore, engineScore) : tokenScore
    matches.push({
      procedure,
      compatibility,
      executable: compatibility.compatible && procedure.reviewState === 'approved' && procedure.trust === 'verified',
      score,
      matchedByEngineSearch,
      driftWarning: procedure.counterexampleCount >= driftThreshold,
    })
  }

  matches.sort((left, right) => {
    if (left.executable !== right.executable) return left.executable ? -1 : 1
    if (left.compatibility.exactMatch !== right.compatibility.exactMatch) {
      return left.compatibility.exactMatch ? -1 : 1
    }
    if (Math.abs(right.score - left.score) > 1e-9) return right.score - left.score
    if (right.procedure.supportCount !== left.procedure.supportCount) {
      return right.procedure.supportCount - left.procedure.supportCount
    }
    if (left.procedure.counterexampleCount !== right.procedure.counterexampleCount) {
      return left.procedure.counterexampleCount - right.procedure.counterexampleCount
    }
    return compareStringsDeterministic(right.procedure.updatedAt, left.procedure.updatedAt)
  })

  return matches.slice(0, limit)
}

/**
 * Record the audited outcome of one deterministic CUA replay run back into `ctx.memoryEngine`.
 * Successful runs increment `supportCount` and append structured support evidence; failed or halted
 * runs increment `counterexampleCount`, log the failing step and diagnostic reason, and surface
 * drift and demotion eligibility when repeated counterexamples occur.
 * @param engine - mounted `ctx.memoryEngine` service.
 * @param resident - owning resident or scope anchor.
 * @param procedureId - logical procedure identifier whose replay finished.
 * @param outcome - structured replay outcome with `succeeded`, optional `failedStepIndex`/`reason`, and live `environmentFingerprint`.
 * @param options - optional scopes, drift threshold, optional auto-demotion on drift, and clock override.
 * @returns updated procedure record, drift/demotion indicators, and retain receipt.
 * @throws {MemoryPipelineError} `NOT_FOUND` when the procedure does not exist or `VALIDATION_FAILED` for invalid outcome fields.
 */
export async function recordCuaProcedureOutcome(
  engine: CuaProcedureEnginePort,
  resident: ResidentId | string,
  procedureId: string,
  outcome: CuaProcedureReplayOutcome,
  options: RecordCuaProcedureOutcomeOptions = {},
): Promise<CuaProcedureOutcomeResult> {
  const owner = toResidentId(resident)
  const driftThreshold = resolveDriftThreshold(options.driftCounterexampleThreshold)
  const observedEnv = normalizeCuaEnvironmentFingerprint(outcome.environmentFingerprint)
  if (
    outcome.failedStepIndex !== undefined
    && (!Number.isSafeInteger(outcome.failedStepIndex) || outcome.failedStepIndex < 0)
  ) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'CuaProcedureReplayOutcome failedStepIndex must be a non-negative safe integer',
    })
  }
  const current = await requireExistingProcedure(engine, owner, procedureId, options)

  const effectiveAt = await ensureMonotonicUpdateTimestamp(current.recordedFrom, current.validFrom, options.now)
  const effectiveIso = outcome.recordedAt?.trim().length ? outcome.recordedAt.trim() : effectiveAt.toISOString()
  const sessionId = outcome.sessionId?.trim().length ? outcome.sessionId.trim() : current.source.sessionId

  let nextSupportCount = current.supportCount
  let nextCounterexampleCount = current.counterexampleCount
  let nextSupportEvidence = current.supportEvidence
  let nextCounterexamples = current.counterexamples

  if (outcome.succeeded) {
    nextSupportCount += 1
    nextSupportEvidence = [
      ...current.supportEvidence,
      {
        recordedAt: effectiveIso,
        environmentFingerprint: observedEnv,
        ...(outcome.sessionId === undefined ? {} : { sessionId }),
      },
    ]
  } else {
    nextCounterexampleCount += 1
    const reason = outcome.reason?.trim().length
      ? outcome.reason.trim()
      : outcome.failedStepIndex !== undefined
        ? `Replay failed at step ${String(outcome.failedStepIndex)}`
        : 'Replay failed'
    nextCounterexamples = [
      ...current.counterexamples,
      {
        recordedAt: effectiveIso,
        ...(outcome.failedStepIndex === undefined ? {} : { failedStepIndex: outcome.failedStepIndex }),
        reason,
        environmentFingerprint: observedEnv,
        ...(outcome.sessionId === undefined ? {} : { sessionId }),
        ...(outcome.haltedByGuard === undefined ? {} : { haltedByGuard: outcome.haltedByGuard }),
        ...(outcome.guardCode === undefined ? {} : { guardCode: outcome.guardCode }),
      },
    ]
  }

  const driftDetected = nextCounterexampleCount >= driftThreshold
  const demotionEligible = current.reviewState === 'approved' && driftDetected
  const shouldDemote = options.demoteOnDrift === true && demotionEligible
  const nextReviewState: CuaProcedureReviewState = shouldDemote ? 'candidate' : current.reviewState
  const nextTrust: 'verified' | 'internal' = nextReviewState === 'approved' ? 'verified' : 'internal'
  const nextSeq = (current.source.turnSeq ?? 0) + current.factLineageIds.length + 1

  const { record, receipt } = await persistProcedureRevision(
    engine,
    owner,
    current,
    {
      ...immutableProcedureFields(current),
      reviewState: nextReviewState,
      ...(current.reviewedBy === undefined ? {} : { reviewedBy: current.reviewedBy }),
      ...(current.reviewedAt === undefined ? {} : { reviewedAt: current.reviewedAt }),
      ...(shouldDemote
        ? {
          reviewReason: `Demoted to candidate after ${String(nextCounterexampleCount)} replay counterexamples`,
        }
        : current.reviewReason === undefined ? {} : { reviewReason: current.reviewReason }),
      ...(current.supersededByProcedureId === undefined
        ? {}
        : { supersededByProcedureId: current.supersededByProcedureId }),
      supportCount: nextSupportCount,
      counterexampleCount: nextCounterexampleCount,
      supportEvidence: nextSupportEvidence,
      counterexamples: nextCounterexamples,
      updatedAt: effectiveAt.toISOString(),
    },
    nextTrust,
    effectiveAt,
    sessionId,
    nextSeq,
  )

  return {
    procedure: record,
    driftDetected,
    demotionEligible,
    demoted: shouldDemote,
    receipt,
  }
}
