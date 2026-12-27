/**
 * Pure event-log derivation and reactive per-session tracker for CU-16 computer control states:
 * active human takeover (`computer/takeover`), unverified-input stop notices (`screen/closed` and
 * structured tool errors), and desktop screen-session availability.
 * @module @moonweaveai/orsus-client-ui-chat/client/chat/computer-control-state
 */

import type { SessionBinding } from '@moonweaveai/orsus-api-session-controller/client'
import { createSnapshotStore, type ObservableSnapshot } from '@moonweaveai/orsus-client-store'

/** DOM event dispatched when the user clicks "Do it on my screen" or "Take over". */
export const CHAT_SCREEN_OPEN_EVENT = 'orsus:screen-session:open' as const

/** DOM event observed to reflect whether a screen-control session is currently active. */
export const CHAT_SCREEN_STATE_EVENT = 'orsus:screen-session:state' as const

/** DOM event dispatched when the user clicks "Hand back" on the takeover composer bar. */
export const COMPUTER_TAKEOVER_HAND_BACK_EVENT = 'orsus:computer-takeover:hand-back' as const

/** DOM event dispatched when the user toggles "Stay paused" on the takeover composer bar. */
export const COMPUTER_TAKEOVER_STAY_PAUSED_EVENT = 'orsus:computer-takeover:stay-paused' as const

/** Reason why a screen/computer run stopped due to unverified input. */
export type UnverifiedInputStopReason =
  | 'secureField'
  | 'targetDrifted'
  | 'elevationBlocked'
  | 'generic'

/** Active human-control state derived from `computer/takeover` Session events. */
export interface ComputerTakeoverState {
  readonly takeoverId: string
  readonly target: 'host' | 'environment' | 'tab'
  readonly reason: 'mouse' | 'keyboard' | 'manual' | 'signin'
  readonly startedAt: number
  readonly surface?: string | undefined
  readonly environmentId?: string | undefined
  /** Whether the person explicitly asked to stay paused until manual hand-back. */
  readonly pinned: boolean
  /** Progress of giving control back from the chat; absent before the person asks. */
  readonly handBack?: 'pending' | 'failed' | undefined
}

/** In-place stop notice derived when screen/computer input verification fails. */
export interface UnverifiedInputStopNoticeState {
  readonly id: string
  readonly reason: UnverifiedInputStopReason
  /** Optional raw persisted detail text (for example `screen/closed.unverifiedInputNotice`). */
  readonly detail?: string | undefined
  readonly screenSessionId?: string | undefined
  readonly time: number
}

/** Desktop screen-session availability and active state for the composer toolbar button. */
export interface ScreenComposerView {
  readonly available: boolean
  readonly active: boolean
}

/** Minimal durable Session event record inspected by pure computer-control reducers. */
export interface ComputerControlEventRecord {
  readonly type: string
  readonly seq?: number | undefined
  readonly time?: number | undefined
  readonly data?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function readTakeoverTarget(value: unknown): ComputerTakeoverState['target'] {
  if (value === 'environment' || value === 'tab') return value
  return 'host'
}

function readTakeoverReason(value: unknown): ComputerTakeoverState['reason'] {
  if (value === 'mouse' || value === 'keyboard' || value === 'signin') return value
  return 'manual'
}

/**
 * Classify an unverified-input stop reason from structured error codes, stop reasons, or persisted notice text.
 * @param code - Structured error or stop-reason code, when recorded.
 * @param detail - Optional persisted notice or error message text.
 * @returns Classified stop reason for localized guidance.
 */
export function classifyUnverifiedStopReason(
  code?: string,
  detail?: string,
): UnverifiedInputStopReason {
  const haystack = `${code ?? ''} ${detail ?? ''}`.toLowerCase()
  if (
    haystack.includes('secure_field')
    || haystack.includes('secure_input')
    || haystack.includes('secure field')
    || haystack.includes('password')
    || haystack.includes('keychain')
  ) {
    return 'secureField'
  }
  if (
    haystack.includes('elevation')
    || haystack.includes('uac')
    || haystack.includes('privilege')
    || haystack.includes('admin prompt')
    || haystack.includes('authorization dialog')
  ) {
    return 'elevationBlocked'
  }
  if (
    haystack.includes('drift')
    || haystack.includes('target_moved')
    || haystack.includes('target moved')
    || haystack.includes('stale_target')
    || haystack.includes('changed before')
  ) {
    return 'targetDrifted'
  }
  return 'generic'
}

const UNVERIFIED_ERROR_CODES = new Set([
  'SECURE_FIELD_REFUSED',
  'SECURE_INPUT_REFUSED',
  'TARGET_DRIFTED',
  'TARGET_MOVED',
  'ELEVATION_BLOCKED',
  'OS_ELEVATION_BLOCKED',
  'INPUT_UNVERIFIED',
  'UNVERIFIED_INPUT',
  'INPUT_VERIFICATION_FAILED',
])

const UNVERIFIED_STOP_REASONS = new Set([
  'unverified_input',
  'input_unverified',
  'secure_field',
  'secure_field_refused',
  'target_drifted',
  'elevation_blocked',
])

/**
 * Derive the current active human-takeover state from a chronological sequence of Session events.
 * Accepts both `'active'` and `'started'` phases and clears on `'returned'` or `'screen/closed'`.
 * @param events - Chronological durable Session events.
 * @returns Active takeover state, or `null` when the person is not currently holding control.
 */
export function deriveTakeoverState(
  events: readonly ComputerControlEventRecord[],
): ComputerTakeoverState | null {
  let active: ComputerTakeoverState | null = null
  for (const event of events) {
    if (event.type === 'computer/takeover') {
      if (!isRecord(event.data)) continue
      const phase = readString(event.data['phase'])
      if (phase === 'active' || phase === 'started') {
        const takeoverId = readString(event.data['takeoverId']) ?? `takeover-${event.seq ?? event.time ?? 0}`
        const startedAt = typeof event.data['startedAt'] === 'number' && Number.isFinite(event.data['startedAt'])
          ? event.data['startedAt']
          : (event.time ?? 0)
        const surface = readString(event.data['surface'])
        const environmentId = readString(event.data['environmentId'])
        active = {
          takeoverId,
          target: readTakeoverTarget(event.data['target']),
          reason: readTakeoverReason(event.data['reason']),
          startedAt,
          ...(surface === undefined ? {} : { surface }),
          ...(environmentId === undefined ? {} : { environmentId }),
          pinned: event.data['pinned'] === true,
        }
      } else if (phase === 'returned') {
        active = null
      }
      continue
    }
    if (event.type === 'screen/closed' && active?.target === 'host') {
      active = null
    }
  }
  return active
}

/**
 * Derive an actionable in-place unverified-input stop notice from chronological Session events.
 * Clears automatically when a newer `turn/start` or `user/message` begins.
 * @param events - Chronological durable Session events.
 * @returns Active unverified-input stop notice, or `null` when none applies.
 */
export function deriveUnverifiedStopNotice(
  events: readonly ComputerControlEventRecord[],
): UnverifiedInputStopNoticeState | null {
  let notice: UnverifiedInputStopNoticeState | null = null
  for (let index = 0; index < events.length; index++) {
    const event = events[index]
    if (event === undefined) continue
    if (event.type === 'turn/start' || event.type === 'user/message') {
      notice = null
      continue
    }
    if (event.type === 'screen/closed' && isRecord(event.data)) {
      const stopReason = readString(event.data['stopReason'])
      const rawNotice = readString(event.data['unverifiedInputNotice'])
      const matchesStopReason = stopReason !== undefined && UNVERIFIED_STOP_REASONS.has(stopReason.toLowerCase())
      if (rawNotice !== undefined || matchesStopReason) {
        const screenSessionId = readString(event.data['screenSessionId'])
        notice = {
          id: `screen-closed:${screenSessionId ?? event.seq ?? index}`,
          reason: classifyUnverifiedStopReason(stopReason, rawNotice),
          ...(rawNotice === undefined ? {} : { detail: rawNotice }),
          ...(screenSessionId === undefined ? {} : { screenSessionId }),
          time: event.time ?? 0,
        }
      }
      continue
    }
    if (event.type === 'tool/result' && isRecord(event.data) && event.data['isError'] === true) {
      const error = isRecord(event.data['error']) ? event.data['error'] : undefined
      const meta = isRecord(event.data['meta']) ? event.data['meta'] : undefined
      const errorCode = readString(error?.['code'])
      const metaReason = readString(meta?.['unverifiedInputReason'])
      const matched = (errorCode !== undefined && UNVERIFIED_ERROR_CODES.has(errorCode.toUpperCase()))
        || metaReason !== undefined
      if (matched) {
        const callId = readString(event.data['callId']) ?? `tool-${event.seq ?? index}`
        const detail = readString(meta?.['unverifiedInputNotice']) ?? readString(error?.['message'])
        notice = {
          id: `tool-error:${callId}`,
          reason: classifyUnverifiedStopReason(metaReason ?? errorCode, detail),
          ...(detail === undefined ? {} : { detail }),
          time: event.time ?? 0,
        }
      }
    }
  }
  return notice
}

/** Reactive per-session controller combining event-log derivation with user overrides (stay paused, dismiss). */
export interface ComputerControlSessionTracker {
  /** Current human-takeover state for this Session. */
  readonly takeover: ObservableSnapshot<ComputerTakeoverState | null>
  /** Current unverified-input stop notice for this Session. */
  readonly unverifiedNotice: ObservableSnapshot<UnverifiedInputStopNoticeState | null>
  /** Optimistically toggle "Stay paused" on the active takeover state. */
  setPinned(pinned: boolean): void
  /** Record that giving back is running or has failed; the strip stays until it succeeds. */
  setHandBack(progress: 'pending' | 'failed', takeoverId?: string): void
  /**
   * Remove the takeover once giving back has succeeded.
   * @param takeoverId - takeover that was given back; a newer one stays.
   */
  clearTakeover(takeoverId: string): void
  /** Dismiss the currently displayed unverified-input stop notice until a newer one arrives. */
  dismissNotice(): void
  /** Tear down event-source subscriptions. */
  dispose(): void
}

function sameTakeover(a: ComputerTakeoverState | null, b: ComputerTakeoverState | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return a.takeoverId === b.takeoverId
    && a.target === b.target
    && a.reason === b.reason
    && a.startedAt === b.startedAt
    && a.surface === b.surface
    && a.environmentId === b.environmentId
    && a.pinned === b.pinned
    && a.handBack === b.handBack
}

function sameNotice(
  a: UnverifiedInputStopNoticeState | null,
  b: UnverifiedInputStopNoticeState | null,
): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return a.id === b.id && a.reason === b.reason && a.detail === b.detail && a.time === b.time
}

/**
 * Subscribe to a Session binding's event source and maintain reactive takeover and unverified-stop snapshots.
 * @param binding - Active Session binding.
 * @returns Session-scoped computer control tracker.
 */
export function createComputerControlTracker(binding: SessionBinding): ComputerControlSessionTracker {
  const takeoverStore = createSnapshotStore<ComputerTakeoverState | null>(null)
  const noticeStore = createSnapshotStore<UnverifiedInputStopNoticeState | null>(null)
  let dismissedNoticeId: string | null = null
  let clearedTakeoverId: string | null = null
  let pinnedOverride: { readonly takeoverId: string; readonly pinned: boolean } | null = null
  let handBack: { readonly takeoverId: string; readonly progress: 'pending' | 'failed' } | null = null

  const sync = (): void => {
    const entries = binding.eventSource.getSnapshot().entries
    const durable: ComputerControlEventRecord[] = []
    for (const entry of entries) {
      if (entry.type === 'event') durable.push(entry.event)
    }

    const derivedTakeover = deriveTakeoverState(durable)
    let nextTakeover = derivedTakeover
    if (nextTakeover !== null && nextTakeover.takeoverId === clearedTakeoverId) {
      nextTakeover = null
    } else if (nextTakeover !== null && pinnedOverride?.takeoverId === nextTakeover.takeoverId) {
      nextTakeover = { ...nextTakeover, pinned: pinnedOverride.pinned }
    } else if (nextTakeover === null) {
      clearedTakeoverId = null
      pinnedOverride = null
      handBack = null
    }
    if (nextTakeover !== null && handBack?.takeoverId === nextTakeover.takeoverId) {
      nextTakeover = { ...nextTakeover, handBack: handBack.progress }
    }
    if (!sameTakeover(takeoverStore.getSnapshot(), nextTakeover)) {
      takeoverStore.set(nextTakeover)
    }

    const derivedNotice = deriveUnverifiedStopNotice(durable)
    const nextNotice = derivedNotice !== null && derivedNotice.id === dismissedNoticeId ? null : derivedNotice
    if (!sameNotice(noticeStore.getSnapshot(), nextNotice)) {
      noticeStore.set(nextNotice)
    }
  }

  sync()
  const stop = binding.eventSource.subscribe(sync)

  return {
    takeover: takeoverStore,
    unverifiedNotice: noticeStore,
    setPinned(pinned: boolean): void {
      const current = takeoverStore.getSnapshot()
      if (current === null || current.pinned === pinned) return
      pinnedOverride = { takeoverId: current.takeoverId, pinned }
      takeoverStore.set({ ...current, pinned })
    },
    setHandBack(progress: 'pending' | 'failed', takeoverId?: string): void {
      const current = takeoverStore.getSnapshot()
      if (current === null || (takeoverId !== undefined && current.takeoverId !== takeoverId)) return
      handBack = { takeoverId: current.takeoverId, progress }
      takeoverStore.set({ ...current, handBack: progress })
    },
    clearTakeover(takeoverId: string): void {
      const current = takeoverStore.getSnapshot()
      if (current?.takeoverId !== takeoverId) return
      clearedTakeoverId = takeoverId
      pinnedOverride = null
      handBack = null
      takeoverStore.set(null)
    },
    dismissNotice(): void {
      const current = noticeStore.getSnapshot()
      if (current === null) return
      dismissedNoticeId = current.id
      noticeStore.set(null)
    },
    dispose(): void {
      stop()
    },
  }
}
