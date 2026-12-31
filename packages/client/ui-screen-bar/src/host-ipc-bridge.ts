/**
 * Host-side IPC bridge connecting Electron Main (`DesktopScreenShell`) to `ctx.screenSession`,
 * `ScreenVoiceStreamBridge` (`ctx.speechToText`), `cua/activity` overlay events,
 * unified FIFO approval and user-question resolution, and Settings shortcut/first-use events.
 * @module @moonweaveai/orsus-client-ui-screen-bar/host-ipc-bridge
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type {
  ApprovalOutcome,
  ApprovalRequestEvent,
  PendingApprovalSnapshot,
} from '@moonweaveai/orsus-user-approval/types'
import { parentIpcChannel, type ParentIpcChannel } from '@moonweaveai/orsus-native-command'
import { DEFAULT_SCREEN_BAR_CONFIG } from './config.ts'
import { translateHostReview } from './locales.ts'
import { screenBarNoticeOf, type ScreenBarNoticeCode } from './notices.ts'
import { ReplyStreams } from './reply-stream.ts'
import {
  buildApprovalReviewCard,
  buildQuestionReviewCard,
  type ScreenBarLocale,
  type UserQuestionItemLike,
} from './review-copy.ts'
import {
  ScreenVoiceStreamBridge,
  type ScreenBarSpeechProviderSnapshot,
  type ScreenBarSpeechServiceFacade,
} from './voice-bridge.ts'
import type {
  ScreenBarFailure,
  ScreenBarFailureKind,
  ScreenBarLiveActivity,
  ScreenBarOperation,
  ScreenBarOperationKind,
  ScreenBarQuestionItemAnswer,
  ScreenBarReviewCardData,
  ScreenBarReviewScope,
  ScreenBarSpeechProviderMeta,
  ScreenBarVoiceEvent,
  ScreenBarVoiceReadinessEvent,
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

interface InterfaceLanguageLike {
  current(): ScreenBarLocale
}

/** Options for {@link DesktopScreenHostBridge}. */
export interface DesktopScreenHostBridgeOptions {
  /** Optional injectable IPC channel; defaults to Node's `process` when running as a forked Desktop Host. */
  readonly channel?: HostScreenIpcChannel | undefined
  /** Default agent name displayed in the floating bar when no resident name is active. */
  readonly defaultAgentName?: string | undefined
  /** Most characters of each live task or thought text; defaults to {@link DEFAULT_SCREEN_BAR_CONFIG}. */
  readonly liveTextMaxChars?: number | undefined
  /** Most characters of one answer shown under the bar. */
  readonly replyMaxChars?: number | undefined
  /** Milliseconds between two updates of an answer that is being written. */
  readonly replyIntervalMs?: number | undefined
  /** Optional streaming speech-to-text provider identifier passed to `ctx.speechToText.resolveStream`. */
  readonly speechProviderId?: string | undefined
  /** Longest wait for screen control to start; defaults to {@link DEFAULT_SCREEN_BAR_CONFIG}. */
  readonly screenReadyWaitMs?: number | undefined
  /** How long the agent for this computer may take to get ready. */
  readonly agentReadyWaitMs?: number | undefined
  /** Initial language used to localize Host-formatted review cards when no locale plugin provides the interface language. */
  readonly locale?: ScreenBarLocale | undefined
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

/** Window after an inline approval during which tool dispatch errors surface a bar recovery notice. */
const POST_APPROVAL_WATCH_MS = 15_000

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

interface ApprovalDecisionOriginLike {
  readonly source?: 'inline' | 'inbox' | 'policy' | 'allowance'
  readonly scope?: ScreenBarReviewScope
}

interface ApprovalResolverLike {
  listPending(session: string): PendingApprovalSnapshot[]
  resolvePending(
    id: string,
    outcome: 'allowed-once' | 'rejected' | 'cancelled',
    origin?: ApprovalDecisionOriginLike,
    scope?: ScreenBarReviewScope,
  ): boolean
}

interface QuestionAnswerBatchLike {
  readonly answers: readonly ScreenBarQuestionItemAnswer[]
}

interface UserQuestionRequestEventLike {
  readonly requestId?: string
  readonly agent?: { readonly id: string; readonly session?: { readonly id: string } }
  readonly sourceSessionId?: string
  readonly actorName?: string
  readonly replayed?: boolean
  readonly questions: readonly UserQuestionItemLike[]
  readonly signal?: AbortSignal
  readonly wait?: { readonly callId: string; readonly timed?: boolean }
}

interface PendingUserQuestionSnapshotLike {
  readonly requestId: string
  readonly sessionId: string
  readonly rootSessionId: string
  readonly questions: readonly UserQuestionItemLike[]
  readonly wait?: { readonly callId: string; readonly timed?: boolean }
}

interface UserQuestionsServiceLike {
  listPending?(session: string): readonly PendingUserQuestionSnapshotLike[]
  resolvePending?(requestId: string, answer: QuestionAnswerBatchLike): boolean
  attachWait?(agent: unknown, callId: string, signal: AbortSignal): AsyncIterable<unknown>
}

interface UserQuestionsWaterfallContext {
  on(
    name: 'user-questions/request',
    listener: (
      request: UserQuestionRequestEventLike,
      next: () => Promise<QuestionAnswerBatchLike>,
    ) => Promise<QuestionAnswerBatchLike>,
    options?: { readonly prepend?: boolean },
  ): () => void
}

interface DynamicEventBus {
  on(name: 'session/event', listener: (session: { id: string; header?: { parentSession?: string } }, event: { type: string; data: unknown }) => void): () => void
  on(name: string, listener: (payload: unknown) => void): () => void
  emit(name: string, payload: unknown): void
}

interface ObservedToolCall {
  readonly toolName: string
  readonly args: Record<string, unknown>
}

type QueuedReviewEntry =
  | {
    readonly id: string
    readonly kind: 'approval'
    readonly screenSessionId: string
    readonly sessionId: string
    readonly sourceSessionId: string
    readonly callId?: string
    readonly actorName?: string
    readonly request: ApprovalRequestEvent
    readonly barDecision: PromiseWithResolvers<ApprovalOutcome>
    cropImageUrl?: string
    settledOutcome?: ApprovalOutcome
  }
  | {
    readonly id: string
    readonly kind: 'question'
    readonly screenSessionId: string
    readonly sessionId: string
    readonly sourceSessionId: string
    readonly callId?: string
    readonly actorName?: string
    readonly isDelegated: boolean
    readonly questions: readonly UserQuestionItemLike[]
    readonly barDecision: PromiseWithResolvers<QuestionAnswerBatchLike>
    settledAnswer?: QuestionAnswerBatchLike
  }

/**
 * Check the kind of a queued review.
 * @param entry - queued review.
 * @param kind - expected kind.
 * @returns whether the entry has that kind.
 */
function isReviewOfKind<Kind extends QueuedReviewEntry['kind']>(
  entry: QueuedReviewEntry,
  kind: Kind,
): entry is Extract<QueuedReviewEntry, { readonly kind: Kind }> {
  return entry.kind === kind
}

interface PostApprovalWatch {
  readonly at: number
  readonly callId?: string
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
/** Zoomed target crop attached to a computer-action review card. */
const REVIEW_CROP_PICTURE = { width: 640, height: 320, maxBytes: 150_000 }

const TARGET_CHANGED_CODES: ReadonlySet<string> = new Set([
  'ACTION_TARGET_CHANGED',
  'TARGET_CHANGED',
  'WINDOW_CHANGED',
  'STALE_SNAPSHOT',
])
const TARGET_CHANGED_TEXT_RE =
  /\b(?:ACTION_TARGET_CHANGED|TARGET_CHANGED|WINDOW_CHANGED|target\s+window\s+changed|window\s+changed\s+after)\b/iu

/** Read the signal now: it can abort while an answer is awaited. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function parseToolCallArgs(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch (_error) {
    // Malformed tool JSON leaves structured preview fields empty without failing observation.
    return {}
  }
}

function readSettledApprovalOutcome(reason: unknown): ApprovalOutcome | undefined {
  if (!isRecord(reason) || reason.kind !== 'approval-settled') return undefined
  const outcome = reason.outcome
  return outcome === 'allowed-once' || outcome === 'rejected' || outcome === 'cancelled' || outcome === 'unavailable'
    ? outcome
    : undefined
}

function readSettledQuestionAnswer(reason: unknown): QuestionAnswerBatchLike | undefined {
  if (!isRecord(reason) || reason.kind !== 'user-question-settled' || !isRecord(reason.answer)) return undefined
  if (!Array.isArray(reason.answer.answers)) return undefined
  const answers: ScreenBarQuestionItemAnswer[] = []
  for (const item of reason.answer.answers) {
    if (!isRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.selected)) return undefined
    if (!item.selected.every((entry): entry is string => typeof entry === 'string')) return undefined
    if (item.custom !== undefined && typeof item.custom !== 'string') return undefined
    answers.push({
      id: item.id,
      selected: item.selected,
      ...(item.custom === undefined ? {} : { custom: item.custom }),
    })
  }
  return { answers }
}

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

function extractToolResultError(data: Record<string, unknown>, message: Record<string, unknown>): {
  readonly isError: boolean
  readonly targetChanged: boolean
  readonly detail?: string
} {
  const isError = message.isError === true || data.isError === true
  const rawCode = typeof data.errorCode === 'string'
    ? data.errorCode
    : typeof message.errorCode === 'string'
      ? message.errorCode
      : undefined
  let text = ''
  if (typeof message.content === 'string') {
    text = message.content
  } else if (Array.isArray(message.content)) {
    text = message.content
      .filter((part): part is { readonly text: string } => isRecord(part) && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n')
  }
  const targetChanged = (rawCode !== undefined && TARGET_CHANGED_CODES.has(rawCode))
    || TARGET_CHANGED_TEXT_RE.test(text)
  const detail = text.trim().length > 0 ? text.trim().slice(0, 240) : rawCode
  return {
    isError: isError || targetChanged,
    targetChanged,
    ...(detail === undefined ? {} : { detail }),
  }
}

/** The part of the attachment store that derives a smaller copy of a stored image. */
interface StepPictureStore {
  findImage(attachmentId: string): Promise<{ readonly ref: Record<string, unknown> }>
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

const FAILURE_KINDS: ReadonlySet<unknown> = new Set<ScreenBarFailureKind>(['step-cap', 'max-tokens', 'blocked', 'interrupted'])

function isNamedFailure(kind: unknown): kind is ScreenBarFailureKind {
  return FAILURE_KINDS.has(kind)
}

/** Why a turn that did not complete ended; `stopped` when the person ended it. */
type TurnFailure = ScreenBarFailure | 'stopped'

function turnFailureOf(reason: Record<string, unknown>, maxChars: number): TurnFailure {
  if (reason.kind === 'aborted') return 'stopped'
  if (isNamedFailure(reason.kind)) return { kind: reason.kind }
  const message = isRecord(reason.error) && typeof reason.error.message === 'string' ? reason.error.message.trim() : ''
  return { kind: 'error', ...(message === '' ? {} : { detail: message.slice(0, maxChars) }) }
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

function readinessEquals(
  left: ScreenBarVoiceReadinessEvent | undefined,
  right: ScreenBarVoiceReadinessEvent,
): boolean {
  return left !== undefined
    && left.phase === right.phase
    && left.completedBytes === right.completedBytes
    && left.totalBytes === right.totalBytes
    && left.message === right.message
}

function mapProviderToReadiness(provider: ScreenBarSpeechProviderSnapshot | undefined): ScreenBarVoiceReadinessEvent {
  if (provider === undefined) return { kind: 'readiness', phase: 'unavailable' }
  const prep = provider.preparation
  const estimatedTotal = prep.totalBytes ?? provider.setupEstimate?.recommendedDiskBytes
  switch (prep.phase) {
    case 'ready':
      return { kind: 'readiness', phase: 'ready' }
    case 'standby':
      return { kind: 'readiness', phase: 'standby' }
    case 'unprepared':
    case 'cancelled':
      return {
        kind: 'readiness',
        phase: 'unprepared',
        ...(estimatedTotal === undefined ? {} : { totalBytes: estimatedTotal }),
      }
    case 'downloading':
      return {
        kind: 'readiness',
        phase: 'preparing',
        ...(prep.completedBytes === undefined ? {} : { completedBytes: prep.completedBytes }),
        ...(estimatedTotal === undefined ? {} : { totalBytes: estimatedTotal }),
      }
    case 'checking':
    case 'loading':
    case 'waking':
    case 'cancelling':
      return { kind: 'readiness', phase: 'preparing' }
    case 'failed':
      return {
        kind: 'readiness',
        phase: 'failed',
        ...(prep.message === undefined ? {} : { message: prep.message }),
        ...(estimatedTotal === undefined ? {} : { totalBytes: estimatedTotal }),
      }
    default:
      return { kind: 'readiness', phase: 'unavailable' }
  }
}

/**
 * Bidirectional Host-side bridge translating Electron Main `screen.*` IPC messages into
 * `ctx.screenSession` + `ScreenVoiceStreamBridge` operations and forwarding Host state,
 * speech readiness, localized review cards, `cua/activity` overlays, and Settings changes back to Electron Main.
 */
export class DesktopScreenHostBridge {
  private readonly channel: HostScreenIpcChannel | undefined
  private readonly defaultAgentName: string
  private readonly fallbackLocale: ScreenBarLocale
  private readonly onMessageBound: (message: unknown) => void
  private readonly cleanups: Array<() => void> = []
  private readonly closingSessionIds = new Set<string>()
  /** Sessions currently between `turn/start` and `turn/end`. */
  private readonly activeTurns = new Set<string>()
  /** Tool call id of the question each Session is waiting on. */
  private readonly askingBySession = new Map<string, string>()
  /** Observed `tool/call` arguments keyed by `${sessionId}:${callId}` for localized command/file review cards. */
  private readonly toolCallsByKey = new Map<string, ObservedToolCall>()
  /** Ordered FIFO queue of live approvals and user questions awaiting human review in the docked bar. */
  private readonly reviewQueue = new Map<string, QueuedReviewEntry>()
  /** Recent inline approvals watched for immediate post-approval target-changed or dispatch errors. */
  private readonly postApprovalBySession = new Map<string, PostApprovalWatch>()
  private readonly liveTextMaxChars: number
  private readonly speechProviderId: string | undefined
  private readonly screenReadyWaitMs: number
  private readonly agentReadyWaitMs: number
  /** Latest progress per work Session with an open screen session; entries end with the screen session. */
  private readonly liveBySession = new Map<string, ScreenBarLiveActivity>()
  /** What the agent says, per work Session with a bar. */
  private readonly replies: ReplyStreams
  /** Why the last turn of a work Session ended early, until its finished state is published. */
  private readonly failureBySession = new Map<string, TurnFailure>()
  /** Helper Session that used the screen last, by the Session that asked it to: the asking agent gives the final answer. */
  private readonly helperByParent = new Map<string, string>()
  private readonly speechAbort = new AbortController()
  private speechFollowRunning = false
  private speechReadiness: ScreenBarVoiceReadinessEvent | undefined
  private voiceProvider: ScreenBarSpeechProviderMeta | undefined
  private resolvedStreamingProviderId: string | undefined
  private standbyPreparedFor: string | undefined
  private barOpen = false
  private lastLocale: ScreenBarLocale
  private voiceBridge: ScreenVoiceStreamBridge | undefined
  private opening: Promise<ScreenSessionSnapshotLike | undefined> | undefined
  private openingController: AbortController | undefined
  private ownedSession: string | undefined
  private ownedWork: WeakRef<object> | undefined
  private admission: AbortController | undefined
  private review: ScreenBarReviewCardData | undefined
  private disposed = false

  /**
   * @param ctx - Host Cordis context owning optional `screenSession`, `sessionController`, `speechToText`, `approval`, and `userQuestions`.
   * @param options - Optional injectable IPC channel, locale, and timing overrides.
   */
  constructor(
    private readonly ctx: Context,
    options: DesktopScreenHostBridgeOptions = {},
  ) {
    this.channel = options.channel ?? parentIpcChannel()
    this.defaultAgentName = options.defaultAgentName ?? 'Orsus'
    this.fallbackLocale = options.locale ?? 'en'
    this.lastLocale = this.resolveLocale()
    this.liveTextMaxChars = options.liveTextMaxChars ?? DEFAULT_SCREEN_BAR_CONFIG.liveTextMaxChars
    this.replies = new ReplyStreams({
      maxChars: options.replyMaxChars ?? DEFAULT_SCREEN_BAR_CONFIG.replyMaxChars,
      intervalMs: options.replyIntervalMs ?? DEFAULT_SCREEN_BAR_CONFIG.replyIntervalMs,
      send: (sessionId, reply) => { this.send({ type: 'screen.reply', sessionId, reply }) },
    })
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
    this.speechAbort.abort()
    this.channel?.off('message', this.onMessageBound)
    for (const cleanup of this.cleanups.reverse()) cleanup()
    this.cleanups.length = 0
    for (const entry of this.reviewQueue.values()) {
      if (entry.kind === 'approval') {
        entry.barDecision.resolve('unavailable')
      } else {
        entry.barDecision.reject(Object.assign(new Error('Screen bar bridge disposed'), { code: 'NO_PROVIDER' }))
      }
    }
    this.reviewQueue.clear()
    this.review = undefined
    this.liveBySession.clear()
    this.replies.dispose()
    this.failureBySession.clear()
    this.helperByParent.clear()
    this.askingBySession.clear()
    this.toolCallsByKey.clear()
    this.postApprovalBySession.clear()
    this.activeTurns.clear()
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
      if (kind !== 'review') {
        this.review = undefined
      } else if (typeof raw.state.approval === 'string') {
        this.rebuildActiveReviewCard(raw.state.approval)
      }
      if (kind !== 'idle' && raw.hidden !== true) {
        this.noteBarOpened()
      }
      const sessionId = typeof raw.session === 'string' ? raw.session : undefined
      const ended = sessionId !== undefined && kind === 'finished' ? this.failureBySession.get(sessionId) : undefined
      if (sessionId !== undefined && (kind === 'finished' || kind === 'idle' || kind === 'ready')) {
        this.liveBySession.delete(sessionId)
        this.failureBySession.delete(sessionId)
      }
      if (sessionId !== undefined && (kind === 'idle' || kind === 'ready')) {
        this.replies.delete(sessionId)
        for (const [parent, helper] of this.helperByParent) if (helper === sessionId) this.helperByParent.delete(parent)
      }
      this.publishState({
        ...(sessionId === undefined ? {} : { sessionId }),
        state: {
          ...raw.state,
          kind,
          ...(ended === undefined ? {} : ended === 'stopped' ? { outcome: 'stopped' } : { failure: ended }),
        },
        hidden: raw.hidden === true,
        stopHint: raw.stopHint === true,
      })
    }))

    this.cleanups.push(rootBus.on('session/event', (session, event) => {
      if (this.disposed) return
      if (event.type === 'turn/start') {
        this.activeTurns.add(session.id)
        this.failureBySession.delete(session.id)
        this.replies.startTurn(this.replyTarget(session.id) ?? session.id)
        const live = this.liveBySession.get(session.id)
        if (live?.thought !== undefined || live?.operation !== undefined) {
          this.updateLive(session.id, () => live.task === undefined ? {} : { task: live.task })
        }
        queueMicrotask(() => {
          void this.syncTurnStarted(session.id)
        })
        return
      }
      if (event.type === 'assistant/message') {
        if (!isRecord(event.data)) return
        const target = this.replyTarget(session.id)
        if (target !== undefined) this.replies.finishMessage(target, event.data.message)
        const thought = thoughtFromAssistantMessage(event.data.message, this.liveTextMaxChars)
        if (thought !== undefined) this.updateLive(session.id, live => ({ ...live, thought }))
        return
      }
      if (event.type === 'tool/call') {
        if (!isRecord(event.data)) return
        if (typeof event.data.callId === 'string' && typeof event.data.name === 'string') {
          this.toolCallsByKey.set(`${session.id}:${event.data.callId}`, {
            toolName: event.data.name,
            args: parseToolCallArgs(event.data.arguments),
          })
        }
        const operation = operationFromToolCall(event.data, this.liveTextMaxChars)
        if (operation === undefined) return
        if (operation.kind === 'ask' && typeof event.data.callId === 'string') {
          this.askingBySession.set(session.id, event.data.callId)
        }
        this.updateLive(session.id, ({ picture: _picture, ...live }) => ({ ...live, operation }))
        return
      }
      if (event.type === 'approval/decided') {
        if (!isRecord(event.data)) return
        const decidedId = typeof event.data.id === 'string'
          ? event.data.id
          : typeof event.data.requestId === 'string'
            ? event.data.requestId
            : undefined
        const outcome: ApprovalOutcome = event.data.outcome === 'allowed-once'
          || event.data.outcome === 'rejected'
          || event.data.outcome === 'cancelled'
          || event.data.outcome === 'unavailable'
          ? event.data.outcome
          : 'unavailable'
        if (decidedId !== undefined && this.reviewQueue.has(decidedId)) {
          this.settleQueuedApproval(decidedId, outcome)
          return
        }
        if (typeof event.data.callId === 'string') {
          for (const entry of this.reviewQueue.values()) {
            if (entry.kind === 'approval' && entry.callId === event.data.callId
              && (entry.sessionId === session.id || entry.sourceSessionId === session.id)) {
              this.settleQueuedApproval(entry.id, outcome)
              break
            }
          }
        }
        return
      }
      if (event.type === 'tool/result') {
        if (!isRecord(event.data) || !isRecord(event.data.message)) return
        const toolCallId = typeof event.data.message.toolCallId === 'string'
          ? event.data.message.toolCallId
          : undefined
        if (toolCallId !== undefined) {
          this.toolCallsByKey.delete(`${session.id}:${toolCallId}`)
        }
        this.inspectPostApprovalToolResult(session.id, toolCallId, event.data, event.data.message)
        const asked = this.askingBySession.get(session.id)
        if (asked !== undefined && toolCallId === asked) {
          this.askingBySession.delete(session.id)
          this.updateLive(session.id, ({ operation: _operation, ...live }) => live)
          return
        }
        this.publishStepPicture(session.id, event.data.message)
        return
      }
      if (event.type !== 'turn/end') return
      this.activeTurns.delete(session.id)
      this.postApprovalBySession.delete(session.id)
      for (const key of this.toolCallsByKey.keys()) {
        if (key.startsWith(`${session.id}:`)) this.toolCallsByKey.delete(key)
      }
      const screen = this.resolveScreenSession()
      const active = this.findSessionSnapshot(screen, session.id)
      if (!screen || !active || !RUNNING_KINDS.has(active.state.kind) || !isRecord(event.data) || !isRecord(event.data.reason)) {
        return
      }
      if (session.header?.parentSession !== undefined) this.helperByParent.set(session.header.parentSession, session.id)
      this.clearSessionReviews(active.id, session.id)
      const outcome = event.data.reason.kind === 'completed' ? 'done' : 'failed'
      if (outcome === 'failed') this.failureBySession.set(session.id, turnFailureOf(event.data.reason, this.liveTextMaxChars))
      // finish appends screen/closed. A Session cannot publish another event inside turn/end.
      queueMicrotask(() => {
        if (this.disposed || this.closingSessionIds.has(active.id)) return
        try {
          const current = this.findSessionSnapshot(screen, session.id)
          if (current?.id === active.id && RUNNING_KINDS.has(current.state.kind)) {
            screen.finish(current.id, outcome)
          }
        } catch (error) {
          this.ctx.logger.warn('screen host bridge: failed to finish screen session', error)
          this.report('stop-failed')
        }
      })
    }))

    this.cleanups.push(rootBus.on('agent/assistant-stream', (raw) => {
      if (this.disposed || !isRecord(raw) || !isRecord(raw.agent) || !isRecord(raw.agent.session)) return
      const { id } = raw.agent.session
      const target = typeof id === 'string' ? this.replyTarget(id) : undefined
      if (target !== undefined) this.replies.accept(target, raw.frame)
    }))

    this.cleanups.push(this.ctx.on('approval/request', async (request, next) => {
      if (this.disposed || request.replayed === true || !request.requestId || request.signal?.aborted === true) {
        return next()
      }
      const screenSession = this.resolveScreenSession()
      const active = this.findMatchingScreenSession(screenSession, request.agent.id, request.sourceSessionId)
      if (screenSession === undefined || active === undefined || active.state.kind === 'finished') {
        return next()
      }
      this.ensureSessionWorkingForReview(screenSession, active)
      const approvalId = request.requestId
      let entry = this.reviewQueue.get(approvalId)
      if (entry === undefined || entry.kind !== 'approval') {
        const created: Extract<QueuedReviewEntry, { readonly kind: 'approval' }> = {
          id: approvalId,
          kind: 'approval',
          screenSessionId: active.id,
          sessionId: active.spec.session,
          sourceSessionId: request.sourceSessionId ?? request.agent.id,
          ...(request.callId === undefined ? {} : { callId: request.callId }),
          ...(request.actorName === undefined ? {} : { actorName: request.actorName }),
          request,
          barDecision: Promise.withResolvers<ApprovalOutcome>(),
        }
        this.reviewQueue.set(approvalId, created)
        entry = created
        this.loadApprovalCropImage(created)
      }
      this.syncReviewQueue(screenSession, active.id)

      const onAbort = (): void => {
        const outcome = readSettledApprovalOutcome(request.signal?.reason) ?? 'cancelled'
        this.settleQueuedApproval(approvalId, outcome)
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })

      try {
        const downstream = await next()
        if (entry.settledOutcome !== undefined) return entry.settledOutcome
        if (downstream !== 'unavailable') {
          this.settleQueuedApproval(approvalId, downstream)
          return downstream
        }
        if (request.signal !== undefined && !isAborted(request.signal) && !this.isDisposed()) {
          return await entry.barDecision.promise
        }
        if (!this.isApprovalStillPending(active.spec.session, approvalId)) {
          this.settleQueuedApproval(approvalId, 'unavailable')
        }
        return 'unavailable'
      } finally {
        request.signal?.removeEventListener('abort', onAbort)
        if (request.signal !== undefined || !this.isApprovalStillPending(active.spec.session, approvalId)) {
          this.settleQueuedApproval(approvalId, entry.settledOutcome ?? 'unavailable')
        }
      }
    }, { prepend: true }))

    const questionBus = this.ctx as Context & UserQuestionsWaterfallContext
    this.cleanups.push(questionBus.on('user-questions/request', async (request, next) => {
      if (this.disposed || request.replayed === true || request.signal?.aborted === true) {
        return next()
      }
      const screenSession = this.resolveScreenSession()
      const targetSessionId = request.agent?.id ?? request.agent?.session?.id
      const active = this.findMatchingScreenSession(screenSession, targetSessionId, request.sourceSessionId)
      if (screenSession === undefined || active === undefined || active.state.kind === 'finished') {
        return next()
      }
      this.ensureSessionWorkingForReview(screenSession, active)
      const questionId = request.requestId
        ?? (request.wait?.callId !== undefined ? `question:${request.wait.callId}` : `question:${randomUUID()}`)

      const claimAbort = new AbortController()
      if (request.wait?.timed === true && request.agent !== undefined) {
        this.holdQuestionWaitClaim(request.agent, request.wait.callId, claimAbort.signal)
      }

      let entry = this.reviewQueue.get(questionId)
      if (entry === undefined || entry.kind !== 'question') {
        const sourceId = request.sourceSessionId ?? targetSessionId ?? active.spec.session
        const created: Extract<QueuedReviewEntry, { readonly kind: 'question' }> = {
          id: questionId,
          kind: 'question',
          screenSessionId: active.id,
          sessionId: active.spec.session,
          sourceSessionId: sourceId,
          ...(request.wait?.callId === undefined ? {} : { callId: request.wait.callId }),
          ...(request.actorName === undefined ? {} : { actorName: request.actorName }),
          isDelegated: sourceId !== active.spec.session,
          questions: request.questions,
          barDecision: Promise.withResolvers<QuestionAnswerBatchLike>(),
        }
        this.reviewQueue.set(questionId, created)
        entry = created
      }
      // Prevent unhandled rejection when a downstream UI answers instead of barDecision.
      void entry.barDecision.promise.catch(() => undefined)
      this.syncReviewQueue(screenSession, active.id)

      const onAbort = (): void => {
        const settled = readSettledQuestionAnswer(request.signal?.reason)
        this.settleQueuedQuestion(questionId, settled, request.signal?.reason)
      }
      request.signal?.addEventListener('abort', onAbort, { once: true })

      try {
        try {
          const downstream = await next()
          const answer = entry.settledAnswer ?? downstream
          this.settleQueuedQuestion(questionId, answer)
          return answer
        } catch (error) {
          if (entry.settledAnswer !== undefined) return entry.settledAnswer
          const settledFromReason = readSettledQuestionAnswer(request.signal?.reason)
          if (settledFromReason !== undefined) {
            this.settleQueuedQuestion(questionId, settledFromReason)
            return settledFromReason
          }
          if (errorCodeOf(error) === 'NO_PROVIDER' && !this.isDisposed() && !isAborted(request.signal)) {
            return await entry.barDecision.promise
          }
          this.settleQueuedQuestion(questionId, undefined, error)
          throw error
        }
      } finally {
        claimAbort.abort()
        request.signal?.removeEventListener('abort', onAbort)
        this.settleQueuedQuestion(questionId, entry.settledAnswer)
      }
    }, { prepend: true }))

    this.cleanups.push(rootBus.on('cua/activity', (raw) => {
      if (this.disposed || !isRecord(raw)) return
      const screenSession = this.resolveScreenSession()
      const active = typeof raw.sessionId === 'string'
        ? this.findSessionSnapshot(screenSession, raw.sessionId)
        : screenSession?.list()[0]
      if (screenSession === undefined || active === undefined || active.state.kind === 'finished') return
      if (active.state.kind === 'ready') {
        try {
          screenSession.startWorking(active.id)
        } catch (error) {
          this.ctx.logger.warn('screen host bridge: failed to transition ready session on cua/activity', error)
        }
      }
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
      const refreshed = this.findSessionSnapshot(screenSession, active.spec.session) ?? active
      const stepLabel = refreshed.state.kind === 'working' && screenSession.updateStep !== undefined ? label : undefined
      if (operation !== undefined) {
        this.updateLive(active.spec.session, ({ picture: _picture, ...live }) => ({ ...live, operation }),
          { publish: stepLabel === undefined })
      }
      // updateStep emits screen/state, which publishes the operation recorded above.
      if (stepLabel !== undefined) screenSession.updateStep?.(active.id, { label: stepLabel })
    }))

    this.cleanups.push(rootBus.on('screen/reveal', (raw) => {
      if (this.disposed || !isRecord(raw) || typeof raw.id !== 'string') return
      this.noteBarOpened()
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
      this.send({ type: 'screen.protect-windows', stepAside: raw.stepAside })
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

    this.cleanups.push(rootBus.on('settings/document-updated', () => {
      if (this.disposed) return
      this.refreshLocaleAndSpeech()
    }))

    this.cleanups.push(rootBus.on('loader/volatile-update', () => {
      if (this.disposed) return
      this.refreshLocaleAndSpeech()
    }))

    this.ensureSpeechReadinessSubscribed()
    // Settings sent before this bridge listened are lost; the listener sends them again.
    rootBus.emit('screen/shell-attached', {})
  }

  private resolveLocale(): ScreenBarLocale {
    const language = this.ctx.get('interfaceLanguage' as string) as InterfaceLanguageLike | undefined
    return language?.current() ?? this.fallbackLocale
  }

  private refreshLocaleAndSpeech(): void {
    this.ensureSpeechReadinessSubscribed()
    const nextLocale = this.resolveLocale()
    if (nextLocale === this.lastLocale) return
    this.lastLocale = nextLocale
    const screen = this.resolveScreenSession()
    if (screen === undefined) return
    for (const item of screen.list()) {
      if (item.state.kind === 'review') {
        this.syncReviewQueue(screen, item.id)
      }
    }
  }

  private ensureSpeechReadinessSubscribed(): void {
    const speech = this.resolveSpeechToText()
    if (speech === undefined || (typeof speech.snapshot !== 'function' && typeof speech.follow !== 'function')) {
      return
    }
    this.refreshSpeechReadinessOnce(speech)
    if (this.speechFollowRunning || typeof speech.follow !== 'function') return
    this.speechFollowRunning = true
    const follow = speech.follow.bind(speech)
    void (async () => {
      try {
        for await (const snapshot of follow(this.speechAbort.signal)) {
          if (this.disposed || this.speechAbort.signal.aborted) break
          this.observeSpeechSnapshot(snapshot)
        }
      } catch (_error) {
        // Service disposal or abort ends the readiness stream cleanly.
      } finally {
        this.speechFollowRunning = false
      }
    })()
  }

  private refreshSpeechReadinessOnce(speech: ScreenBarSpeechServiceFacade): void {
    if (typeof speech.snapshot !== 'function') return
    const snapshot = speech.snapshot()
    this.observeSpeechSnapshot(snapshot)
  }

  /**
   * Apply the readiness of the streaming provider chosen from a speech snapshot.
   * @param snapshot - providers and the selected provider id reported by the speech service.
   */
  private observeSpeechSnapshot(snapshot: {
    readonly providers: readonly ScreenBarSpeechProviderSnapshot[]
    readonly selection: { readonly providerId: string }
  }): void {
    const selected = this.selectStreamingProviderFromSnapshot(snapshot.providers, snapshot.selection.providerId)
    const meta: ScreenBarSpeechProviderMeta | undefined = selected === undefined
      ? undefined
      : { id: selected.id, name: selected.name, location: selected.location }
    this.applySpeechObservation(selected?.id, mapProviderToReadiness(selected), meta)
  }

  private selectStreamingProviderFromSnapshot(
    providers: readonly ScreenBarSpeechProviderSnapshot[],
    defaultProviderId: string,
  ): ScreenBarSpeechProviderSnapshot | undefined {
    if (this.speechProviderId !== undefined) {
      return providers.find(provider => provider.id === this.speechProviderId && provider.streaming !== false)
    }
    return providers.find(provider => provider.id === defaultProviderId && provider.streaming === true)
      ?? providers.find(provider => provider.streaming === true)
  }

  private applySpeechObservation(
    providerId: string | undefined,
    readiness: ScreenBarVoiceReadinessEvent,
    provider: ScreenBarSpeechProviderMeta | undefined,
  ): void {
    this.resolvedStreamingProviderId = providerId
    if (readiness.phase !== 'standby') {
      this.standbyPreparedFor = undefined
    }
    const providerChanged = provider !== undefined && (
      this.voiceProvider?.id !== provider.id
      || this.voiceProvider.name !== provider.name
      || this.voiceProvider.location !== provider.location
    )
    if (provider !== undefined) {
      this.voiceProvider = provider
    } else if (readiness.phase === 'unavailable') {
      this.voiceProvider = undefined
    }
    if (providerChanged) {
      this.send({ type: 'screen.voice', event: { kind: 'provider', provider } })
    }
    if (!readinessEquals(this.speechReadiness, readiness)) {
      this.speechReadiness = readiness
      this.send({ type: 'screen.voice', event: readiness })
    }
    if (this.barOpen && readiness.phase === 'standby' && providerId !== undefined) {
      this.autoPrepareStandbySpeech(providerId)
    }
  }

  private noteBarOpened(): void {
    this.barOpen = true
    this.ensureSpeechReadinessSubscribed()
    if (this.speechReadiness?.phase === 'standby' && this.resolvedStreamingProviderId !== undefined) {
      this.autoPrepareStandbySpeech(this.resolvedStreamingProviderId)
    }
  }

  private autoPrepareStandbySpeech(providerId: string): void {
    if (this.standbyPreparedFor === providerId) return
    const speech = this.resolveSpeechToText()
    if (speech?.prepare === undefined) return
    this.standbyPreparedFor = providerId
    try {
      speech.prepare(providerId)
    } catch (error) {
      this.ctx.logger.warn('screen host bridge: standby speech load failed', error)
    }
  }

  private async syncTurnStarted(sessionId: string): Promise<void> {
    if (this.disposed || !this.activeTurns.has(sessionId)) return
    const screen = this.resolveScreenSession()
    if (screen === undefined) return
    const active = this.findSessionSnapshot(screen, sessionId)
    if (active === undefined || this.closingSessionIds.has(active.id)) return
    if (active.state.kind === 'ready' || active.state.kind === 'teaching') {
      try {
        screen.setHidden(active.id, false)
        screen.startWorking(active.id)
      } catch (error) {
        this.ctx.logger.warn('screen host bridge: failed starting screen session on turn/start', error)
      }
      return
    }
    if (active.state.kind === 'finished') {
      const reopened = await this.openOrReuseSession(screen, sessionId)
      if (reopened === undefined || this.isDisposed() || !this.activeTurns.has(sessionId)) return
      if (reopened.state.kind === 'ready' || reopened.state.kind === 'teaching') {
        try {
          screen.setHidden(reopened.id, false)
          screen.startWorking(reopened.id)
        } catch (error) {
          this.ctx.logger.warn('screen host bridge: failed restarting finished screen session on turn/start', error)
        }
      }
    }
  }

  /** Session whose bar shows the words of this one: its own bar, or the bar of the helper it sent to the screen. */
  private replyTarget(sessionId: string): string | undefined {
    if (this.showsReplies(sessionId)) return sessionId
    const helper = this.helperByParent.get(sessionId)
    return helper !== undefined && this.showsReplies(helper) ? helper : undefined
  }

  /** Whether a bar belongs to this work Session. An answer that ends after the bar finished still reaches it. */
  private showsReplies(sessionId: string): boolean {
    const active = this.findSessionSnapshot(this.resolveScreenSession(), sessionId)
    return active !== undefined && active.state.kind !== 'idle' && !this.closingSessionIds.has(active.id)
  }

  private findSessionSnapshot(
    screenSession: ScreenSessionServiceLike | undefined,
    sessionId: string | undefined,
  ): ScreenSessionSnapshotLike | undefined {
    if (screenSession === undefined || sessionId === undefined) return undefined
    return screenSession.findBySession?.(sessionId)
      ?? screenSession.list().find(item => item.spec.session === sessionId)
  }

  private findMatchingScreenSession(
    screenSession: ScreenSessionServiceLike | undefined,
    targetSessionId: string | undefined,
    sourceSessionId: string | undefined,
  ): ScreenSessionSnapshotLike | undefined {
    if (screenSession === undefined) return undefined
    return this.findSessionSnapshot(screenSession, targetSessionId)
      ?? this.findSessionSnapshot(screenSession, sourceSessionId)
  }

  private ensureSessionWorkingForReview(
    screenSession: ScreenSessionServiceLike,
    active: ScreenSessionSnapshotLike,
  ): void {
    if (active.state.kind === 'ready' || active.state.kind === 'teaching') {
      try {
        screenSession.startWorking(active.id)
      } catch (error) {
        this.ctx.logger.warn('screen host bridge: failed entering working before review', error)
      }
    }
  }

  private holdQuestionWaitClaim(agent: unknown, callId: string, signal: AbortSignal): void {
    const userQuestions = this.resolveUserQuestions()
    if (typeof userQuestions?.attachWait !== 'function') return
    const attachWait = userQuestions.attachWait.bind(userQuestions)
    void (async () => {
      try {
        for await (const _snapshot of attachWait(agent, callId, signal)) {
          if (signal.aborted || this.disposed) break
        }
      } catch (_error) {
        // Abort or call completion releases the bar's timed-wait claim cleanly.
      }
    })()
  }

  private loadApprovalCropImage(entry: Extract<QueuedReviewEntry, { readonly kind: 'approval' }>): void {
    const attachmentId = entry.request.computerAct?.cropAttachmentId
    if (typeof attachmentId !== 'string' || attachmentId.trim().length === 0) return
    const store = this.ctx.get('attachments' as string) as Partial<StepPictureStore> | undefined
    if (store?.findImage === undefined || store.readImageRequest === undefined) return
    const { findImage, readImageRequest } = store
    void findImage.call(store, attachmentId).then(found => readImageRequest.call(store, found.ref, REVIEW_CROP_PICTURE)).then((image) => {
      if (this.disposed || this.reviewQueue.get(entry.id) !== entry) return
      entry.cropImageUrl = `data:${image.mediaType};base64,${Buffer.from(image.data).toString('base64')}`
      const screen = this.resolveScreenSession()
      if (screen !== undefined) this.syncReviewQueue(screen, entry.screenSessionId)
    }).catch((error: unknown) => {
      this.ctx.logger.warn('screen host bridge: review crop picture unavailable', error)
    })
  }

  private queueForScreenSession(screenSessionId: string): QueuedReviewEntry[] {
    const items: QueuedReviewEntry[] = []
    for (const entry of this.reviewQueue.values()) {
      if (entry.screenSessionId === screenSessionId) items.push(entry)
    }
    return items
  }

  private buildCardForEntry(
    entry: QueuedReviewEntry,
    index: number,
    total: number,
  ): ScreenBarReviewCardData {
    const locale = this.resolveLocale()
    this.lastLocale = locale
    const queue = { index, total }
    if (entry.kind === 'approval') {
      const toolArgs = entry.callId !== undefined
        ? (this.toolCallsByKey.get(`${entry.sourceSessionId}:${entry.callId}`)?.args
          ?? this.toolCallsByKey.get(`${entry.sessionId}:${entry.callId}`)?.args)
        : undefined
      return buildApprovalReviewCard({
        id: entry.id,
        request: entry.request,
        locale,
        queue,
        ...(toolArgs === undefined ? {} : { toolArgs }),
        ...(entry.cropImageUrl === undefined ? {} : { cropImageUrl: entry.cropImageUrl }),
      })
    }
    return buildQuestionReviewCard({
      id: entry.id,
      questions: entry.questions,
      locale,
      queue,
      ...(entry.actorName === undefined ? {} : { actorName: entry.actorName }),
      isDelegated: entry.isDelegated,
    })
  }

  private rebuildActiveReviewCard(approvalId: string): void {
    const entry = this.reviewQueue.get(approvalId)
    if (entry === undefined) {
      this.review = undefined
      return
    }
    const items = this.queueForScreenSession(entry.screenSessionId)
    const idx = items.findIndex(item => item.id === approvalId)
    this.review = this.buildCardForEntry(entry, idx >= 0 ? idx + 1 : 1, Math.max(1, items.length))
  }

  private syncReviewQueue(
    screenSession: ScreenSessionServiceLike,
    screenSessionId: string,
    settled?: { readonly id: string; readonly outcome: ApprovalOutcome },
  ): void {
    if (this.disposed) return
    const current = screenSession.list().find(item => item.id === screenSessionId)
    if (current === undefined || current.state.kind === 'finished') {
      this.review = undefined
      return
    }
    const queue = this.queueForScreenSession(screenSessionId)
    const head = queue[0]
    if (head === undefined) {
      this.review = undefined
      if (current.state.kind === 'review') {
        const activeApproval = typeof current.state.approval === 'string'
          ? current.state.approval
          : settled?.id
        const outcome = settled?.outcome ?? 'allowed-once'
        if (activeApproval !== undefined && screenSession.resolveReview !== undefined) {
          try {
            screenSession.resolveReview(
              current.id,
              activeApproval,
              outcome,
              outcome === 'cancelled' ? { handControlToPerson: true } : undefined,
            )
          } catch (error) {
            this.ctx.logger.warn('screen host bridge: failed to resolve review state', error)
          }
        }
      }
      const after = screenSession.list().find(item => item.id === screenSessionId)
      if (after !== undefined) {
        this.publishState({
          sessionId: after.spec.session,
          state: after.state,
          hidden: after.hidden,
          stopHint: after.stopHint === true,
        })
        if (settled?.outcome === 'allowed-once' && after.state.kind === 'paused') {
          this.report('paused-after-approval')
        }
      }
      return
    }

    this.review = this.buildCardForEntry(head, 1, queue.length)
    if (current.state.kind !== 'review' || current.state.approval !== head.id) {
      if (screenSession.enterReview !== undefined
        && (current.state.kind === 'working' || current.state.kind === 'paused' || current.state.kind === 'review')) {
        try {
          screenSession.enterReview(current.id, head.id)
        } catch (error) {
          this.ctx.logger.warn('screen host bridge: failed to enter review state', error)
        }
      }
    }
    screenSession.setHidden(current.id, false)
    this.noteBarOpened()
    this.send({
      type: 'screen.state',
      sessionId: current.spec.session,
      state: { kind: 'review', approval: head.id, review: this.review },
      barVisible: true,
      orbMode: false,
      agentName: head.actorName ?? this.defaultAgentName,
    })
  }

  private isApprovalStillPending(sessionId: string, approvalId: string): boolean {
    const service = this.resolveApproval()
    if (service === undefined) return false
    return service.listPending(sessionId).some(item => item.requestId === approvalId)
  }

  private settleQueuedApproval(approvalId: string, outcome: ApprovalOutcome): void {
    const entry = this.reviewQueue.get(approvalId)
    if (entry === undefined || entry.kind !== 'approval') return
    entry.settledOutcome = outcome
    this.reviewQueue.delete(approvalId)
    if (outcome === 'allowed-once') {
      this.postApprovalBySession.set(entry.sessionId, {
        at: Date.now(),
        ...(entry.callId === undefined ? {} : { callId: entry.callId }),
      })
    }
    entry.barDecision.resolve(outcome)
    const screen = this.resolveScreenSession()
    if (screen !== undefined) {
      this.syncReviewQueue(screen, entry.screenSessionId, { id: approvalId, outcome })
    }
  }

  private settleQueuedQuestion(
    questionId: string,
    answer: QuestionAnswerBatchLike | undefined,
    rejection?: unknown,
  ): void {
    const entry = this.reviewQueue.get(questionId)
    if (entry === undefined || entry.kind !== 'question') return
    this.reviewQueue.delete(questionId)
    if (answer !== undefined) {
      entry.settledAnswer = answer
      entry.barDecision.resolve(answer)
    } else {
      entry.barDecision.reject(
        rejection instanceof Error
          ? rejection
          : Object.assign(new Error('Question closed without an answer'), { code: 'NO_PROVIDER' }),
      )
    }
    const outcome: ApprovalOutcome = answer !== undefined ? 'allowed-once' : 'rejected'
    if (answer !== undefined) {
      this.postApprovalBySession.set(entry.sessionId, {
        at: Date.now(),
        ...(entry.callId === undefined ? {} : { callId: entry.callId }),
      })
    }
    const screen = this.resolveScreenSession()
    if (screen !== undefined) {
      this.syncReviewQueue(screen, entry.screenSessionId, { id: questionId, outcome })
    }
  }

  private clearSessionReviews(screenSessionId: string, sessionId: string): void {
    for (const entry of [...this.reviewQueue.values()]) {
      if (entry.screenSessionId !== screenSessionId && entry.sessionId !== sessionId) continue
      this.reviewQueue.delete(entry.id)
      if (entry.kind === 'approval') {
        entry.barDecision.resolve('unavailable')
      } else {
        entry.barDecision.reject(Object.assign(new Error('Turn ended before question was answered'), { code: 'NO_PROVIDER' }))
      }
    }
    if (this.review !== undefined && !this.reviewQueue.has(this.review.id)) {
      this.review = undefined
    }
  }

  private inspectPostApprovalToolResult(
    sessionId: string,
    toolCallId: string | undefined,
    data: Record<string, unknown>,
    message: Record<string, unknown>,
  ): void {
    const watch = this.postApprovalBySession.get(sessionId)
    if (watch === undefined) return
    if (Date.now() - watch.at > POST_APPROVAL_WATCH_MS) {
      this.postApprovalBySession.delete(sessionId)
      return
    }
    if (watch.callId !== undefined && toolCallId !== undefined && watch.callId !== toolCallId) return
    this.postApprovalBySession.delete(sessionId)
    const outcome = extractToolResultError(data, message)
    if (!outcome.isError) return
    if (outcome.targetChanged) {
      this.report('target-changed', undefined, outcome.detail)
      return
    }
    this.report('dispatch-failed', undefined, outcome.detail)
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
        this.noteBarOpened()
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
        if (!nextHidden) this.noteBarOpened()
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

    if (action === 'prepareSpeech') {
      this.handlePrepareSpeech()
      return
    }
    if (action === 'cancelSpeechPreparation') {
      await this.handleCancelSpeechPreparation()
      return
    }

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
        this.noteBarOpened()
        const requestedSession = typeof command.sessionId === 'string' ? command.sessionId : undefined
        const target = await this.openOrReuseSession(screenSession, requestedSession)
        if (target !== undefined) {
          screenSession.setHidden(target.id, false)
          if (target.state.kind === 'review') {
            this.syncReviewQueue(screenSession, target.id)
          } else {
            this.send({
              type: 'screen.state',
              sessionId: target.spec.session,
              state: target.state,
              barVisible: true,
              orbMode: false,
              agentName: this.defaultAgentName,
            })
          }
        }
        return
      }
      case 'hide': {
        if (active === undefined) return
        if (active.state.kind === 'ready' || active.state.kind === 'finished') {
          this.barOpen = false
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
            barVisible: ORB_KINDS.has(active.state.kind) || active.state.kind === 'review',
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
        this.noteBarOpened()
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
          const headId = active.state.approval
          const entry = this.reviewQueue.get(headId)
          if (entry?.kind === 'question') {
            this.settleQueuedQuestion(
              headId,
              undefined,
              Object.assign(new Error('Person took over screen control'), { code: 'HAND_CONTROL_TO_PERSON' }),
            )
            try {
              screenSession.pin(active.id, true)
            } catch (_error) {
              // ScreenSession already transitioned when resolveReview handed control to person.
            }
            return
          }
          this.decideApproval(screenSession, headId, 'cancelled')
          return
        }
        screenSession.pin(active.id, command.pinned)
        return
      }
      case 'continueNow': {
        if (active === undefined) return
        if (active.state.kind === 'paused') {
          screenSession.pin(active.id, false)
        }
        return
      }
      case 'askAgain': {
        await this.handleAskAgain(active)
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
        this.clearSessionReviews(active.id, active.spec.session)
        if (active.state.kind !== 'ready' && active.state.kind !== 'finished') this.cancelTurn(active)
        // A hidden running bar stops like a shown one: its result stays until the person closes it.
        if (active.state.kind === 'ready') {
          this.barOpen = false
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
        this.noteBarOpened()
        await this.openOrReuseSession(screenSession, undefined)
        return
      }
      case 'approve':
      case 'deny': {
        if (typeof command.approvalId !== 'string' || command.approvalId.length === 0) return
        const scope: ScreenBarReviewScope | undefined = command.scope === 'once'
          || command.scope === 'session'
          || command.scope === 'always'
          ? command.scope
          : undefined
        this.decideApproval(
          screenSession,
          command.approvalId,
          action === 'approve' ? 'allowed-once' : 'rejected',
          scope,
        )
        return
      }
      case 'answerQuestion': {
        if (typeof command.questionId !== 'string' || command.questionId.length === 0 || !Array.isArray(command.answers)) {
          return
        }
        const answers: ScreenBarQuestionItemAnswer[] = []
        for (const item of command.answers) {
          if (!isRecord(item) || typeof item.id !== 'string' || !Array.isArray(item.selected)) return
          if (!item.selected.every((s): s is string => typeof s === 'string')) return
          if (item.custom !== undefined && typeof item.custom !== 'string') return
          answers.push({
            id: item.id,
            selected: item.selected,
            ...(item.custom === undefined ? {} : { custom: item.custom }),
          })
        }
        this.decideQuestion(screenSession, command.questionId, { answers })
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

  private handlePrepareSpeech(): void {
    const speech = this.resolveSpeechToText()
    this.ensureSpeechReadinessSubscribed()
    if (speech === undefined || this.resolvedStreamingProviderId === undefined || typeof speech.prepare !== 'function') {
      this.applySpeechObservation(undefined, { kind: 'readiness', phase: 'unavailable' }, undefined)
      return
    }
    try {
      speech.prepare(this.resolvedStreamingProviderId)
      this.refreshSpeechReadinessOnce(speech)
    } catch (error) {
      this.applySpeechObservation(
        this.resolvedStreamingProviderId,
        {
          kind: 'readiness',
          phase: 'failed',
          message: error instanceof Error ? error.message : String(error),
        },
        this.voiceProvider,
      )
    }
  }

  private async handleCancelSpeechPreparation(): Promise<void> {
    const speech = this.resolveSpeechToText()
    if (speech === undefined || this.resolvedStreamingProviderId === undefined || typeof speech.cancelPreparation !== 'function') {
      return
    }
    try {
      await speech.cancelPreparation(this.resolvedStreamingProviderId)
      this.refreshSpeechReadinessOnce(speech)
    } catch (error) {
      this.ctx.logger.warn('screen host bridge: failed cancelling speech preparation', error)
    }
  }

  private async handleAskAgain(active: ScreenSessionSnapshotLike | undefined): Promise<void> {
    await this.handleCommand({
      action: 'send',
      text: translateHostReview(this.resolveLocale(), 'host.askAgainPrompt'),
      ...(active === undefined ? {} : { sessionId: active.spec.session }),
    })
  }

  private handleAudioBase64(dataBase64: string): void {
    const speech = this.resolveSpeechToText()
    if (speech === undefined) {
      this.report('speech-stream-unavailable')
      return
    }
    this.ensureSpeechReadinessSubscribed()
    const effectiveProviderId = this.speechProviderId ?? this.resolvedStreamingProviderId
    if (this.voiceBridge === undefined) {
      this.voiceBridge = new ScreenVoiceStreamBridge({
        speechToText: speech,
        ...(effectiveProviderId === undefined ? {} : { providerId: effectiveProviderId }),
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
    if (closing !== undefined) {
      this.liveBySession.delete(closing.spec.session)
      this.clearSessionReviews(closing.id, closing.spec.session)
    }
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
    this.ownedSession = (preferredSessionId === undefined || preferredSessionId === this.ownedSession)
      && (existing === undefined || session === this.ownedSession)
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

  /**
   * Find the queued review a person's decision refers to, reporting `review-unavailable` when it cannot be decided.
   * When no queued review of this kind has the id, the first screen session in review is synced again.
   * @param screenSession - service listing the screen sessions.
   * @param id - approval or question request id.
   * @param kind - kind of review being decided.
   * @returns the queued entry, or `undefined` when a failure was reported.
   */
  private takeDecidableReview<Kind extends QueuedReviewEntry['kind']>(
    screenSession: ScreenSessionServiceLike,
    id: string,
    kind: Kind,
  ): Extract<QueuedReviewEntry, { readonly kind: Kind }> | undefined {
    const entry = this.reviewQueue.get(id)
    if (entry === undefined || !isReviewOfKind(entry, kind)) {
      const fallbackActive = screenSession.list()[0]
      if (fallbackActive?.state.kind === 'review') {
        this.syncReviewQueue(screenSession, fallbackActive.id)
      }
      this.report('review-unavailable')
      return undefined
    }
    const active = screenSession.list().find(item => item.id === entry.screenSessionId)
    if (active === undefined || active.state.kind !== 'review' || active.state.approval !== id) {
      this.report('review-unavailable')
      return undefined
    }
    return entry
  }

  private decideApproval(
    screenSession: ScreenSessionServiceLike,
    id: string,
    outcome: 'allowed-once' | 'rejected' | 'cancelled',
    scope?: ScreenBarReviewScope,
  ): void {
    const entry = this.takeDecidableReview(screenSession, id, 'approval')
    if (entry === undefined) return
    const service = this.resolveApproval()
    const live = service?.listPending(entry.sessionId).find(item => item.requestId === id)
      ?? service?.listPending(entry.sourceSessionId).find(item => item.requestId === id)
    if (live === undefined || service === undefined) {
      this.settleQueuedApproval(id, 'unavailable')
      this.report('review-unavailable')
      return
    }
    const origin: ApprovalDecisionOriginLike = {
      source: 'inline',
      ...(scope === undefined ? {} : { scope }),
    }
    const resolved = service.resolvePending(live.requestId, outcome, origin, scope)
    if (!resolved) {
      if (!this.isApprovalStillPending(entry.sessionId, id)) {
        this.settleQueuedApproval(id, 'unavailable')
      }
      this.report('review-unavailable')
      return
    }
    this.settleQueuedApproval(id, outcome)
  }

  private decideQuestion(
    screenSession: ScreenSessionServiceLike,
    questionId: string,
    answer: QuestionAnswerBatchLike,
  ): void {
    const entry = this.takeDecidableReview(screenSession, questionId, 'question')
    if (entry === undefined) return
    const userQuestions = this.resolveUserQuestions()
    if (typeof userQuestions?.resolvePending === 'function') {
      try {
        const resolved = userQuestions.resolvePending(questionId, answer)
        if (!resolved) {
          const stillPending = userQuestions.listPending?.(entry.sessionId).some(item => item.requestId === questionId) === true
          if (!stillPending) this.settleQueuedQuestion(questionId, undefined)
          this.report('review-unavailable')
          return
        }
      } catch (_error) {
        this.report('review-unavailable')
        return
      }
    }
    this.settleQueuedQuestion(questionId, answer)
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
      barVisible: collapsed || (!hidden && kind !== 'idle') || RUNNING_KINDS.has(kind),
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
    const active = this.findSessionSnapshot(this.resolveScreenSession(), sessionId)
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
      || this.findSessionSnapshot(this.resolveScreenSession(), sessionId) === undefined) return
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
    let payload: unknown = message
    if (isRecord(payload) && payload.type === 'screen.state') {
      let stateMessage: Record<string, unknown> = payload
      if (this.review !== undefined && isRecord(stateMessage.state)
        && stateMessage.state.kind === 'review' && stateMessage.state.approval === this.review.id) {
        stateMessage = { ...stateMessage, state: { ...stateMessage.state, review: this.review } }
      }
      if (typeof stateMessage.sessionId === 'string') {
        const live = this.liveBySession.get(stateMessage.sessionId)
        if (live !== undefined) stateMessage = { ...stateMessage, live }
      }
      if (this.voiceProvider !== undefined && stateMessage.voiceProvider === undefined) {
        stateMessage = { ...stateMessage, voiceProvider: this.voiceProvider }
      }
      if (this.speechReadiness !== undefined && stateMessage.speechReadiness === undefined) {
        stateMessage = { ...stateMessage, speechReadiness: this.speechReadiness }
      }
      payload = stateMessage
    }
    this.channel.send(payload, (error) => {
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

  /** Read the flag now: the bridge can be disposed while an answer is awaited. */
  private isDisposed(): boolean {
    return this.disposed
  }

  private resolveUserQuestions(): UserQuestionsServiceLike | undefined {
    const candidate: unknown = this.ctx.get('userQuestions' as string)
    return typeof candidate === 'object' && candidate !== null ? candidate : undefined
  }
}
