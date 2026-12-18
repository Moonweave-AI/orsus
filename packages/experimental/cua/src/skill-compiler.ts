/**
 * L5 GUI trajectory recording and zero-token deterministic skill compilation (`verify_and_retry`).
 * Records verified multi-step trajectories, compiles them into parameterized TypeScript/PTC skills with
 * L0 -> L1 -> L2 fallback anchors, replays them at 0 reasoning tokens, and registers them into `ctx.skills`.
 * @module @moonweaveai/orsus-cua/skill-compiler
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { writeFileAtomic } from '@moonweaveai/orsus-atomic-write'
import type { ActionTier } from './router.ts'
import type { CompressedUiNode } from './tree-diff.ts'
import type { CuaActionIntent } from './types.ts'

/** Semantic anchor captured during trajectory recording for deterministic L0 -> L1 -> L2 replay. */
export interface TraceSemanticAnchor {
  /** Stable short ID from L3 compressed A11y tree (for example `btn_a1b2`). */
  readonly shortId?: string | undefined
  /** Canonical normalized role. */
  readonly role?: string | undefined
  /** Accessible name or label. */
  readonly name?: string | undefined
  /** Hierarchical semantic path from L3 compression. */
  readonly semanticPath?: string | undefined
  /** L0 browser/Electron ARIA reference when recorded over CDP. */
  readonly ariaRef?: string | undefined
  /** L0 CSS/DOM selector when recorded over CDP. */
  readonly selector?: string | undefined
}

/** Post-step UI state assertion evaluated by `verify_and_retry` during deterministic skill replay. */
export interface TracePostAssertion {
  /** Exact expected compressed tree hash after the step. */
  readonly expectedStateHash?: string | undefined
  /** Stable short ID expected to exist in the post-step tree. */
  readonly expectedNodeShortId?: string | undefined
  /** Case-insensitive accessible name expected to appear in the post-step tree. */
  readonly expectedNodeName?: string | undefined
  /** Expected canonical role accompanying `expectedNodeName`. */
  readonly expectedRole?: string | undefined
  /** Substring or regex source expected to match the active browser URL. */
  readonly expectedUrlPattern?: string | undefined
  /** Substring expected to match the active window title. */
  readonly expectedWindowTitle?: string | undefined
  /** Require that the post-step state hash differs from `preStateHash`. */
  readonly requireStateChange?: boolean | undefined
}

/** Supported GUI actions captured in a trajectory step. */
export type TraceStepAction = 'click' | 'setValue' | 'pressKey' | 'typeText' | 'scroll' | 'hover' | 'waitForNode'

/** One recorded step inside a verified GUI trajectory. */
export interface CuaTraceStep {
  /** Zero-based step order inside the trace. */
  readonly index: number
  /** Canonical compressed tree hash observed before the step. */
  readonly preStateHash: string
  /** Canonical compressed tree hash observed after the step. */
  readonly postStateHash: string
  /** Semantic goal of this step. */
  readonly intent: string
  /** Dispatched action verb. */
  readonly action: TraceStepAction
  /** Execution tier that succeeded during recording. */
  readonly tier: ActionTier
  /** Semantic anchor used to relocate the target on replay. */
  readonly semanticAnchor: TraceSemanticAnchor
  /** Optional L2 coordinate fallback `[x, y]`. */
  readonly fallbackCoords?: readonly [number, number] | undefined
  /** Recorded text or, for scroll, the JSON pair of horizontal and vertical line deltas. */
  readonly inputValue?: string | undefined
  /** Parameter identifier replacing `inputValue` during parameterized replay. */
  readonly parameterName?: string | undefined
  /** Key chord when `action === 'pressKey'`. */
  readonly key?: string | undefined
  /** Optional model-declared committing intent preserved for guard checks on replay. */
  readonly declaredIntent?: CuaActionIntent | undefined
  /** State assertion verified immediately after replay dispatch. */
  readonly postAssertion: TracePostAssertion
  /** Recorded step latency in milliseconds. */
  readonly latencyMs: number
  /** Whether the step's post-action state was verified during recording. */
  readonly verified: boolean
}

/** Complete multi-step GUI trajectory captured by {@link CuaTraceRecorder}. */
export interface CuaTrace {
  /** Unique trace identifier. */
  readonly id: string
  /** Human-readable workflow name. */
  readonly name: string
  /** Short description of the automated workflow. */
  readonly description: string
  /** Optional application selector (bundle id, app name, or URL origin). */
  readonly appSelector?: string | undefined
  /** Optional starting URL for browser workflows. */
  readonly targetUrl?: string | undefined
  /** Epoch milliseconds when recording started. */
  readonly startedAt: number
  /** Epoch milliseconds when recording finished, or `undefined` while open. */
  readonly finishedAt?: number | undefined
  /** Ordered recorded steps. */
  readonly steps: readonly CuaTraceStep[]
}

/** Input metadata for starting a new trace in {@link CuaTraceRecorder}. */
export interface StartTraceOptions {
  /** Optional explicit trace id; generated automatically when omitted. */
  readonly id?: string | undefined
  /** Workflow display name. */
  readonly name: string
  /** Concise workflow summary. */
  readonly description: string
  /** Target application selector. */
  readonly appSelector?: string | undefined
  /** Starting browser URL. */
  readonly targetUrl?: string | undefined
}

/** One parameter accepted by a compiled deterministic CUA skill. */
export interface CompiledSkillParameter {
  /** Valid TypeScript identifier used in generated code and replay calls. */
  readonly name: string
  /** Parameter description derived from the step's semantic intent. */
  readonly description: string
  /** Default example value observed during trajectory recording. */
  readonly defaultValue?: string | undefined
  /** Whether the caller must provide a value when no default is set. */
  readonly required: boolean
}

/** Options controlling {@link compileTraceToSkill}. */
export interface CompileSkillOptions {
  /** Optional kebab-case skill name override; derived from `trace.name` when omitted. */
  readonly skillName?: string | undefined
  /** Optional description override; defaults to `trace.description`. */
  readonly description?: string | undefined
  /** Maximum retries per step on assertion drift before failing; defaults to `2`. */
  readonly maxRetries?: number | undefined
  /** Explicit parameter overrides keyed by step index (`stepIndex -> parameterName`). */
  readonly parameterMap?: Readonly<Record<number, string>> | undefined
  /** Permit compiling steps where `verified === false`; defaults to `false`. */
  readonly allowUnverified?: boolean | undefined
}

/** Compiled deterministic, parameterized GUI skill ready for zero-token replay and `ctx.skills` registration. */
export interface CompiledCuaSkill {
  /** Valid kebab-case skill identifier accepted by `ctx.skills`. */
  readonly name: string
  /** Concise routing description. */
  readonly description: string
  /** Source trace identifier. */
  readonly traceId: string
  /** Compiler schema version. */
  readonly version: 1
  /** Declared runtime parameters extracted from input steps. */
  readonly parameters: readonly CompiledSkillParameter[]
  /** Deterministic step specifications with L0 -> L1 -> L2 fallback and post-assertions. */
  readonly steps: readonly CuaTraceStep[]
  /** Retry budget per step on state drift. */
  readonly maxRetries: number
  /** Executable TypeScript/PTC source module containing `verify_and_retry`. */
  readonly sourceCode: string
  /** Markdown skill body (`SKILL.md` content) suitable for `ctx.skills.register()`. */
  readonly skillMarkdown: string
  /** Epoch milliseconds when compilation completed. */
  readonly compiledAt: number
}

/** Live UI state snapshot read by {@link SkillReplayRuntime.observeState} during deterministic replay. */
export interface ReplayObservedState {
  /** Current compressed UI nodes. */
  readonly nodes: readonly CompressedUiNode[]
  /** Current canonical tree hash. */
  readonly stateHash: string
  /** Active browser URL when available. */
  readonly url?: string | undefined
  /** Active window title when available. */
  readonly windowTitle?: string | undefined
}

/** Execution runtime supplied to {@link replayCompiledSkill}. */
export interface SkillReplayRuntime {
  /**
   * Optional pre-dispatch guard check executed before every step attempt.
   * Any error thrown by `beforeStep` halts replay immediately without retrying or calling `executeStep`.
   * @param step - compiled trajectory step.
   * @param tier - current escalation tier (`L0`, `L1`, or `L2`).
   * @param resolvedValue - parameterized input value when applicable.
   * @param signal - optional cancellation signal.
   */
  beforeStep?(
    step: CuaTraceStep,
    tier: ActionTier,
    resolvedValue: string | undefined,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Dispatch a single compiled step using the specified tier.
   * @param step - compiled trajectory step.
   * @param tier - current escalation tier (`L0`, `L1`, or `L2`).
   * @param resolvedValue - parameterized input value when applicable.
   * @param signal - optional cancellation signal.
   */
  executeStep(
    step: CuaTraceStep,
    tier: ActionTier,
    resolvedValue: string | undefined,
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Observe current UI state for post-step assertion verification.
   * @param signal - optional cancellation signal.
   * @returns observed nodes, hash, URL, and window title.
   */
  observeState(signal?: AbortSignal): Promise<ReplayObservedState>
  /**
   * Classify errors (such as `cua/before-action` refusals or approval denials) that must halt replay
   * immediately without retrying or escalating to fallback tiers.
   * @param error - thrown error from `executeStep`.
   * @returns `true` when replay must stop immediately with zero further attempts.
   */
  isFatalStepError?(error: unknown): boolean
  /**
   * @param error - Error raised before the driver could dispatch input.
   * @returns Whether a fresh target may be tried without risking duplicate input.
   */
  canRetryStepError?(error: unknown): boolean
}

/** Verification outcome for one step of a deterministic skill replay. */
export interface SkillReplayStepOutcome {
  /** Step index inside the skill. */
  readonly stepIndex: number
  /** Step intent. */
  readonly intent: string
  /** Whether the step satisfied its post-assertion. */
  readonly ok: boolean
  /** Tier that satisfied the assertion (or final attempted tier on failure). */
  readonly tierUsed: ActionTier
  /** Number of retry attempts beyond the initial try. */
  readonly retries: number
  /** Wall-clock milliseconds spent on this step. */
  readonly latencyMs: number
  /** Diagnostic message when verification failed. */
  readonly failureReason?: string | undefined
  /** `true` when this step was halted immediately by a guard or approval check. */
  readonly haltedByGuard?: boolean | undefined
  /** Structured guard or approval error code when `haltedByGuard` is `true`. */
  readonly guardCode?: string | undefined
}

/** Aggregate result returned by {@link replayCompiledSkill}. */
export interface SkillReplayResult {
  /** `true` when every compiled step passed its post-assertion. */
  readonly ok: boolean
  /** Compiled skill name. */
  readonly skillName: string
  /** Count of steps executed (stops on first unrecovered failure). */
  readonly stepsExecuted: number
  /** Total retries performed across all steps. */
  readonly retries: number
  /** Ordered tier chosen for each executed step. */
  readonly tiersUsed: readonly ActionTier[]
  /** Total replay latency in milliseconds. */
  readonly totalLatencyMs: number
  /** Deterministic replay consumes zero LLM reasoning tokens. */
  readonly tokensUsed: 0
  /** Per-step verification outcomes. */
  readonly stepOutcomes: readonly SkillReplayStepOutcome[]
  /** Failure summary when `ok` is `false`. */
  readonly failure?: string | undefined
  /** `true` when replay stopped immediately because `cua/before-action` refused or denied a step. */
  readonly haltedByGuard?: boolean | undefined
  /** Structured guard or approval error code when `haltedByGuard` is `true`. */
  readonly guardCode?: string | undefined
}

/** Registration options for {@link registerCompiledSkill}. */
export interface RegisterCompiledSkillOptions {
  /** Optional directory where `<skillName>/SKILL.md` and `<skillName>/replay.ts` are persisted atomically. */
  readonly persistDir?: string | undefined
}

/** Result of registering and optionally persisting a compiled skill. */
export interface RegisteredCompiledSkill {
  /** Registered skill name. */
  readonly name: string
  /** `true` when registered into `ctx.skills`. */
  readonly registeredInCatalog: boolean
  /** Disposer removing the runtime skill from `ctx.skills` (no-op when `ctx.skills` was absent). */
  readonly dispose: () => void
  /** Persisted `SKILL.md` path when `persistDir` was supplied. */
  readonly persistedSkillPath?: string | undefined
  /** Persisted `replay.ts` path when `persistDir` was supplied. */
  readonly persistedSourcePath?: string | undefined
}

interface MutableTrace {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly appSelector?: string | undefined
  readonly targetUrl?: string | undefined
  readonly startedAt: number
  finishedAt?: number | undefined
  readonly steps: CuaTraceStep[]
}

/** Records verified multi-step GUI trajectories for deterministic skill compilation. */
export class CuaTraceRecorder {
  private readonly traces = new Map<string, MutableTrace>()

  /**
   * Begin recording a new GUI workflow trajectory.
   * @param options - workflow metadata.
   * @returns the newly created trace id.
   */
  startTrace(options: StartTraceOptions): string {
    const id = options.id ?? `trace-${randomUUID()}`
    if (this.traces.has(id)) throw new Error(`CUA trace "${id}" already exists`)
    this.traces.set(id, {
      id,
      name: options.name,
      description: options.description,
      appSelector: options.appSelector,
      targetUrl: options.targetUrl,
      startedAt: Date.now(),
      steps: [],
    })
    return id
  }

  /**
   * Append one step to an open trajectory.
   * @param traceId - identifier returned by {@link startTrace}.
   * @param step - step details without its sequence index.
   * @returns the indexed immutable step record.
   */
  recordStep(traceId: string, step: Omit<CuaTraceStep, 'index'>): CuaTraceStep {
    const trace = this.traces.get(traceId)
    if (trace === undefined) throw new Error(`Unknown CUA trace "${traceId}"`)
    if (trace.finishedAt !== undefined) throw new Error(`CUA trace "${traceId}" is already finished`)
    const indexed: CuaTraceStep = { ...step, index: trace.steps.length }
    trace.steps.push(indexed)
    return indexed
  }

  /**
   * Mark a trajectory finished and return its immutable snapshot.
   * @param traceId - identifier returned by {@link startTrace}.
   * @returns completed trajectory snapshot.
   */
  finishTrace(traceId: string): CuaTrace {
    const trace = this.traces.get(traceId)
    if (trace === undefined) throw new Error(`Unknown CUA trace "${traceId}"`)
    trace.finishedAt ??= Date.now()
    return this.snapshot(trace)
  }

  /**
   * Read a trace snapshot by id.
   * @param traceId - trace identifier.
   * @returns immutable trace snapshot, or `undefined` when absent.
   */
  getTrace(traceId: string): CuaTrace | undefined {
    const trace = this.traces.get(traceId)
    return trace === undefined ? undefined : this.snapshot(trace)
  }

  /**
   * List every recorded trace in creation order.
   * @returns immutable trace snapshots.
   */
  listTraces(): readonly CuaTrace[] {
    return [...this.traces.values()].map(trace => this.snapshot(trace))
  }

  private snapshot(trace: MutableTrace): CuaTrace {
    return {
      id: trace.id,
      name: trace.name,
      description: trace.description,
      ...(trace.appSelector === undefined ? {} : { appSelector: trace.appSelector }),
      ...(trace.targetUrl === undefined ? {} : { targetUrl: trace.targetUrl }),
      startedAt: trace.startedAt,
      ...(trace.finishedAt === undefined ? {} : { finishedAt: trace.finishedAt }),
      steps: [...trace.steps],
    }
  }
}

/**
 * Convert an arbitrary workflow name into a valid kebab-case skill identifier.
 * @param raw - raw workflow or skill name.
 * @returns normalized kebab-case skill name matching `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
 */
export function normalizeSkillName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return slug.length > 0 ? slug : 'cua-compiled-skill'
}

function toParameterId(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  if (cleaned.length === 0 || /^\d/u.test(cleaned)) return `param_${fallbackIndex}`
  return cleaned
}

function tierLadderFrom(initial: ActionTier): readonly ActionTier[] {
  if (initial === 'L0') return ['L0', 'L1', 'L2']
  if (initial === 'L1') return ['L1', 'L2', 'L0']
  return ['L2', 'L1', 'L0']
}

/**
 * Evaluate a compiled step's post-action assertion against an observed UI state snapshot.
 * @param assertion - expected state predicate.
 * @param preStateHash - state hash observed before the step ran.
 * @param observed - post-step observed UI state.
 * @returns `{ ok: true }` when every declared condition holds, otherwise `{ ok: false, reason }`.
 */
export function evaluatePostAssertion(
  assertion: TracePostAssertion,
  preStateHash: string,
  observed: ReplayObservedState,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (assertion.requireStateChange === true && observed.stateHash === preStateHash) {
    return { ok: false, reason: `Expected UI state change from hash ${preStateHash}` }
  }
  if (assertion.expectedStateHash !== undefined && observed.stateHash !== assertion.expectedStateHash) {
    return { ok: false, reason: `Expected state hash ${assertion.expectedStateHash}, observed ${observed.stateHash}` }
  }
  if (assertion.expectedNodeShortId !== undefined) {
    const found = observed.nodes.some(node => node.shortId === assertion.expectedNodeShortId)
    if (!found) return { ok: false, reason: `Expected node [${assertion.expectedNodeShortId}] was absent` }
  }
  if (assertion.expectedNodeName !== undefined) {
    const needle = assertion.expectedNodeName.toLowerCase()
    const roleFilter = assertion.expectedRole?.toLowerCase()
    const found = observed.nodes.some((node) => {
      const nameOk = node.name.toLowerCase().includes(needle)
      const roleOk = roleFilter === undefined || node.role.toLowerCase() === roleFilter
      return nameOk && roleOk
    })
    if (!found) {
      return { ok: false, reason: `Expected node named "${assertion.expectedNodeName}" was absent` }
    }
  }
  if (assertion.expectedUrlPattern !== undefined) {
    const url = observed.url ?? ''
    if (!url.includes(assertion.expectedUrlPattern)) {
      return { ok: false, reason: `Expected URL matching "${assertion.expectedUrlPattern}", observed "${url}"` }
    }
  }
  if (assertion.expectedWindowTitle !== undefined) {
    const title = observed.windowTitle ?? ''
    if (!title.includes(assertion.expectedWindowTitle)) {
      return { ok: false, reason: `Expected window title matching "${assertion.expectedWindowTitle}", observed "${title}"` }
    }
  }
  return { ok: true }
}

function generateSkillSourceCode(
  name: string,
  parameters: readonly CompiledSkillParameter[],
  steps: readonly CuaTraceStep[],
  maxRetries: number,
): string {
  const paramFields = parameters.length === 0
    ? 'Record<string, never>'
    : `{ ${parameters.map(p => `${p.name}${p.required ? '' : '?'}: string`).join('; ')} }`
  return [
    `// Deterministic compiled CUA skill: ${name}`,
    '// Executes at 0 LLM reasoning tokens using L0 -> L1 -> L2 anchor fallback and verify_and_retry assertions.',
    '',
    `export const SKILL_NAME = ${JSON.stringify(name)}`,
    `export const MAX_RETRIES = ${maxRetries}`,
    `export const STEPS = ${JSON.stringify(steps, null, 2)} as const`,
    '',
    'export async function verify_and_retry(',
    '  step: (typeof STEPS)[number],',
    '  value: string | undefined,',
    '  exec: (tier: "L0" | "L1" | "L2", resolvedValue: string | undefined) => Promise<void>,',
    '  verify: () => Promise<boolean>,',
    '): Promise<"L0" | "L1" | "L2"> {',
    '  const ladder: ReadonlyArray<"L0" | "L1" | "L2"> = ["L0", "L1", "L2"]',
    '  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {',
    '    const tier = ladder[Math.min(attempt, ladder.length - 1)] ?? "L2"',
    '    await exec(tier, value)',
    '    if (await verify()) return tier',
    '  }',
    '  throw new Error(`verify_and_retry failed for step ${step.index}: ${step.intent}`)',
    '}',
    '',
    `export type SkillParams = ${paramFields}`,
    '',
  ].join('\n')
}

function generateSkillMarkdown(
  name: string,
  description: string,
  parameters: readonly CompiledSkillParameter[],
  steps: readonly CuaTraceStep[],
  sourceCode: string,
): string {
  const paramDocs = parameters.length === 0
    ? '- None'
    : parameters.map(param => `- \`${param.name}\`: ${param.description}${param.defaultValue === undefined ? '' : ` (default: ${JSON.stringify(param.defaultValue)})`}`).join('\n')
  const stepDocs = steps.map(step => `${step.index + 1}. [${step.tier}] ${step.action} — ${step.intent}`).join('\n')
  return [
    `# ${name}`,
    '',
    description,
    '',
    '## Parameters',
    paramDocs,
    '',
    '## Deterministic Steps (`verify_and_retry`)',
    stepDocs,
    '',
    '## Replay Module',
    '```ts',
    sourceCode.trimEnd(),
    '```',
    '',
  ].join('\n')
}

/**
 * Compile a verified multi-step GUI trajectory into a parameterized deterministic skill with `verify_and_retry`.
 * @param trace - recorded GUI trajectory.
 * @param options - naming, parameterization, and retry controls.
 * @returns compiled deterministic skill containing TypeScript/PTC source and `SKILL.md` body.
 */
export function compileTraceToSkill(
  trace: CuaTrace,
  options: CompileSkillOptions = {},
): CompiledCuaSkill {
  const selected = options.allowUnverified === true
    ? [...trace.steps]
    : trace.steps.filter(step => step.verified)
  if (selected.length === 0) {
    throw new Error(`Cannot compile CUA trace "${trace.id}": at least one verified step is required`)
  }
  const skillName = normalizeSkillName(options.skillName ?? trace.name)
  const description = (options.description ?? trace.description).trim() || `Deterministic CUA replay for ${skillName}`
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 2))

  const parameters: CompiledSkillParameter[] = []
  const seenParams = new Set<string>()
  const compiledSteps: CuaTraceStep[] = selected.map((step, index) => {
    const explicitParam = options.parameterMap?.[step.index] ?? step.parameterName
    let parameterName = explicitParam !== undefined ? toParameterId(explicitParam, index) : undefined
    if (parameterName === undefined && (step.action === 'setValue' || step.action === 'typeText') && step.inputValue !== undefined) {
      parameterName = toParameterId(step.semanticAnchor.name || step.intent || `input_${index}`, index)
    }
    if (parameterName !== undefined && !seenParams.has(parameterName)) {
      seenParams.add(parameterName)
      parameters.push({
        name: parameterName,
        description: step.intent,
        ...(step.inputValue === undefined ? {} : { defaultValue: step.inputValue }),
        required: step.inputValue === undefined,
      })
    }
    return {
      ...step,
      index,
      ...(parameterName === undefined ? {} : { parameterName }),
    }
  })

  const sourceCode = generateSkillSourceCode(skillName, parameters, compiledSteps, maxRetries)
  const skillMarkdown = generateSkillMarkdown(skillName, description, parameters, compiledSteps, sourceCode)

  return {
    name: skillName,
    description,
    traceId: trace.id,
    version: 1,
    parameters,
    steps: compiledSteps,
    maxRetries,
    sourceCode,
    skillMarkdown,
    compiledAt: Date.now(),
  }
}

/**
 * Deterministically replay a compiled CUA skill in milliseconds at zero reasoning tokens,
 * executing `verify_and_retry` with L0 -> L1 -> L2 anchor escalation on state mismatch.
 * @param skill - compiled skill produced by {@link compileTraceToSkill}.
 * @param runtime - live step executor and UI state observer.
 * @param params - parameter values overriding recorded defaults.
 * @param options - optional cancellation signal and clock override.
 * @returns replay summary with per-step outcomes, retry counts, tiers used, and `tokensUsed: 0`.
 */
export async function replayCompiledSkill(
  skill: CompiledCuaSkill,
  runtime: SkillReplayRuntime,
  params: Readonly<Record<string, string>> = {},
  options: { readonly signal?: AbortSignal | undefined; readonly now?: (() => number) | undefined } = {},
): Promise<SkillReplayResult> {
  const now = options.now ?? (() => performance.now())
  const startedAt = now()
  const stepOutcomes: SkillReplayStepOutcome[] = []
  const tiersUsed: ActionTier[] = []
  let totalRetries = 0

  for (const step of skill.steps) {
    options.signal?.throwIfAborted()
    const stepStart = now()
    const resolvedValue = step.parameterName !== undefined
      ? (params[step.parameterName] ?? step.inputValue)
      : step.inputValue
    const ladder = tierLadderFrom(step.tier)
    let matchedTier: ActionTier = step.tier
    let stepOk = false
    let haltedByGuard = false
    let guardCode: string | undefined
    let retries = 0
    let lastReason = 'Step verification failed'

    const preState = await runtime.observeState(options.signal)

    for (let attempt = 0; attempt <= skill.maxRetries; attempt += 1) {
      options.signal?.throwIfAborted()
      const tier = ladder[Math.min(attempt, ladder.length - 1)] ?? 'L2'
      matchedTier = tier
      if (attempt > 0) {
        retries += 1
        totalRetries += 1
      }
      if (runtime.beforeStep !== undefined) {
        try {
          await runtime.beforeStep(step, tier, resolvedValue, options.signal)
        } catch (error) {
          options.signal?.throwIfAborted()
          haltedByGuard = true
          guardCode = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
            ? error.code
            : undefined
          lastReason = error instanceof Error ? error.message : String(error)
          break
        }
      }
      let dispatched = false
      try {
        await runtime.executeStep(step, tier, resolvedValue, options.signal)
        dispatched = true
        options.signal?.throwIfAborted()
        const postState = await runtime.observeState(options.signal)
        options.signal?.throwIfAborted()
        const checked = evaluatePostAssertion(step.postAssertion, preState.stateHash, postState)
        if (checked.ok) {
          stepOk = true
          break
        }
        lastReason = checked.reason
        if (step.declaredIntent !== undefined && step.declaredIntent !== 'none') break
      } catch (error) {
        options.signal?.throwIfAborted()
        lastReason = error instanceof Error ? error.message : String(error)
        if (runtime.isFatalStepError?.(error) === true) {
          haltedByGuard = true
          guardCode = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
            ? error.code
            : undefined
          break
        }
        if (dispatched || runtime.canRetryStepError?.(error) !== true) break
      }
    }

    const latencyMs = Math.max(0, now() - stepStart)
    tiersUsed.push(matchedTier)
    stepOutcomes.push({
      stepIndex: step.index,
      intent: step.intent,
      ok: stepOk,
      tierUsed: matchedTier,
      retries,
      latencyMs,
      ...(stepOk ? {} : { failureReason: lastReason }),
      ...(haltedByGuard ? { haltedByGuard: true } : {}),
      ...(guardCode === undefined ? {} : { guardCode }),
    })

    if (!stepOk) {
      return {
        ok: false,
        skillName: skill.name,
        stepsExecuted: stepOutcomes.length,
        retries: totalRetries,
        tiersUsed,
        totalLatencyMs: Math.max(0, now() - startedAt),
        tokensUsed: 0,
        stepOutcomes,
        ...(haltedByGuard ? { haltedByGuard: true } : {}),
        ...(guardCode === undefined ? {} : { guardCode }),
        failure: haltedByGuard
          ? `Step ${step.index} (${step.intent}) halted by guard${guardCode === undefined ? '' : ` (${guardCode})`}: ${lastReason}`
          : `Step ${step.index} (${step.intent}) failed after ${retries} retries: ${lastReason}`,
      }
    }
  }

  return {
    ok: true,
    skillName: skill.name,
    stepsExecuted: stepOutcomes.length,
    retries: totalRetries,
    tiersUsed,
    totalLatencyMs: Math.max(0, now() - startedAt),
    tokensUsed: 0,
    stepOutcomes,
  }
}

interface RuntimeSkillsRegistrar {
  register(skill: {
    readonly name: string
    readonly description: string
    readonly source: string
    readonly provider: string
    readonly content: string
    readonly allowedTools: readonly string[]
    readonly metadata: Readonly<Record<string, unknown>>
  }): () => void
}

/**
 * Register a compiled CUA skill into `ctx.skills` (when mounted), notify `ctx.cuaRouter` telemetry,
 * and optionally persist `SKILL.md` and `replay.ts` atomically under `persistDir`.
 * @param ctx - Host Cordis context.
 * @param skill - compiled deterministic skill.
 * @param options - optional persistence directory.
 * @returns catalog registration status, disposer, and persisted file paths.
 */
export async function registerCompiledSkill(
  ctx: Context,
  skill: CompiledCuaSkill,
  options: RegisterCompiledSkillOptions = {},
): Promise<RegisteredCompiledSkill> {
  let persistedSkillPath: string | undefined
  let persistedSourcePath: string | undefined

  if (options.persistDir !== undefined) {
    const skillDir = join(options.persistDir, skill.name)
    await mkdir(skillDir, { recursive: true })
    persistedSkillPath = join(skillDir, 'SKILL.md')
    persistedSourcePath = join(skillDir, 'replay.ts')
    await writeFileAtomic(persistedSkillPath, skill.skillMarkdown, { mode: 0o644 })
    await writeFileAtomic(persistedSourcePath, skill.sourceCode, { mode: 0o644 })
  }

  const rawSkills: unknown = ctx.get('skills' as string)
  let dispose: () => void = () => {}
  let registeredInCatalog = false
  if (
    typeof rawSkills === 'object'
    && rawSkills !== null
    && 'register' in rawSkills
    && typeof rawSkills.register === 'function'
  ) {
    const registrar = rawSkills as RuntimeSkillsRegistrar
    dispose = registrar.register({
      name: skill.name,
      description: skill.description,
      source: 'runtime',
      provider: 'cua-skill-compiler',
      content: skill.skillMarkdown,
      allowedTools: ['cua'],
      metadata: {
        traceId: skill.traceId,
        version: skill.version,
        steps: skill.steps.length,
        parameters: skill.parameters.map(param => param.name),
      },
    })
    registeredInCatalog = true
  }

  ctx.get('cuaRouter')?.recordCompiledSkill(1)

  return {
    name: skill.name,
    registeredInCatalog,
    dispose,
    ...(persistedSkillPath === undefined ? {} : { persistedSkillPath }),
    ...(persistedSourcePath === undefined ? {} : { persistedSourcePath }),
  }
}
