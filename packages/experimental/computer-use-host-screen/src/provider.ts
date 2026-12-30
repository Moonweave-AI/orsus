/**
 * Host full-screen computer-use provider mounting:
 * - `ctx.computerUse` (`scope: 'host'`, configurable `priority`, default `10`)
 * - shared `cua` tool slot (`fullDisplay: true`, app-scoped fallback delegation)
 * - `ScreenDisplayProvider` on `ctx.screenSession` when mounted
 * - `ctx.hostScreen` (`HostScreenService`)
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/provider
 */

import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { computerUseTargetOf, type ComputerUseIsolation } from '@moonweaveai/orsus-computer-use'
import { ComputerUseProviderName } from '@moonweaveai/orsus-computer-use/brand'
import {
  buildCuaResultMeta,
  CUA_BURST_GUIDANCE,
  confirmCuaActionTarget,
  CuaCoordinates,
  CuaLookAgainGate,
  enforceCuaBeforeAction,
  isCuaInputAction,
  isDisplayScopedOperation,
  projectCuaPresentationMeta,
  renderResult,
  serializeCuaResultMeta,
  type CuaBeforeActionTarget,
  annotateWithoutInput,
  boundResidentOfAgent,
  screenModelFor,
  cuaCallerFields,
  declaredActionFields,
  type CuaPointerModifier,
} from '@moonweaveai/orsus-cua'
import type { CuaOperation } from '@moonweaveai/orsus-cua/api'
import { NativeError } from '@moonweaveai/orsus-cua/native-client'
import { cuaAttestedEffect, cuaToolParameters, Request } from '@moonweaveai/orsus-cua/protocol'
import {
  DisplayId,
  type DisplayBounds,
  type DisplayFrame,
  type DisplayInfo,
  type DisplayInputAction,
  type DisplayInputReceipt,
  type ScreenDisplayProvider,
  type ScreenMark,
  type ScreenSessionService,
  type ScreenSessionSnapshot,
  type TargetInputGuard,
} from '@moonweaveai/orsus-experimental-screen-session/types'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-tools'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { assertNever, type JsonValue } from '@moonweaveai/orsus-util-values'
import type { ResolvedConfig } from './config.ts'
import { encodeImageBuffer, HostScreenFrameCache, mimeTypeForFormat, prepareModelScreenshotFrame } from './encode.ts'
import {
  HostScreenTakeoverCoordinator,
  Tier3SequenceInterruptedError,
  type Tier3SequenceGate,
} from './takeover-coordinator.ts'
import { mountCuaApprovalPolicy } from './approval-policy.ts'
import {
  HostScreenDriverError,
  type CropFrameOptions,
  type DriverWindowText,
  type HostScreenSelfTestStep,
  type CropRect,
  type DisplayChangeEvent,
  type DisplayChangeHandler,
  type DriverCaptureResult,
  type DriverInputAction,
  type EncodedCrop,
  type HostScreenDriver,
  type HostScreenService,
  type HostScreenTargetInspection,
  type PersonInputHandler,
} from './types.ts'

/** Branded provider name registered in `ctx.computerUse`. */
export const HOST_SCREEN_PROVIDER_NAME = ComputerUseProviderName('computer-use-host-screen')

const HOST_SCREEN_TOOL_DESCRIPTION = 'Observe and operate the local Host computer desktop directly (`fullDisplay: true`): capture full-display screenshots, click, drag, scroll, hover, type text, press keys, draw non-acting overlay marks with `annotate`, or operate individual applications via `getApp`. Declare `intent` ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action.'

const HOST_SCREEN_GUIDANCE = `Host full-screen computer use (\`cua\`) is active with \`fullDisplay: true\`.
- Call \`screenshot\` without \`appHandle\` to capture the full display (other windows may be visible) and establish \`screenshot-pixels\` coordinates.
- Display-scoped \`click\`, \`drag\`, \`scroll\`, \`hover\`, \`typeText\`, and \`pressKey\` operate directly on the display without \`appHandle\`; pass \`intent\` ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action.
- Check the selected display and target before input. Depending on the platform, input may move the pointer or change focus. Stop if the user takes over.
- Use \`annotate\` to draw numbered overlay callouts without dispatching OS input.
- ${CUA_BURST_GUIDANCE}
- Only \`PERMISSION_DENIED\` means an operating-system permission is missing, which happens on macOS alone. For any other refusal tell the user the stated cause and next step in their language, and never ask them to grant a permission; Windows has none to grant.
- Never type into password or secure fields. Ask the user to enter credentials.`

const CRASH_NATIVE_CODES: ReadonlySet<string> = new Set([
  'NATIVE_EOF',
  'NATIVE_EXITED',
  'NATIVE_IO',
  'NATIVE_CLOSED',
  'NATIVE_CLEANUP',
])

const PARTIAL_INPUT_NOTE = 'Input may be partly sent; take a screenshot; do not repeat it blindly.'
const NOT_SENT_STEER_MESSAGE = 'Input was not sent (dispatched: false) because a new instruction from the person superseded this action.'
const NOT_SENT_TAKEOVER_MESSAGE = 'Input was not sent (dispatched: false) because person control or pause intervened before dispatch. Take a new screenshot before acting.'
const NOT_SENT_ABORT_MESSAGE = 'Input was not sent (dispatched: false) because execution stopped before reaching the operating system.'
const APPROVAL_RECHECK_ELAPSED_MS = 1000

interface ReplyIntentEntry {
  readonly steer: AbortController
  takenOver: boolean
  fromRequest: boolean
}

type ManagedInputOutcome =
  | {
    readonly delivery: 'sent'
    readonly dispatched: true
    readonly verified: boolean
    readonly tier: 1 | 2 | 3
    readonly note?: string | undefined
    readonly guardWaitMs: number
    readonly dispatchMs: number
    readonly observeMs?: number | undefined
  }
  | {
    readonly delivery: 'partial'
    readonly dispatched: false
    readonly verified: false
    readonly tier: 1 | 2 | 3
    readonly interruptedByTakeover: true
    readonly note: string
    readonly guardWaitMs: number
    readonly dispatchMs: number
    readonly observeMs?: number | undefined
  }

function roundMs(value: number): number {
  return Math.max(0, Math.round(value * 100) / 100)
}

function hasPendingUserSteer(agent: Agent): boolean {
  const maybeInbox = (agent as {
    readonly inbox?: {
      readonly nextStep?: readonly { readonly source?: { readonly kind?: string } }[]
    }
  }).inbox
  return maybeInbox?.nextStep?.some(message => message.source?.kind === 'user') === true
}

/** Optional dependencies accepted by {@link mountHostScreenProvider}. */
export interface MountHostScreenProviderOptions {
  /** Clock used for timestamps and post-approval target recheck elapsed-time calculation. */
  readonly clock?: Clock | undefined
}

function isHelperCrashError(error: unknown): boolean {
  if (error instanceof HostScreenDriverError && error.code === 'HELPER_CRASHED') return true
  if (error instanceof NativeError && CRASH_NATIVE_CODES.has(error.code)) return true
  return false
}

function isolationOfAgent(ctx: Context, agent: Agent): ComputerUseIsolation {
  const bindings: unknown = ctx.get('environmentBindings' as string)
  if (typeof bindings !== 'object' || bindings === null || !('current' in bindings) || typeof bindings.current !== 'function') {
    return undefined
  }
  const current = (bindings.current as (target: Agent) => unknown)(agent)
  if (typeof current !== 'object' || current === null || !('data' in current)) return undefined
  const data = current.data
  if (typeof data !== 'object' || data === null || !('isolation' in data)) return undefined
  const isolation = data.isolation
  if (isolation === 'same-world' || isolation === 'isolated' || isolation === 'container' || isolation === 'vm' || isolation === 'remote') {
    return isolation
  }
  return undefined
}

function unsupportedEnvironment(): HostScreenDriverError {
  return new HostScreenDriverError(
    'COMPUTER_ENV_UNSUPPORTED',
    'No executable computer-use provider is available for this Agent’s environment. Connect a matching desktop provider before retrying.',
  )
}

function screenSessionServiceOf(ctx: Context): ScreenSessionService | undefined {
  const raw: unknown = ctx.get('screenSession' as string)
  if (typeof raw !== 'object' || raw === null || !('list' in raw) || typeof raw.list !== 'function') {
    return undefined
  }
  return raw as ScreenSessionService
}

function hasActiveAgentBrowserTab(ctx: Context, agent: Agent): boolean {
  const raw: unknown = ctx.get('agentBrowserTabs' as string)
  if (typeof raw !== 'object' || raw === null || !('inspect' in raw) || typeof raw.inspect !== 'function') {
    return false
  }
  return (raw.inspect as (target: Agent) => unknown)(agent) !== undefined
}

function resolveScrollDeltas(params: { readonly deltaLinesX?: number | undefined; readonly deltaLinesY?: number | undefined }): {
  readonly deltaLinesX: number
  readonly deltaLinesY: number
} {
  const deltaLinesX = params.deltaLinesX ?? 0
  const deltaLinesY = params.deltaLinesY ?? (params.deltaLinesX === undefined ? -3 : 0)
  return { deltaLinesX, deltaLinesY }
}

function agentDisplayName(agent: Agent): string {
  const maybeOptions = (agent as { readonly options?: { readonly name?: string } }).options
  return maybeOptions?.name ?? 'Orsus'
}

/**
 * Try the parts of screen control one after the other, without sending input. A failed step does not stop the
 * later ones, so one report names everything that is wrong.
 * @param driver - the platform driver.
 * @param config - capture format and quality.
 * @param signal - cancels the test.
 * @returns every step with its result.
 */
export async function selfTestHostScreen(
  driver: HostScreenDriver,
  config: ResolvedConfig,
  signal?: AbortSignal,
): Promise<readonly HostScreenSelfTestStep[]> {
  const steps: HostScreenSelfTestStep[] = []
  const step = async (id: HostScreenSelfTestStep['id'], run: () => Promise<{ code: string; message: string } | undefined>) => {
    try {
      const problem = await run()
      steps.push(problem === undefined ? { id, ok: true } : { id, ok: false, code: problem.code, detail: problem.message })
    } catch (error) {
      signal?.throwIfAborted()
      const code = error instanceof HostScreenDriverError ? error.code : 'HELPER_UNAVAILABLE'
      steps.push({ id, ok: false, code, detail: error instanceof Error ? error.message : String(error) })
    }
  }
  await step('load', async () => {
    const { problem } = await driver.checkPermissions(signal)
    return problem?.stopsCapture === true ? problem : undefined
  })
  await step('displays', async () => (await driver.listDisplays(signal)).length > 0
    ? undefined
    : { code: 'DISPLAY_UNAVAILABLE', message: 'No display was listed.' })
  await step('picture', async () => {
    await driver.captureDisplay({
      format: config.captureFormat, quality: config.captureQuality, maxCachedFrames: config.maxCachedFrames,
      ...(config.orsusProcessPids === undefined ? {} : { excludedPids: config.orsusProcessPids }),
      signal,
    })
    return undefined
  })
  await step('pointer', async () => {
    await driver.displayUnderPointer(signal)
    return undefined
  })
  await step('input', async () => {
    const state = await driver.checkPermissions(signal)
    return state.accessibility && state.listenEvent
      ? undefined
      : { code: state.problem?.code ?? 'PERMISSION_DENIED', message: state.problem?.message ?? 'Control input is not available.' }
  })
  return steps
}

/**
 * Mount `computer-use-host-screen` on `ctx` using `driver` and `config`.
 * Registers `ctx.computerUse`, claims the `cua` tool slot, attaches `ScreenDisplayProvider`
 * to `ctx.screenSession` when present, and provides `ctx.hostScreen`.
 * @param ctx - Host Cordis context.
 * @param config - validated frozen plugin configuration.
 * @param driver - OS-specific or fake {@link HostScreenDriver}.
 * @param options - optional clock override for deterministic tests.
 */
export async function mountHostScreenProvider(
  ctx: Context,
  config: ResolvedConfig,
  driver: HostScreenDriver,
  options: MountHostScreenProviderOptions = {},
): Promise<void> {
  const clock = options.clock ?? systemClock
  const lifetime = new AbortController()
  mountCuaApprovalPolicy(ctx)
  const frameCache = new HostScreenFrameCache(config.maxCachedFrames, config.captureFormat, config.captureQuality)
  const agentCoordinates = new Map<Agent, CuaCoordinates>()
  const agentLastDisplayId = new WeakMap<Agent, DisplayId>()
  const lastFrameAttachmentId = new WeakMap<Agent, string>()
  const agentEffectCleanups = new Map<Agent, () => Promise<void>>()
  const replyIntents = new WeakMap<Agent, ReplyIntentEntry>()
  const activeCallIntents = new Map<Agent, Set<ReplyIntentEntry>>()

  const createReplyIntent = (agent: Agent, fromRequest: boolean): ReplyIntentEntry => {
    const steer = new AbortController()
    if (hasPendingUserSteer(agent)) {
      steer.abort(new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_STEER_MESSAGE))
    }
    return { steer, takenOver: false, fromRequest }
  }

  const throwNotSentForAbort = (entry: ReplyIntentEntry | undefined, signal: AbortSignal): never => {
    if (entry?.steer.signal.aborted === true) {
      const reason: unknown = entry.steer.signal.reason
      throw reason instanceof HostScreenDriverError
        ? reason
        : new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_STEER_MESSAGE)
    }
    const reason: unknown = signal.reason
    throw new HostScreenDriverError(
      'INPUT_SUPERSEDED',
      NOT_SENT_ABORT_MESSAGE,
      reason !== undefined ? { cause: reason } : undefined,
    )
  }

  let cachedDisplays: readonly DisplayInfo[] = []
  let cachedPointerDisplay: DisplayInfo | undefined
  let helperRestartCount = 0
  let activeCoordinator: HostScreenTakeoverCoordinator | undefined

  const refreshDisplays = async (signal?: AbortSignal): Promise<readonly DisplayInfo[]> => {
    const displays = await driver.listDisplays(signal)
    const pointerDisplay = await driver.displayUnderPointer(signal)
    signal?.throwIfAborted()
    cachedDisplays = [...displays]
    cachedPointerDisplay = pointerDisplay ?? cachedDisplays.find(d => d.primary) ?? cachedDisplays[0]
    return cachedDisplays
  }

  // On macOS enumeration can require a Swift build. Only a desktop operation may start it.
  if (driver.platform !== 'macos') {
    try {
      await refreshDisplays(lifetime.signal)
    } catch (error) {
      ctx.logger.debug(`[host-screen] initial display refresh deferred: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const pauseActiveScreenSessions = (): void => {
    const screenSession = screenSessionServiceOf(ctx)
    if (screenSession === undefined) return
    for (const snapshot of screenSession.list()) {
      if (snapshot.state.kind === 'working') {
        try {
          screenSession.pin(snapshot.id, true)
        } catch (pinError) {
          ctx.logger.warn(`[host-screen] failed to pause screen session ${snapshot.id}`, { error: pinError })
        }
      }
    }
  }

  const stopActiveScreenSessions = async (detail: string): Promise<void> => {
    const screenSession = screenSessionServiceOf(ctx)
    if (screenSession === undefined) return
    for (const snapshot of screenSession.list()) {
      if (snapshot.state.kind !== 'finished') {
        try {
          await screenSession.stop(
            snapshot.id,
            { kind: 'system', id: 'computer-use-host-screen' },
            { kind: 'helper-crashed', detail },
          )
        } catch (stopError) {
          ctx.logger.warn(`[host-screen] failed to stop screen session ${snapshot.id}`, { error: stopError })
        }
      }
    }
  }

  let displayGeneration = 0
  const invalidateDisplayGeometry = (): void => {
    displayGeneration += 1
    frameCache.clear()
    for (const agent of agentCoordinates.keys()) {
      agentLastDisplayId.delete(agent)
      lastFrameAttachmentId.delete(agent)
      agentCoordinates.set(agent, new CuaCoordinates())
    }
  }

  const handleHelperCrash = async (
    error: unknown,
    options: { readonly duringInput: boolean; readonly signal?: AbortSignal | undefined },
  ): Promise<never> => {
    const detail = error instanceof Error ? error.message : String(error)
    invalidateDisplayGeometry()

    if (helperRestartCount >= config.helperRestartLimit) {
      await stopActiveScreenSessions(detail)
      throw new HostScreenDriverError(
        'HELPER_RESTART_EXHAUSTED',
        `Host screen helper crashed and exceeded helperRestartLimit (${config.helperRestartLimit}); active screen session stopped and nothing is retried.`,
        { cause: error },
      )
    }

    helperRestartCount += 1
    pauseActiveScreenSessions()

    if (driver.restart !== undefined) {
      try {
        await driver.restart(options.signal)
        try {
          await refreshDisplays(options.signal)
        } catch (refreshError) {
          ctx.logger.debug(`[host-screen] display refresh after restart failed: ${refreshError instanceof Error ? refreshError.message : String(refreshError)}`)
        }
      } catch (restartError) {
        await stopActiveScreenSessions(`Helper restart failed: ${restartError instanceof Error ? restartError.message : String(restartError)}`)
        throw new HostScreenDriverError(
          'HELPER_RESTART_EXHAUSTED',
          'Host screen helper restart failed after crash; active screen session stopped and nothing is retried.',
          { cause: restartError },
        )
      }
    }

    throw new HostScreenDriverError(
      'HELPER_CRASHED',
      options.duringInput
        ? 'Host screen helper crashed during unverified input; helper restarted once and active screen session paused; nothing is retried.'
        : 'Host screen helper crashed; helper restarted once and active screen session paused.',
      { cause: error },
    )
  }

  const runDriverOp = async <T>(
    operation: () => Promise<T>,
    options: { readonly duringInput: boolean; readonly signal?: AbortSignal | undefined },
  ): Promise<T> => {
    try {
      return await operation()
    } catch (error) {
      if (isHelperCrashError(error)) {
        return await handleHelperCrash(error, options)
      }
      throw error
    }
  }

  const coordinatesFor = (agent: Agent): CuaCoordinates => {
    let coords = agentCoordinates.get(agent)
    if (coords === undefined) {
      coords = new CuaCoordinates()
      agentCoordinates.set(agent, coords)
      const release = agent.ctx.effect(() => () => {
        agentCoordinates.delete(agent)
        agentLastDisplayId.delete(agent)
        lastFrameAttachmentId.delete(agent)
        agentEffectCleanups.delete(agent)
      }, 'host-screen.agent')
      agentEffectCleanups.set(agent, release)
    }
    return coords
  }

  const captureAndCache = async (
    displayId: DisplayId | undefined,
    aliasKeys: readonly string[],
    signal?: AbortSignal,
  ): Promise<DriverCaptureResult> => {
    const generation = displayGeneration
    const captureStartedAt = performance.now()
    const capture = await runDriverOp(
      () => driver.captureDisplay({
        displayId,
        ...(config.orsusProcessPids === undefined ? {} : { excludedPids: config.orsusProcessPids }),
        format: config.captureFormat,
        quality: config.captureQuality,
        maxCachedFrames: config.maxCachedFrames,
        signal,
      }),
      { duringInput: false, signal },
    )
    const captureMs = roundMs(performance.now() - captureStartedAt)
    ctx.logger.debug('[host-screen] timings', {
      stage: 'capture',
      displayId: String(capture.displayId),
      captureMs,
    })
    signal?.throwIfAborted()
    if (generation !== displayGeneration) {
      throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Display changed during capture. Take a new screenshot.')
    }
    frameCache.put(
      {
        displayId: capture.displayId,
        bytes: capture.bytes,
        mimeType: capture.mimeType,
        pixelWidth: capture.pixelWidth,
        pixelHeight: capture.pixelHeight,
        scaleFactor: capture.scaleFactor,
        bounds: capture.bounds,
        capturedAt: capture.capturedAt,
      },
      aliasKeys,
    )
    return capture
  }

  const findFallbackAppHostProvider = () => {
    return ctx.computerUse
      .providers()
      .filter(candidate => candidate.scope === 'host' && candidate.name !== HOST_SCREEN_PROVIDER_NAME && candidate.execute !== undefined)
      .sort((a, b) => b.priority - a.priority)[0]
  }

  const emitActivity = (payload: Record<string, unknown>): void => {
    const emitter = ctx.root as Context & { emit(name: string, data: unknown): void }
    emitter.emit('cua/activity', payload)
  }

  const isTakeoverAbortError = (error: unknown, gateSignal: AbortSignal): boolean => {
    if (error instanceof HostScreenDriverError) return false
    if (error instanceof Tier3SequenceInterruptedError) return true
    if (error instanceof NativeError && error.code === 'NATIVE_CANCELLED') return true
    if (gateSignal.aborted && error === gateSignal.reason) return true
    if (error instanceof Error && error.name === 'AbortError') return true
    return false
  }

  const acquireFallbackGuard = async (
    screenSession: ScreenSessionService,
    bound: ScreenSessionSnapshot,
    holderId: string,
    signal: AbortSignal,
  ): Promise<{ readonly screenSession: ScreenSessionSnapshot; readonly guard: TargetInputGuard } | undefined> => {
    let current: ScreenSessionSnapshot | undefined = bound
    for (;;) {
      signal.throwIfAborted()
      if (current === undefined) return undefined
      if (current.state.kind === 'paused' || screenSession.isHostInputBlocked(current.id)) {
        await screenSession.waitUntilNotPaused(current.id, signal)
        current = screenSession.get(current.id)
        continue
      }
      try {
        const guard = screenSession.acquireHostInputGuard(current.id, {
          provider: HOST_SCREEN_PROVIDER_NAME,
          holderId,
        })
        return { screenSession: current, guard }
      } catch (error: unknown) {
        if (typeof error === 'object' && error !== null && 'code' in error && (error as { readonly code?: unknown }).code === 'ENVIRONMENT_INPUT_LEASED') {
          await screenSession.waitUntilNotPaused(current.id, signal)
          current = screenSession.get(current.id)
          continue
        }
        throw error
      }
    }
  }

  const dispatchManagedInput = async (
    targetDisplayId: DisplayId | undefined,
    driverAction: DriverInputAction,
    actionMethod: string,
    targetLabel: string | undefined,
    screenSession: ScreenSessionService | undefined,
    sessionId: Agent['id'] | undefined,
    signal: AbortSignal,
    replyEntry?: ReplyIntentEntry,
    preInspected = false,
  ): Promise<ManagedInputOutcome> => {
    const generation = displayGeneration
    const expectedSession = sessionId === undefined ? undefined : screenSession?.findBySession(sessionId)
    const guardStartedAt = performance.now()
    let dispatchLease: { readonly screenSession: ScreenSessionSnapshot; readonly guard: TargetInputGuard } | undefined
    try {
      if (screenSession !== undefined) {
        if (sessionId !== undefined && activeCoordinator !== undefined) {
          dispatchLease = await activeCoordinator.acquireDispatchGuard(sessionId, HOST_SCREEN_PROVIDER_NAME, signal)
        } else {
          const bound = sessionId !== undefined
            ? screenSession.findBySession(sessionId)
            : targetDisplayId === undefined
              ? undefined
              : screenSession.list().find(s => s.spec.display.id === targetDisplayId && s.state.kind !== 'finished')
          if (bound !== undefined) {
            dispatchLease = await acquireFallbackGuard(screenSession, bound, sessionId ?? String(targetDisplayId ?? 'host'), signal)
          }
        }
      }
    } catch (error: unknown) {
      if (signal.aborted) {
        throwNotSentForAbort(replyEntry, signal)
      }
      throw error
    }
    const guardWaitMs = roundMs(performance.now() - guardStartedAt)

    const boundScreenSession = dispatchLease?.screenSession
    let entered = false
    let interruptedByTakeover = false
    let preEntryTakeover = false
    let completedReceipt: DisplayInputReceipt | undefined
    let dispatchMs = 0
    let observeMs: number | undefined
    let gate: Tier3SequenceGate | undefined
    let releasedOnce = false

    const ensureReleasedOnce = async (): Promise<void> => {
      if (releasedOnce) return
      releasedOnce = true
      if (gate !== undefined && gate.cancelled) {
        await gate.ensureReleased()
        return
      }
      try {
        await driver.releaseHeldInputs()
      } catch (releaseError: unknown) {
        ctx.logger.warn('[host-screen] failed to release held inputs after interrupted input', { error: releaseError })
      }
    }

    try {
      if (signal.aborted) {
        throwNotSentForAbort(replyEntry, signal)
      }
      if (replyEntry?.steer.signal.aborted === true) {
        throwNotSentForAbort(replyEntry, signal)
      }
      if (replyEntry?.takenOver === true) {
        throw new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_TAKEOVER_MESSAGE)
      }
      if (generation !== displayGeneration) {
        throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Display changed while input was paused. Take a new screenshot.')
      }
      if (expectedSession !== undefined && boundScreenSession?.id !== expectedSession.id) {
        throw new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_TAKEOVER_MESSAGE)
      }

      if (boundScreenSession !== undefined && activeCoordinator !== undefined) {
        // Pass text in one request so native drivers can cancel between events without re-querying focus for each character.
        gate = activeCoordinator.beginTier3Sequence(boundScreenSession.id, driverAction.kind, signal)
        const activeGate = gate
        const stepSignal = AbortSignal.any([signal, activeGate.signal])
        const dispatchStartedAt = performance.now()
        try {
          activeGate.checkBetweenSteps()
          if (signal.aborted) {
            throwNotSentForAbort(replyEntry, signal)
          }
          if (screenSession !== undefined) {
            screenSession.markInputDispatched(boundScreenSession.id, {
              action: actionMethod,
              tier: 3,
              ...(targetLabel === undefined ? {} : { label: targetLabel }),
            })
          }
          entered = true
          completedReceipt = await runDriverOp(
            () => driver.dispatchInput(targetDisplayId, driverAction, stepSignal, { preInspected }),
            { duringInput: true, signal },
          )
          activeGate.recordStepCompleted()
          if (activeGate.cancelled && !signal.aborted) {
            await ensureReleasedOnce()
            interruptedByTakeover = true
          }
        } catch (error: unknown) {
          if (!entered) {
            if (signal.aborted) {
              throwNotSentForAbort(replyEntry, signal)
            }
            if (activeGate.cancelled && isTakeoverAbortError(error, activeGate.signal)) {
              preEntryTakeover = true
            } else {
              throw error
            }
          } else if (signal.aborted) {
            await ensureReleasedOnce()
            throw new HostScreenDriverError(
              'INPUT_PARTIAL',
              PARTIAL_INPUT_NOTE,
              error instanceof Error ? { cause: error } : undefined,
            )
          } else if (activeGate.cancelled && isTakeoverAbortError(error, activeGate.signal)) {
            await ensureReleasedOnce()
            interruptedByTakeover = true
          } else {
            throw error
          }
        } finally {
          dispatchMs = roundMs(performance.now() - dispatchStartedAt)
          observeMs = driver.lastObserveMs
          if (entered && signal.aborted) {
            await ensureReleasedOnce()
          }
          activeGate.finish()
        }
      } else {
        if (signal.aborted) {
          throwNotSentForAbort(replyEntry, signal)
        }
        if (boundScreenSession !== undefined && screenSession !== undefined) {
          screenSession.markInputDispatched(boundScreenSession.id, {
            action: actionMethod,
            tier: 3,
            ...(targetLabel === undefined ? {} : { label: targetLabel }),
          })
        }
        entered = true
        const dispatchStartedAt = performance.now()
        try {
          completedReceipt = await runDriverOp(
            () => driver.dispatchInput(targetDisplayId, driverAction, signal, { preInspected }),
            { duringInput: true, signal },
          )
        } catch (error: unknown) {
          if (signal.aborted) {
            await ensureReleasedOnce()
            throw new HostScreenDriverError(
              'INPUT_PARTIAL',
              PARTIAL_INPUT_NOTE,
              error instanceof Error ? { cause: error } : undefined,
            )
          }
          throw error
        } finally {
          dispatchMs = roundMs(performance.now() - dispatchStartedAt)
          observeMs = driver.lastObserveMs
          if (signal.aborted) {
            await ensureReleasedOnce()
          }
        }
      }

      if (entered && signal.aborted) {
        await ensureReleasedOnce()
        throw new HostScreenDriverError('INPUT_PARTIAL', PARTIAL_INPUT_NOTE)
      }

      if (completedReceipt !== undefined && !interruptedByTakeover && boundScreenSession !== undefined && screenSession !== undefined) {
        const latest = screenSession.get(boundScreenSession.id)
        if (latest !== undefined && latest.state.kind !== 'finished') {
          screenSession.markInputDispatched(boundScreenSession.id, {
            action: actionMethod,
            tier: completedReceipt.tier,
            ...(targetLabel === undefined ? {} : { label: targetLabel }),
          })
        }
      }
    } finally {
      // Release the shared host guard BEFORE awaiting pause resume so InputLeaseController
      // completes draining immediately and arms the stillness auto-resume timer.
      dispatchLease?.guard.release()
    }

    if ((interruptedByTakeover || preEntryTakeover) && boundScreenSession !== undefined && screenSession !== undefined) {
      try {
        await screenSession.waitUntilNotPaused(boundScreenSession.id, signal)
      } catch (error: unknown) {
        if (entered && signal.aborted) {
          throw new HostScreenDriverError(
            'INPUT_PARTIAL',
            PARTIAL_INPUT_NOTE,
            error instanceof Error ? { cause: error } : undefined,
          )
        }
        if (!entered && signal.aborted) {
          throwNotSentForAbort(replyEntry, signal)
        }
        throw error
      }
    }

    if (preEntryTakeover) {
      throw new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_TAKEOVER_MESSAGE)
    }

    if (interruptedByTakeover) {
      return {
        delivery: 'partial',
        dispatched: false,
        verified: false,
        tier: completedReceipt?.tier ?? 3,
        interruptedByTakeover: true,
        note: PARTIAL_INPUT_NOTE,
        guardWaitMs,
        dispatchMs,
        ...(observeMs === undefined ? {} : { observeMs }),
      }
    }

    const finalReceipt = completedReceipt ?? { dispatched: true as const, verified: false, tier: 3 as const }
    return {
      delivery: 'sent',
      dispatched: true,
      verified: finalReceipt.verified,
      tier: finalReceipt.tier,
      ...(finalReceipt.note === undefined ? {} : { note: finalReceipt.note }),
      guardWaitMs,
      dispatchMs,
      ...(observeMs === undefined ? {} : { observeMs }),
    }
  }

  const windowTexts = new WeakMap<Agent, { readonly snapshotId: string; readonly text: DriverWindowText }>()
  let windowTextCount = 0

  const describeFrontWindow = async (agent: Agent, model: string, signal: AbortSignal): Promise<JsonValue> => {
    const read = driver.readFrontWindow?.bind(driver)
    const text = read === undefined ? undefined : await runDriverOp(() => read(signal), { duringInput: false, signal })
    if (text === undefined) {
      throw new Error(`No configured model can see pictures, and "${model}" cannot. Use getState on the application to work from its `
        + 'text, and tell the person a model with image input would do better.')
    }
    const snapshotId = `window-text-${String(++windowTextCount)}`
    windowTexts.set(agent, { snapshotId, text })
    return {
      note: 'No configured model can see pictures, so this is the window in front as text. Act on an element with appHandle "screen", '
        + 'this snapshotId and its number as elementIndex. Tell the person a model with image input would do better.',
      appHandle: 'screen',
      snapshotId,
      displayId: String(text.displayId),
      elements: text.elements.map((item, index) => `${String(index)} ${item.role} ${JSON.stringify(item.name)}`),
    }
  }

  /** The same action aimed at the middle of a numbered element, or `undefined` when it names none. */
  const elementPoint = (agent: Agent, request: CuaOperation): CuaOperation | undefined => {
    const params = request.params as Record<string, unknown>
    if (params.appHandle !== 'screen' || typeof params.elementIndex !== 'number') return undefined
    const held = windowTexts.get(agent)
    const item = held?.snapshotId === params.snapshotId ? held?.text.elements[params.elementIndex] : undefined
    if (held === undefined || item === undefined) {
      throw new HostScreenDriverError('INVALID_ARGUMENT', 'That element is not in the latest window text. Take a new screenshot.')
    }
    const { appHandle: _app, snapshotId: _snapshot, elementIndex: _index, ...rest } = params
    return Request.parse({
      method: request.method,
      params: {
        ...rest,
        x: item.x + Math.floor(item.width / 2),
        y: item.y + Math.floor(item.height / 2),
        displayId: String(held.text.displayId),
      },
    })
  }

  const executeHostScreen = async (
    args: Record<string, unknown>,
    execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
  ): Promise<JsonValue> => {
    let request: CuaOperation = Request.parse(args)
    const agent = execution.agent
    if (agent === undefined) {
      throw new Error('computer-use-host-screen requires an agent-owned execution')
    }
    const isolation = isolationOfAgent(ctx, agent)
    if (isolation !== undefined && isolation !== 'same-world') throw unsupportedEnvironment()
    const signal = AbortSignal.any([execution.signal, lifetime.signal])
    signal.throwIfAborted()

    if (request.method === 'annotate') {
      return annotateWithoutInput(ctx, request, {
        sessionId: agent.id,
        agentName: agentDisplayName(agent),
        frameAttachmentId: lastFrameAttachmentId.get(agent),
      })
    }

    if (request.method === 'getCapabilities') {
      const perms = await runDriverOp(() => driver.checkPermissions(signal), { duringInput: false, signal })
      return {
        platform: driver.platform,
        permissions: {
          accessibility: perms.accessibility,
          screenRecording: perms.screenRecording,
        },
        listenEvent: perms.listenEvent,
        sessionLocked: perms.sessionLocked,
        ...(perms.problem === undefined ? {} : { problem: { code: perms.problem.code, message: perms.problem.message } }),
        methods: [
          'getCapabilities',
          'screenshot',
          'click',
          'drag',
          'scroll',
          'hover',
          'typeText',
          'pressKey',
          'annotate',
        ],
        coordinateSpace: 'screenshot-pixels',
        browser: false,
        fullDisplay: driver.capabilities.fullDisplay,
      }
    }

    // Prevent `cua` from leaking onto the user's physical desktop when the Agent is operating its own Browser Tab
    // without an active Host full-screen session. Bridge `scroll` and `pressKey` directly to the browser tools.
    const activeScreenSession = screenSessionServiceOf(ctx)?.findBySession(agent.id)
    if (activeScreenSession === undefined && hasActiveAgentBrowserTab(ctx, agent)) {
      if (request.method === 'scroll') {
        const browserScroll = ctx.tools.get('browser_scroll')
        if (browserScroll !== undefined) {
          const { deltaLinesX, deltaLinesY } = resolveScrollDeltas(request.params)
          const scrolled = await browserScroll.execute(
            { deltaX: deltaLinesX * 100, deltaY: -deltaLinesY * 100 },
            execution,
          ) as { readonly summary?: string }
          return {
            dispatched: true,
            verified: true,
            stateChanged: true,
            diffSummary: scrolled.summary ?? 'Scrolled the Agent Browser Tab.',
          }
        }
      }
      if (request.method === 'pressKey') {
        const browserPressKey = ctx.tools.get('browser_press_key')
        if (browserPressKey !== undefined) {
          const pressed = await browserPressKey.execute({ key: request.params.key }, execution) as { readonly summary?: string }
          return {
            dispatched: true,
            verified: true,
            stateChanged: true,
            diffSummary: pressed.summary ?? `Pressed ${request.params.key} in the Agent Browser Tab.`,
          }
        }
      }
      throw new HostScreenDriverError(
        'COMPUTER_ENV_UNSUPPORTED',
        'This Agent has an active Agent Browser Tab and no active Host full-screen session. Use `browser_scroll`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press_key`, or `browser_navigate` to operate the Agent Browser instead of `cua` on the user desktop.',
      )
    }

    // Element numbers of the window text stand for points; app providers never see them.
    const element = elementPoint(agent, request)
    if (element !== undefined) request = element

    if (!isDisplayScopedOperation(request)) {
      const fallback = findFallbackAppHostProvider()
      if (fallback !== undefined && fallback.execute !== undefined) {
        return await fallback.execute(args, execution) as JsonValue
      }
      throw new HostScreenDriverError(
        'APP_PROVIDER_UNAVAILABLE',
        `Operation "${request.method}" requires an app-scoped Host provider, but none is registered alongside computer-use-host-screen.`,
      )
    }

    const coords = coordinatesFor(agent)
    const rawParams = request.params as Record<string, unknown>
    const requestedDisplayId = typeof rawParams.displayId === 'string' && rawParams.displayId.length > 0
      ? DisplayId(rawParams.displayId)
      : undefined

    if (request.method === 'screenshot') {
      const screenshotStartedAt = performance.now()
      const route = await screenModelFor(ctx, agent, signal)
      if (!route.seesImages) return await describeFrontWindow(agent, route.model, signal)
      const capture = await captureAndCache(requestedDisplayId, [agent.id], signal)
      const prepareStartedAt = performance.now()
      const prepared = await prepareModelScreenshotFrame(ctx, route, capture, config, signal)
      const prepareMs = roundMs(performance.now() - prepareStartedAt)
      ctx.logger.debug('[host-screen] timings', {
        method: 'screenshot',
        displayId: String(capture.displayId),
        prepareMs,
        totalMs: roundMs(performance.now() - screenshotStartedAt),
      })
      signal.throwIfAborted()
      if (agentCoordinates.get(agent) !== coords) {
        throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Display changed during capture. Take a new screenshot.')
      }
      coords.screenshotDisplay(
        requestedDisplayId === undefined ? undefined : String(requestedDisplayId),
        capture.bounds,
        { width: prepared.pixelWidth, height: prepared.pixelHeight },
      )
      coords.screenshotDisplay(
        String(capture.displayId),
        capture.bounds,
        { width: prepared.pixelWidth, height: prepared.pixelHeight },
      )
      agentLastDisplayId.set(agent, capture.displayId)
      lastFrameAttachmentId.set(agent, prepared.attachment.attachmentId)
      emitActivity({
        sessionId: agent.id,
        agentName: agentDisplayName(agent),
        method: request.method,
        displayOrigin: { x: capture.bounds.x, y: capture.bounds.y },
        at: clock.now().getTime(),
      })

      const previewEmitter = ctx.root as Context & { emit(name: string, data: unknown): void }
      previewEmitter.emit('cua/preview-frame', {
        sessionId: agent.id,
        mimeType: prepared.mimeType,
        data: prepared.dataBase64,
        width: prepared.pixelWidth,
        height: prepared.pixelHeight,
      })

      const screenSession = screenSessionServiceOf(ctx)
      if (screenSession !== undefined) {
        const bound = screenSession.list().find(s => s.spec.session === agent.id)
        if (bound !== undefined) {
          screenSession.markInputVerified(bound.id)
        }
      }

      return {
        mimeType: prepared.mimeType,
        data: prepared.dataBase64,
        pixelWidth: prepared.pixelWidth,
        pixelHeight: prepared.pixelHeight,
        displayId: String(capture.displayId),
        scaleFactor: capture.scaleFactor,
        bounds: {
          x: capture.bounds.x,
          y: capture.bounds.y,
          width: capture.bounds.width,
          height: capture.bounds.height,
        },
        coordinateSpace: 'screenshot-pixels',
        attachment: { ...prepared.attachment },
        ...(route.note === undefined ? {} : { note: route.note }),
      }
    }

    // Display-scoped input action: click, drag, scroll, hover, typeText, pressKey.
    const actionTotalStartedAt = performance.now()
    const replyEntry = replyIntents.get(agent) ?? createReplyIntent(agent, false)
    let agentCallSet = activeCallIntents.get(agent)
    if (agentCallSet === undefined) {
      agentCallSet = new Set()
      activeCallIntents.set(agent, agentCallSet)
    }
    agentCallSet.add(replyEntry)

    const inputSignal = AbortSignal.any([execution.signal, lifetime.signal, replyEntry.steer.signal])

    try {
      if (inputSignal.aborted) {
        throwNotSentForAbort(replyEntry, inputSignal)
      }
      if (replyEntry.takenOver) {
        const screenSessionNow = screenSessionServiceOf(ctx)
        const boundNow = screenSessionNow?.findBySession(agent.id)
        if (boundNow !== undefined && screenSessionNow !== undefined && (boundNow.state.kind === 'paused' || screenSessionNow.isHostInputBlocked(boundNow.id))) {
          try {
            await screenSessionNow.waitUntilNotPaused(boundNow.id, inputSignal)
          } catch (error: unknown) {
            if (inputSignal.aborted) throwNotSentForAbort(replyEntry, inputSignal)
            throw error
          }
        }
        throw new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_TAKEOVER_MESSAGE)
      }

      // An element's point is already in logical display points, not screenshot pixels.
      const converted = element === undefined ? coords.parameters(request) : request.params as Record<string, JsonValue>
      const targetDisplayId = requestedDisplayId ?? agentLastDisplayId.get(agent) ?? cachedPointerDisplay?.id
      if (request.method === 'scroll' && (typeof converted.x !== 'number' || typeof converted.y !== 'number')) {
        const targetDisplay = cachedDisplays.find(display => display.id === targetDisplayId) ?? cachedPointerDisplay ?? cachedDisplays[0]
        converted.x = targetDisplay !== undefined ? Math.round(targetDisplay.bounds.width / 2) : 0
        converted.y = targetDisplay !== undefined ? Math.round(targetDisplay.bounds.height / 2) : 0
      }
      const inspectX = typeof converted.x === 'number'
        ? converted.x
        : typeof converted.fromX === 'number'
          ? converted.fromX
          : undefined
      const inspectY = typeof converted.y === 'number'
        ? converted.y
        : typeof converted.fromY === 'number'
          ? converted.fromY
          : undefined

      const fallbackBounds: DisplayBounds | undefined = typeof converted.fromX === 'number'
        && typeof converted.fromY === 'number'
        && typeof converted.toX === 'number'
        && typeof converted.toY === 'number'
        ? {
          x: Math.min(converted.fromX, converted.toX),
          y: Math.min(converted.fromY, converted.toY),
          width: Math.abs(converted.toX - converted.fromX),
          height: Math.abs(converted.toY - converted.fromY),
        }
        : inspectX !== undefined && inspectY !== undefined
          ? { x: inspectX, y: inspectY, width: 0, height: 0 }
          : undefined

      const toBeforeActionTarget = (inspected: HostScreenTargetInspection): CuaBeforeActionTarget => {
        const targetBounds = inspected.bounds ?? fallbackBounds
        return {
          app: inspected.app,
          ...(inspected.windowId === undefined ? {} : { windowId: inspected.windowId }),
          ...(inspected.windowTitle === undefined ? {} : { windowTitle: inspected.windowTitle }),
          ...(inspected.role === undefined ? {} : { role: inspected.role }),
          ...(inspected.title === undefined ? {} : { title: inspected.title }),
          ...(inspected.value === undefined ? {} : { value: inspected.value }),
          ...(inspected.identifier === undefined ? {} : { axIdentifier: inspected.identifier }),
          ...(targetBounds === undefined ? {} : { bounds: targetBounds }),
          isSecureField: inspected.isSecureField,
        }
      }

      const inspectCurrentTarget = async (activeSignal: AbortSignal): Promise<HostScreenTargetInspection> => {
        try {
          if (inspectX !== undefined && inspectY !== undefined) {
            return await runDriverOp(
              () => driver.inspectTarget(inspectX, inspectY, targetDisplayId, activeSignal),
              { duringInput: false, signal: activeSignal },
            )
          }
          const inspectFocused = driver.inspectFocusedTarget?.bind(driver)
          const focused = inspectFocused === undefined ? undefined : await runDriverOp(
            () => inspectFocused(targetDisplayId, activeSignal),
            { duringInput: false, signal: activeSignal },
          )
          return focused ?? {
            app: targetDisplayId === undefined ? {} : { displayId: String(targetDisplayId) },
            isSecureField: false,
          }
        } catch (error: unknown) {
          if (activeSignal.aborted) throwNotSentForAbort(replyEntry, activeSignal)
          throw error
        }
      }

      let inspectMs = 0
      const initialInspectStartedAt = performance.now()
      let inspection: HostScreenTargetInspection = await inspectCurrentTarget(inputSignal)
      inspectMs += performance.now() - initialInspectStartedAt

      let approvalMs = 0
      if (isCuaInputAction(request)) {
        const beforeTarget = toBeforeActionTarget(inspection)
        const residentId = boundResidentOfAgent(ctx, agent)
        const frameAttachmentId = lastFrameAttachmentId.get(agent)
        // An object, because the callback below changes it while this call waits.
        const recheck = { done: false }
        let waitedForPerson = false

        const reinspect = async (reinspectSignal?: AbortSignal): Promise<CuaBeforeActionTarget> => {
          const activeSignal = reinspectSignal === undefined ? inputSignal : AbortSignal.any([inputSignal, reinspectSignal])
          if (activeSignal.aborted) throwNotSentForAbort(replyEntry, activeSignal)
          const recheckStartedAt = performance.now()
          const refreshed = await inspectCurrentTarget(activeSignal)
          inspectMs += performance.now() - recheckStartedAt
          inspection = refreshed
          recheck.done = true
          return toBeforeActionTarget(refreshed)
        }

        const seqBefore = agent.session.seq
        const beforeStartedClockMs = clock.now().getTime()
        const approvalPerfStartedAt = performance.now()
        const unobserveApproval = ctx.on('approval/request', (req, next) => {
          if (req.agent === agent) waitedForPerson = true
          return next()
        })
        const unobserveScreen = ctx.on('screen/state', (ev) => {
          if (ev.session === agent.id && ev.state.kind === 'review') waitedForPerson = true
        })

        try {
          await enforceCuaBeforeAction(ctx, {
            ...cuaCallerFields(agent, residentId, frameAttachmentId),
            target: beforeTarget,
            action: request.method,
            ...declaredActionFields(rawParams),
            callId: execution.callId,
            signal: inputSignal,
            reinspect,
          })
        } catch (error: unknown) {
          if (inputSignal.aborted) {
            throwNotSentForAbort(replyEntry, inputSignal)
          }
          throw error
        } finally {
          unobserveApproval()
          unobserveScreen()
          approvalMs = roundMs(performance.now() - approvalPerfStartedAt)
        }

        if (inputSignal.aborted) {
          throwNotSentForAbort(replyEntry, inputSignal)
        }
        const elapsedClockMs = clock.now().getTime() - beforeStartedClockMs
        if (agent.session.seq > seqBefore) {
          waitedForPerson = true
        }
        // A guard that waited for the person without the approval service has not looked at the target again.
        if (!recheck.done && (waitedForPerson || elapsedClockMs >= APPROVAL_RECHECK_ELAPSED_MS)) {
          await confirmCuaActionTarget(beforeTarget, reinspect, inputSignal)
        }
      }

      if (request.method === 'typeText' && inspection.isSecureField) {
        throw new HostScreenDriverError(
          'SECURE_FIELD_REFUSED',
          'Refused text input into a secure password/credential field (AXSecureTextField).',
        )
      }

      if (agentCoordinates.get(agent) !== coords) {
        throw new HostScreenDriverError('DISPLAY_UNAVAILABLE', 'Display changed during inspection. Take a new screenshot.')
      }
      const driverAction = buildDriverInputAction(request, converted, config)
      const screenSession = screenSessionServiceOf(ctx)
      const outcome = await dispatchManagedInput(
        targetDisplayId,
        driverAction,
        request.method,
        inspection.title,
        screenSession,
        agent.id,
        inputSignal,
        replyEntry,
        true,
      )

      ctx.logger.debug('[host-screen] timings', {
        method: request.method,
        inspectMs: roundMs(inspectMs),
        approvalMs,
        guardWaitMs: outcome.guardWaitMs,
        dispatchMs: outcome.dispatchMs,
        ...(outcome.observeMs === undefined ? {} : { observeMs: outcome.observeMs }),
        totalMs: roundMs(performance.now() - actionTotalStartedAt),
        delivery: outcome.delivery,
      })

      const activityX = request.method === 'drag' && typeof converted.toX === 'number'
        ? converted.toX
        : inspectX
      const activityY = request.method === 'drag' && typeof converted.toY === 'number'
        ? converted.toY
        : inspectY
      const resolvedLabel = inspection.title ?? inspection.app.name
      // Positions are relative to the target display; the overlay needs to know which one that is.
      const targetDisplayBounds = cachedDisplays.find(display => display.id === targetDisplayId)?.bounds

      emitActivity({
        sessionId: agent.id,
        agentName: agentDisplayName(agent),
        method: request.method,
        ...(activityX === undefined ? {} : { x: activityX }),
        ...(activityY === undefined ? {} : { y: activityY }),
        ...(resolvedLabel === undefined ? {} : { targetLabel: resolvedLabel }),
        ...(inspection.bounds === undefined ? {} : { targetBounds: inspection.bounds }),
        ...(targetDisplayBounds === undefined ? {} : { displayOrigin: { x: targetDisplayBounds.x, y: targetDisplayBounds.y } }),
        tier: outcome.tier,
        at: clock.now().getTime(),
      })

      const meta = serializeCuaResultMeta(buildCuaResultMeta({
        request,
        tier: outcome.tier,
        frameAttachmentId: lastFrameAttachmentId.get(agent),
      }))

      if (outcome.delivery === 'partial') {
        if (request.method === 'hover') {
          return {
            dispatched: false,
            delivery: 'partial',
            verified: false,
            interruptedByTakeover: true,
            note: outcome.note,
            hoverRoute: outcome.tier === 3 ? 'system-pointer' : 'accessibility',
            systemPointerMoved: outcome.tier === 3,
            meta,
          }
        }
        return {
          dispatched: false,
          delivery: 'partial',
          verified: false,
          interruptedByTakeover: true,
          note: outcome.note,
          meta,
        }
      }

      if (request.method === 'hover') {
        return {
          dispatched: true,
          verified: outcome.verified,
          hoverRoute: outcome.tier === 3 ? 'system-pointer' : 'accessibility',
          systemPointerMoved: outcome.tier === 3,
          meta,
        }
      }
      return {
        dispatched: true,
        verified: outcome.verified,
        ...(outcome.note === undefined ? {} : { note: outcome.note }),
        meta,
      }
    } finally {
      const set = activeCallIntents.get(agent)
      if (set !== undefined) {
        set.delete(replyEntry)
        if (set.size === 0) activeCallIntents.delete(agent)
      }
    }
  }

  const displayProvider: ScreenDisplayProvider = {
    name: HOST_SCREEN_PROVIDER_NAME,
    prepareDisplays: async (signal?: AbortSignal): Promise<void> => {
      // A new job starts with its full restart budget, so an earlier crash does not outlast it.
      helperRestartCount = 0
      const combined = signal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, signal])
      await runDriverOp(() => refreshDisplays(combined), { duringInput: false, signal: combined })
    },
    listDisplays: () => cachedDisplays,
    displayUnderPointer: () => cachedPointerDisplay ?? cachedDisplays.find(d => d.primary) ?? cachedDisplays[0],
    capture: async (displayId: DisplayId): Promise<DisplayFrame> => {
      const capture = await captureAndCache(displayId, [], lifetime.signal)
      const desiredMime = mimeTypeForFormat(config.captureFormat)
      const encoded = capture.mimeType === desiredMime
        ? { bytes: capture.bytes, mimeType: capture.mimeType, width: capture.pixelWidth, height: capture.pixelHeight }
        : await encodeImageBuffer(capture.bytes, config.captureFormat, config.captureQuality)
      return {
        displayId: capture.displayId,
        mimeType: encoded.mimeType,
        dataBase64: Buffer.from(encoded.bytes).toString('base64'),
        width: encoded.width,
        height: encoded.height,
        scaleFactor: capture.scaleFactor,
        capturedAt: capture.capturedAt,
      }
    },
    dispatchInput: async (displayId: DisplayId, action: DisplayInputAction): Promise<DisplayInputReceipt> => {
      const driverAction = mapDisplayInputAction(action, config)
      const screenSession = screenSessionServiceOf(ctx)
      const bound = screenSession?.list().find(s => s.spec.display.id === displayId && s.state.kind !== 'finished')
      const outcome = await dispatchManagedInput(
        displayId,
        driverAction,
        action.kind,
        action.label,
        screenSession,
        bound?.spec.session,
        lifetime.signal,
      )
      return {
        dispatched: true,
        verified: outcome.verified,
        tier: outcome.tier,
        ...(outcome.note === undefined ? {} : { note: outcome.note }),
      }
    },
    annotate: (displayId: DisplayId, marks: readonly ScreenMark[]): Promise<readonly ScreenMark[]> => {
      emitActivity({
        displayId: String(displayId),
        method: 'annotate',
        marks: marks.map(m => ({ x: m.x, y: m.y, w: m.w, h: m.h, label: m.label, n: m.n })),
        at: Date.now(),
      })
      return Promise.resolve(marks.map(m => ({ ...m })))
    },
  }

  const hostScreenService: HostScreenService = {
    driverCapabilities: driver.capabilities,
    listDisplays: async (signal?: AbortSignal): Promise<readonly DisplayInfo[]> => {
      return await runDriverOp(() => refreshDisplays(signal), { duringInput: false, signal })
    },
    inspectTarget: async (
      x: number,
      y: number,
      displayId?: DisplayId,
      signal?: AbortSignal,
    ): Promise<HostScreenTargetInspection> => {
      return await runDriverOp(
        () => driver.inspectTarget(x, y, displayId, signal),
        { duringInput: false, signal },
      )
    },
    cropLatestFrame: async (
      key: string,
      rect: CropRect,
      options: CropFrameOptions = {},
    ): Promise<EncodedCrop> => {
      if (frameCache.get(key) !== undefined) {
        return await frameCache.crop(key, rect, options)
      }
      if (driver.capabilities.supportsNativeCrop) {
        const displayKey = key.length > 0 ? DisplayId(key) : undefined
        return await runDriverOp(
          () => driver.cropLastFrame(displayKey, rect, options),
          { duringInput: false, signal: options.signal },
        )
      }
      return await frameCache.crop(key, rect, options)
    },
    subscribePersonInput: (handler: PersonInputHandler): () => void => {
      return driver.subscribePersonInput(handler)
    },
    subscribeDisplayChanges: (handler: DisplayChangeHandler): () => void => {
      return driver.subscribeDisplayChanges(handler)
    },
    releaseHeldInputs: async (signal?: AbortSignal) => {
      return await runDriverOp(() => driver.releaseHeldInputs(signal), { duringInput: false, signal })
    },
    checkPermissions: async (signal?: AbortSignal) => {
      return await runDriverOp(() => driver.checkPermissions(signal), { duringInput: false, signal })
    },
    selfTest: signal => selfTestHostScreen(driver, config, signal),
  }

  const lookAgain = new CuaLookAgainGate()
  const cuaTool = {
    name: 'cua',
    description: HOST_SCREEN_TOOL_DESCRIPTION,
    parameters: cuaToolParameters(),
    output: { schema: {}, render: renderResult, presentationMeta: projectCuaPresentationMeta },
    async execute(
      args: Record<string, unknown>,
      execution: Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
    ): Promise<JsonValue> {
      const agent = execution.agent
      const isolation = agent === undefined ? undefined : isolationOfAgent(ctx, agent)
      const target = ctx.computerUse.resolveFor(isolation)
      const execute = async (): Promise<JsonValue> => {
        if (target !== undefined && target.name !== HOST_SCREEN_PROVIDER_NAME && target.execute !== undefined) {
          return await target.execute(args, execution) as JsonValue
        }
        if (isolation !== undefined && isolation !== 'same-world') throw unsupportedEnvironment()
        return await executeHostScreen(args, execution)
      }
      return agent === undefined ? await execute() : await lookAgain.run(agent, args, execution.parent !== undefined, execute)
    },
  }

  ctx.effect(function* () {
    yield async () => {
      lifetime.abort()
      frameCache.clear()
      const cleanups = [...agentEffectCleanups.values()]
      agentEffectCleanups.clear()
      agentCoordinates.clear()
      await Promise.allSettled(cleanups.map(dispose => dispose()))
      await driver.dispose()
    }

    yield driver.subscribeDisplayChanges((event: DisplayChangeEvent) => {
      cachedDisplays = [...event.displays]
      cachedPointerDisplay = cachedDisplays.find(d => d.primary) ?? cachedDisplays[0]
      invalidateDisplayGeometry()
      pauseActiveScreenSessions()
    })

    yield ctx.provide('hostScreen', hostScreenService)

    yield ctx.computerUse.register(HOST_SCREEN_PROVIDER_NAME, {
      scope: 'host',
      priority: config.priority,
      execute: (args, execution) => executeHostScreen(
        args,
        execution as Parameters<Parameters<typeof ctx.tools.register>[0]['execute']>[1],
      ),
    })

    yield ctx.on('agent/request', ({ agent }, next) => {
      replyIntents.set(agent, createReplyIntent(agent, true))
      return next()
    })

    yield ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      if (frame.type !== 'start') return
      lookAgain.startReply(agent)
      const existing = replyIntents.get(agent)
      if (existing !== undefined && existing.fromRequest) {
        existing.fromRequest = false
        if (hasPendingUserSteer(agent) && !existing.steer.signal.aborted) {
          existing.steer.abort(new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_STEER_MESSAGE))
        }
      } else {
        replyIntents.set(agent, createReplyIntent(agent, false))
      }
    })

    yield ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (message.source.kind !== 'user') return
      if (!agent.inbox.nextStep.some(queued => queued === message || queued.id === message.id)) return
      const superseded = new HostScreenDriverError('INPUT_SUPERSEDED', NOT_SENT_STEER_MESSAGE)
      const reply = replyIntents.get(agent)
      if (reply !== undefined && !reply.steer.signal.aborted) {
        reply.steer.abort(superseded)
      }
      const calls = activeCallIntents.get(agent)
      if (calls !== undefined) {
        for (const callEntry of calls) {
          if (!callEntry.steer.signal.aborted) {
            callEntry.steer.abort(superseded)
          }
        }
      }
    })

    yield ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') {
        replyIntents.delete(agent)
      }
    })

    yield ctx.on('screen/state', (event) => {
      if (event.state.kind !== 'paused' && event.state.kind !== 'finished') return
      const agent = ctx.agents.get(event.session)
      if (agent === undefined) return
      const reply = replyIntents.get(agent)
      if (reply !== undefined) {
        reply.takenOver = true
      }
      const calls = activeCallIntents.get(agent)
      if (calls !== undefined) {
        for (const callEntry of calls) {
          callEntry.takenOver = true
        }
      }
    })
    yield ctx.computerUse.claimToolSlot(() => {
      const disposeTool = ctx.tools.register(cuaTool)
      const disposeAttest = ctx.tools.attestEffect(cuaTool, {
        plugin: '@moonweaveai/orsus-experimental-computer-use-host-screen',
        effect: cuaAttestedEffect,
      })
      return () => {
        disposeAttest()
        disposeTool()
      }
    })

    yield ctx.systemPrompt.section({
      name: 'computer-use:host-screen',
      order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      // An Agent bound to an isolated desktop operates that desktop, never the Host screen.
      text: ({ agent }) => agent !== undefined && computerUseTargetOf(isolationOfAgent(ctx, agent)) !== 'host' ? '' : HOST_SCREEN_GUIDANCE,
    })
  }, 'computer-use-host-screen.runtime')

  ctx.inject(['screenSession' as never], (scope: Context) => {
    const screenSession = screenSessionServiceOf(scope)
    if (screenSession === undefined) return
    const coordinator = new HostScreenTakeoverCoordinator({
      screenSession,
      hostScreen: hostScreenService,
      personInputPolicy: config.personInputPolicy,
      onReleaseError: (error: unknown) => {
        scope.logger.warn('[host-screen] failed to release held inputs on takeover', { error })
      },
    })
    activeCoordinator = coordinator
    scope.effect(() => [
      screenSession.registerDisplayProvider(displayProvider),
      coordinator.mount(scope),
      () => {
        if (activeCoordinator === coordinator) {
          activeCoordinator = undefined
        }
      },
    ], 'computer-use-host-screen.screen-session-bridge')
  })
}

function buildDriverInputAction(
  request: CuaOperation,
  converted: Record<string, JsonValue>,
  config: ResolvedConfig,
): DriverInputAction {
  switch (request.method) {
    case 'click': {
      const params = request.params as {
        readonly mouseButton?: 'left' | 'right' | 'middle'
        readonly clickCount?: 1 | 2
        readonly modifiers?: readonly CuaPointerModifier[]
      }
      return {
        kind: 'click',
        x: Number(converted.x),
        y: Number(converted.y),
        ...(params.mouseButton === undefined ? {} : { mouseButton: params.mouseButton }),
        ...(params.clickCount === undefined ? {} : { clickCount: params.clickCount }),
        ...(params.modifiers === undefined ? {} : { modifiers: params.modifiers }),
      }
    }
    case 'drag': {
      const params = request.params as {
        readonly mouseButton?: 'left' | 'right' | 'middle'
        readonly modifiers?: readonly CuaPointerModifier[]
      }
      return {
        kind: 'drag',
        fromX: Number(converted.fromX),
        fromY: Number(converted.fromY),
        toX: Number(converted.toX),
        toY: Number(converted.toY),
        durationMs: config.dragDurationMs,
        steps: config.dragSteps,
        ...(params.mouseButton === undefined ? {} : { mouseButton: params.mouseButton }),
        ...(params.modifiers === undefined ? {} : { modifiers: params.modifiers }),
      }
    }
    case 'scroll': {
      const { deltaLinesX, deltaLinesY } = resolveScrollDeltas(request.params)
      return {
        kind: 'scroll',
        x: Number(converted.x),
        y: Number(converted.y),
        deltaLinesX,
        deltaLinesY,
      }
    }
    case 'hover':
      return {
        kind: 'hover',
        x: Number(converted.x),
        y: Number(converted.y),
      }
    case 'typeText':
      return {
        kind: 'typeText',
        text: request.params.text,
      }
    case 'pressKey':
      return {
        kind: 'pressKey',
        key: request.params.key,
        ...(request.params.modifiers === undefined ? {} : { modifiers: request.params.modifiers }),
      }
    default:
      throw new HostScreenDriverError(
        'INVALID_ARGUMENT',
        `Unsupported display-scoped CUA input method "${request.method}".`,
      )
  }
}

function mapDisplayInputAction(action: DisplayInputAction, config: ResolvedConfig): DriverInputAction {
  switch (action.kind) {
    case 'click':
      return {
        kind: 'click',
        x: action.x,
        y: action.y,
        ...(action.button === undefined ? {} : { mouseButton: action.button }),
        ...(action.clickCount === undefined ? {} : { clickCount: action.clickCount }),
        ...(action.tier === undefined ? {} : { preferredTier: action.tier }),
      }
    case 'typeText':
      return {
        kind: 'typeText',
        text: action.text,
        ...(action.tier === undefined ? {} : { preferredTier: action.tier }),
      }
    case 'pressKey':
      return {
        kind: 'pressKey',
        key: action.key,
        ...(action.modifiers === undefined ? {} : { modifiers: action.modifiers as readonly CuaPointerModifier[] }),
        ...(action.tier === undefined ? {} : { preferredTier: action.tier }),
      }
    case 'drag':
      return {
        kind: 'drag',
        fromX: action.fromX,
        fromY: action.fromY,
        toX: action.toX,
        toY: action.toY,
        durationMs: config.dragDurationMs,
        steps: config.dragSteps,
        ...(action.tier === undefined ? {} : { preferredTier: action.tier }),
      }
    default:
      return assertNever(action, 'mapDisplayInputAction')
  }
}
