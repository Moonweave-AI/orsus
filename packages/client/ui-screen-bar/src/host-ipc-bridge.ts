/**
 * Host-side IPC bridge connecting Electron Main (`DesktopScreenShell`) to `ctx.screenSession`,
 * `ScreenVoiceStreamBridge` (`ctx.speechToText.openStream`), `cua/activity` overlay events,
 * approval resolution, and Settings shortcut/first-use events.
 * @module @moonweaveai/orsus-client-ui-screen-bar/host-ipc-bridge
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { DEFAULT_SCREEN_BAR_CONFIG } from './config.ts'
import { screenBarNoticeOf, type ScreenBarNoticeCode } from './notices.ts'
import { ScreenVoiceStreamBridge, type ScreenBarSpeechServiceFacade } from './voice-bridge.ts'
import type { ApprovalOutcome, ApprovalRequestEvent, PendingApprovalSnapshot } from '@moonweaveai/orsus-user-approval/types'
import { parentIpcChannel, type ParentIpcChannel } from '@moonweaveai/orsus-native-command'
import type {
  ScreenBarLiveActivity,
  ScreenBarOperation,
  ScreenBarOperationKind,
  ScreenBarReviewCardData,
  ScreenBarVoiceEvent,
} from './types.ts'

/** Node child-process IPC channel accepted by {@link DesktopScreenHostBridge}. */
export type HostScreenIpcChannel = ParentIpcChannel

/** The live Session, as far as the bar marks a new job in it. */
interface BarSession {
  append(type: 'session/grants-ended', data: Record<string, never>, options: { readonly ignorable: true }): unknown
}

interface BarSessions {
  get(id: string): BarSession | undefined
}

interface BarProjections {
  stateOf(session: BarSession, key: 'sessionWork'): { readonly kind: string } | null | undefined
}

/** Options for {@link DesktopScreenHostBridge}. */
export interface DesktopScreenHostBridgeOptions {
  /** Optional injectable IPC channel; defaults to Node's `process` when running as a forked Desktop Host. */
  readonly channel?: HostScreenIpcChannel | undefined
  /** Default agent name displayed in the floating bar when no resident name is active. */
  readonly defaultAgentName?: string | undefined
  /** Most characters of each live task or thought text; defaults to {@link DEFAULT_SCREEN_BAR_CONFIG}. */
  readonly liveTextMaxChars?: number | undefined
  /** Optional streaming speech-to-text provider identifier passed to `ctx.speechToText.resolveStream`. */
  readonly speechProviderId?: string | undefined
  /** Longest wait for screen control to start; defaults to {@link DEFAULT_SCREEN_BAR_CONFIG}. */
  readonly screenReadyWaitMs?: number | undefined
  /** How long the agent for this computer may take to get ready. */
  readonly agentReadyWaitMs?: number | undefined
}

interface ScreenSessionSnapshotLike {
  readonly id: string
  readonly spec: { readonly session: string }
  readonly state: { readonly kind: string; readonly [key: string]: unknown }
  readonly hidden: boolean
  readonly stopHint?: boolean
}

interface ScreenSessionServiceLike {
  displayProvider?(): unknown
  resolveWithModelCheck(request: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
  open(spec: unknown, actor: { readonly kind: 'human'; readonly id: string }): Promise<{ readonly id: string; readonly session: string }>
  list(): readonly ScreenSessionSnapshotLike[]
  findBySession?(sessionId: string): ScreenSessionSnapshotLike | undefined
  startWorking(id: string, step?: { readonly label: string; readonly detail?: string }): void
  updateStep?(id: string, step: { readonly label: string; readonly detail?: string }): void
  clearTeachingMarks?(id: string): void
  pin(id: string, pinned: boolean): void
  setHidden(id: string, hidden: boolean): void
  reveal?(id: string): void
  escPress(id: string, actor?: { readonly kind: 'human'; readonly id: string }): Promise<string>
  enterReview?(id: string, approval: string): void
  resolveReview?(
    id: string,
    approval: string,
    outcome: ApprovalOutcome,
    options?: { readonly handControlToPerson?: boolean },
  ): void
  finish(id: string, outcome: 'done' | 'failed'): void
  stop(id: string, actor: { readonly kind: 'human'; readonly id: string }, reason: { readonly kind: 'user' }): Promise<void>
  close(id: string): Promise<void>
}

interface HostScreenLike {
  checkPermissions(): Promise<{ readonly problem?: { readonly code: string; readonly message: string; readonly stopsCapture: boolean } }>
}

/** How often a start of screen control is looked for while the bar waits. */
const READY_POLL_MS = 250

interface SessionControllerLike {
  create(request: { sessionId: string }): Promise<{ sessionId: string }>
  forWork?(request: { kind: 'computer'; ref: string }): Promise<{ sessionId: string }>
  resolveAgent?(sessionId: string): Promise<unknown>
  prompt(request: {
    requestId: string
    sessionId: string
    content: readonly { type: 'text'; text: string }[]
    mode: 'queue' | 'steer'
  }, signal: AbortSignal): Promise<{ accepted: true }>
  cancel(request: { sessionId: string }): void
}

interface ApprovalResolverLike {
  listPending(session: string): PendingApprovalSnapshot[]
  resolvePending(id: string, outcome: 'allowed-once' | 'rejected' | 'cancelled'): boolean
}

interface DynamicEventBus {
  on(name: 'session/event', listener: (session: { id: string }, event: { type: string; data: unknown }) => void): () => void
  on(name: string, listener: (payload: unknown) => void): () => void
  emit(name: string, payload: unknown): void
}

const HUMAN_ACTOR = { kind: 'human' as const, id: '$local' }

/** Screen states in which the agent is still on this computer; their bar stays on screen in front of any window. */
const RUNNING_KINDS: ReadonlySet<string> = new Set(['working', 'paused', 'review', 'teaching'])

/** Running states whose hidden bar collapses to the orb; a review always shows its card. */
const ORB_KINDS: ReadonlySet<string> = new Set(['working', 'paused', 'teaching'])

const OPERATION_KIND_BY_METHOD: Readonly<Record<string, ScreenBarOperationKind>> = {
  click: 'click',
  performsecondaryaction: 'click',
  typetext: 'type',
  paste: 'type',
  setvalue: 'type',
  presskey: 'key',
  scroll: 'scroll',
  hover: 'move',
  drag: 'drag',
  getapp: 'open',
  activate: 'focus',
  show: 'focus',
  screenshot: 'capture',
  wait: 'wait',
  sleep: 'wait',
  navigate: 'page',
  goto: 'page',
  getstate: 'look',
  listwindows: 'look',
  listapps: 'look',
  findapps: 'look',
  selecttext: 'select',
}

const COMMAND_TOOLS = /^(?:bash|shell|pwsh|powershell|exec_command|run_command|execute_command)$/u
const PAGE_TOOLS = /^(?:web_fetch|open_url)$/u
const ASK_TOOL = 'ask_user_question'
/** Small copy of a screenshot sent with a step; large enough to read when opened in the bar. */
const STEP_PICTURE = { width: 640, height: 640, maxBytes: 150_000 }

/** Describe a tool call that is not a computer operation, or `undefined` when the bar has no step for it. */
function operationFromToolCall(data: Record<string, unknown>, maxChars: number): ScreenBarOperation | undefined {
  if (typeof data.name !== 'string') return undefined
  if (COMMAND_TOOLS.test(data.name)) return { kind: 'command' }
  if (PAGE_TOOLS.test(data.name)) return { kind: 'page' }
  if (data.name !== ASK_TOOL || typeof data.arguments !== 'string') return undefined
  let args: unknown
  try { args = JSON.parse(data.arguments) } catch (_error) {
    // SyntaxError from a malformed model call: the bar still says that an answer is needed.
    return { kind: 'ask' }
  }
  const first: unknown = isRecord(args) && Array.isArray(args.questions) ? args.questions[0] : undefined
  const question = isRecord(first) && typeof first.question === 'string' ? clipTail(first.question, maxChars) : undefined
  return question === undefined ? { kind: 'ask' } : { kind: 'ask', target: question }
}

/** The first image reference of one tool result message. */
function imageOfToolResult(message: unknown): Record<string, unknown> | undefined {
  if (!isRecord(message) || !Array.isArray(message.content)) return undefined
  for (const part of message.content as readonly unknown[]) {
    if (isRecord(part) && part.type === 'image' && isRecord(part.attachment)
      && typeof part.attachment.attachmentId === 'string') return part.attachment
  }
  return undefined
}

/** The part of the attachment store that derives a smaller copy of a stored image. */
interface StepPictureStore {
  readImageRequest(ref: Record<string, unknown>, target: typeof STEP_PICTURE):
  Promise<{ readonly data: Uint8Array; readonly mediaType: string }>
}

/**
 * Collapse whitespace and keep the end of `text`, which holds the most recent words.
 * @param text - Raw model or person text.
 * @param maxChars - Most characters kept, including the leading ellipsis.
 * @returns Clipped text, or `undefined` when nothing visible remains.
 */
function clipTail(text: string, maxChars: number): string | undefined {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length === 0) return undefined
  if (flat.length <= maxChars) return flat
  return `…${flat.slice(flat.length - maxChars + 1).trimStart()}`
}

/**
 * Read user-visible progress from one `assistant/message` payload.
 * @param message - `assistant/message` event `message` field from the root bus.
 * @param maxChars - Most characters kept.
 * @returns Clipped thought, or `undefined` when the step carried no text.
 */
function thoughtFromAssistantMessage(message: unknown, maxChars: number): string | undefined {
  if (!isRecord(message)) return undefined
  const content = message.content
  if (typeof content === 'string') return clipTail(content, maxChars)
  if (!Array.isArray(content)) return undefined
  const joined = content
    .filter((block): block is { readonly type: string; readonly text: string } =>
      isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
  return clipTail(joined, maxChars)
}

/**
 * Describe one `cua/activity` payload as a person-facing operation.
 * @param raw - Validated `cua/activity` record.
 * @returns Operation, or `undefined` for annotations, which are not operations on the computer.
 */
function operationFromActivity(raw: Record<string, unknown>): ScreenBarOperation | undefined {
  if (typeof raw.method !== 'string' || raw.method === 'annotate') return undefined
  const kind = OPERATION_KIND_BY_METHOD[raw.method.toLowerCase()] ?? 'other'
  const target = typeof raw.targetLabel === 'string' ? raw.targetLabel.replace(/\s+/g, ' ').trim() : ''
  return target.length === 0 ? { kind } : { kind, target }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalNonEmptyString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function buildReviewCardData(request: ApprovalRequestEvent, approvalId: string, maxChars: number): ScreenBarReviewCardData {
  if (request.computerAct !== undefined) {
    const act = request.computerAct
    return {
      approvalId,
      question: request.reason ?? act.action,
      appName: act.app.name,
      targetLabel: act.targetLabel,
      whatGoesOut: act.whatGoesOut,
      canDecide: true,
    }
  }
  const raw: Record<string, unknown> = isRecord(request) ? request : {}
  const title = readOptionalNonEmptyString(raw, 'title')
  const description = readOptionalNonEmptyString(raw, 'description')
  const localizedReason = request.displayReason?.en?.trim()
  const question = title
    ?? description
    ?? (request.reason !== undefined && request.reason.trim().length > 0 ? request.reason.trim() : undefined)
    ?? (localizedReason !== undefined && localizedReason.length > 0 ? localizedReason : undefined)
    ?? request.toolName
  const summarySource = description
    ?? request.reason
    ?? request.riskReason
    ?? request.capability
    ?? request.impactScope
    ?? question
  const summary = clipTail(summarySource, maxChars) ?? request.toolName
  const targetLabel = request.capability ?? request.impactScope
  return {
    approvalId,
    question,
    appName: request.toolName,
    ...(targetLabel !== undefined && targetLabel !== request.toolName ? { targetLabel } : {}),
    whatGoesOut: { summary },
    canDecide: true,
  }
}

function overlayKindFromMethod(method: unknown): 'move' | 'click' | 'type' | 'drag' | 'scroll' | 'annotate' | 'capture' | 'read' | 'idle' {
  if (typeof method !== 'string') return 'idle'
  const lower = method.toLowerCase()
  if (lower.includes('screenshot')) return 'capture'
  if (lower.includes('click') || lower.includes('secondaryaction')) return 'click'
  if (lower.includes('type') || lower.includes('key') || lower.includes('paste') || lower.includes('setvalue')) return 'type'
  if (lower.includes('drag')) return 'drag'
  if (lower.includes('scroll')) return 'scroll'
  if (lower.includes('annotate') || lower.includes('teach')) return 'annotate'
  if (lower.includes('move') || lower.includes('hover')) return 'move'
  return OPERATION_KIND_BY_METHOD[lower] === 'look' ? 'read' : 'idle'
}

/**
 * Bidirectional Host-side bridge translating Electron Main `screen.*` IPC messages into
 * `ctx.screenSession` + `ScreenVoiceStreamBridge` operations and forwarding Host state,
 * `cua/activity` overlays, and Settings changes back to Electron Main.
 */
export class DesktopScreenHostBridge {
  private readonly channel: HostScreenIpcChannel | undefined
  private readonly defaultAgentName: string
  private readonly onMessageBound: (message: unknown) => void
  private readonly cleanups: Array<() => void> = []
  private readonly closingSessionIds = new Set<string>()
  /** Tool call id of the question each Session is waiting on. */
  private readonly askingBySession = new Map<string, string>()
  private readonly liveTextMaxChars: number
  private readonly speechProviderId: string | undefined
  private readonly screenReadyWaitMs: number
  private readonly agentReadyWaitMs: number
  /** Latest progress per work Session with an open screen session; entries end with the screen session. */
  private readonly liveBySession = new Map<string, ScreenBarLiveActivity>()
  private voiceBridge: ScreenVoiceStreamBridge | undefined
  private opening: Promise<ScreenSessionSnapshotLike | undefined> | undefined
  private openingController: AbortController | undefined
  private ownedSession: string | undefined
  private ownedWork: WeakRef<object> | undefined
  private admission: AbortController | undefined
  private review: ScreenBarReviewCardData | undefined
  private disposed = false

  /**
   * @param ctx - Host Cordis context owning optional `screenSession`, `sessionController`, `speechToText`, and `approval`.
   * @param options - Optional injectable IPC channel and default agent name.
   */
  constructor(
    private readonly ctx: Context,
    options: DesktopScreenHostBridgeOptions = {},
  ) {
    this.channel = options.channel ?? parentIpcChannel()
    this.defaultAgentName = options.defaultAgentName ?? 'Orsus'
    this.liveTextMaxChars = options.liveTextMaxChars ?? DEFAULT_SCREEN_BAR_CONFIG.liveTextMaxChars
    this.speechProviderId = options.speechProviderId
    this.screenReadyWaitMs = options.screenReadyWaitMs ?? DEFAULT_SCREEN_BAR_CONFIG.screenReadyWaitMs
    this.agentReadyWaitMs = options.agentReadyWaitMs ?? DEFAULT_SCREEN_BAR_CONFIG.agentReadyWaitMs
    this.onMessageBound = (message: unknown) => {
      void this.handleIncoming(message).catch((error: unknown) => {
        this.report('open-failed')
        this.ctx.logger.warn('screen host bridge: failed handling desktop message', {
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }
    if (this.channel !== undefined) {
      this.channel.on('message', this.onMessageBound)
      this.mountHostSubscriptions()
    }
  }

  /** Whether an active Main-Host IPC channel is attached. */
  get connected(): boolean {
    return !this.disposed && this.channel !== undefined
  }

  /** Detach all IPC and Cordis listeners and stop any active voice recognition stream. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.channel?.off('message', this.onMessageBound)
    for (const cleanup of this.cleanups.reverse()) cleanup()
    this.cleanups.length = 0
    this.liveBySession.clear()
    this.askingBySession.clear()
    this.admission?.abort()
    this.openingController?.abort()
    await this.opening?.catch(() => undefined)
    const voice = this.voiceBridge
    this.voiceBridge = undefined
    if (voice !== undefined) {
      await voice.dispose()
    }
  }

  private mountHostSubscriptions(): void {
    const rootBus = this.ctx.root as Context & DynamicEventBus
    this.cleanups.push(rootBus.on('screen/state', (raw) => {
      if (this.disposed || !isRecord(raw) || !isRecord(raw.state)) return
      if (typeof raw.id === 'string' && this.closingSessionIds.has(raw.id)) return
      const kind = raw.state.kind
      if (typeof kind !== 'string') return
      if (kind !== 'review' || this.review?.approvalId !== raw.state.approval) this.review = undefined
      const sessionId = typeof raw.session === 'string' ? raw.session : undefined
      const summary = sessionId !== undefined && kind === 'finished' && raw.state.outcome === 'done'
        && raw.state.summary === undefined ? this.liveBySession.get(sessionId)?.thought : undefined
      if (sessionId !== undefined && (kind === 'finished' || kind === 'idle' || kind === 'ready')) this.liveBySession.delete(sessionId)
      this.publishState({
        ...(sessionId === undefined ? {} : { sessionId }),
        state: { ...raw.state, kind, ...(summary === undefined ? {} : { summary }) },
        hidden: raw.hidden === true,
        stopHint: raw.stopHint === true,
      })
    }))

    this.cleanups.push(rootBus.on('session/event', (session, event) => {
      if (this.disposed) return
      if (event.type === 'turn/start') {
        const live = this.liveBySession.get(session.id)
        if (live?.thought !== undefined || live?.operation !== undefined) {
          this.updateLive(session.id, () => live.task === undefined ? {} : { task: live.task })
        }
        return
      }
      if (event.type === 'assistant/message') {
        if (!isRecord(event.data)) return
        const thought = thoughtFromAssistantMessage(event.data.message, this.liveTextMaxChars)
        if (thought !== undefined) this.updateLive(session.id, live => ({ ...live, thought }))
        return
      }
      if (event.type === 'tool/call') {
        if (!isRecord(event.data)) return
        const operation = operationFromToolCall(event.data, this.liveTextMaxChars)
        if (operation === undefined) return
        if (operation.kind === 'ask' && typeof event.data.callId === 'string') this.askingBySession.set(session.id, event.data.callId)
        this.updateLive(session.id, ({ picture: _picture, ...live }) => ({ ...live, operation }))
        return
      }
      if (event.type === 'tool/result') {
        if (!isRecord(event.data) || !isRecord(event.data.message)) return
        const asked = this.askingBySession.get(session.id)
        if (asked !== undefined && event.data.message.toolCallId === asked) {
          this.askingBySession.delete(session.id)
          this.updateLive(session.id, ({ operation: _operation, ...live }) => live)
          return
        }
        this.publishStepPicture(session.id, event.data.message)
        return
      }
      if (event.type !== 'turn/end') return
      const screen = this.resolveScreenSession()
      const active = screen?.findBySession?.(session.id)
      if (!screen || !active || active.state.kind !== 'working' || !isRecord(event.data) || !isRecord(event.data.reason)) return
      const outcome = event.data.reason.kind === 'completed' ? 'done' : 'failed'
      // finish appends screen/closed. A Session cannot publish another event inside turn/end.
      queueMicrotask(() => {
        if (this.disposed || this.closingSessionIds.has(active.id)) return
        try {
          const current = screen.findBySession?.(session.id)
          if (current?.id === active.id && current.state.kind === 'working') screen.finish(current.id, outcome)
        } catch (error) {
          this.ctx.logger.warn('screen host bridge: failed to finish screen session', error)
          this.report('stop-failed')
        }
      })
    }))

    this.cleanups.push(this.ctx.on('approval/request', async (request, next) => {
      const screenSession = this.resolveScreenSession()
      const active = screenSession?.findBySession?.(request.agent.id)
        ?? screenSession?.list().find(item => item.spec.session === request.agent.id)
      if (this.disposed || !screenSession || !active || active.state.kind === 'finished'
        || !request.requestId || request.sourceSessionId !== undefined || request.signal?.aborted) {
        return next()
      }
      const approvalId = request.requestId
      this.review = buildReviewCardData(request, approvalId, this.liveTextMaxChars)
      let enteredReview = false
      if (active.state.kind !== 'review' || active.state.approval !== approvalId) {
        if (screenSession.enterReview !== undefined && (active.state.kind === 'working' || active.state.kind === 'paused')) {
          try {
            screenSession.enterReview(active.id, approvalId)
            enteredReview = true
          } catch (error) {
            this.ctx.logger.warn('screen host bridge: failed to enter review state', error)
          }
        }
      }
      screenSession.setHidden(active.id, false)
      this.send({
        type: 'screen.state',
        sessionId: active.spec.session,
        state: { kind: 'review', approval: approvalId, review: this.review },
        barVisible: true,
        orbMode: false,
        agentName: request.actorName ?? this.defaultAgentName,
      })
      let outcome: ApprovalOutcome = 'unavailable'
      try {
        outcome = await next()
        return outcome
      } finally {
        if (enteredReview) {
          if (this.review?.approvalId === approvalId) this.review = undefined
          if (!this.disposed) {
            const current = screenSession.list().find(item => item.id === active.id)
            if (current?.state.kind === 'review' && current.state.approval === approvalId) {
              try {
                screenSession.resolveReview?.(
                  active.id,
                  approvalId,
                  outcome,
                  outcome === 'cancelled' ? { handControlToPerson: true } : undefined,
                )
              } catch (error) {
                this.ctx.logger.warn('screen host bridge: failed to resolve review state', error)
              }
            }
          }
        }
      }
    }, { prepend: true }))

    this.cleanups.push(rootBus.on('cua/activity', (raw) => {
      if (this.disposed || !isRecord(raw)) return
      const screenSession = this.resolveScreenSession()
      const active = typeof raw.sessionId === 'string'
        ? screenSession?.list().find(item => item.spec.session === raw.sessionId)
        : screenSession?.list()[0]
      if (active === undefined || active.state.kind === 'finished') return
      const kind = overlayKindFromMethod(raw.method)
      const hasPoint = typeof raw.x === 'number' && Number.isFinite(raw.x)
        && typeof raw.y === 'number' && Number.isFinite(raw.y)
      // Only the target's own name is drawn on screen; a method name is not words for the person.
      const targetName = typeof raw.targetLabel === 'string' && raw.targetLabel.trim() !== ''
        ? raw.targetLabel.trim()
        : undefined
      const label = targetName ?? (typeof raw.method === 'string' ? raw.method : undefined)
      const origin = isRecord(raw.displayOrigin) && typeof raw.displayOrigin.x === 'number'
        && typeof raw.displayOrigin.y === 'number'
        ? { x: raw.displayOrigin.x, y: raw.displayOrigin.y }
        : undefined
      const agentName = typeof raw.agentName === 'string' && raw.agentName.trim() !== ''
        ? raw.agentName.trim()
        : undefined
      const agentColor = typeof raw.agentColor === 'string' && raw.agentColor.trim() !== ''
        ? raw.agentColor.trim()
        : undefined
      const bounds = isRecord(raw.targetBounds)
        && typeof raw.targetBounds.x === 'number'
        && typeof raw.targetBounds.y === 'number'
        && typeof raw.targetBounds.width === 'number'
        && typeof raw.targetBounds.height === 'number'
        ? {
          x: raw.targetBounds.x,
          y: raw.targetBounds.y,
          width: raw.targetBounds.width,
          height: raw.targetBounds.height,
        }
        : undefined
      this.send({
        type: 'screen.overlay',
        activity: {
          kind,
          ...(hasPoint ? { point: { x: raw.x as number, y: raw.y as number } } : {}),
          ...(bounds === undefined ? {} : { bounds }),
          ...(origin === undefined ? {} : { displayOrigin: origin }),
          ...(targetName === undefined ? {} : { label: targetName }),
          ...(agentName === undefined ? {} : { agentName }),
          ...(agentColor === undefined ? {} : { agentColor }),
        },
      })
      const operation = operationFromActivity(raw)
      const stepLabel = active.state.kind === 'working' && screenSession?.updateStep !== undefined ? label : undefined
      if (operation !== undefined) {
        this.updateLive(active.spec.session, ({ picture: _picture, ...live }) => ({ ...live, operation }),
          { publish: stepLabel === undefined })
      }
      // updateStep emits screen/state, which publishes the operation recorded above.
      if (stepLabel !== undefined) screenSession?.updateStep?.(active.id, { label: stepLabel })
    }))

    this.cleanups.push(rootBus.on('screen/reveal', (raw) => {
      if (this.disposed || !isRecord(raw) || typeof raw.id !== 'string') return
      const active = this.resolveScreenSession()?.list().find(item => item.id === raw.id)
      if (active === undefined) return
      this.publishState({
        sessionId: active.spec.session,
        state: active.state,
        hidden: false,
        stopHint: active.stopHint === true,
      })
    }))

    this.cleanups.push(rootBus.on('screen/protect-windows', (raw) => {
      if (this.disposed || !isRecord(raw)) return
      this.send({ type: 'screen.protect-windows', stepAside: raw.stepAside === true })
    }))

    this.cleanups.push(rootBus.on('screen/first-use-reset', () => {
      if (this.disposed) return
      this.send({ type: 'screen.first-use.reset' })
    }))

    this.cleanups.push(rootBus.on('screen/shortcut-configure', (raw) => {
      if (this.disposed || !isRecord(raw) || typeof raw.accelerator !== 'string') return
      this.send({
        type: 'screen.shortcut.configure',
        accelerator: raw.accelerator,
        ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      })
    }))
    // Settings sent before this bridge listened are lost; the listener sends them again.
    rootBus.emit('screen/shell-attached', {})
  }

  private async handleIncoming(message: unknown): Promise<void> {
    if (this.disposed || !isRecord(message) || typeof message.type !== 'string') return
    switch (message.type) {
      case 'screen.shortcut':
        await this.handleShortcut(message)
        return
      case 'screen.command':
        if (isRecord(message.command)) await this.handleCommand(message.command)
        return
      case 'screen.audio':
        if (typeof message.dataBase64 === 'string' && message.dataBase64.length > 0) {
          this.handleAudioBase64(message.dataBase64)
        }
        return
      case 'screen.shortcut.status':
        if (isRecord(message.status)) {
          const rootBus = this.ctx.root as Context & DynamicEventBus
          rootBus.emit('screen/shortcut-status', message.status)
        }
        return
      default:
        return
    }
  }

  private async handleShortcut(message: Record<string, unknown>): Promise<void> {
    const screenSession = await this.readyScreenSession()
    if (screenSession === undefined) return
    const active = this.findLiveSession(screenSession)
    if (message.id === 'toggle-bar') {
      if (active === undefined) {
        const target = await this.openOrReuseSession(screenSession, undefined)
        if (target !== undefined) {
          screenSession.setHidden(target.id, false)
          this.send({
            type: 'screen.state',
            sessionId: target.spec.session,
            state: target.state,
            barVisible: true,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
        }
      } else if (active.state.kind === 'ready' && !active.hidden) {
        await this.handleCommand({ action: 'hide' })
      } else if (active.state.kind !== 'review') {
        const nextHidden = !active.hidden
        screenSession.setHidden(active.id, nextHidden)
        this.send({
          type: 'screen.state',
          sessionId: active.spec.session,
          state: active.state,
          barVisible: !nextHidden || ORB_KINDS.has(active.state.kind),
          orbMode: nextHidden && ORB_KINDS.has(active.state.kind),
          agentName: this.defaultAgentName,
        })
      }
      return
    }
    if (message.id === 'escape' && active !== undefined) {
      const outcome: unknown = await screenSession.escPress(active.id, HUMAN_ACTOR)
      if (isRecord(outcome) && outcome.kind === 'stopped') this.cancelTurn(active)
      const isHint = outcome === 'hint' || (isRecord(outcome) && outcome.kind === 'hint')
      if (isHint) {
        this.send({
          type: 'screen.state',
          sessionId: active.spec.session,
          state: active.state,
          barVisible: true,
          stopHint: true,
          agentName: this.defaultAgentName,
        })
      }
    }
  }

  private async handleCommand(command: Record<string, unknown>): Promise<void> {
    const action = command.action
    if (typeof action !== 'string') return
    // Only a command that asks for the agent waits for screen control; closing what is not there does nothing.
    const wanted = action === 'open' || action === 'show' || action === 'send' || action === 'newTask'
    const screenSession = wanted
      ? await this.readyScreenSession(action === 'send' && typeof command.text === 'string' ? command.text : undefined)
      : this.resolveScreenSession()
    if (screenSession === undefined) return
    const active = screenSession.list()[0]

    if (action === 'hide' || action === 'stop' || action === 'openConversation') this.openingController?.abort()
    switch (action) {
      case 'open':
      case 'show': {
        const requestedSession = typeof command.sessionId === 'string' ? command.sessionId : undefined
        const target = await this.openOrReuseSession(screenSession, requestedSession)
        if (target !== undefined) {
          screenSession.setHidden(target.id, false)
          this.send({
            type: 'screen.state',
            sessionId: target.spec.session,
            state: target.state,
            barVisible: true,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
        }
        return
      }
      case 'hide': {
        if (active === undefined) return
        if (active.state.kind === 'ready' || active.state.kind === 'finished') {
          await this.closeSessionQuietly(screenSession, active.id)
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
        } else {
          screenSession.setHidden(active.id, true)
          this.send({
            type: 'screen.state',
            sessionId: active.spec.session,
            state: active.state,
            barVisible: ORB_KINDS.has(active.state.kind),
            orbMode: ORB_KINDS.has(active.state.kind),
            agentName: this.defaultAgentName,
          })
        }
        return
      }
      case 'send': {
        if (typeof command.text !== 'string') return
        const text = command.text.trim()
        if (!text) return
        let target = this.findLiveSession(screenSession)
        try {
          target ??= await this.openOrReuseSession(screenSession, undefined)
        } catch (_openError) {
          this.report('prompt-failed', text)
          return
        }
        const controller = this.resolveController()
        // The person may steer at any time, also while they have control or a step waits for review.
        if (!target || !controller || this.admission || this.disposed || target.state.kind === 'finished') {
          this.report('prompt-failed', text)
          return
        }
        const admission = new AbortController()
        this.admission = admission
        const working = RUNNING_KINDS.has(target.state.kind) && target.state.kind !== 'teaching'
        if (!working) {
          this.startComputerJob(target.spec.session)
          const task = clipTail(text, this.liveTextMaxChars)
          this.liveBySession.set(target.spec.session, task === undefined ? {} : { task })
        }
        try {
          if (!working) screenSession.startWorking(target.id, { label: text })
          await controller.prompt({
            sessionId: target.spec.session, requestId: randomUUID(),
            content: [{ type: 'text', text }], mode: working ? 'steer' : 'queue',
          }, admission.signal)
          if (admission.signal.aborted) this.cancelTurn(target)
        } catch (_error) {
          if (admission.signal.aborted) return
          if (!working && screenSession.list().some(item => item.id === target.id && item.state.kind === 'working')) {
            screenSession.finish(target.id, 'failed')
          }
          this.report('prompt-failed', text)
        } finally {
          if (this.admission === admission) this.admission = undefined
        }
        return
      }
      case 'pin': {
        if (active === undefined || typeof command.pinned !== 'boolean') return
        if (active.state.kind === 'review' && command.pinned && typeof active.state.approval === 'string') {
          this.decide(active, active.state.approval, 'cancelled')
          return
        }
        screenSession.pin(active.id, command.pinned)
        return
      }
      case 'stop': {
        if (active === undefined) {
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
          return
        }
        if (active.state.kind !== 'ready' && active.state.kind !== 'finished') this.cancelTurn(active)
        // A hidden running bar stops like a shown one: its result stays until the person closes it.
        if (active.state.kind === 'ready') {
          await this.closeSessionQuietly(screenSession, active.id)
          this.send({
            type: 'screen.state',
            state: { kind: 'idle' },
            barVisible: false,
            orbMode: false,
            agentName: this.defaultAgentName,
          })
          return
        }
        await screenSession.stop(active.id, HUMAN_ACTOR, { kind: 'user' })
        return
      }
      case 'newTask': {
        if (active !== undefined) {
          if (active.state.kind === 'teaching') {
            screenSession.clearTeachingMarks?.(active.id)
            return
          }
          if (active.state.kind !== 'finished') return
        }
        await this.openOrReuseSession(screenSession, undefined)
        return
      }
      case 'approve':
      case 'deny': {
        if (typeof command.approvalId !== 'string' || command.approvalId.length === 0) return
        this.decide(active, command.approvalId, action === 'approve' ? 'allowed-once' : 'rejected')
        return
      }
      case 'openConversation': {
        const sessionId = typeof command.sessionId === 'string' ? command.sessionId : active?.spec.session
        // Keep the floating bar open until the person explicitly toggles CUA off or closes it.
        this.send({
          type: 'screen.open-conversation',
          ...(sessionId === undefined ? {} : { sessionId }),
        })
        return
      }
      default:
        return
    }
  }

  private handleAudioBase64(dataBase64: string): void {
    const speech = this.resolveSpeechToText()
    if (speech === undefined) {
      this.report('speech-stream-unavailable')
      return
    }
    if (this.voiceBridge === undefined) {
      this.voiceBridge = new ScreenVoiceStreamBridge({
        speechToText: speech,
        ...(this.speechProviderId === undefined ? {} : { providerId: this.speechProviderId }),
        onVoiceEvent: (event: ScreenBarVoiceEvent) => {
          this.send({ type: 'screen.voice', event })
        },
      })
    }
    const bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'))
    this.voiceBridge.pushPacket(bytes)
  }

  private findLiveSession(
    screenSession: ScreenSessionServiceLike,
    preferredSessionId?: string,
  ): ScreenSessionSnapshotLike | undefined {
    const preferred = preferredSessionId === undefined ? undefined : screenSession.findBySession?.(preferredSessionId)
    if (preferred !== undefined && preferred.state.kind !== 'finished') return preferred
    return screenSession.list().find(item => item.state.kind !== 'finished')
  }

  private async closeSessionQuietly(screenSession: ScreenSessionServiceLike, id: string): Promise<void> {
    this.admission?.abort()
    const closing = screenSession.list().find(item => item.id === id)
    if (closing !== undefined) this.liveBySession.delete(closing.spec.session)
    this.closingSessionIds.add(id)
    try {
      await screenSession.close(id)
    } finally {
      this.closingSessionIds.delete(id)
    }
  }

  private async openOrReuseSession(
    screenSession: ScreenSessionServiceLike,
    preferredSessionId: string | undefined,
  ): Promise<ScreenSessionSnapshotLike | undefined> {
    if (this.openingController?.signal.aborted) await this.opening
    if (this.disposed) return undefined
    if (!this.opening) {
      const controller = new AbortController()
      this.openingController = controller
      this.opening = this.openSession(screenSession, preferredSessionId, controller.signal)
        .catch((error: unknown) => {
          if (controller.signal.aborted) return undefined
          this.ctx.logger.warn('screen host bridge: screen control did not open', error)
          const notice = screenBarNoticeOf(error)
          this.report(notice.code, undefined, notice.detail)
          return undefined
        })
        .finally(() => {
          this.openingController = undefined
          this.opening = undefined
        })
    }
    const opened = await this.opening
    if (!this.connected) return undefined
    if (preferredSessionId !== undefined && opened !== undefined && opened.spec.session !== preferredSessionId) {
      // The request joined an opening for another Session; say which one has the screen.
      this.report('busy', undefined, undefined, opened.spec.session)
      return undefined
    }
    return opened
  }

  private async openSession(
    screenSession: ScreenSessionServiceLike,
    preferredSessionId: string | undefined,
    signal: AbortSignal,
  ): Promise<ScreenSessionSnapshotLike | undefined> {
    const existing = preferredSessionId !== undefined
      ? screenSession.findBySession?.(preferredSessionId) ?? screenSession.list()[0]
      : screenSession.list()[0]
    if (existing !== undefined) {
      if (existing.state.kind !== 'finished') {
        if (preferredSessionId && existing.spec.session !== preferredSessionId) {
          this.report('busy', undefined, undefined, existing.spec.session)
          return undefined
        }
        return existing
      }
      await this.closeSessionQuietly(screenSession, existing.id)
    }
    const controller = this.resolveController()
    if (!controller) {
      this.report('not-started')
      return undefined
    }
    // A reopened bar may resume only its own still-live work in this Host.
    const store = this.ctx.get('sessions' as string) as { get(id: string): object | undefined } | undefined
    const owned = this.ownedSession === undefined ? undefined : store?.get(this.ownedSession)
    const resume = owned !== undefined && owned === this.ownedWork?.deref() ? this.ownedSession : undefined
    const session = preferredSessionId ?? existing?.spec.session ?? resume
      ?? await this.computerSession(controller, signal)
    if (!this.connected) return undefined
    signal.throwIfAborted()
    const spec = await screenSession.resolveWithModelCheck({ session }, signal)
    signal.throwIfAborted()
    const opened = await screenSession.open(spec, HUMAN_ACTOR)
    if (this.disposed || signal.aborted) {
      await this.closeSessionQuietly(screenSession, opened.id)
      return undefined
    }
    this.ownedSession = preferredSessionId === undefined && (existing === undefined || session === this.ownedSession)
      ? session : undefined
    const work = this.ownedSession === undefined ? undefined : store?.get(this.ownedSession)
    this.ownedWork = work === undefined ? undefined : new WeakRef(work)
    return screenSession.list().find(item => item.id === opened.id)
  }

  /**
   * A new job from the bar in the Session of this computer: what was allowed "for this session" ended with the last
   * job. A conversation the person opened the bar on keeps its permissions.
   */
  private startComputerJob(sessionId: string): void {
    const host: { get(name: 'sessions' | 'sessionProjections'): unknown } = this.ctx
    const session = (host.get('sessions') as BarSessions | undefined)?.get(sessionId)
    const projections = host.get('sessionProjections') as BarProjections | undefined
    if (session === undefined || projections?.stateOf(session, 'sessionWork')?.kind !== 'computer') return
    session.append('session/grants-ended', {}, { ignorable: true })
  }

  /** Computer work started from the bar continues the one Session of this computer. */
  private async computerSession(controller: SessionControllerLike, signal: AbortSignal): Promise<string> {
    if (controller.forWork === undefined) return (await controller.create({ sessionId: randomUUID() })).sessionId
    const forWork = controller.forWork.bind(controller)
    const ready = async (): Promise<string> => {
      const { sessionId } = await forWork({ kind: 'computer', ref: 'this-computer' })
      // The screen service binds live Sessions only, and a continued one may be at rest.
      await controller.resolveAgent?.(sessionId)
      return sessionId
    }
    const ended = AbortSignal.any([signal, AbortSignal.timeout(this.agentReadyWaitMs)])
    const expired = new Promise<never>((_, reject) => {
      ended.addEventListener('abort', () => {
        reject(Object.assign(new Error('The agent for this computer did not get ready in time.'), { code: 'AGENT_NOT_READY' }))
      }, { once: true })
    })
    return await Promise.race([ready(), expired])
  }

  /**
   * Screen control once it has started. While it starts, the bar says it is getting ready and this waits; a lasting
   * reason is reported as soon as it is known.
   * @param undelivered - Instruction returned to the text field when screen control does not start.
   * @returns The service, or `undefined` after the reason was reported.
   */
  private async readyScreenSession(undelivered?: string): Promise<ScreenSessionServiceLike | undefined> {
    let waited = 0
    for (;;) {
      const service = this.resolveScreenSession()
      if (service?.displayProvider?.()) return service
      const problem = await this.hostScreenProblem()
      if (problem !== undefined) {
        const notice = screenBarNoticeOf(problem)
        this.report(notice.code, undelivered, notice.detail)
        return undefined
      }
      if (this.disposed) return undefined
      if (waited >= this.screenReadyWaitMs) break
      if (waited === 0) this.report('preparing')
      await new Promise<void>((resolve) => { setTimeout(resolve, READY_POLL_MS) })
      waited += READY_POLL_MS
    }
    this.report('not-started', undelivered)
    return undefined
  }

  /** Why the screen of this computer cannot be captured, when its driver says so. */
  private async hostScreenProblem(): Promise<{ readonly code: string; readonly message: string } | undefined> {
    const host = this.ctx.get('hostScreen' as string) as HostScreenLike | undefined
    if (host === undefined) return undefined
    try {
      const { problem } = await host.checkPermissions()
      return problem?.stopsCapture === true ? problem : undefined
    } catch (error) {
      return screenBarNoticeOf(error).code === 'open-failed' ? undefined : error as { code: string; message: string }
    }
  }

  private report(
    code: ScreenBarNoticeCode | 'review-unavailable' | 'prompt-failed' | 'speech-stream-unavailable',
    undelivered?: string,
    detail?: string,
    sessionId?: string,
  ): void {
    this.send({ type: 'screen.voice', event: {
      kind: 'error', code, message: code, ...(undelivered === undefined ? {} : { text: undelivered }),
      ...(detail === undefined ? {} : { detail }), ...(sessionId === undefined ? {} : { sessionId }),
    } })
  }

  private cancelTurn(active: ScreenSessionSnapshotLike): void {
    this.admission?.abort()
    try {
      this.resolveController()?.cancel({ sessionId: active.spec.session })
    } catch (error) {
      this.ctx.logger.warn('screen host bridge: the running task could not be cancelled', error)
      this.report('stop-failed')
    }
  }

  private decide(active: ScreenSessionSnapshotLike | undefined, id: string, outcome: 'allowed-once' | 'rejected' | 'cancelled'): void {
    if (!active || active.state.kind !== 'review' || active.state.approval !== id || !this.review?.canDecide
      || this.review.approvalId !== id) {
      this.report('review-unavailable')
      return
    }
    const service = this.resolveApproval()
    const live = service?.listPending(active.spec.session).find(item => item.sessionId === active.spec.session
      && item.requestId === id)
    this.review = undefined
    if (!live || !service?.resolvePending(live.requestId, outcome)) this.report('review-unavailable')
  }

  /**
   * Send one `screen.state` message for a screen session snapshot.
   * A hidden running session collapses to the orb; it never leaves the screen.
   * @param snapshot - Bound work Session id, screen state, hidden flag, and stop hint.
   */
  private publishState(snapshot: {
    readonly sessionId?: string
    readonly state: { readonly kind: string; readonly [key: string]: unknown }
    readonly hidden: boolean
    readonly stopHint: boolean
  }): void {
    const kind = snapshot.state.kind
    const hidden = snapshot.hidden && kind !== 'review' && kind !== 'finished'
    const collapsed = hidden && ORB_KINDS.has(kind)
    this.send({
      type: 'screen.state',
      ...(snapshot.sessionId === undefined ? {} : { sessionId: snapshot.sessionId }),
      state: snapshot.state,
      barVisible: collapsed || (!hidden && kind !== 'idle'),
      orbMode: collapsed,
      agentName: this.defaultAgentName,
      ...(snapshot.stopHint ? { stopHint: true } : {}),
    })
  }

  /**
   * Change the live progress of a work Session that has a running screen session, then publish it.
   * @param sessionId - Work Session identifier.
   * @param change - Produces the next live progress from the current one.
   * @param options - `publish: false` when a following screen state event publishes the change.
   */
  private updateLive(
    sessionId: string,
    change: (live: ScreenBarLiveActivity) => ScreenBarLiveActivity,
    options: { readonly publish?: boolean } = {},
  ): void {
    const active = this.resolveScreenSession()?.findBySession?.(sessionId)
    if (active === undefined || !RUNNING_KINDS.has(active.state.kind) || this.closingSessionIds.has(active.id)) return
    this.liveBySession.set(sessionId, change(this.liveBySession.get(sessionId) ?? {}))
    if (options.publish === false) return
    this.publishState({
      sessionId,
      state: active.state,
      hidden: active.hidden,
      stopHint: active.stopHint === true,
    })
  }

  /** Attach a small copy of a screenshot result to the latest step; the step stays without one when that fails. */
  private publishStepPicture(sessionId: string, message: unknown): void {
    const ref = imageOfToolResult(message)
    const store = this.ctx.get('attachments' as string) as Partial<StepPictureStore> | undefined
    if (ref === undefined || store?.readImageRequest === undefined
      || this.resolveScreenSession()?.findBySession?.(sessionId) === undefined) return
    void store.readImageRequest(ref, STEP_PICTURE).then((image) => {
      if (this.disposed) return
      const picture = { id: String(ref.attachmentId), url: `data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}` }
      this.updateLive(sessionId, live => ({ ...live, picture }))
    }).catch((error: unknown) => {
      this.ctx.logger.warn('screen host bridge: step picture unavailable', error)
    })
  }

  private send(message: unknown): void {
    if (this.disposed || this.channel === undefined) return
    if (this.review && isRecord(message) && message.type === 'screen.state' && isRecord(message.state)
      && message.state.kind === 'review' && message.state.approval === this.review.approvalId) {
      message = { ...message, state: { ...message.state, review: this.review } }
    }
    if (isRecord(message) && message.type === 'screen.state' && typeof message.sessionId === 'string') {
      const live = this.liveBySession.get(message.sessionId)
      if (live !== undefined) message = { ...message, live }
    }
    this.channel.send(message, (error) => {
      if (error !== null && !this.disposed) {
        this.ctx.logger.warn('screen host bridge: IPC send failed', { error: error.message })
      }
    })
  }

  private resolveScreenSession(): ScreenSessionServiceLike | undefined {
    const candidate: unknown = this.ctx.get('screenSession' as string)
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const service = candidate as Partial<ScreenSessionServiceLike>
    if (typeof service.resolveWithModelCheck !== 'function' || typeof service.open !== 'function' || typeof service.list !== 'function') {
      return undefined
    }
    return service as ScreenSessionServiceLike
  }

  private resolveController(): SessionControllerLike | undefined {
    const candidate: unknown = this.ctx.get('sessionController' as string)
    return typeof candidate === 'object' && candidate !== null ? candidate as SessionControllerLike : undefined
  }

  private resolveSpeechToText(): ScreenBarSpeechServiceFacade | undefined {
    const candidate: unknown = this.ctx.get('speechToText' as string)
    if (typeof candidate !== 'object' || candidate === null) return undefined
    const service = candidate as Partial<ScreenBarSpeechServiceFacade>
    if (typeof service.resolveStream !== 'function' || typeof service.openStream !== 'function') return undefined
    return service as ScreenBarSpeechServiceFacade
  }

  private resolveApproval(): ApprovalResolverLike | undefined {
    const candidate: unknown = this.ctx.get('approval' as string)
    return typeof candidate === 'object' && candidate !== null ? candidate as ApprovalResolverLike : undefined
  }
}
