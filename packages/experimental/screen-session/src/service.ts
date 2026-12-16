/**
 * Default implementation of `ctx.screenSession` (`ScreenSessionService`): explicit
 * request resolution, work Session binding, full-screen state machine, teach-mark
 * lifetime and `"Do it, and …"` handoffs, engine-backed global preferences, pointer/keyboard
 * takeover timers on an injectable clock, double-Escape stop chord, review routing,
 * orb visibility, and quiescent disposal.
 * @module @moonweaveai/orsus-experimental-screen-session/service
 */

import type { Context } from '@moonweaveai/cordis'
import {
  DEFAULT_INPUT_DRAIN_TIMEOUT_MS,
  InputLeaseController,
  type ComputerInputLeaseSnapshot,
  type ComputerTakeoverReturnReason,
  type EnvironmentInputLeaseToken,
  type EnvironmentInputOperation,
  type ExclusiveInputOptions,
  type InputLeaseTarget,
  type TargetInputGuard,
} from '@moonweaveai/orsus-experimental-environment'
import type { EngineDeletionClosureReceipt, FactId } from '@moonweaveai/orsus-experimental-memory/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-llm'
import { SessionId, type Session, type SessionEvent } from '@moonweaveai/orsus-session'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import type { Clock, TimerHandle } from '@moonweaveai/orsus-util-time'
import { assertNever, deepFreeze } from '@moonweaveai/orsus-util-values'
import type { Config } from './config.ts'
import { ScreenSessionError } from './errors.ts'
import type { ScreenClosedEventData, ScreenOpenedEventData, ScreenStateEvent } from './events.ts'
import { ScreenPreferencesStore } from './preferences.ts'
import { formatHostTakeoverSummary } from './takeover-notice.ts'
import {
  HostTakeoverId,
  SPEED_PRESETS,
  ScreenSessionId,
  type AddScreenPreferenceOptions,
  type ApprovalId,
  type ContinueFromTeachingOptions,
  type DisplayInfo,
  type EscPressResult,
  type HostTakeoverEventData,
  type InFlightInputInfo,
  type PauseCause,
  type PersonInput,
  type RemoveScreenPreferenceOptions,
  type ReviewResolutionOptions,
  type ScreenDisplayProvider,
  type ScreenMark,
  type ScreenPreference,
  type ScreenPreferenceScopeOptions,
  type ScreenPreferenceUpdateResult,
  type ScreenPreferencesClearResult,
  type ScreenSessionActor,
  type ScreenSessionHandle,
  type ScreenSessionRequest,
  type ScreenSessionService,
  type ScreenSessionSnapshot,
  type ScreenSessionSpec,
  type ScreenState,
  type StepCaption,
  type StopReason,
  type TeachToDoTransition,
  type UpdateScreenPreferenceOptions,
} from './types.ts'

/** Optional synchronous model image-input predicate injected into {@link ScreenSessionServiceImpl}. */
export type ModelImageInputChecker = (provider: string, model: string) => boolean | undefined

interface PauseWaiter {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

interface HostInputLeaseBackend {
  acquireTargetInputLease(target: InputLeaseTarget, operation: EnvironmentInputOperation): TargetInputGuard
  beginTargetExclusiveInput(
    target: InputLeaseTarget,
    owner: string,
    options?: ExclusiveInputOptions,
  ): Promise<{ readonly token: EnvironmentInputLeaseToken }>
  endTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    returnReason?: ComputerTakeoverReturnReason,
  ): boolean
  pinTargetExclusiveInput(target: InputLeaseTarget, token: EnvironmentInputLeaseToken, pinned: boolean): boolean
  renewTargetExclusiveInput(
    target: InputLeaseTarget,
    token: EnvironmentInputLeaseToken,
    autoReleaseAfterMs?: number,
  ): boolean
  isTargetInputBlocked(target: InputLeaseTarget): boolean
  activeTargetExclusiveInput(target: InputLeaseTarget): ComputerInputLeaseSnapshot | undefined
  waitForTargetInputAvailable(target: InputLeaseTarget, signal?: AbortSignal): Promise<void>
}

interface ActiveHostTakeover {
  readonly takeoverId: HostTakeoverId
  readonly target: InputLeaseTarget
  readonly reason: PauseCause
  readonly startedAt: number
  readonly leaseBackend: HostInputLeaseBackend
  token: EnvironmentInputLeaseToken | undefined
  transitionToWorking: boolean
  finalized: boolean
}

type HostTakeoverSession = Session & {
  append(type: 'computer/takeover', data: HostTakeoverEventData): SessionEvent
}

type HostTakeoverEmitter = Context & {
  emit(name: 'computer/takeover', sessionId: SessionId, data: HostTakeoverEventData): void
}

type CuaActivityListenerContext = Context & {
  on(name: 'cua/activity', listener: (payload: unknown) => void): () => void
}

interface ActiveScreenSession {
  readonly id: ScreenSessionId
  readonly spec: ScreenSessionSpec
  readonly session: Session
  readonly controller: AbortController
  readonly openedAt: number
  state: ScreenState
  hidden: boolean
  lastStep: StepCaption | undefined
  pointerTravelPx: number
  activeTakeover: ActiveHostTakeover | undefined
  escTimer: TimerHandle | undefined
  stopHintExpiresAt: number | undefined
  teachMarkTimer: TimerHandle | undefined
  teachMarksExpiresAt: number | undefined
  lastTeachMarks: readonly ScreenMark[]
  teachPromptIncluded: boolean
  recalledPreferences: readonly ScreenPreference[]
  preferencesContextText: string
  preferencesContextDegraded: boolean
  inFlightInput: InFlightInputInfo | undefined
  closedAt: number | undefined
  closedEventLogged: boolean
  closed: boolean
  takeoverCount: number
  totalTakeoverMs: number
  readonly pauseWaiters: Set<PauseWaiter>
}

const MODELS_SETTING_HINT = 'Settings › Models'

const CUA_ACTING_METHODS: ReadonlySet<string> = new Set([
  'click',
  'drag',
  'typeText',
  'pressKey',
  'setValue',
  'paste',
  'scroll',
  'performSecondaryAction',
])

function validateNonBlank(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new ScreenSessionError(`${label} must be a non-blank string.`, 'SCREEN_SESSION_INPUT_INVALID')
  }
}

function validateScreenMarks(marks: readonly ScreenMark[], id?: ScreenSessionId): ScreenMark[] {
  const copied: ScreenMark[] = []
  for (const mark of marks) {
    if (!Number.isSafeInteger(mark.n) || mark.n < 1) {
      throw new ScreenSessionError(
        `Teach mark number must be a positive integer, received ${String(mark.n)}.`,
        'SCREEN_SESSION_INPUT_INVALID',
        id === undefined ? undefined : { screenSessionId: id },
      )
    }
    if (!Number.isFinite(mark.x) || !Number.isFinite(mark.y)
      || !Number.isFinite(mark.w) || mark.w < 0
      || !Number.isFinite(mark.h) || mark.h < 0) {
      throw new ScreenSessionError(
        `Teach mark #${String(mark.n)} has invalid geometry (${String(mark.x)}, ${String(mark.y)}, ${String(mark.w)}x${String(mark.h)}).`,
        'SCREEN_SESSION_INPUT_INVALID',
        id === undefined ? undefined : { screenSessionId: id },
      )
    }
    validateNonBlank(mark.label, `teach mark #${String(mark.n)} label`)
    copied.push({ ...mark })
  }
  return copied
}

function parseCuaActivityMarks(rawMarks: unknown): ScreenMark[] | undefined {
  if (!Array.isArray(rawMarks)) return undefined
  const parsed: ScreenMark[] = []
  for (const item of rawMarks) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined
    const rec = item as Record<string, unknown>
    const n = rec['n']
    const x = rec['x']
    const y = rec['y']
    const w = typeof rec['w'] === 'number' ? rec['w'] : rec['width']
    const h = typeof rec['h'] === 'number' ? rec['h'] : rec['height']
    const label = rec['label']
    if (
      typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1
      || typeof x !== 'number' || !Number.isFinite(x)
      || typeof y !== 'number' || !Number.isFinite(y)
      || typeof w !== 'number' || !Number.isFinite(w) || w < 0
      || typeof h !== 'number' || !Number.isFinite(h) || h < 0
      || typeof label !== 'string' || label.trim().length === 0
    ) {
      return undefined
    }
    parsed.push({ n, x, y, w, h, label, kind: 'teach' })
  }
  return parsed
}

function validateDisplayInfo(display: DisplayInfo): DisplayInfo {
  validateNonBlank(display.id, 'display.id')
  validateNonBlank(display.name, 'display.name')
  if (!Number.isFinite(display.bounds.x) || !Number.isFinite(display.bounds.y)
    || !Number.isFinite(display.bounds.width) || display.bounds.width <= 0
    || !Number.isFinite(display.bounds.height) || display.bounds.height <= 0) {
    throw new ScreenSessionError(
      `Display "${display.id}" reported invalid bounds (${display.bounds.width}x${display.bounds.height}).`,
      'SCREEN_SESSION_INPUT_INVALID',
      { displayId: display.id },
    )
  }
  if (!Number.isFinite(display.scaleFactor) || display.scaleFactor <= 0) {
    throw new ScreenSessionError(
      `Display "${display.id}" reported invalid scaleFactor ${String(display.scaleFactor)}.`,
      'SCREEN_SESSION_INPUT_INVALID',
      { displayId: display.id },
    )
  }
  return {
    id: display.id,
    name: display.name,
    bounds: {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    },
    scaleFactor: display.scaleFactor,
    primary: display.primary,
  }
}

function buildUnverifiedInputNotice(input: InFlightInputInfo): string {
  const target = input.label === undefined
    ? `${input.action} (tier ${input.tier})`
    : `${input.action} "${input.label}" (tier ${input.tier})`
  return `Stopped while ${target} was unverified; the input may have arrived on screen and nothing is retried.`
}

function modelNoImageInputError(provider: string, model: string): ScreenSessionError {
  return new ScreenSessionError(
    `Model route "${provider}/${model}" has no image input capability required for full-screen computer use. Change the model in ${MODELS_SETTING_HINT} to a vision-capable model.`,
    'SCREEN_MODEL_NO_IMAGE_INPUT',
    { provider, model, settingToChange: MODELS_SETTING_HINT },
  )
}

function abortErrorFromSignal(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new Error(typeof signal.reason === 'string' ? signal.reason : 'The screen session wait was aborted.')
}

/**
 * Default `ctx.screenSession` implementation backed by `ctx.sessions`, an injectable {@link Clock},
 * registered {@link ScreenDisplayProvider} instances, and optional `ctx.memoryEngine`.
 */
export class ScreenSessionServiceImpl implements ScreenSessionService {
  private readonly displayProviders: ScreenDisplayProvider[] = []
  private readonly entries = new Map<ScreenSessionId, ActiveScreenSession>()
  private readonly bySessionId = new Map<SessionId, ActiveScreenSession>()
  private readonly localInputLeases: InputLeaseController
  private readonly preferencesStore: ScreenPreferencesStore
  private syncingOverlayMarks = false
  private disposed = false

  /**
   * @param ctx - Host Cordis context providing `sessions` and optional `llm` / `environments` / `memoryEngine`.
   * @param config - validated screen-session configuration.
   * @param clock - clock owning stillness auto-resume, double-Escape chord, and teach-mark expiry timers.
   * @param checkModelImageInput - optional synchronous model image-input capability predicate.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly clock: Clock,
    private readonly checkModelImageInput?: ModelImageInputChecker,
  ) {
    this.localInputLeases = new InputLeaseController(
      clock,
      DEFAULT_INPUT_DRAIN_TIMEOUT_MS,
      (error: unknown) => {
        this.ctx.logger.warn('screen-session: host input lease observer threw.', error)
      },
    )
    this.preferencesStore = new ScreenPreferencesStore(ctx, config, clock)
  }

  /**
   * Subscribe to root-bus `cua/activity` notifications so `cua.annotate` automatically updates
   * teach marks with the configured `teachMarkLifetimeMs` timer and acting steps clear stale marks.
   * @returns idempotent disposer detaching the `cua/activity` listener.
   */
  mountActivityBridge(): () => void {
    const root = this.ctx.root as CuaActivityListenerContext
    return root.on('cua/activity', (payload: unknown) => {
      if (this.disposed || this.syncingOverlayMarks) return
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return
      const record = payload as Record<string, unknown>
      const sessionRaw = record['sessionId']
      const methodRaw = record['method']
      if (typeof sessionRaw !== 'string' || sessionRaw.length === 0 || typeof methodRaw !== 'string') return
      const entry = this.bySessionId.get(SessionId(sessionRaw))
      if (entry === undefined || entry.closed) return

      if (methodRaw === 'annotate') {
        if (entry.state.kind !== 'ready' && entry.state.kind !== 'teaching' && entry.state.kind !== 'working') {
          return
        }
        const marks = parseCuaActivityMarks(record['marks'])
        if (marks === undefined) return
        this.clearEscHint(entry)
        entry.pointerTravelPx = 0
        this.applyTeachingMarks(entry, marks, { notifyProvider: false })
        return
      }

      if (CUA_ACTING_METHODS.has(methodRaw) && entry.state.kind === 'teaching') {
        this.clearTeachMarkTimer(entry)
        this.syncOverlayMarks(entry, [])
        entry.pointerTravelPx = 0
        const step: StepCaption = { label: `Running ${methodRaw}` }
        entry.lastStep = step
        entry.state = { kind: 'working', step }
        this.emitState(entry)
      }
    })
  }

  /**
   * Decide whether the full-screen `teach` vs `do` system-prompt section applies to `sessionId`.
   * Latches `true` on the first prompt assembly while the bound screen session is in `ready` or
   * `teaching`, keeping the system prompt stable across subsequent `working` steps and turns.
   * @param sessionId - work Session identifier being assembled.
   * @returns `true` when `screen-session:teach-or-do` should be included.
   */
  shouldIncludeTeachOrDoPrompt(sessionId: SessionId): boolean {
    const entry = this.bySessionId.get(sessionId)
    if (entry === undefined || entry.closed) return false
    if (entry.teachPromptIncluded) return true
    if (entry.state.kind === 'ready' || entry.state.kind === 'teaching') {
      entry.teachPromptIncluded = true
      return true
    }
    return false
  }

  /**
   * Read the recalled global preferences runtime-context text for `sessionId`.
   * @param sessionId - work Session identifier being assembled or refreshed.
   * @returns rendered preferences context text, or `''` when none applies.
   */
  preferencesContextForSession(sessionId: SessionId): string {
    const entry = this.bySessionId.get(sessionId)
    if (entry === undefined || entry.closed) return ''
    return entry.preferencesContextText
  }

  registerDisplayProvider(provider: ScreenDisplayProvider): () => void {
    this.assertOpen()
    validateNonBlank(provider.name, 'display provider name')
    const remove = (): void => {
      const index = this.displayProviders.lastIndexOf(provider)
      if (index >= 0) this.displayProviders.splice(index, 1)
    }
    let active = true
    const disposeEffect = this.ctx.effect(() => {
      this.displayProviders.push(provider)
      return () => {
        if (!active) return
        active = false
        remove()
      }
    }, 'screenSession.registerDisplayProvider()')
    return () => {
      if (!active) return
      active = false
      remove()
      void disposeEffect()
    }
  }

  displayProvider(): ScreenDisplayProvider | undefined {
    return this.displayProviders.at(-1)
  }

  resolve(request: ScreenSessionRequest): ScreenSessionSpec {
    this.assertOpen()
    const provider = this.displayProvider()
    if (provider === undefined) {
      throw new ScreenSessionError(
        'No screen display provider is registered; mount a display provider before resolving a screen session.',
        'SCREEN_DISPLAY_UNAVAILABLE',
      )
    }

    let resolvedDisplay: DisplayInfo | undefined
    if (request.display !== undefined) {
      validateNonBlank(request.display, 'request.display')
      resolvedDisplay = provider.listDisplays().find(candidate => candidate.id === request.display)
      if (resolvedDisplay === undefined) {
        throw new ScreenSessionError(
          `Display "${request.display}" was not found on provider "${provider.name}".`,
          'SCREEN_DISPLAY_NOT_FOUND',
          { displayId: request.display },
        )
      }
    } else {
      resolvedDisplay = provider.displayUnderPointer()
      if (resolvedDisplay === undefined) {
        throw new ScreenSessionError(
          `Display provider "${provider.name}" reported no available display under the pointer.`,
          'SCREEN_DISPLAY_UNAVAILABLE',
        )
      }
    }
    const display = validateDisplayInfo(resolvedDisplay)

    const preset = request.speed ?? this.config.defaultSpeed
    if (!(SPEED_PRESETS as readonly string[]).includes(preset)) {
      throw new ScreenSessionError(
        `Unknown speed preset "${preset}".`,
        'SCREEN_SESSION_INPUT_INVALID',
      )
    }
    const profileConfig = this.config.speedProfiles[preset]

    let agent: ResidentId
    if (request.agent !== undefined) {
      validateNonBlank(request.agent, 'request.agent')
      agent = request.agent
    } else {
      agent = ResidentId(this.config.defaultAgent)
    }

    let session: SessionId
    let sessionBinding: 'existing' | 'new'
    if (request.session !== undefined) {
      validateNonBlank(request.session, 'request.session')
      if (this.ctx.sessions.get(request.session) === undefined) {
        throw new ScreenSessionError(
          `Work Session "${request.session}" does not exist in the live session store.`,
          'SCREEN_SESSION_NOT_FOUND',
          { sessionId: request.session },
        )
      }
      session = request.session
      sessionBinding = 'existing'
    } else {
      session = SessionId(`screen-work-${randomUUID()}`)
      sessionBinding = 'new'
    }

    let modelRoute: ScreenSessionSpec['modelRoute']
    if (request.modelRoute !== undefined) {
      validateNonBlank(request.modelRoute.provider, 'request.modelRoute.provider')
      validateNonBlank(request.modelRoute.model, 'request.modelRoute.model')
      const { provider: routeProvider, model: routeModel, inputModalities } = request.modelRoute
      let imageInputVerified = false
      if (inputModalities !== undefined) {
        if (!inputModalities.includes('image')) {
          throw modelNoImageInputError(routeProvider, routeModel)
        }
        imageInputVerified = true
      } else if (this.checkModelImageInput !== undefined) {
        const supportsImage = this.checkModelImageInput(routeProvider, routeModel)
        if (supportsImage === false) {
          throw modelNoImageInputError(routeProvider, routeModel)
        }
        imageInputVerified = supportsImage === true
      }
      modelRoute = {
        provider: routeProvider,
        model: routeModel,
        imageInputVerified,
      }
    }

    const spec: ScreenSessionSpec = {
      session,
      sessionBinding,
      agent,
      display,
      speed: {
        preset,
        interStepDelayMs: profileConfig.interStepDelayMs,
        verifyCadence: profileConfig.verifyCadence,
      },
      takeover: {
        thresholdPx: this.config.takeover.thresholdPx,
        resumeAfterMs: this.config.takeover.resumeAfterMs,
      },
      stopChordMs: this.config.stopChordMs,
      executionTarget: 'host',
      computerUseProvider: this.config.computerUseProvider,
      ...(modelRoute === undefined ? {} : { modelRoute }),
    }
    return deepFreeze(spec)
  }

  async resolveWithModelCheck(request: ScreenSessionRequest, signal?: AbortSignal): Promise<ScreenSessionSpec> {
    this.assertOpen()
    if (request.modelRoute !== undefined && request.modelRoute.inputModalities === undefined) {
      validateNonBlank(request.modelRoute.provider, 'request.modelRoute.provider')
      validateNonBlank(request.modelRoute.model, 'request.modelRoute.model')
      const llm = this.ctx.get('llm')
      if (llm !== undefined) {
        const info = await llm.resolveModelInfo(request.modelRoute.provider, request.modelRoute.model, signal)
        const nextRoute = info.inputModalities === undefined
          ? request.modelRoute
          : { ...request.modelRoute, inputModalities: info.inputModalities }
        return this.resolve({ ...request, modelRoute: nextRoute })
      }
    }
    return this.resolve(request)
  }

  async open(spec: ScreenSessionSpec, actor: ScreenSessionActor): Promise<ScreenSessionHandle> {
    this.assertOpen()
    validateNonBlank(actor.id, 'actor.id')
    if (this.bySessionId.has(spec.session)) {
      throw new ScreenSessionError(
        `A screen session is already open for work Session "${spec.session}".`,
        'SCREEN_SESSION_ALREADY_OPEN',
        { sessionId: spec.session },
      )
    }

    if (spec.modelRoute !== undefined && !spec.modelRoute.imageInputVerified) {
      const llm = this.ctx.get('llm')
      if (llm !== undefined && llm.listProviders().some(item => item.id === spec.modelRoute?.provider)) {
        const info = await llm.resolveModelInfo(spec.modelRoute.provider, spec.modelRoute.model)
        if (info.inputModalities !== undefined && !info.inputModalities.includes('image')) {
          throw modelNoImageInputError(spec.modelRoute.provider, spec.modelRoute.model)
        }
      }
    }

    const recalled = await this.preferencesStore.recallForSessionOpen(spec.agent)
    this.assertOpen()
    if (this.bySessionId.has(spec.session)) {
      throw new ScreenSessionError(
        `A screen session is already open for work Session "${spec.session}".`,
        'SCREEN_SESSION_ALREADY_OPEN',
        { sessionId: spec.session },
      )
    }

    let boundSession: Session
    switch (spec.sessionBinding) {
      case 'existing': {
        const existing = this.ctx.sessions.get(spec.session)
        if (existing === undefined) {
          throw new ScreenSessionError(
            `Work Session "${spec.session}" is no longer live in the session store.`,
            'SCREEN_SESSION_NOT_FOUND',
            { sessionId: spec.session },
          )
        }
        boundSession = existing
        break
      }
      case 'new': {
        if (this.ctx.sessions.get(spec.session) !== undefined) {
          throw new ScreenSessionError(
            `Work Session "${spec.session}" already exists; resolve a fresh spec or bind with sessionBinding "existing".`,
            'SCREEN_SESSION_ALREADY_OPEN',
            { sessionId: spec.session },
          )
        }
        boundSession = this.ctx.sessions.create(spec.session)
        break
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(spec.sessionBinding, 'ScreenSessionService.open sessionBinding')
    }

    const id = ScreenSessionId(`screen_${randomUUID()}`)
    const controller = new AbortController()
    const openedAt = this.clock.now().getTime()
    const entry: ActiveScreenSession = {
      id,
      spec,
      session: boundSession,
      controller,
      openedAt,
      state: { kind: 'ready' },
      hidden: false,
      lastStep: undefined,
      pointerTravelPx: 0,
      activeTakeover: undefined,
      escTimer: undefined,
      stopHintExpiresAt: undefined,
      teachMarkTimer: undefined,
      teachMarksExpiresAt: undefined,
      lastTeachMarks: [],
      teachPromptIncluded: false,
      recalledPreferences: recalled.preferences,
      preferencesContextText: recalled.contextText,
      preferencesContextDegraded: recalled.degraded,
      inFlightInput: undefined,
      closedAt: undefined,
      closedEventLogged: false,
      closed: false,
      takeoverCount: 0,
      totalTakeoverMs: 0,
      pauseWaiters: new Set(),
    }

    this.entries.set(id, entry)
    this.bySessionId.set(spec.session, entry)

    const openedPayload: ScreenOpenedEventData = {
      screenSessionId: id,
      spec,
      actor,
    }
    boundSession.append('screen/opened', openedPayload)
    this.emitState(entry)

    return {
      id,
      session: spec.session,
      spec,
      signal: controller.signal,
      snapshot: () => this.get(id),
      close: () => this.close(id),
    }
  }

  get(id: ScreenSessionId): ScreenSessionSnapshot | undefined {
    const entry = this.entries.get(id)
    if (entry === undefined) return undefined
    return this.snapshotOf(entry)
  }

  list(): readonly ScreenSessionSnapshot[] {
    return [...this.entries.values()].map(entry => this.snapshotOf(entry))
  }

  findBySession(sessionId: SessionId): ScreenSessionSnapshot | undefined {
    const entry = this.bySessionId.get(sessionId)
    return entry === undefined ? undefined : this.snapshotOf(entry)
  }

  hostInputTarget(id: ScreenSessionId): InputLeaseTarget {
    const entry = this.requireEntry(id)
    return this.hostTargetOf(entry)
  }

  acquireHostInputGuard(id: ScreenSessionId, operation: EnvironmentInputOperation): TargetInputGuard {
    const entry = this.requireEntry(id)
    const target = this.hostTargetOf(entry)
    return this.leaseBackendFor(entry).acquireTargetInputLease(target, operation)
  }

  isHostInputBlocked(id: ScreenSessionId): boolean {
    const entry = this.requireEntry(id)
    const target = this.hostTargetOf(entry)
    return this.leaseBackendFor(entry).isTargetInputBlocked(target)
  }

  activeHostInputLease(id: ScreenSessionId): ComputerInputLeaseSnapshot | undefined {
    const entry = this.requireEntry(id)
    const target = this.hostTargetOf(entry)
    return this.leaseBackendFor(entry).activeTargetExclusiveInput(target)
  }

  startTeaching(id: ScreenSessionId, marks: readonly ScreenMark[]): void {
    const entry = this.requireEntry(id)
    switch (entry.state.kind) {
      case 'ready':
      case 'teaching':
      case 'working':
        break
      case 'paused':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot enter "teaching" from state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.startTeaching state')
    }
    const validated = validateScreenMarks(marks, id)
    this.clearEscHint(entry)
    entry.pointerTravelPx = 0
    this.applyTeachingMarks(entry, validated, { notifyProvider: true })
  }

  refreshTeachingMarks(id: ScreenSessionId, marks: readonly ScreenMark[]): void {
    const entry = this.requireEntry(id)
    switch (entry.state.kind) {
      case 'ready':
      case 'teaching':
        break
      case 'working':
      case 'paused':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot refresh teaching marks while in state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.refreshTeachingMarks state')
    }
    const validated = validateScreenMarks(marks, id)
    this.applyTeachingMarks(entry, validated, { notifyProvider: true })
  }

  clearTeachingMarks(id: ScreenSessionId): void {
    const entry = this.requireEntry(id)
    if (entry.state.kind === 'finished') {
      throw new ScreenSessionError(
        `Cannot clear teaching marks on finished screen session "${id}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    const wasTeaching = entry.state.kind === 'teaching'
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      entry.state = { kind: 'ready' }
      this.emitState(entry)
      this.syncOverlayMarks(entry, [])
    }
  }

  continueFromTeaching(
    id: ScreenSessionId,
    options?: ContinueFromTeachingOptions,
  ): TeachToDoTransition {
    const entry = this.requireEntry(id)
    const followUp = options?.followUp?.trim()
    if (options?.followUp !== undefined && (followUp === undefined || followUp.length === 0)) {
      throw new ScreenSessionError(
        'Follow-up text for continueFromTeaching() must be non-blank when provided.',
        'SCREEN_SESSION_INPUT_INVALID',
        { screenSessionId: id },
      )
    }

    let wasTeaching = false
    switch (entry.state.kind) {
      case 'teaching':
        wasTeaching = true
        break
      case 'ready':
        if (entry.lastTeachMarks.length === 0) {
          throw new ScreenSessionError(
            `Cannot continue from teaching in state "ready" because no teaching marks were recorded on "${id}".`,
            'SCREEN_SESSION_INVALID_STATE',
            { screenSessionId: id, state: entry.state.kind },
          )
        }
        break
      case 'working':
      case 'paused':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot continue from teaching while in state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.continueFromTeaching state')
    }

    const reusedMarks = entry.lastTeachMarks.map(mark => ({ ...mark }))
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      this.syncOverlayMarks(entry, [])
    }
    entry.pointerTravelPx = 0
    const nextStep: StepCaption = options?.step !== undefined
      ? { ...options.step }
      : { label: followUp ?? 'Continuing from teaching marks' }
    entry.lastStep = nextStep
    const nextState: Extract<ScreenState, { readonly kind: 'working' }> = {
      kind: 'working',
      step: nextStep,
    }
    entry.state = nextState
    this.emitState(entry)
    return deepFreeze({
      reusedMarks,
      ...(followUp === undefined ? {} : { followUp }),
      state: nextState,
    })
  }

  async listPreferences(options?: ScreenPreferenceScopeOptions): Promise<readonly ScreenPreference[]> {
    this.assertOpen()
    return await this.preferencesStore.list(options)
  }

  async addPreference(statement: string, options?: AddScreenPreferenceOptions): Promise<ScreenPreference> {
    this.assertOpen()
    const created = await this.preferencesStore.add(statement, options)
    await this.refreshOpenSessionPreferences()
    return created
  }

  async updatePreference(
    factId: FactId,
    statement: string,
    options?: UpdateScreenPreferenceOptions,
  ): Promise<ScreenPreferenceUpdateResult> {
    this.assertOpen()
    const updated = await this.preferencesStore.update(factId, statement, options)
    await this.refreshOpenSessionPreferences()
    return updated
  }

  async removePreference(
    factId: FactId,
    options?: RemoveScreenPreferenceOptions,
  ): Promise<EngineDeletionClosureReceipt> {
    this.assertOpen()
    const receipt = await this.preferencesStore.remove(factId, options)
    await this.refreshOpenSessionPreferences()
    return receipt
  }

  async clearPreferences(options?: RemoveScreenPreferenceOptions): Promise<ScreenPreferencesClearResult> {
    this.assertOpen()
    const result = await this.preferencesStore.clear(options)
    if (result.clearedCount > 0) {
      await this.refreshOpenSessionPreferences()
    }
    return result
  }

  startWorking(id: ScreenSessionId, step?: StepCaption): void {
    const entry = this.requireEntry(id)
    switch (entry.state.kind) {
      case 'ready':
      case 'teaching':
      case 'working':
        break
      case 'paused':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot enter "working" from state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.startWorking state')
    }
    const wasTeaching = entry.state.kind === 'teaching'
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      this.syncOverlayMarks(entry, [])
    }
    if (entry.state.kind !== 'working') {
      entry.pointerTravelPx = 0
    }
    const nextStep = step === undefined ? undefined : { ...step }
    entry.lastStep = nextStep
    entry.state = nextStep === undefined
      ? { kind: 'working' }
      : { kind: 'working', step: nextStep }
    this.emitState(entry)
  }

  updateStep(id: ScreenSessionId, step: StepCaption): void {
    const entry = this.requireEntry(id)
    if (entry.state.kind !== 'working') {
      throw new ScreenSessionError(
        `Cannot update step caption while in state "${entry.state.kind}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    const copied: StepCaption = { ...step }
    entry.lastStep = copied
    entry.state = { kind: 'working', step: copied }
    this.emitState(entry)
  }

  markInputDispatched(id: ScreenSessionId, input: Omit<InFlightInputInfo, 'dispatchedAt'>): void {
    const entry = this.requireEntry(id)
    validateNonBlank(input.action, 'input.action')
    if (entry.state.kind === 'finished') {
      throw new ScreenSessionError(
        `Cannot record dispatched input on finished screen session "${id}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    entry.inFlightInput = {
      action: input.action,
      tier: input.tier,
      ...(input.label === undefined ? {} : { label: input.label }),
      dispatchedAt: this.clock.now().getTime(),
    }
  }

  markInputVerified(id: ScreenSessionId): void {
    const entry = this.requireEntry(id)
    entry.inFlightInput = undefined
  }

  personInput(id: ScreenSessionId, input: PersonInput): void {
    const entry = this.requireEntry(id)
    switch (input.kind) {
      case 'pointer-move': {
        if (!Number.isFinite(input.dx) || !Number.isFinite(input.dy)) {
          throw new ScreenSessionError('Pointer movement deltas must be finite numbers.', 'SCREEN_SESSION_INPUT_INVALID', {
            screenSessionId: id,
          })
        }
        const distance = Math.hypot(input.dx, input.dy)
        if (entry.state.kind === 'working') {
          entry.pointerTravelPx += distance
          if (entry.pointerTravelPx >= entry.spec.takeover.thresholdPx) {
            entry.pointerTravelPx = 0
            this.enterPaused(entry, 'mouse', false)
          }
        } else if (entry.state.kind === 'paused' && !entry.state.pinned && distance > 0) {
          this.renewActiveTakeover(entry)
        }
        return
      }
      case 'pointer-button': {
        if (entry.state.kind === 'working') {
          if (!input.pressed) return
          entry.pointerTravelPx = 0
          this.enterPaused(entry, 'mouse', false)
        } else if (entry.state.kind === 'paused' && !entry.state.pinned) {
          this.renewActiveTakeover(entry)
        }
        return
      }
      case 'key': {
        validateNonBlank(input.key, 'input.key')
        if (entry.state.kind === 'working') {
          if (!input.pressed) return
          entry.pointerTravelPx = 0
          this.enterPaused(entry, 'keyboard', false)
        } else if (entry.state.kind === 'paused' && !entry.state.pinned) {
          this.renewActiveTakeover(entry)
        }
        return
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(input, 'ScreenSessionService.personInput input')
    }
  }

  pin(id: ScreenSessionId, pinned: boolean): void {
    const entry = this.requireEntry(id)
    if (pinned) {
      switch (entry.state.kind) {
        case 'working':
          entry.pointerTravelPx = 0
          this.enterPaused(entry, 'manual', true)
          return
        case 'paused':
          if (entry.activeTakeover?.token !== undefined) {
            entry.activeTakeover.leaseBackend.pinTargetExclusiveInput(
              entry.activeTakeover.target,
              entry.activeTakeover.token,
              true,
            )
          }
          if (!entry.state.pinned) {
            entry.state = {
              kind: 'paused',
              by: entry.state.by,
              pinned: true,
              since: entry.state.since,
            }
            this.emitState(entry)
          }
          return
        case 'ready':
        case 'teaching':
        case 'review':
        case 'finished':
          throw new ScreenSessionError(
            `Cannot pin control while in state "${entry.state.kind}".`,
            'SCREEN_SESSION_INVALID_STATE',
            { screenSessionId: id, state: entry.state.kind },
          )
        /* v8 ignore next -- closed-union exhaustiveness guard */
        default:
          assertNever(entry.state, 'ScreenSessionService.pin(true) state')
      }
    }

    switch (entry.state.kind) {
      case 'paused':
        this.releaseActiveTakeover(entry, 'human', true)
        return
      case 'working':
        return
      case 'ready':
      case 'teaching':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot unpin control while in state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.pin(false) state')
    }
  }

  async waitUntilNotPaused(id: ScreenSessionId, signal?: AbortSignal): Promise<void> {
    const entry = this.requireEntry(id)
    if (signal?.aborted === true) {
      throw abortErrorFromSignal(signal)
    }
    if (entry.state.kind === 'finished') {
      throw new ScreenSessionError(
        `Screen session "${id}" has already finished with outcome "${entry.state.outcome}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    if (entry.state.kind !== 'paused') {
      const target = this.hostTargetOf(entry)
      const backend = this.leaseBackendFor(entry)
      if (backend.isTargetInputBlocked(target)) {
        await backend.waitForTargetInputAvailable(target, signal)
      }
      return
    }

    await new Promise<void>((resolve, reject) => {
      const activeSignal = signal
      const onSignalAbort = (): void => {
        waiter.cleanup()
        entry.pauseWaiters.delete(waiter)
        reject(activeSignal === undefined ? new Error('The screen session wait was aborted.') : abortErrorFromSignal(activeSignal))
      }
      const waiter: PauseWaiter = {
        resolve: () => {
          waiter.cleanup()
          resolve()
        },
        reject: (error: Error) => {
          waiter.cleanup()
          reject(error)
        },
        cleanup: () => {
          if (activeSignal !== undefined) activeSignal.removeEventListener('abort', onSignalAbort)
        },
      }
      if (activeSignal !== undefined) {
        activeSignal.addEventListener('abort', onSignalAbort, { once: true })
      }
      entry.pauseWaiters.add(waiter)
    })
  }

  async escPress(id: ScreenSessionId, actor?: ScreenSessionActor): Promise<EscPressResult> {
    const entry = this.requireEntry(id)
    switch (entry.state.kind) {
      case 'review':
        // Escape never decides or cancels an active review approval.
        return { kind: 'ignored', reason: 'review' }
      case 'ready':
      case 'teaching':
      case 'paused':
      case 'finished':
        return { kind: 'ignored', reason: entry.state.kind }
      case 'working': {
        const now = this.clock.now().getTime()
        if (entry.stopHintExpiresAt !== undefined && now <= entry.stopHintExpiresAt) {
          this.clearEscHint(entry)
          await this.stop(id, actor ?? { kind: 'human', id: 'keyboard' }, { kind: 'esc-chord' })
          return { kind: 'stopped' }
        }
        this.clearEscHint(entry)
        const expiresAt = now + entry.spec.stopChordMs
        entry.stopHintExpiresAt = expiresAt
        entry.escTimer = this.clock.setTimeout(() => {
          entry.escTimer = undefined
          if (entry.closed || entry.stopHintExpiresAt !== expiresAt) return
          entry.stopHintExpiresAt = undefined
          this.emitState(entry)
        }, entry.spec.stopChordMs)
        this.emitState(entry)
        return { kind: 'hint', expiresAt }
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.escPress state')
    }
  }

  enterReview(id: ScreenSessionId, approval: ApprovalId): void {
    const entry = this.requireEntry(id)
    validateNonBlank(approval, 'approval')
    switch (entry.state.kind) {
      case 'working':
      case 'paused':
        break
      case 'ready':
      case 'teaching':
      case 'review':
      case 'finished':
        throw new ScreenSessionError(
          `Cannot enter "review" from state "${entry.state.kind}".`,
          'SCREEN_SESSION_INVALID_STATE',
          { screenSessionId: id, state: entry.state.kind },
        )
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(entry.state, 'ScreenSessionService.enterReview state')
    }
    this.releaseActiveTakeover(entry, 'released', false)
    this.clearEscHint(entry)
    this.clearTeachMarkTimer(entry)
    entry.state = { kind: 'review', approval }
    this.emitState(entry)
  }

  resolveReview(
    id: ScreenSessionId,
    approval: ApprovalId,
    outcome: ApprovalOutcome,
    options?: ReviewResolutionOptions,
  ): void {
    const entry = this.requireEntry(id)
    if (entry.state.kind !== 'review') {
      throw new ScreenSessionError(
        `Cannot resolve review while in state "${entry.state.kind}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    if (entry.state.approval !== approval) {
      throw new ScreenSessionError(
        `Approval "${approval}" does not match active review approval "${entry.state.approval}".`,
        'SCREEN_REVIEW_MISMATCH',
        { screenSessionId: id, approvalId: approval },
      )
    }
    switch (outcome) {
      case 'allowed-once':
      case 'rejected':
      case 'unavailable':
        entry.pointerTravelPx = 0
        entry.state = entry.lastStep === undefined
          ? { kind: 'working' }
          : { kind: 'working', step: entry.lastStep }
        this.emitState(entry)
        return
      case 'cancelled':
        if (options?.handControlToPerson === true) {
          entry.pointerTravelPx = 0
          this.enterPaused(entry, 'manual', true)
          return
        }
        entry.pointerTravelPx = 0
        entry.state = entry.lastStep === undefined
          ? { kind: 'working' }
          : { kind: 'working', step: entry.lastStep }
        this.emitState(entry)
        return
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default:
        assertNever(outcome, 'ScreenSessionService.resolveReview outcome')
    }
  }

  setHidden(id: ScreenSessionId, hidden: boolean): void {
    const entry = this.requireEntry(id)
    if (entry.hidden === hidden) return
    entry.hidden = hidden
    this.emitState(entry)
  }

  finish(id: ScreenSessionId, outcome: 'done' | 'failed', summary?: string): void {
    const entry = this.requireEntry(id)
    if (entry.state.kind === 'finished') {
      throw new ScreenSessionError(
        `Screen session "${id}" has already finished with outcome "${entry.state.outcome}".`,
        'SCREEN_SESSION_INVALID_STATE',
        { screenSessionId: id, state: entry.state.kind },
      )
    }
    const wasTeaching = entry.state.kind === 'teaching'
    this.releaseActiveTakeover(entry, 'released', false)
    this.clearEscHint(entry)
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      this.syncOverlayMarks(entry, [])
    }
    this.rejectPauseWaiters(
      entry,
      new ScreenSessionError(`Screen session "${id}" finished (${outcome}).`, 'SCREEN_SESSION_INVALID_STATE', {
        screenSessionId: id,
        state: 'finished',
      }),
    )
    entry.closedAt = this.clock.now().getTime()
    entry.state = {
      kind: 'finished',
      outcome,
      ...(summary === undefined ? {} : { summary }),
    }
    this.logClosedOnce(entry, {
      screenSessionId: id,
      outcome,
      ...(summary === undefined ? {} : { summary }),
    })
    this.emitState(entry)
  }

  stop(id: ScreenSessionId, actor: ScreenSessionActor, reason: StopReason): Promise<void> {
    let entry: ActiveScreenSession
    try {
      entry = this.requireEntry(id)
      validateNonBlank(actor.id, 'actor.id')
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    if (entry.state.kind === 'finished') return Promise.resolve()

    const wasTeaching = entry.state.kind === 'teaching'
    this.releaseActiveTakeover(entry, 'released', false)
    this.clearEscHint(entry)
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      this.syncOverlayMarks(entry, [])
    }

    const unverifiedInputNotice = entry.inFlightInput === undefined
      ? undefined
      : buildUnverifiedInputNotice(entry.inFlightInput)

    entry.closedAt = this.clock.now().getTime()
    entry.state = {
      kind: 'finished',
      outcome: 'stopped',
      ...(unverifiedInputNotice === undefined ? {} : { unverifiedInputNotice }),
    }

    const stopError = new ScreenSessionError(
      unverifiedInputNotice ?? `Screen session "${id}" stopped (${reason.kind}).`,
      'SCREEN_SESSION_CLOSED',
      { screenSessionId: id, state: 'finished' },
    )
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(reason)
    }
    this.rejectPauseWaiters(entry, stopError)

    this.logClosedOnce(entry, {
      screenSessionId: id,
      outcome: 'stopped',
      stopReason: reason,
      actor,
      ...(unverifiedInputNotice === undefined ? {} : { unverifiedInputNotice }),
    })
    this.emitState(entry)
    return Promise.resolve()
  }

  close(id: ScreenSessionId): Promise<void> {
    const entry = this.entries.get(id)
    if (entry === undefined) return Promise.resolve()

    const wasTeaching = entry.state.kind === 'teaching'
    this.releaseActiveTakeover(entry, 'released', false)
    this.clearEscHint(entry)
    this.clearTeachMarkTimer(entry)
    if (wasTeaching) {
      this.syncOverlayMarks(entry, [])
    }

    if (entry.state.kind !== 'finished') {
      const unverifiedInputNotice = entry.inFlightInput === undefined
        ? undefined
        : buildUnverifiedInputNotice(entry.inFlightInput)
      entry.closedAt = this.clock.now().getTime()
      entry.state = {
        kind: 'finished',
        outcome: 'stopped',
        ...(unverifiedInputNotice === undefined ? {} : { unverifiedInputNotice }),
      }
      if (!entry.controller.signal.aborted) {
        entry.controller.abort({ kind: 'external', detail: 'closed' } satisfies StopReason)
      }
      this.logClosedOnce(entry, {
        screenSessionId: id,
        outcome: 'stopped',
        stopReason: { kind: 'external', detail: 'closed' },
        ...(unverifiedInputNotice === undefined ? {} : { unverifiedInputNotice }),
      })
      this.emitState(entry)
    }

    this.rejectPauseWaiters(
      entry,
      new ScreenSessionError(`Screen session "${id}" was closed.`, 'SCREEN_SESSION_CLOSED', {
        screenSessionId: id,
        state: 'finished',
      }),
    )

    entry.closed = true
    this.entries.delete(id)
    if (this.bySessionId.get(entry.spec.session) === entry) {
      this.bySessionId.delete(entry.spec.session)
    }
    return Promise.resolve()
  }

  /**
   * Quiescent service disposal: closes all live screen sessions, cancels every scheduled
   * timer, clears registered display providers, and rejects future operations.
   * @returns resolution once every open screen session has closed.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    const ids = [...this.entries.keys()]
    for (const id of ids) {
      await this.close(id)
    }
    this.localInputLeases.dispose()
    this.displayProviders.length = 0
  }

  private assertOpen(): void {
    if (this.disposed) {
      throw new ScreenSessionError('Screen session service has been disposed.', 'SCREEN_SESSION_CLOSED')
    }
  }

  private requireEntry(id: ScreenSessionId): ActiveScreenSession {
    this.assertOpen()
    const entry = this.entries.get(id)
    if (entry === undefined) {
      throw new ScreenSessionError(
        `Screen session "${id}" does not exist or is already closed.`,
        'SCREEN_SESSION_NOT_FOUND',
        { screenSessionId: id },
      )
    }
    return entry
  }

  private applyTeachingMarks(
    entry: ActiveScreenSession,
    marks: readonly ScreenMark[],
    options: { readonly notifyProvider: boolean },
  ): void {
    this.clearTeachMarkTimer(entry)
    if (marks.length === 0) {
      if (entry.state.kind === 'teaching') {
        entry.state = { kind: 'ready' }
      }
      this.emitState(entry)
      if (options.notifyProvider) {
        this.syncOverlayMarks(entry, [])
      }
      return
    }
    const copied = marks.map(mark => ({ ...mark }))
    entry.lastTeachMarks = copied
    const expiresAt = this.clock.now().getTime() + this.config.teachMarkLifetimeMs
    entry.teachMarksExpiresAt = expiresAt
    entry.state = {
      kind: 'teaching',
      marks: copied,
    }
    entry.teachMarkTimer = this.clock.setTimeout(() => {
      entry.teachMarkTimer = undefined
      if (entry.closed || entry.teachMarksExpiresAt !== expiresAt || entry.state.kind !== 'teaching') return
      entry.teachMarksExpiresAt = undefined
      entry.state = { kind: 'ready' }
      this.emitState(entry)
      this.syncOverlayMarks(entry, [])
    }, this.config.teachMarkLifetimeMs)
    this.emitState(entry)
    if (options.notifyProvider) {
      this.syncOverlayMarks(entry, copied)
    }
  }

  private clearTeachMarkTimer(entry: ActiveScreenSession): void {
    if (entry.teachMarkTimer !== undefined) {
      this.clock.clearTimeout(entry.teachMarkTimer)
      entry.teachMarkTimer = undefined
    }
    entry.teachMarksExpiresAt = undefined
  }

  private syncOverlayMarks(entry: ActiveScreenSession, marks: readonly ScreenMark[]): void {
    const provider = this.displayProvider()
    if (provider?.annotate === undefined) return
    const copied = marks.map(mark => ({ ...mark }))
    this.syncingOverlayMarks = true
    try {
      void provider.annotate(entry.spec.display.id, copied).catch((error: unknown) => {
        if (!this.disposed) {
          this.ctx.logger.warn(`screen-session: overlay annotate failed for "${entry.id}".`, error)
        }
      })
    } finally {
      this.syncingOverlayMarks = false
    }
  }

  private async refreshOpenSessionPreferences(): Promise<void> {
    for (const entry of this.entries.values()) {
      if (entry.closed || entry.state.kind === 'finished') continue
      const recalled = await this.preferencesStore.recallForSessionOpen(entry.spec.agent)
      if (!this.entries.has(entry.id)) continue
      entry.recalledPreferences = recalled.preferences
      entry.preferencesContextText = recalled.contextText
      entry.preferencesContextDegraded = recalled.degraded
    }
  }

  private hostTargetOf(entry: ActiveScreenSession): InputLeaseTarget {
    return { kind: 'host', displayId: entry.spec.display.id }
  }

  private resolveLeaseBackend(): HostInputLeaseBackend {
    const env = this.ctx.get('environments')
    return env ?? this.localInputLeases
  }

  private leaseBackendFor(entry: ActiveScreenSession): HostInputLeaseBackend {
    return entry.activeTakeover?.leaseBackend ?? this.resolveLeaseBackend()
  }

  private enterPaused(entry: ActiveScreenSession, by: PauseCause, pinned: boolean): void {
    this.clearEscHint(entry)
    this.clearTeachMarkTimer(entry)
    const since = this.clock.now().getTime()
    const takeoverId = HostTakeoverId(`takeover_${randomUUID()}`)
    const target = this.hostTargetOf(entry)
    const leaseBackend = this.resolveLeaseBackend()
    const activeTakeover: ActiveHostTakeover = {
      takeoverId,
      target,
      reason: by,
      startedAt: since,
      leaseBackend,
      token: undefined,
      transitionToWorking: true,
      finalized: false,
    }
    entry.activeTakeover = activeTakeover
    entry.state = {
      kind: 'paused',
      by,
      pinned,
      since,
    }

    const leasePromise = leaseBackend.beginTargetExclusiveInput(target, takeoverId, {
      reason: by,
      autoReleaseAfterMs: entry.spec.takeover.resumeAfterMs,
      pinned,
      onRelease: (release) => {
        this.finalizeHostTakeover(entry, activeTakeover, release.returnReason, release.endedAt)
      },
    })
    const installed = leaseBackend.activeTargetExclusiveInput(target)
    if (installed !== undefined && installed.owner === takeoverId) {
      activeTakeover.token = installed.token
    }
    void leasePromise.then(
      (lease) => {
        if (activeTakeover.token === undefined) activeTakeover.token = lease.token
      },
      (error: unknown) => {
        if (activeTakeover.finalized || entry.closed) return
        this.ctx.logger.warn(`screen-session: host input lease failed for "${entry.id}".`, error)
      },
    )

    this.logTakeoverEvent(entry, {
      phase: 'started',
      takeoverId,
      target: 'host',
      reason: by,
      startedAt: since,
    })
    this.emitState(entry)
  }

  private renewActiveTakeover(entry: ActiveScreenSession): void {
    const active = entry.activeTakeover
    if (active === undefined || active.token === undefined) return
    active.leaseBackend.renewTargetExclusiveInput(active.target, active.token)
  }

  private releaseActiveTakeover(
    entry: ActiveScreenSession,
    returnReason: ComputerTakeoverReturnReason,
    transitionToWorking: boolean,
  ): void {
    const active = entry.activeTakeover
    if (active === undefined) return
    active.transitionToWorking = transitionToWorking
    if (active.token !== undefined) {
      active.leaseBackend.endTargetExclusiveInput(active.target, active.token, returnReason)
    }
    if (!active.finalized) {
      this.finalizeHostTakeover(entry, active, returnReason, this.clock.now().getTime())
    }
  }

  private finalizeHostTakeover(
    entry: ActiveScreenSession,
    active: ActiveHostTakeover,
    returnReason: ComputerTakeoverReturnReason,
    endedAt: number,
  ): void {
    if (active.finalized) return
    active.finalized = true
    if (entry.activeTakeover === active) {
      entry.activeTakeover = undefined
    }
    const durationMs = Math.max(0, endedAt - active.startedAt)
    const summary = formatHostTakeoverSummary(active.reason, durationMs)
    entry.takeoverCount += 1
    entry.totalTakeoverMs += durationMs
    entry.pointerTravelPx = 0

    this.logTakeoverEvent(entry, {
      phase: 'returned',
      takeoverId: active.takeoverId,
      target: 'host',
      reason: active.reason,
      returnReason,
      startedAt: active.startedAt,
      endedAt,
      durationMs,
      summary,
    })

    if (active.transitionToWorking && !entry.closed && entry.state.kind === 'paused') {
      entry.state = entry.lastStep === undefined
        ? { kind: 'working' }
        : { kind: 'working', step: entry.lastStep }
      const waiters = [...entry.pauseWaiters]
      entry.pauseWaiters.clear()
      for (const waiter of waiters) waiter.resolve()
      this.emitState(entry)
    }
  }

  private logTakeoverEvent(entry: ActiveScreenSession, data: HostTakeoverEventData): void {
    const session = entry.session as HostTakeoverSession
    session.append('computer/takeover', data)
    try {
      const emitter = this.ctx as HostTakeoverEmitter
      emitter.emit('computer/takeover', entry.spec.session, data)
    } catch (error: unknown) {
      // The durable Session event already committed; observer failures stay contained.
      this.ctx.logger.warn(`screen-session: a computer/takeover listener threw for "${entry.id}".`, error)
    }
  }

  private clearEscHint(entry: ActiveScreenSession): void {
    if (entry.escTimer !== undefined) {
      this.clock.clearTimeout(entry.escTimer)
      entry.escTimer = undefined
    }
    entry.stopHintExpiresAt = undefined
  }

  private rejectPauseWaiters(entry: ActiveScreenSession, error: Error): void {
    const waiters = [...entry.pauseWaiters]
    entry.pauseWaiters.clear()
    for (const waiter of waiters) waiter.reject(error)
  }

  private logClosedOnce(entry: ActiveScreenSession, payload: ScreenClosedEventData): void {
    if (entry.closedEventLogged) return
    entry.closedEventLogged = true
    entry.session.append('screen/closed', payload)
  }

  private snapshotOf(entry: ActiveScreenSession): ScreenSessionSnapshot {
    const snapshot: ScreenSessionSnapshot = {
      id: entry.id,
      spec: entry.spec,
      state: entry.state,
      hidden: entry.hidden,
      stopHint: entry.stopHintExpiresAt !== undefined,
      ...(entry.stopHintExpiresAt === undefined ? {} : { stopHintExpiresAt: entry.stopHintExpiresAt }),
      ...(entry.teachMarksExpiresAt === undefined ? {} : { teachMarksExpiresAt: entry.teachMarksExpiresAt }),
      ...(entry.lastTeachMarks.length === 0 ? {} : { lastTeachMarks: entry.lastTeachMarks.map(mark => ({ ...mark })) }),
      ...(entry.recalledPreferences.length === 0 ? {} : { recalledPreferences: entry.recalledPreferences.map(pref => ({ ...pref })) }),
      ...(entry.preferencesContextDegraded ? { preferencesContextDegraded: true } : {}),
      ...(entry.inFlightInput === undefined ? {} : { inFlightInput: { ...entry.inFlightInput } }),
      openedAt: entry.openedAt,
      ...(entry.closedAt === undefined ? {} : { closedAt: entry.closedAt }),
      takeoverCount: entry.takeoverCount,
      totalTakeoverMs: entry.totalTakeoverMs,
    }
    return deepFreeze(snapshot)
  }

  private emitState(entry: ActiveScreenSession): void {
    const event: ScreenStateEvent = deepFreeze({
      id: entry.id,
      session: entry.spec.session,
      state: entry.state,
      hidden: entry.hidden,
      stopHint: entry.stopHintExpiresAt !== undefined,
      ...(entry.stopHintExpiresAt === undefined ? {} : { stopHintExpiresAt: entry.stopHintExpiresAt }),
      ...(entry.teachMarksExpiresAt === undefined ? {} : { teachMarksExpiresAt: entry.teachMarksExpiresAt }),
    })
    try {
      this.ctx.emit('screen/state', event)
    } catch (error: unknown) {
      // Observers must not fail or roll back a committed screen state transition.
      this.ctx.logger.warn(`screen-session: a screen/state listener threw for "${entry.id}".`, error)
    }
  }
}
