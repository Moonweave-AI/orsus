/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { setTimeout as sleep } from 'node:timers/promises'
import { join } from 'node:path'
import { Buffer } from 'node:buffer'
import { homedir, tmpdir } from 'node:os'
import { withFileLock } from '@moonweaveai/orsus-atomic-write'
import type { Context, Volatile } from '@moonweaveai/cordis'
import Schema from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import { admitEncodedImages } from '@moonweaveai/orsus-attachment'
import type { ImageAttachmentRef } from '@moonweaveai/orsus-attachment'
import type { ContentBlock } from '@moonweaveai/orsus-llm'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'
import { NativeClient, NativeError, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import { CuaLookAgainGate } from './look-again.ts'
import { screenModelFor } from './screen-model.ts'
import { ApplicationAuthorizationResult, ApplicationAccess } from './application-access.ts'
import type { CuaApplicationGrant, CuaApplicationId } from './application-types.ts'
import type {
  CuaActionIntent,
  CuaAnnotateMark,
  CuaAppHandle,
  CuaAppIdentity,
  CuaBeforeAction,
  CuaBeforeActionApproval,
  CuaBeforeActionKind,
  CuaBeforeActionResult,
  CuaBeforeActionTarget,
  CuaBounds,
  CuaDeliveryTier,
  CuaOperation,
  CuaResultMark,
  CuaResultMeta,
  CuaWindowInfo,
} from './types.ts'
import {
  AppResult,
  CuaActionIntentSchema,
  cuaAttestedEffect,
  CuaResultMetaSchema,
  cuaToolParameters,
  NativeScreenshotResult,
  Request,
  ScreenshotResult,
  StateResult,
  WindowsResult,
} from './protocol.ts'
import { boundResidentOfAgent, cuaActionPoint, cuaCallerFields, declaredActionFields } from './action-fields.ts'
import { CuaCoordinates } from './coordinates.ts'
import {
  ensureCuaRouter,
  type ActionTier,
  type L1AccessibilityAdapter,
  type L2VisualAdapter,
  type RouterActionKind,
  type RouterActionRequest,
} from './router.ts'
import {
  assignStableShortIds,
  computeTreeStateHash,
  parseAxTreeText,
  renderCompressedTree,
  verifyPostActionDiff,
  type CompressedUiNode,
} from './tree-diff.ts'
import {
  compileTraceToSkill,
  CuaTraceRecorder,
  registerCompiledSkill,
  replayCompiledSkill,
  type CompiledCuaSkill,
  type CuaTraceStep,
  type ReplayObservedState,
  type SkillReplayRuntime,
} from './skill-compiler.ts'
import {
  buildCuaEnvironmentFingerprint,
  CuaBeforeActionError,
  ingestCompiledSkillCandidate,
  isCuaBeforeActionError,
  recallCuaSkillsFromMemory,
  reconstructCompiledSkillFromProcedure,
  recordCompiledSkillReplayOutcome,
  type CuaProcedureMemoryRecord,
} from './procedure-memory.ts'
export { boundResidentOfAgent, cuaActionPoint, cuaCallerFields, declaredActionFields } from './action-fields.ts'
export { CuaCoordinates } from './coordinates.ts'
export { CUA_BURST_GUIDANCE, CuaLookAgainGate } from './look-again.ts'
export { screenModelFor, type ScreenModel } from './screen-model.ts'
export {
  AnnotateResult,
  CUA_METHOD_EFFECTS,
  CUA_METHODS,
  CuaActionIntentSchema,
  CuaAnnotateMarkSchema,
  cuaAttestedEffect,
  CuaDeliveryTierSchema,
  cuaEffectCarriesContent,
  cuaMethodEffect,
  CuaResultMarkSchema,
  CuaResultMetaSchema,
  validateCuaArguments,
} from './protocol.ts'
export type { CuaArgumentValidation, CuaMethodEffect, CuaRequestMethod } from './protocol.ts'
export type {
  CuaActionIntent,
  CuaAnnotateMark,
  CuaAnnotateResult,
  CuaAppIdentity,
  CuaBeforeAction,
  CuaBeforeActionApproval,
  CuaBeforeActionKind,
  CuaBeforeActionResult,
  CuaBeforeActionTarget,
  CuaDeliveryTier,
  CuaIntentOptions,
  CuaPointerModifier,
  CuaResultMark,
  CuaResultMeta,
} from './types.ts'
export * from './tree-diff.ts'
export * from './router.ts'
export * from './skill-compiler.ts'
export * from './procedure-memory.ts'
export * from './mcp-server.ts'
export * from './drivers/windows-driver.ts'
export * from './drivers/linux-driver.ts'
import type {} from '@moonweaveai/orsus-system-prompt'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-subprocess'
import { computerUseTargetOf, type ComputerUseIsolation, type ComputerUseScope } from '@moonweaveai/orsus-computer-use'
import type {} from '@moonweaveai/orsus-ptc-runtime'
import type {} from '@moonweaveai/orsus-settings'
import type {} from '@moonweaveai/cordis-plugin-loader'

/** Compiles the current Agent's active trajectory through the same review path as the CUA tool. */
export interface CuaSkillStore {
  /**
   * Save the active trajectory and report whether replay requires approval.
   * @param agent - Owner of the recorded trajectory.
   * @param name - Optional human-selected skill name.
   * @param signal - Cancels before saving.
   * @returns The normalized skill name and recorded step count, or zero steps if no trajectory is active.
   */
  compileRoutine(agent: Agent, name: string | null, signal: AbortSignal): Promise<{
    skillName: string
    stepCount: number
    pendingReview?: boolean
  }>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Human-initiated CUA routine compilation for the current tool provider. */
    cuaSkillStore: CuaSkillStore
  }
  interface Events {
    /**
     * Allow, ask for human approval, or refuse before dispatching a CUA OS input action.
     * Return a decision to gate the action or call `next()` to delegate; the default terminal
     * handler returns `{ kind: 'allow' }`.
     * @param action - pending CUA input context including session, agent, target, action kind, and optional declared intent.
     * @param next - delegates to the next guard listener or the terminal allow handler.
     * @mode waterfall
     */
    'cua/before-action'(
      action: CuaBeforeAction,
      next: () => Promise<CuaBeforeActionResult>,
    ): Promise<CuaBeforeActionResult>
  }
}


/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Signed applications explicitly approved for future tasks in this profile. */
  allowedApps: Volatile<Array<Omit<CuaApplicationGrant, 'id'> & {
    /** Unbranded digest at the profile configuration boundary; admitted by the Config schema. */
    id: string
  }>>
  /** Absolute native helper override; omission prepares the package-owned executable. */
  helperPath?: string
  /** Maximum time in milliseconds for native component preparation. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum installed application matches returned for one discovery query. */
  maxAppMatches: number
  /** Maximum bytes preserved from the system clipboard during one paste. */
  maxClipboardBytes: number
  /** Maximum wait for clipboard data consumption after the Paste command returns. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Maximum nodes admitted by a native accessibility snapshot. */
  maxElements: number
  /** Maximum depth traversed by a native accessibility snapshot. */
  maxDepth: number
}

/** Validated host configuration; no driver is downloaded at runtime. */
export const CuaConfig = Schema.object({
  allowedApps: Schema.array(Schema.object({
    id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
    name: Schema.string().required(), executablePath: Schema.string().min(1).required(),
    grantedAt: Schema.number(),
  })).default([]).volatile(),
  helperPath: Schema.string(),
  buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(300_000),
  timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(30_000),
  connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5000),
  axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxAppMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1000),
  maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
  dragDurationMs: Schema.number().step(1).min(1).max(5000).default(400),
  dragSteps: Schema.number().step(1).min(1).max(240).default(20),
  maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
  textEventIntervalMs: Schema.number().min(0).max(1000).default(0.25),
  graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3000),
  maxElements: Schema.number().step(1).min(1).max(10000).default(2000),
  maxDepth: Schema.number().step(1).min(1).max(100).default(25),
}) satisfies Schema<Record<string, unknown>, CuaConfig>


function executionAgent(execution: Readonly<ToolExecution>): Agent {
  if (!execution.agent) throw new Error('orsus-cua requires an agent-owned execution')
  return execution.agent
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
}


/** Stored-screenshot result as the tool returns it. */
export type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

/** Input operation methods gated by `cua/before-action` and tagged with step-frame result metadata. */
export const CUA_INPUT_ACTION_METHODS: ReadonlySet<CuaBeforeActionKind> = new Set<CuaBeforeActionKind>([
  'click',
  'typeText',
  'pressKey',
  'setValue',
  'paste',
  'drag',
  'performSecondaryAction',
  'scroll',
  'hover',
  'selectText',
])

const DISPLAY_SCOPED_CAPABLE_METHODS: ReadonlySet<CuaOperation['method']> = new Set<CuaOperation['method']>([
  'screenshot',
  'click',
  'drag',
  'scroll',
  'hover',
  'typeText',
  'pressKey',
])

/**
 * Whether a validated CUA operation targets the display directly without an `appHandle` (`fullDisplay` mode).
 * @param request - validated CUA operation.
 * @returns `true` when the operation omits `appHandle` on a display-capable method.
 */
export function isDisplayScopedOperation(request: CuaOperation): boolean {
  return DISPLAY_SCOPED_CAPABLE_METHODS.has(request.method) && !('appHandle' in request.params)
}

/**
 * Narrow a validated CUA operation to an OS input action gated by `cua/before-action`.
 * @param request - validated CUA operation.
 * @returns `true` when `request.method` dispatches OS input.
 */
export function isCuaInputAction(
  request: CuaOperation,
): request is Extract<CuaOperation, { method: CuaBeforeActionKind }> {
  return CUA_INPUT_ACTION_METHODS.has(request.method as CuaBeforeActionKind)
}

type CuaApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

function normalizeApprovalOutcome(value: unknown): CuaApprovalOutcome {
  if (value === 'allowed-once' || value === 'rejected' || value === 'cancelled' || value === 'unavailable') {
    return value
  }
  return 'unavailable'
}

/** Stable error code raised when a target window, control, content, or bounds change during human approval. */
export const CUA_ACTION_TARGET_CHANGED_CODE = 'ACTION_TARGET_CHANGED'

/** User- and model-facing explanation raised when an approved CUA target changed before dispatch. */
export const CUA_ACTION_TARGET_CHANGED_MESSAGE = 'The window changed after you approved, so nothing was sent.'

/** Display points an edge may move and still show the same control in the same place. */
const SAME_PLACE_POINTS = 4

/** Roles whose value is running output or a whole document, which changes without the control becoming another one. */
const LIVE_CONTENT_ROLE_RE = /area|document|terminal|log|progress|timer/iu

/** A fact unknown at approval time and learned afterwards is no change; a known fact that differs or vanished is one. */
function factChanged<T>(before: T | undefined, after: T | undefined): boolean {
  return before !== undefined && before !== after
}

/** Titles are the same when they differ only by an unread counter at the start or an unsaved mark. */
function titleChanged(before: string | undefined, after: string | undefined): boolean {
  const plain = (title: string | undefined): string | undefined => title
    ?.replace(/^(?:\s*(?:[([]\d+\+?[)\]]|[*●•]))+\s*/u, '').replace(/\s*[*●•]\s*$/u, '').trim()
  return factChanged(plain(before), plain(after))
}

/**
 * Whether a target read again after an approval is another target than the approved one, so nothing may be sent.
 * Window counters, unsaved marks, live output, and movements within {@link SAME_PLACE_POINTS} leave it the same.
 * A field found to be secure only afterwards always counts as a change.
 * @param before - target the person was asked about.
 * @param after - target read after the approval.
 * @returns `true` when the input must be refused.
 */
export function hasCuaActionTargetChanged(
  before: CuaBeforeActionTarget,
  after: CuaBeforeActionTarget,
): boolean {
  if (
    factChanged(before.app.pid, after.app.pid)
    || factChanged(before.app.bundleId, after.app.bundleId)
    || factChanged(before.app.name, after.app.name)
    || factChanged(before.app.executablePath, after.app.executablePath)
    || factChanged(before.app.displayId, after.app.displayId)
    || factChanged(before.app.appHandle, after.app.appHandle)
    || factChanged(before.windowId, after.windowId)
    || factChanged(before.role, after.role)
    || titleChanged(before.title, after.title)
    || titleChanged(before.windowTitle, after.windowTitle)
    || factChanged(before.axIdentifier, after.axIdentifier)
    || (before.isSecureField ?? false) !== (after.isSecureField ?? false)
  ) return true
  if (factChanged(before.value, after.value) && !LIVE_CONTENT_ROLE_RE.test(before.role ?? '')) return true
  if (before.bounds === undefined) return false
  if (after.bounds === undefined) return true
  const { bounds: was } = before
  const { bounds: is } = after
  return [is.x - was.x, is.y - was.y, is.x + is.width - was.x - was.width, is.y + is.height - was.y - was.height]
    .some(moved => Math.abs(moved) > SAME_PLACE_POINTS)
}

/** Waits before the further looks at a target that seems changed, while the approval card still closes over it. */
const TARGET_LOOK_AGAIN_MS = [120, 240] as const

/**
 * Read the approved target again before its input is sent. A difference is looked at again shortly, because the closing
 * approval card may still cover the target or hold the focus.
 * @param approved - target the person was asked about.
 * @param reinspect - reads the live target.
 * @param signal - cancels the reads and the waits between them.
 * @throws CuaBeforeActionError with `ACTION_TARGET_CHANGED` when the last look still finds another target.
 */
export async function confirmCuaActionTarget(
  approved: CuaBeforeActionTarget,
  reinspect: (signal?: AbortSignal) => Promise<CuaBeforeActionTarget>,
  signal: AbortSignal,
): Promise<void> {
  for (const waitMs of [0, ...TARGET_LOOK_AGAIN_MS]) {
    if (waitMs > 0) await sleep(waitMs, undefined, { signal })
    const fresh = await reinspect(signal)
    signal.throwIfAborted()
    if (!hasCuaActionTargetChanged(approved, fresh)) return
  }
  throw new CuaBeforeActionError(CUA_ACTION_TARGET_CHANGED_CODE, CUA_ACTION_TARGET_CHANGED_MESSAGE)
}

/**
 * Run the `cua/before-action` Cordis waterfall before dispatching an OS input action.
 * Defaults to `{ kind: 'allow' }` when no listener intervenes, throws `NativeError(code, message)` on `'refuse'`,
 * routes `'ask'` through the mounted `approval` service (failing closed when unavailable or denied), and
 * re-verifies `action.target` via `action.reinspect` after `'allowed-once'` so changed targets are never dispatched.
 * @param ctx - Host Cordis context hosting the waterfall and optional `approval` service.
 * @param action - pending CUA input context.
 */
export async function enforceCuaBeforeAction(ctx: Context, action: CuaBeforeAction): Promise<void> {
  action.signal.throwIfAborted()
  const decision = await ctx.waterfall(
    'cua/before-action',
    action,
    () => Promise.resolve<CuaBeforeActionResult>({ kind: 'allow' }),
  )
  action.signal.throwIfAborted()
  switch (decision.kind) {
    case 'allow':
      return
    case 'refuse':
      throw new CuaBeforeActionError(decision.code, decision.message)
    case 'ask': {
      const rawApproval: unknown = ctx.get('approval' as string)
      if (
        typeof rawApproval !== 'object'
        || rawApproval === null
        || !('request' in rawApproval)
        || typeof rawApproval.request !== 'function'
      ) {
        throw new CuaBeforeActionError(
          'APPROVAL_UNAVAILABLE',
          decision.approval.reason ?? 'CUA action requires approval, but no approval service is available',
        )
      }
      const approvalRequest: CuaBeforeActionApproval & { agent: Agent; toolName: string; signal: AbortSignal } = {
        ...decision.approval,
        agent: decision.approval.agent ?? action.agent,
        toolName: decision.approval.toolName ?? 'cua',
        ...(decision.approval.callId !== undefined
          ? { callId: decision.approval.callId }
          : action.callId !== undefined ? { callId: action.callId } : {}),
        signal: decision.approval.signal ?? action.signal,
      }
      const rawOutcome = await (rawApproval.request as (req: typeof approvalRequest) => Promise<unknown>)(approvalRequest)
      action.signal.throwIfAborted()
      const outcome = normalizeApprovalOutcome(rawOutcome)
      switch (outcome) {
        case 'allowed-once': {
          if (action.reinspect !== undefined) await confirmCuaActionTarget(action.target, action.reinspect, action.signal)
          return
        }
        case 'rejected':
          throw new CuaBeforeActionError(
            'APPROVAL_DENIED',
            decision.approval.reason ?? 'CUA action was rejected by the user',
          )
        case 'cancelled':
          throw new CuaBeforeActionError('APPROVAL_CANCELLED', 'CUA action approval was cancelled')
        case 'unavailable':
          throw new CuaBeforeActionError(
            'APPROVAL_UNAVAILABLE',
            decision.approval.reason ?? 'CUA action approval is unavailable',
          )
        default:
          return assertNever(outcome)
      }
    }
    default:
      return assertNever(decision)
  }
}

/** Input details used to construct replayable step-frame result metadata. */
export interface BuildCuaResultMetaOptions {
  /** Validated CUA operation executed. */
  readonly request: CuaOperation
  /** Delivery tier (`1` = AX, `2` = process/window event, `3` = HID/display), omitted for `annotate`. */
  readonly tier?: CuaDeliveryTier | undefined
  /** Resolved accessibility target node when targeting an AX element. */
  readonly matchedNode?: CompressedUiNode | undefined
  /** Latest screenshot attachment identifier for the executing agent when available. */
  readonly frameAttachmentId?: string | undefined
  /** Pixel size of that screenshot; places `relative` coordinates, which record no mark without it. */
  readonly frameSize?: { readonly width: number; readonly height: number } | undefined
}

/**
 * Construct persisted step-frame metadata (`marks`, `tier`, `intent`, `frameAttachmentId`) for a CUA input action or `annotate` call.
 * @param options - executed operation, delivery tier, optional matched AX node, and optional frame attachment identifier.
 * @returns validated {@link CuaResultMeta} object.
 */
export function buildCuaResultMeta(options: BuildCuaResultMetaOptions): CuaResultMeta {
  const { request, tier, matchedNode, frameAttachmentId } = options
  if (request.method === 'annotate') {
    const marks: CuaResultMark[] = request.params.marks.map(mark => ({
      kind: 'annotate',
      bounds: { x: mark.x, y: mark.y, w: mark.w, h: mark.h },
      label: mark.label,
      n: mark.n,
    }))
    return {
      method: 'annotate',
      marks,
      ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
    }
  }
  const params = request.params as Record<string, unknown>
  const intent = CuaActionIntentSchema.safeParse(params.intent)
  const marks: CuaResultMark[] = []
  // Point and drag marks are screenshot pixels. `relative` parameters are thousandths of the frame.
  const pixel = (value: number, axis: 'width' | 'height'): number | undefined => params.relative !== true ? value
    : options.frameSize === undefined ? undefined : Math.round(value / 1000 * options.frameSize[axis])
  if (matchedNode?.bounds !== undefined) {
    marks.push({
      kind: 'target',
      bounds: {
        x: matchedNode.bounds.x,
        y: matchedNode.bounds.y,
        w: matchedNode.bounds.width,
        h: matchedNode.bounds.height,
      },
      label: matchedNode.name || matchedNode.role || matchedNode.shortId || request.method,
    })
  } else if (
    request.method === 'drag'
    && typeof params.fromX === 'number'
    && typeof params.fromY === 'number'
    && typeof params.toX === 'number'
    && typeof params.toY === 'number'
  ) {
    const fromX = pixel(params.fromX, 'width')
    const fromY = pixel(params.fromY, 'height')
    const toX = pixel(params.toX, 'width')
    const toY = pixel(params.toY, 'height')
    if (fromX !== undefined && fromY !== undefined && toX !== undefined && toY !== undefined) {
      marks.push({
        kind: 'drag',
        bounds: { x: Math.min(fromX, toX), y: Math.min(fromY, toY), w: Math.abs(toX - fromX), h: Math.abs(toY - fromY) },
        label: 'drag',
      })
    }
  } else if (typeof params.x === 'number' && typeof params.y === 'number') {
    const x = pixel(params.x, 'width')
    const y = pixel(params.y, 'height')
    if (x !== undefined && y !== undefined) marks.push({ kind: 'target', bounds: { x, y, w: 0, h: 0 }, label: request.method })
  }
  return {
    method: request.method,
    marks,
    ...(tier === undefined ? {} : { tier }),
    ...(intent.success ? { intent: intent.data } : {}),
    ...(frameAttachmentId === undefined ? {} : { frameAttachmentId }),
  }
}

/**
 * Serialize validated {@link CuaResultMeta} into a strict `JsonValue` object without `undefined` properties.
 * @param meta - validated step-frame result metadata.
 * @returns JSON-safe object matching {@link CuaResultMeta}.
 */
export function serializeCuaResultMeta(meta: CuaResultMeta): Record<string, JsonValue> {
  return {
    method: meta.method,
    marks: meta.marks.map(mark => ({
      kind: mark.kind,
      bounds: { x: mark.bounds.x, y: mark.bounds.y, w: mark.bounds.w, h: mark.bounds.h },
      label: mark.label,
      ...(mark.n === undefined ? {} : { n: mark.n }),
    })),
    ...(meta.tier === undefined ? {} : { tier: meta.tier }),
    ...(meta.intent === undefined ? {} : { intent: meta.intent }),
    ...(meta.frameAttachmentId === undefined ? {} : { frameAttachmentId: meta.frameAttachmentId }),
  }
}

/**
 * Project replayable step-frame metadata onto persisted `tool/result` and `tool/ptc-dispatch` events.
 * Returns `CuaResultMeta` for input actions, `annotate`, and `screenshot`, or `null` for non-step discovery calls.
 * @param args - tool call arguments.
 * @param value - canonical JSON value returned by the `cua` tool body.
 * @returns persisted presentation metadata value (never `undefined`).
 */
export function projectCuaPresentationMeta(args: unknown, value: JsonValue): JsonValue {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    if ('meta' in value) {
      const parsed = CuaResultMetaSchema.safeParse(value.meta)
      if (parsed.success) return serializeCuaResultMeta(parsed.data)
    }
    const method = typeof args === 'object' && args !== null && 'method' in args && typeof args.method === 'string'
      ? args.method
      : undefined
    if (method === 'screenshot' && 'attachment' in value) {
      const attachment = value.attachment
      if (
        typeof attachment === 'object'
        && attachment !== null
        && !Array.isArray(attachment)
        && typeof attachment.attachmentId === 'string'
        && attachment.attachmentId.length > 0
      ) {
        return { method: 'screenshot', marks: [], frameAttachmentId: attachment.attachmentId }
      }
    }
  }
  return null
}

/**
 * Native values stay available to programs; only metadata and the stored image enter model content.
 * Strips Host presentation `meta` before serializing non-screenshot results for the model.
 * @param args - the tool call arguments.
 * @param value - the JSON result of the call.
 * @returns the model-visible content blocks.
 */
export function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  // A screenshot without a stored picture is the window as text.
  if ((args as CuaOperation).method !== 'screenshot' || typeof value !== 'object' || value === null || !('attachment' in value)) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && 'meta' in value) {
      const { meta: _meta, ...modelValue } = value
      return [{ type: 'text', text: JSON.stringify(modelValue) }]
    }
    return [{ type: 'text', text: JSON.stringify(value) }]
  }
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

/** Resolve the exact calling model and attachment store before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new Error('CUA screenshots require an attachment store')
  const agent = execution.agent
  const route = await screenModelFor(ctx, agent, execution.signal)
  if (!route.seesImages) {
    throw new Error(`No configured model can see pictures, and "${route.model}" cannot. Work from the window text that getState returns, `
      + 'by element numbers, and tell the person a model with image input would do better.')
  }
  const llm = ctx.get('llm')
  if (!llm) throw new Error('CUA screenshot model route could not be resolved')
  return {
    attachments,
    note: route.note,
    target: (image: ImageAttachmentRef) => llm.imageRequestTarget(route.provider, route.model, image),
  }
}

/** Platform executable, transport, and platform-specific operating instructions. */
export interface CuaBackend {
  helperPath: string
  /** Resolve a source helper before starting connection and request deadlines. */
  prepareHelperPath?: (signal: AbortSignal) => Promise<string>
  createChannel: NativeChannelFactory
  guidance: string
  description: string
  /** Target environment scope served by this native backend; defaults to `'host'`. */
  scope?: ComputerUseScope | undefined
  /** Whether this backend accepts display-scoped `screenshot` and input actions without an `appHandle`; defaults to `false`. */
  fullDisplay?: boolean | undefined
}

/**
 * Answer an `annotate` call: publish the marks as activity and return them without dispatching OS input.
 * @param ctx - context whose root receives `cua/activity`.
 * @param request - validated annotate operation.
 * @param caller - calling Session, display name, and the last frame shown to the agent.
 * @returns copied marks and serialized result metadata.
 */
export function annotateWithoutInput(
  ctx: Context,
  request: Extract<CuaOperation, { method: 'annotate' }>,
  caller: {
    readonly sessionId: Agent['id']
    readonly agentName: string
    readonly frameAttachmentId: string | undefined
  },
): { marks: CuaAnnotateMark[]; meta: Record<string, JsonValue> } {
  const activityEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
  const marks: readonly CuaAnnotateMark[] = request.params.marks
  activityEmitter.emit('cua/activity', {
    sessionId: caller.sessionId,
    agentName: caller.agentName,
    method: 'annotate',
    marks,
    at: Date.now(),
  })
  const meta = serializeCuaResultMeta(buildCuaResultMeta({
    request,
    frameAttachmentId: caller.frameAttachmentId,
  }))
  return { marks: marks.map(mark => ({ ...mark })), meta }
}

function procedureOwner(ctx: Context, agent: Agent) {
  const residentId = boundResidentOfAgent(ctx, agent)
  return residentId === undefined
    ? { residentId: `session:${agent.id}`, scope: { layer: 'session', id: String(agent.id) } }
    : { residentId, scope: { layer: 'agent', id: residentId } }
}

function unsupportedEnvironment(): NativeError {
  return new NativeError(
    'COMPUTER_ENV_UNSUPPORTED',
    'No executable computer-use provider is available for this Agent’s environment. Connect a matching desktop provider before retrying.',
  )
}

/**
 * Isolation of an Agent for choosing prompt guidance.
 * @param ctx - Host context.
 * @param agent - the Agent the prompt is assembled for.
 * @returns its isolation; `undefined` when the binding is unsupported, which the Agent's `cua` call reports itself.
 */
function guidanceIsolationOf(ctx: Context, agent: Agent): ComputerUseIsolation {
  try {
    return isolationOfAgent(ctx, agent)
  } catch (_error: unknown) {
    // unsupportedEnvironment(): prompt assembly keeps Host guidance; the cua call fails with the actionable error.
    return undefined
  }
}

function isolationOfAgent(ctx: Context, agent: Agent): ComputerUseIsolation {
  const bindings: unknown = ctx.get('environmentBindings' as string)
  if (bindings === undefined) return undefined
  if (typeof bindings !== 'object' || bindings === null || !('current' in bindings) || typeof bindings.current !== 'function') {
    throw unsupportedEnvironment()
  }
  const current = (bindings.current as (target: Agent) => unknown)(agent)
  if (current === undefined) return undefined
  if (typeof current !== 'object' || current === null || !('data' in current)) throw unsupportedEnvironment()
  const data = current.data
  if (typeof data !== 'object' || data === null || !('isolation' in data)) throw unsupportedEnvironment()
  const isolation = data.isolation
  if (isolation === 'same-world' || isolation === 'isolated' || isolation === 'container' || isolation === 'vm' || isolation === 'remote') {
    return isolation
  }
  throw unsupportedEnvironment()
}

/**
 * Install authorized CUA calls and Agent-owned native connections.
 * @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
 * @param config - Validated resource limits and live application grants.
 * @param backend - Platform-owned executable, connection factory, and instructions.
 */
export function installCua(ctx: Context, config: CuaConfig, backend: CuaBackend): void {
  const { helperPath } = backend
  const native: NativeClientConfig = {
    helperPath, cwd: process.cwd(), timeoutMs: config.timeoutMs, axTimeoutMs: config.axTimeoutMs,
    connectTimeoutMs: config.connectTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
    maxRequestBytes: config.maxRequestBytes, maxResponseBytes: config.maxResponseBytes, graceMs: config.graceMs,
    textEventIntervalMs: config.textEventIntervalMs,
  }
  const entryId = ctx.fiber.entry?.options.id
  ctx.inject(['settings'], scope => scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber)))
  const access = new ApplicationAccess(ctx, {
    grants: () => config.allowedApps.get().map(grant => ({ ...grant, id: grant.id as CuaApplicationId })),
    get save() {
      const settings = ctx.get('settings')
      if (entryId === undefined || settings === undefined) return undefined
      const descriptor = settings.describe().find(entry => entry.ns === entryId)
      if (!descriptor) return undefined
      return async (grants: readonly CuaApplicationGrant[]) => {
        await settings.mutate(entryId, [{ op: 'set', path: ['allowedApps'], value: grants }], descriptor.revision)
      }
    },
  })
  interface CachedAppTree {
    readonly snapshotId: string
    readonly nodes: readonly CompressedUiNode[]
    readonly stateHash: string
    /** Set after any mutating input action so direct text entry cannot trust stale focus until a fresh `getState`. */
    readonly focusStale?: boolean
  }
  interface ReplayGuardHint {
    readonly role?: string | undefined
    readonly title?: string | undefined
    readonly declaredIntent?: CuaActionIntent | undefined
    readonly bounds?: CuaBounds | undefined
  }
  const clients = new Map<Agent, NativeClient>()
  const lastTrees = new WeakMap<Agent, Map<string, CachedAppTree>>()
  const lastWindows = new WeakMap<Agent, Map<string, readonly CuaWindowInfo[]>>()
  const appIdentities = new WeakMap<Agent, Map<string, CuaAppIdentity>>()
  const lastFrameAttachmentId = new WeakMap<Agent, string>()
  const lastFrameSize = new WeakMap<Agent, { readonly width: number; readonly height: number }>()
  const lastDisplayScale = new WeakMap<Agent, number>()
  const lastAppHandles = new WeakMap<Agent, string>()
  const traces = new WeakMap<Agent, { recorder: CuaTraceRecorder; activeId?: string; latestId?: string }>()
  const localSkills = new WeakMap<Agent, Map<string, CompiledCuaSkill>>()
  const compiledSkillDisposers = new Map<string, () => void>()
  const lifetime = new AbortController()
  const router = ensureCuaRouter(ctx)
  const pending = new Map<Promise<unknown>, Agent>()
  const ownerCleanups = new Map<Agent, {
    close: () => Promise<void>
    release: () => Promise<void>
    signal: AbortSignal
    coordinates: CuaCoordinates
  }>()
  const closedOwners = new WeakSet<Agent>()
  function ownerFor(agent: Agent) {
    if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('orsus-cua agent has been disposed')
    const existing = ownerCleanups.get(agent)
    if (existing) return existing
    const controller = new AbortController()
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => {
      closedOwners.add(agent)
      controller.abort()
      return closing ??= Promise.resolve().then(async () => {
        try {
          await clients.get(agent)?.dispose()
        } finally {
          await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
          clients.delete(agent)
          lastTrees.delete(agent)
          lastWindows.delete(agent)
          appIdentities.delete(agent)
          lastFrameAttachmentId.delete(agent)
          lastFrameSize.delete(agent)
          lastDisplayScale.delete(agent)
          lastAppHandles.delete(agent)
          traces.delete(agent)
          localSkills.delete(agent)
          access.forget(agent)
          ownerCleanups.delete(agent)
        }
      })
    }
    const release = agent.ctx.effect(() => close, 'orsus-cua.agent')
    const owner = { close, release, signal: controller.signal, coordinates: new CuaCoordinates() }
    ownerCleanups.set(agent, owner)
    return owner
  }
  ctx.effect(function* () {
    const providerScope = backend.scope ?? 'host'
    const assertBackendScope = (agent: Agent) => {
      const isolation = isolationOfAgent(ctx, agent)
      const expected = isolation === undefined || isolation === 'same-world' ? 'host' : 'isolated'
      if (providerScope !== 'any' && providerScope !== expected) throw unsupportedEnvironment()
    }
    const providerName = ComputerUseProviderName('orsus-cua')
    const routedActionMethods = new Set<RouterActionKind>(['click', 'setValue', 'hover', 'scroll', 'pressKey', 'typeText'])
    const resolveShortTarget = (
      agent: Agent,
      request: CuaOperation,
    ): { readonly resolved: CuaOperation; readonly targetNode?: CompressedUiNode | undefined } => {
      const raw = request.params as Record<string, unknown>
      if (typeof raw.targetId !== 'string' || typeof raw.appHandle !== 'string') {
        return { resolved: request }
      }
      const cached = lastTrees.get(agent)?.get(raw.appHandle)
      const matched = cached?.nodes.find(node => node.shortId === raw.targetId)
      if (cached === undefined || matched === undefined || matched.elementIndex === undefined) {
        throw new NativeError('STALE_SNAPSHOT', `Unknown or stale short ID "${raw.targetId}"; call getState before targeting it`)
      }
      const { targetId: _targetId, snapshotId, ...rest } = raw
      const nextParams = {
        ...rest,
        snapshotId: typeof snapshotId === 'string' && snapshotId.length > 0 ? snapshotId : cached.snapshotId,
        elementIndex: matched.elementIndex,
      }
      return {
        resolved: Request.parse({ method: request.method, params: nextParams }),
        targetNode: matched,
      }
    }
    const callNative = async (
      rawRequest: CuaOperation,
      execution: Readonly<CuaExecution>,
      replayGuardHint?: ReplayGuardHint,
    ) => {
      const agent = execution.agent
      const signal = execution.signal
      signal.throwIfAborted()
      const { resolved: request, targetNode } = resolveShortTarget(agent, rawRequest)
      const { method, params: parsedParams } = request
      const params = execution.coordinates.parameters(request)
      const client = execution.nativeClient
      const nativeParams = method === 'findApps'
        ? { ...params, maxAppMatches: config.maxAppMatches }
        : method === 'paste'
          ? { ...params, maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
            maxElements: config.maxElements, maxDepth: config.maxDepth }
          : method === 'getState'
            ? (() => {
              const { compressed: _compressed, ...rest } = params
              return { ...rest, maxElements: config.maxElements, maxDepth: config.maxDepth }
            })()
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : method === 'scroll'
                ? (() => {
                  const deltaLinesX = typeof params.deltaLinesX === 'number' ? params.deltaLinesX : 0
                  const deltaLinesY = typeof params.deltaLinesY === 'number'
                    ? params.deltaLinesY
                    : (typeof params.deltaLinesX === 'number' ? 0 : -3)
                  if (typeof params.x !== 'number' && typeof params.y !== 'number' && typeof params.appHandle === 'string') {
                    const win = typeof params.windowId === 'number'
                      ? lastWindows.get(agent)?.get(params.appHandle)?.find(w => w.windowId === params.windowId)
                      : undefined
                    if (win !== undefined) {
                      return {
                        ...params,
                        x: Math.round(win.bounds.width / 2),
                        y: Math.round(win.bounds.height / 2),
                        deltaLinesX,
                        deltaLinesY,
                      }
                    }
                  }
                  return { ...params, deltaLinesX, deltaLinesY }
                })()
                : params
      const requestNative = () => {
        // A pending permission prompt can outlive a switch to another environment.
        assertBackendScope(agent)
        return client.request(method, nativeParams, signal, execution.callId)
      }
      if (method === 'screenshot') {
        const { attachments, target, note } = await screenshotStore(ctx, execution)
        const screenshot = NativeScreenshotResult.parse(await requestNative())
        signal.throwIfAborted()
        const refs = await admitEncodedImages(attachments, [{ data: screenshot.data, mediaType: screenshot.mimeType }])
        signal.throwIfAborted()
        const attachment = refs[0] as ImageAttachmentRef
        const original = attachment.originalDimensions ?? attachment
        if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) {
          throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image')
        }
        const image = await attachments.readImageRequest(attachment, target(attachment), signal)
        signal.throwIfAborted()
        if ('appHandle' in parsedParams) {
          if (screenshot.windowId === undefined) {
            throw new NativeError('NATIVE_PROTOCOL', 'Window screenshot response is missing windowId')
          }
          execution.coordinates.screenshot(parsedParams.appHandle as CuaAppHandle, screenshot.windowId, screenshot.bounds, image)
        } else {
          execution.coordinates.screenshotDisplay(parsedParams.displayId, screenshot.bounds, image)
          if (screenshot.displayId !== undefined && screenshot.displayId !== parsedParams.displayId) {
            execution.coordinates.screenshotDisplay(screenshot.displayId, screenshot.bounds, image)
          }
        }
        lastFrameAttachmentId.set(agent, attachment.attachmentId)
        lastFrameSize.set(agent, { width: image.width, height: image.height })
        if (typeof screenshot.scaleFactor === 'number' && Number.isFinite(screenshot.scaleFactor) && screenshot.scaleFactor > 0) {
          lastDisplayScale.set(agent, screenshot.scaleFactor)
        }
        const base64Data = Buffer.from(image.data).toString('base64')
        const previewEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
        previewEmitter.emit('cua/preview-frame', {
          sessionId: agent.id,
          mimeType: image.mediaType,
          data: base64Data,
          width: image.width,
          height: image.height,
        })
        return { ...screenshot, mimeType: image.mediaType, data: base64Data,
          pixelWidth: image.width, pixelHeight: image.height, coordinateSpace: 'screenshot-pixels', attachment,
          ...(note === undefined ? {} : { note }) }
      }
      const rawParams = parsedParams as Record<string, unknown>
      const appKey = typeof rawParams.appHandle === 'string' ? rawParams.appHandle : undefined
      if (appKey !== undefined) lastAppHandles.set(agent, appKey)
      const cachedBefore = appKey !== undefined ? lastTrees.get(agent)?.get(appKey) : undefined
      const matchedNode = targetNode ?? (
        typeof rawParams.elementIndex === 'number'
          ? cachedBefore?.nodes.find(node => node.elementIndex === rawParams.elementIndex)
          : undefined
      )
      const isDirectFocusAction = request.method === 'typeText' || request.method === 'paste' || request.method === 'pressKey'
      if (isCuaInputAction(request)) {
        const displayIdValue = typeof rawParams.displayId === 'string' ? rawParams.displayId : undefined
        const windowIdValue = typeof rawParams.windowId === 'number' ? rawParams.windowId : undefined
        const isTextEntryAction = request.method === 'typeText' || request.method === 'paste' || request.method === 'setValue'
        const buildTargetFromState = (
          treeEntry: CachedAppTree | undefined,
          windowsEntry: readonly CuaWindowInfo[] | undefined,
        ): CuaBeforeActionTarget => {
          const currentStoredApp = appKey !== undefined ? appIdentities.get(agent)?.get(appKey) : undefined
          const appIdentity: CuaAppIdentity = appKey !== undefined
            ? (currentStoredApp ?? { appHandle: appKey as CuaAppHandle })
            : { ...(displayIdValue === undefined ? {} : { displayId: displayIdValue }) }
          const resolvedNode = targetNode !== undefined
            ? treeEntry?.nodes.find(node => node.shortId === targetNode.shortId || node.elementIndex === targetNode.elementIndex)
            : typeof rawParams.elementIndex === 'number'
              ? treeEntry?.nodes.find(node => node.elementIndex === rawParams.elementIndex)
              : undefined
          const resolvedFocused = resolvedNode === undefined && isDirectFocusAction && treeEntry?.focusStale !== true
            ? treeEntry?.nodes.find(node => node.states.includes('focused'))
            : undefined
          const node = resolvedNode ?? resolvedFocused
          const windowRecord = windowIdValue !== undefined
            ? windowsEntry?.find(win => win.windowId === windowIdValue)
            : windowsEntry?.length === 1 ? windowsEntry[0] : undefined
          const targetBounds: CuaBounds | undefined = node?.bounds
            ?? (typeof rawParams.fromX === 'number' && typeof rawParams.fromY === 'number'
              && typeof rawParams.toX === 'number' && typeof rawParams.toY === 'number'
              ? {
                x: Math.min(rawParams.fromX, rawParams.toX),
                y: Math.min(rawParams.fromY, rawParams.toY),
                width: Math.abs(rawParams.toX - rawParams.fromX),
                height: Math.abs(rawParams.toY - rawParams.fromY),
              }
              : typeof rawParams.x === 'number' && typeof rawParams.y === 'number'
                ? { x: rawParams.x, y: rawParams.y, width: 0, height: 0 }
                : windowRecord?.bounds ?? replayGuardHint?.bounds)
          const targetRole = isTextEntryAction
            ? (node?.rawRole || node?.role)
            : (node?.role ?? replayGuardHint?.role)
          const targetAxIdentifier = node?.identifier
          const targetIsSecure = node !== undefined
            ? (node.states.some(state => /^(?:secure|password|protected)$/iu.test(state))
              || /secure|password/iu.test(node.rawRole)
              || (node.subrole !== undefined && /secure|password/iu.test(node.subrole)))
            : undefined
          const targetTitle = node?.name || replayGuardHint?.title || windowRecord?.title || currentStoredApp?.name
          const resolvedWinId = windowRecord?.windowId ?? windowIdValue
          const resolvedWinTitle = windowRecord?.title
          return {
            app: appIdentity,
            ...(resolvedWinId === undefined ? {} : { windowId: resolvedWinId }),
            ...(resolvedWinTitle === undefined || resolvedWinTitle.length === 0 ? {} : { windowTitle: resolvedWinTitle }),
            ...(targetRole === undefined ? {} : { role: targetRole }),
            ...(targetTitle === undefined || targetTitle.length === 0 ? {} : { title: targetTitle }),
            ...(node?.value === undefined ? {} : { value: node.value }),
            ...(targetBounds === undefined ? {} : { bounds: targetBounds }),
            ...(targetAxIdentifier === undefined ? {} : { axIdentifier: targetAxIdentifier }),
            ...(targetIsSecure === undefined ? {} : { isSecureField: targetIsSecure }),
          }
        }
        const initialWindows = appKey !== undefined ? lastWindows.get(agent)?.get(appKey) : undefined
        const beforeTarget = buildTargetFromState(cachedBefore, initialWindows)
        const hadObservedState = appKey !== undefined && (cachedBefore !== undefined || initialWindows !== undefined)
        const reinspect = async (reinspectSignal?: AbortSignal): Promise<CuaBeforeActionTarget> => {
          const activeSignal = reinspectSignal === undefined ? signal : AbortSignal.any([signal, reinspectSignal])
          activeSignal.throwIfAborted()
          assertBackendScope(agent)
          if (!hadObservedState) {
            return buildTargetFromState(
              appKey === undefined ? undefined : lastTrees.get(agent)?.get(appKey),
              appKey === undefined ? undefined : lastWindows.get(agent)?.get(appKey),
            )
          }
          const rawFresh = await client.request(
            'getState',
            {
              appHandle: appKey,
              ...(windowIdValue === undefined ? {} : { windowId: windowIdValue }),
              maxElements: config.maxElements,
              maxDepth: config.maxDepth,
            },
            activeSignal,
            execution.callId,
          )
          activeSignal.throwIfAborted()
          const freshState = StateResult.parse(rawFresh)
          execution.coordinates.observe(freshState.appHandle, freshState.windows, freshState.windowId ?? undefined)
          let windowsByApp = lastWindows.get(agent)
          if (windowsByApp === undefined) {
            windowsByApp = new Map()
            lastWindows.set(agent, windowsByApp)
          }
          windowsByApp.set(freshState.appHandle, freshState.windows)
          const compressed = assignStableShortIds(parseAxTreeText(freshState.tree))
          const stateHash = computeTreeStateHash(compressed)
          const freshTree: CachedAppTree = {
            snapshotId: freshState.snapshotId,
            nodes: compressed,
            stateHash,
            focusStale: false,
          }
          let byApp = lastTrees.get(agent)
          if (byApp === undefined) {
            byApp = new Map()
            lastTrees.set(agent, byApp)
          }
          byApp.set(freshState.appHandle, freshTree)
          if ('snapshotId' in nativeParams && typeof nativeParams.snapshotId === 'string') {
            nativeParams.snapshotId = freshState.snapshotId
          }
          return buildTargetFromState(freshTree, freshState.windows)
        }
        const residentId = boundResidentOfAgent(ctx, agent)
        const frameAttachmentId = lastFrameAttachmentId.get(agent)
        await enforceCuaBeforeAction(ctx, {
          ...cuaCallerFields(agent, residentId, frameAttachmentId),
          target: beforeTarget,
          action: request.method,
          ...declaredActionFields(rawParams, replayGuardHint?.declaredIntent),
          ...(request.method === 'performSecondaryAction' ? { secondaryAction: request.params.action } : {}),
          callId: execution.callId,
          signal,
          reinspect,
        })
        signal.throwIfAborted()
      }

      let result: JsonValue
      let winningTier: ActionTier = typeof rawParams.elementIndex === 'number' ? 'L1' : 'L2'
      let actionLatencyMs = 0

      const markFocusStale = (): void => {
        const byApp = lastTrees.get(agent)
        if (byApp === undefined) return
        if (appKey !== undefined) {
          const entry = byApp.get(appKey)
          if (entry !== undefined && entry.focusStale !== true) {
            byApp.set(appKey, { ...entry, focusStale: true })
          }
          return
        }
        for (const [key, entry] of byApp) {
          if (entry.focusStale !== true) byApp.set(key, { ...entry, focusStale: true })
        }
      }
      if (routedActionMethods.has(method as RouterActionKind)) {
        const actionKind = method as RouterActionKind
        const startedAt = performance.now()
        let capturedResult: JsonValue | undefined
        let capturedError: Error | undefined
        let dispatchedNative = false
        const invokeNative = async (): Promise<void> => {
          dispatchedNative = true
          try {
            capturedResult = await requestNative()
          } catch (error) {
            const err = error instanceof Error
              ? error
              : new Error(typeof error === 'string' ? error : 'CUA action failed', { cause: error })
            capturedError = err
            throw err
          }
        }
        const fallbackCoords = cuaActionPoint(rawParams, matchedNode?.bounds)
        const l1Adapter: L1AccessibilityAdapter | undefined =
          typeof rawParams.elementIndex === 'number' || actionKind === 'pressKey' || actionKind === 'typeText'
            ? {
              getTree: () => Promise.resolve(cachedBefore?.nodes ?? []),
              clickNode: async () => { await invokeNative() },
              setValue: async () => { await invokeNative() },
              hoverNode: async () => { await invokeNative() },
              pressKey: async () => { await invokeNative() },
              typeText: async () => { await invokeNative() },
            }
            : undefined
        const l2Adapter: L2VisualAdapter = {
          groundAndExecute: async () => {
            if (dispatchedNative && capturedError !== undefined) {
              return { handled: false, reason: capturedError.message }
            }
            await invokeNative()
            return { handled: true, coords: fallbackCoords ?? [0, 0] }
          },
        }
        const routerRequest: RouterActionRequest = {
          kind: actionKind,
          intent: `${actionKind} ${matchedNode?.name || matchedNode?.shortId || appKey || 'target'}`,
          ...(matchedNode === undefined ? {} : {
            shortId: matchedNode.shortId,
            semanticAnchor: { role: matchedNode.role, name: matchedNode.name, semanticPath: matchedNode.semanticPath },
          }),
          ...(typeof rawParams.value === 'string' ? { value: rawParams.value } : {}),
          ...(typeof rawParams.text === 'string' ? { value: rawParams.text } : {}),
          ...(typeof rawParams.key === 'string' ? { key: rawParams.key } : {}),
          ...(typeof rawParams.deltaLinesX === 'number' ? { deltaX: rawParams.deltaLinesX } : {}),
          ...(typeof rawParams.deltaLinesY === 'number' ? { deltaY: rawParams.deltaLinesY } : {}),
          ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
          minTier: l1Adapter === undefined && typeof rawParams.x === 'number' ? 'L2' : 'L0',
          verify: false,
        }
        const routed = await router.executeWithAdapters(routerRequest, { l1Adapter, l2Adapter }, signal)
        markFocusStale()
        actionLatencyMs = Math.max(0, Math.round(performance.now() - startedAt))
        if (capturedError !== undefined) throw capturedError
        if (!routed.ok) {
          throw new NativeError('ACTION_FAILED', routed.error ?? `Action ${method} failed across L0/L1/L2`)
        }
        winningTier = routed.tier
        result = capturedResult ?? {
          dispatched: true,
          verified: routed.verified,
          ...(routed.verified
            ? {
              stateChanged: routed.stateChanged,
              diffSummary: routed.diffSummary,
              ...(routed.postStateHash === undefined ? {} : { stateHash: routed.postStateHash }),
            }
            : {}),
        }
        // Record trajectory step for L5 deterministic skill compilation.
        let recording = traces.get(agent)
        if (recording === undefined) {
          recording = { recorder: new CuaTraceRecorder() }
          traces.set(agent, recording)
        }
        let traceId = recording.activeId
        if (traceId === undefined) {
          traceId = recording.recorder.startTrace({
            name: `cua-session-${agent.id}`,
            description: `Recorded GUI workflow for agent ${agent.id}`,
            ...(appKey === undefined ? {} : { appSelector: appKey }),
          })
          recording.activeId = traceId
          recording.latestId = traceId
        }
        const preStateHash = cachedBefore?.stateHash ?? 'unobserved'
        const postHash = typeof result === 'object' && !Array.isArray(result) && typeof result.stateHash === 'string'
          ? result.stateHash
          : preStateHash
        const parsedStepIntent = CuaActionIntentSchema.safeParse(rawParams.intent)
        recording.recorder.recordStep(traceId, {
          preStateHash,
          postStateHash: postHash,
          intent: routerRequest.intent ?? actionKind,
          action: actionKind,
          tier: winningTier,
          semanticAnchor: {
            ...(matchedNode === undefined ? {} : {
              shortId: matchedNode.shortId,
              role: matchedNode.role,
              name: matchedNode.name,
              semanticPath: matchedNode.semanticPath,
            }),
          },
          ...(fallbackCoords === undefined ? {} : { fallbackCoords }),
          ...(typeof rawParams.value === 'string' ? { inputValue: rawParams.value } : {}),
          ...(typeof rawParams.text === 'string' ? { inputValue: rawParams.text } : {}),
          ...(actionKind === 'scroll' ? { inputValue: JSON.stringify([rawParams.deltaLinesX, rawParams.deltaLinesY]) } : {}),
          ...(typeof rawParams.key === 'string' ? { key: rawParams.key } : {}),
          ...(parsedStepIntent.success ? { declaredIntent: parsedStepIntent.data } : {}),
          postAssertion: { requireStateChange: false },
          latencyMs: actionLatencyMs,
          verified: true,
        })
      } else {
        try {
          result = method === 'paste'
            ? await withFileLock(join(tmpdir(), 'orsus-cua-system-clipboard'), requestNative, { waitMs: config.timeoutMs, signal })
            : await requestNative()
        } finally {
          if (isCuaInputAction(request) || method === 'getApp') markFocusStale()
        }
      }
      if (method === 'getApp') {
        const prepared = AppResult.extend({ pid: AppResult.shape.pid.nullable() }).parse(result)
        const { authorization } = z.object({ authorization: ApplicationAuthorizationResult }).parse(result)
        await access.select(agent, client, prepared.appHandle, authorization, signal)
        signal.throwIfAborted()
        const selected = prepared.pid === null
          ? AppResult.parse(await access.run(client, prepared.appHandle, signal,
            signal => client.request('launchApp', { appHandle: prepared.appHandle }, signal, execution.callId)))
          : AppResult.parse(prepared)
        if (selected.appHandle !== prepared.appHandle) throw new NativeError('NATIVE_PROTOCOL', 'Launched application has another handle')
        lastAppHandles.set(agent, selected.appHandle)
        let identities = appIdentities.get(agent)
        if (identities === undefined) {
          identities = new Map()
          appIdentities.set(agent, identities)
        }
        identities.set(selected.appHandle, {
          appHandle: selected.appHandle,
          pid: selected.pid,
          name: selected.name,
          ...(selected.bundleId === undefined ? {} : { bundleId: selected.bundleId }),
          executablePath: authorization.executablePath,
        })
        return selected
      }
      signal.throwIfAborted()
      if (method === 'getCapabilities') {
        const raw = z.record(z.string(), z.json()).parse(result)
        const fullDisplay = backend.fullDisplay === true && (typeof raw.fullDisplay === 'boolean' ? raw.fullDisplay : true)
        const methods = Array.isArray(raw.methods)
          ? (raw.methods.includes('annotate') ? raw.methods : [...raw.methods, 'annotate'])
          : undefined
        return {
          ...raw,
          ...(methods === undefined ? {} : { methods }),
          coordinateSpace: 'screenshot-pixels',
          fullDisplay,
        }
      }
      if (method === 'getState') {
        const state = StateResult.parse(result)
        execution.coordinates.observe(state.appHandle, state.windows, state.windowId ?? undefined)
        let windowsByApp = lastWindows.get(agent)
        if (windowsByApp === undefined) {
          windowsByApp = new Map()
          lastWindows.set(agent, windowsByApp)
        }
        windowsByApp.set(state.appHandle, state.windows)
        const compressed = assignStableShortIds(parseAxTreeText(state.tree))
        const stateHash = computeTreeStateHash(compressed)
        let byApp = lastTrees.get(agent)
        if (byApp === undefined) {
          byApp = new Map()
          lastTrees.set(agent, byApp)
        }
        const prior = byApp.get(state.appHandle)
        if (prior !== undefined && prior.nodes.length > 0 && compressed.length > 0) {
          verifyPostActionDiff(prior.nodes, compressed)
        }
        byApp.set(state.appHandle, { snapshotId: state.snapshotId, nodes: compressed, stateHash, focusStale: false })
        const wantCompressed = (parsedParams as { readonly compressed?: boolean }).compressed === true
        if (wantCompressed && compressed.length > 0) {
          const compressedTree = renderCompressedTree(compressed)
          return {
            ...state,
            tree: compressedTree,
            compressedTree,
            stateHash,
          }
        }
        return state
      }
      if (method === 'listWindows') {
        const windows = WindowsResult.parse(result)
        const appHandle = parsedParams.appHandle as CuaAppHandle
        execution.coordinates.observe(appHandle, windows)
        let windowsByApp = lastWindows.get(agent)
        if (windowsByApp === undefined) {
          windowsByApp = new Map()
          lastWindows.set(agent, windowsByApp)
        }
        windowsByApp.set(appHandle, windows)
      }
      const activityEmitter = ctx.root as Context & { emit(name: string, payload: unknown): void }
      const cursorX = typeof rawParams.x === 'number'
        ? rawParams.x
        : matchedNode?.bounds !== undefined ? Math.round(matchedNode.bounds.x + matchedNode.bounds.width / 2) : undefined
      const cursorY = typeof rawParams.y === 'number'
        ? rawParams.y
        : matchedNode?.bounds !== undefined ? Math.round(matchedNode.bounds.y + matchedNode.bounds.height / 2) : undefined
      const maybeOptions = (agent as { readonly options?: { readonly name?: string } }).options
      activityEmitter.emit('cua/activity', {
        sessionId: agent.id,
        agentName: maybeOptions?.name ?? 'Orsus',
        method,
        ...(cursorX === undefined ? {} : { x: cursorX }),
        ...(cursorY === undefined ? {} : { y: cursorY }),
        ...(matchedNode?.bounds === undefined ? {} : { targetBounds: matchedNode.bounds }),
        tier: winningTier,
        at: Date.now(),
      })
      if (isCuaInputAction(request) && typeof result === 'object' && result !== null && !Array.isArray(result)) {
        const isSystemPointerHover = method === 'hover' && result.hoverRoute === 'system-pointer'
        const deliveryTier: CuaDeliveryTier = isDisplayScopedOperation(request) || isSystemPointerHover
          ? 3
          : typeof rawParams.elementIndex === 'number'
            ? 1
            : 2
        const meta = serializeCuaResultMeta(buildCuaResultMeta({
          request,
          tier: deliveryTier,
          matchedNode,
          frameAttachmentId: lastFrameAttachmentId.get(agent),
          frameSize: lastFrameSize.get(agent),
        }))
        return { ...result, meta }
      }
      return result
    }
    type CuaToolExecution = Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]
    const executeNative = async (
      args: Record<string, unknown>,
      execution: CuaToolExecution,
      replayGuardHint?: ReplayGuardHint,
    ) => {
      const request = Request.parse(args)
      const agent = executionAgent(execution)
      assertBackendScope(agent)
      execution.signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const owner = ownerFor(agent)
      const signal = AbortSignal.any([execution.signal, lifetime.signal, owner.signal])
      signal.throwIfAborted()
      if (request.method === 'annotate') {
        const maybeOptions = (agent as { readonly options?: { readonly name?: string } }).options
        return annotateWithoutInput(ctx, request, {
          sessionId: agent.id,
          agentName: maybeOptions?.name ?? 'Orsus',
          frameAttachmentId: lastFrameAttachmentId.get(agent),
        })
      }
      if (isDisplayScopedOperation(request) && backend.fullDisplay !== true) {
        throw new NativeError(
          'FULL_DISPLAY_UNSUPPORTED',
          `Method "${request.method}" without an appHandle requires a provider with fullDisplay: true`,
        )
      }
      const operation = (async () => {
        const previous = clients.get(agent)
        if (previous?.disposed) await previous.dispose()
        signal.throwIfAborted()
        let client = clients.get(agent)
        if ('appHandle' in request.params && !client) {
          throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp before reading or controlling it')
        }
        let clientConfig = native
        if (backend.prepareHelperPath && (!client || (client.disposed && !('appHandle' in request.params)))) {
          clientConfig = { ...native, helperPath: await backend.prepareHelperPath(signal) }
          signal.throwIfAborted()
          // Another call for this Agent may have installed its client during preparation.
          client = clients.get(agent)
        }
        if (!client || (client.disposed && !('appHandle' in request.params))) {
          client = new NativeClient(ctx, clientConfig, backend.createChannel, (message) => { ctx.logger.debug(message) })
          clients.set(agent, client)
          owner.coordinates = new CuaCoordinates()
        }
        const nativeClient = client
        const dispatch = async (signal: AbortSignal) => {
          const scoped = { ...execution, agent, signal, nativeClient, coordinates: owner.coordinates }
          const result = await callNative(request, scoped, replayGuardHint)
          signal.throwIfAborted()
          return result
        }
        return 'appHandle' in request.params
          ? access.run(nativeClient, request.params.appHandle as CuaAppHandle, signal, dispatch)
          : dispatch(signal)
      })()
      pending.set(operation, agent)
      try {
        return await operation
      } finally {
        pending.delete(operation)
      }
    }
    yield ctx.computerUse.register(providerName, {
      scope: providerScope,
      execute: (args, execution) => executeNative(
        args,
        execution as Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
      ),
    })
    yield async () => {
      lifetime.abort()
      for (const disposeSkill of compiledSkillDisposers.values()) {
        try { disposeSkill() } catch (_disposeError) { /* keep teardown draining remaining resources */ }
      }
      compiledSkillDisposers.clear()
      const permissions = Promise.allSettled([access.dispose()])
      await Promise.allSettled(pending.keys())
      const owners = [...ownerCleanups.values()]
      const results = await Promise.allSettled(owners.map(owner => owner.close()))
      const releases = await Promise.allSettled(owners.map(owner => owner.release()))
      const errors: unknown[] = []
      for (const result of [...await permissions, ...results, ...releases]) if (result.status === 'rejected') errors.push(result.reason)
      if (errors.length > 0) throw new AggregateError(errors, 'orsus-cua helper cleanup failed')
    }
    const lookAgain = new CuaLookAgainGate()
    yield ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (frame.type === 'start') lookAgain.startReply(agent)
    })
    const cuaTool = {
      name: 'cua', description: backend.description,
      parameters: cuaToolParameters(),
      output: { schema: {}, render: renderResult, presentationMeta: projectCuaPresentationMeta },
      async execute(args: Record<string, unknown>, execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1]) {
        const agent = executionAgent(execution)
        const target = ctx.computerUse.resolveFor(isolationOfAgent(ctx, agent))
        if (target?.execute === undefined) throw unsupportedEnvironment()
        const execute = target.execute
        return await lookAgain.run(agent, args, execution.parent !== undefined, async () => await execute(args, execution) as JsonValue)
      },
    }
    const jsonTextOutput = {
      schema: {},
      render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value) }],
    }
    async function compileRoutine(agent: Agent, args: Record<string, unknown>, request: AbortSignal) {
      assertBackendScope(agent)
      const signal = AbortSignal.any([request, lifetime.signal, ownerFor(agent).signal])
      signal.throwIfAborted()
      const recording = traces.get(agent)
      const requestedTraceId = typeof args.traceId === 'string' && args.traceId.length > 0
        ? args.traceId
        : recording?.activeId ?? recording?.latestId
      if (recording === undefined || requestedTraceId === undefined) {
        throw new Error('No recorded CUA trajectory is available to compile; execute CUA actions first')
      }
      const trace = recording.recorder.finishTrace(requestedTraceId)
      if (recording.activeId === requestedTraceId) delete recording.activeId
      const skill = compileTraceToSkill(trace, {
        skillName: typeof args.skillName === 'string' ? args.skillName : undefined,
        description: typeof args.description === 'string' ? args.description : undefined,
        maxRetries: typeof args.maxRetries === 'number' ? args.maxRetries : undefined,
      })
      const appHandleForTrace = trace.appSelector ?? lastAppHandles.get(agent)
      const appIdentity = appHandleForTrace === undefined ? undefined : appIdentities.get(agent)?.get(appHandleForTrace)
      const environmentFingerprint = buildCuaEnvironmentFingerprint({
        app: appIdentity,
        displayScale: lastDisplayScale.get(agent),
      })
      const memoryIngest = await ingestCompiledSkillCandidate(ctx, {
        ...procedureOwner(ctx, agent),
        skill,
        trace,
        environmentFingerprint,
        sessionId: String(agent.id),
      })
      let registered: Awaited<ReturnType<typeof registerCompiledSkill>> | undefined
      if (!memoryIngest.ingested) {
        signal.throwIfAborted()
        const persistDir = typeof args.persistDir === 'string' && args.persistDir.length > 0
          ? args.persistDir
          : join(homedir(), '.orsus', 'skills')
        compiledSkillDisposers.get(skill.name)?.()
        registered = await registerCompiledSkill(ctx, skill, { persistDir })
        if (signal.aborted) {
          registered.dispose()
          signal.throwIfAborted()
        }
        const skills = localSkills.get(agent) ?? new Map<string, CompiledCuaSkill>()
        skills.set(skill.name, skill)
        localSkills.set(agent, skills)
        compiledSkillDisposers.set(skill.name, registered.dispose)
      }
      return {
        name: skill.name,
        description: skill.description,
        traceId: skill.traceId,
        steps: skill.steps.length,
        parameters: skill.parameters.map(param => ({
          name: param.name,
          description: param.description,
          ...(param.defaultValue === undefined ? {} : { defaultValue: param.defaultValue }),
          required: param.required,
        })),
        registeredInCatalog: registered?.registeredInCatalog ?? false,
        ...(registered?.persistedSkillPath === undefined ? {} : { persistedSkillPath: registered.persistedSkillPath }),
        ...(registered?.persistedSourcePath === undefined ? {} : { persistedSourcePath: registered.persistedSourcePath }),
        environmentFingerprint: {
          os: environmentFingerprint.os,
          arch: environmentFingerprint.arch,
          ...(environmentFingerprint.appBundleId === undefined ? {} : { appBundleId: environmentFingerprint.appBundleId }),
          ...(environmentFingerprint.appName === undefined ? {} : { appName: environmentFingerprint.appName }),
          ...(environmentFingerprint.appVersion === undefined ? {} : { appVersion: environmentFingerprint.appVersion }),
          ...(environmentFingerprint.displayScale === undefined ? {} : { displayScale: environmentFingerprint.displayScale }),
        },
        ingestedInMemory: memoryIngest.ingested,
        ...(memoryIngest.ingested
          ? {
            procedureId: memoryIngest.record.procedureId,
            factId: memoryIngest.record.factId,
            reviewState: memoryIngest.record.reviewState,
          }
          : {}),
      }
    }
    const skillStore: CuaSkillStore = {
      async compileRoutine(agent, name, signal) {
        signal.throwIfAborted()
        if (traces.get(agent)?.activeId === undefined) return { skillName: name ?? '', stepCount: 0 }
        const result = await compileRoutine(agent, { skillName: name }, signal)
        return { skillName: result.name, stepCount: result.steps, pendingReview: result.ingestedInMemory }
      },
    }
    const compileSkillTool = {
      name: 'cua_compile_skill',
      description: 'Compile this Agent’s recorded CUA steps into a deterministic verify_and_retry skill. With Memory enabled, a person must approve it before replay. Otherwise, save it locally and register it in the skill catalog.',
      parameters: {
        type: 'object',
        properties: {
          traceId: { type: 'string', description: 'Optional trace identifier; defaults to the active or latest recorded CUA trace.' },
          skillName: { type: 'string', description: 'Optional kebab-case skill name override.' },
          description: { type: 'string', description: 'Optional workflow description override.' },
          maxRetries: { type: 'integer', minimum: 0, maximum: 10, description: 'Retry budget per step on assertion drift.' },
          persistDir: { type: 'string', description: 'Local skill directory when Memory is disabled. Defaults to ~/.orsus/skills.' },
        },
        additionalProperties: false,
      } satisfies Record<string, JsonValue>,
      output: jsonTextOutput,
      async execute(args: Record<string, unknown>, execution: CuaToolExecution): Promise<JsonValue> {
        return await compileRoutine(executionAgent(execution), args, execution.signal)
      },
    }
    const replaySkillTool = {
      name: 'cua_replay_skill',
      description: 'Replay a local or Memory-approved CUA skill with L0 -> L1 -> L2 anchor fallback and verify_and_retry assertions. A mismatch with the recorded environment blocks replay.',
      parameters: {
        type: 'object',
        properties: {
          skillName: { type: 'string', description: 'Compiled CUA skill name or approved procedure ID.' },
          appHandle: { type: 'string', description: 'Optional target application handle; defaults to the Agent’s last selected app.' },
          params: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description: 'Optional parameter values overriding recorded defaults.',
          },
        },
        required: ['skillName'],
        additionalProperties: false,
      } satisfies Record<string, JsonValue>,
      output: jsonTextOutput,
      async execute(args: Record<string, unknown>, execution: CuaToolExecution): Promise<JsonValue> {
        const agent = executionAgent(execution)
        assertBackendScope(agent)
        const skillName = typeof args.skillName === 'string' ? args.skillName : ''
        const { residentId, scope } = procedureOwner(ctx, agent)
        const appHandle = typeof args.appHandle === 'string' && args.appHandle.length > 0
          ? args.appHandle
          : lastAppHandles.get(agent)
        const appIdentity = appHandle === undefined ? undefined : appIdentities.get(agent)?.get(appHandle)
        const currentFingerprint = buildCuaEnvironmentFingerprint({
          app: appIdentity,
          displayScale: lastDisplayScale.get(agent),
        })
        let skill = ctx.get('memoryEngine' as string) === undefined ? localSkills.get(agent)?.get(skillName) : undefined
        let procedure: CuaProcedureMemoryRecord | undefined
        if (skill === undefined) {
          const [exact] = await recallCuaSkillsFromMemory(ctx, {
            residentId,
            scopes: [scope],
            query: skillName,
            exact: true,
            currentFingerprint,
            limit: 1,
          })
          if (exact === undefined) {
            throw new Error(`Unknown compiled CUA skill "${skillName}"`)
          }
          if (!exact.compatibility.compatible) {
            const reasons = exact.compatibility.differences
              .filter(diff => diff.severity === 'incompatible')
              .map(diff => diff.reason)
              .join('; ')
            throw new NativeError(
              'ENVIRONMENT_FINGERPRINT_MISMATCH',
              `Cannot replay CUA procedure "${exact.procedure.skillName}": ${reasons}`,
            )
          }
          skill = reconstructCompiledSkillFromProcedure(exact.procedure)
          procedure = exact.procedure
        }
        if (appHandle === undefined) {
          throw new NativeError('APP_ACCESS_REQUIRED', 'Select an application with getApp or pass appHandle before replaying a CUA skill')
        }
        const rawParams = typeof args.params === 'object' && args.params !== null && !Array.isArray(args.params)
          ? Object.fromEntries(Object.entries(args.params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
          : {}
        let latestWindowId: number | undefined
        const runtime: SkillReplayRuntime = {
          isFatalStepError: isCuaBeforeActionError,
          canRetryStepError: error => error instanceof NativeError && error.code === 'STALE_SNAPSHOT',
          async observeState(signal): Promise<ReplayObservedState> {
            const stateResult = await executeNative(
              { method: 'getState', params: { appHandle } },
              { ...execution, signal: signal ?? execution.signal },
            )
            const parsed = StateResult.parse(stateResult)
            latestWindowId = parsed.focusedWindowId ?? parsed.windowId ?? parsed.windows[0]?.windowId
            const cached = lastTrees.get(agent)?.get(appHandle)
            const nodes = cached?.nodes ?? assignStableShortIds(parseAxTreeText(parsed.tree))
            return {
              nodes,
              stateHash: cached?.stateHash ?? computeTreeStateHash(nodes),
              windowTitle: parsed.windows.find(win => win.windowId === latestWindowId)?.title,
            }
          },
          async executeStep(step: CuaTraceStep, tier: ActionTier, resolvedValue: string | undefined, signal): Promise<void> {
            const scopedExec = { ...execution, signal: signal ?? execution.signal }
            const guardHint: ReplayGuardHint = {
              ...(step.semanticAnchor.role === undefined ? {} : { role: step.semanticAnchor.role }),
              title: step.semanticAnchor.name || step.intent,
              ...(step.declaredIntent === undefined ? {} : { declaredIntent: step.declaredIntent }),
              ...(step.fallbackCoords === undefined
                ? {}
                : { bounds: { x: step.fallbackCoords[0], y: step.fallbackCoords[1], width: 0, height: 0 } }),
            }
            const intentParam = step.declaredIntent === undefined ? {} : { intent: step.declaredIntent }
            if (step.action === 'pressKey' && step.key !== undefined) {
              await executeNative({ method: 'pressKey', params: { appHandle, key: step.key, ...intentParam } }, scopedExec, guardHint)
              return
            }
            if (step.action === 'typeText' && resolvedValue !== undefined) {
              await executeNative({ method: 'typeText', params: { appHandle, text: resolvedValue, ...intentParam } }, scopedExec, guardHint)
              return
            }
            if (step.action === 'waitForNode') {
              await runtime.observeState(signal)
              return
            }
            if (tier !== 'L2' && step.semanticAnchor.shortId !== undefined) {
              if (step.action === 'click') {
                await executeNative(
                  { method: 'click', params: { appHandle, targetId: step.semanticAnchor.shortId, ...intentParam } },
                  scopedExec,
                  guardHint,
                )
                return
              }
              if (step.action === 'setValue' && resolvedValue !== undefined) {
                await executeNative(
                  { method: 'setValue', params: { appHandle, targetId: step.semanticAnchor.shortId, value: resolvedValue, ...intentParam } },
                  scopedExec,
                  guardHint,
                )
                return
              }
              if (step.action === 'hover') {
                await executeNative(
                  { method: 'hover', params: { appHandle, targetId: step.semanticAnchor.shortId } },
                  scopedExec,
                  guardHint,
                )
                return
              }
            }
            if (step.fallbackCoords !== undefined && latestWindowId !== undefined) {
              const [x, y] = step.fallbackCoords
              if (step.action === 'click') {
                await executeNative(
                  { method: 'click', params: { appHandle, windowId: latestWindowId, x, y, ...intentParam } },
                  scopedExec,
                  guardHint,
                )
                return
              }
              if (step.action === 'hover') {
                await executeNative(
                  { method: 'hover', params: { appHandle, windowId: latestWindowId, x, y } },
                  scopedExec,
                  guardHint,
                )
                return
              }
              if (step.action === 'scroll') {
                if (step.inputValue === undefined) {
                  throw new NativeError('SCROLL_DELTA_REQUIRED', 'Record this routine again to capture the scroll direction and distance')
                }
                const [deltaLinesX, deltaLinesY] = z.tuple([z.number(), z.number()]).parse(JSON.parse(step.inputValue))
                await executeNative(
                  { method: 'scroll', params: { appHandle, windowId: latestWindowId, x, y, deltaLinesX, deltaLinesY } },
                  scopedExec,
                  guardHint,
                )
                return
              }
            }
            throw new Error(`No executable anchor or coordinates available for replay step ${step.index} (${step.intent})`)
          },
        }
        const replay = await replayCompiledSkill(skill, runtime, rawParams, { signal: execution.signal })
        const failedStep = replay.stepOutcomes.find(outcome => !outcome.ok)
        const recordedOutcome = procedure === undefined
          ? { recorded: false as const }
          : await recordCompiledSkillReplayOutcome(ctx, {
            residentId,
            scopes: [procedure.scope],
            procedureId: procedure.procedureId,
            outcome: {
              succeeded: replay.ok,
              ...(failedStep === undefined ? {} : { failedStepIndex: failedStep.stepIndex }),
              ...(replay.failure === undefined ? {} : { reason: replay.failure }),
              environmentFingerprint: currentFingerprint,
              sessionId: String(agent.id),
              ...(replay.haltedByGuard === true ? { haltedByGuard: true } : {}),
              ...(replay.guardCode === undefined ? {} : { guardCode: replay.guardCode }),
            },
          })
        if (replay.haltedByGuard === true) {
          throw new CuaBeforeActionError(
            replay.guardCode ?? 'GUARD_REFUSED',
            replay.failure ?? `CUA skill "${skill.name}" halted by before-action guard`,
          )
        }
        const serializedReplay = JSON.parse(JSON.stringify(replay)) as Record<string, JsonValue>
        if (recordedOutcome.recorded) {
          return {
            ...serializedReplay,
            procedureId: recordedOutcome.procedure.procedureId,
            outcomeRecorded: true,
            supportCount: recordedOutcome.procedure.supportCount,
            counterexampleCount: recordedOutcome.procedure.counterexampleCount,
            driftDetected: recordedOutcome.driftDetected,
            demotionEligible: recordedOutcome.demotionEligible,
          }
        }
        return serializedReplay
      },
    }
    yield ctx.computerUse.claimToolSlot(() => {
      const disposeTool = ctx.tools.register(cuaTool)
      const disposeAttest = ctx.tools.attestEffect(cuaTool, {
        plugin: '@moonweaveai/orsus-cua',
        effect: cuaAttestedEffect,
      })
      return () => {
        disposeAttest()
        disposeTool()
      }
    })
    // A full-screen provider may own the shared tool and delegate app operations to this backend.
    yield ctx.provide('cuaSkillStore', skillStore)
    for (const tool of [compileSkillTool, replaySkillTool]) {
      yield ctx.tools.register(tool)
      yield ctx.tools.attestEffect(tool, { plugin: '@moonweaveai/orsus-cua', effect: () => 'write' })
    }
    ctx.inject(['autonomy' as never], (scope: Context) => {
      const raw: unknown = scope.get('autonomy' as string)
      if (typeof raw !== 'object' || raw === null || !('registerClassifier' in raw) || typeof raw.registerClassifier !== 'function') {
        return
      }
      const registerClassifier = raw.registerClassifier as (
        fn: (call: { readonly toolName: string; readonly input: unknown }) =>
          { readonly kind: 'class'; readonly actionClass: 'read' | 'write-domain' } | undefined,
      ) => () => void
      scope.effect(() => registerClassifier((call) => {
        if (call.toolName !== 'cua') return undefined
        return { kind: 'class', actionClass: cuaAttestedEffect(call.input) === 'read' ? 'read' : 'write-domain' }
      }), 'orsus-cua.autonomy')
    })
    yield ctx.systemPrompt.section({
      name: 'computer-use:orsus-cua', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      // An Agent whose cua calls another provider serves reads only that provider's guidance.
      text: ({ agent }) => agent !== undefined && providerScope !== 'any'
        && computerUseTargetOf(guidanceIsolationOf(ctx, agent)) !== providerScope
        ? ''
        : ctx.get('ptcRuntime')?.programFormat !== 'repl' ? backend.guidance : `${backend.guidance}

Persistent PTC initialization:
var { connectCua } = await import(${JSON.stringify(new URL('../lib/bridge.js', import.meta.url).href)});
var cua = connectCua(() => tools.cua, text => console.log(text));`,
    })
  }, 'orsus-cua.runtime')
  // Stop client acquisition before asynchronous tool and provider deregistration begins.
  ctx.effect(() => () => { lifetime.abort() }, 'orsus-cua.cancel')
}
