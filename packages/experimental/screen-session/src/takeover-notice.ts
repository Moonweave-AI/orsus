/**
 * Model-visible host takeover notice reconstructed purely from committed `computer/takeover`
 * Session events (`Model-visible ⟺ logged`) and injected into runtime context when
 * `ctx.systemPrompt` is mounted without `client-ui-environment-view`'s shared takeover summary.
 * @module @moonweaveai/orsus-experimental-screen-session/takeover-notice
 */

import type { Context } from '@moonweaveai/cordis'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-system-prompt'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { PauseCause } from './types.ts'

/** Runtime-context section name carrying a pending host takeover notice. */
export const SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME = 'screen-session:takeover-notice'

interface HostTakeoverNoticeState {
  readonly pendingText: string | null
  readonly delivery: 'pending' | 'admitted' | 'seen'
}

const INITIAL_STATE: HostTakeoverNoticeState = {
  pendingText: null,
  delivery: 'pending',
}

/**
 * Format the model-visible summary logged with `computer/takeover` (`phase: 'returned'`,
 * `target: 'host'`) when control returns from the person to the agent.
 * @param reason - what caused the pause (`'mouse'`, `'keyboard'`, or `'manual'`).
 * @param durationMs - non-negative milliseconds the person held control.
 * @returns concise notice informing the model of control duration and requiring a fresh screenshot.
 */
export function formatHostTakeoverSummary(reason: PauseCause, durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000))
  const secondsLabel = seconds === 1 ? '1 second' : `${String(seconds)} seconds`
  let causeLabel: string
  switch (reason) {
    case 'mouse':
      causeLabel = 'mouse input'
      break
    case 'keyboard':
      causeLabel = 'keyboard input'
      break
    case 'manual':
      causeLabel = 'manual pause'
      break
    /* v8 ignore next -- closed PauseCause union */
    default:
      assertNever(reason, 'formatHostTakeoverSummary reason')
  }
  return `The person had control of this computer for ${secondsLabel} (${causeLabel}). The screen may have changed while they were in control; call cua screenshot to look again before acting.`
}

function isPauseCause(value: unknown): value is PauseCause {
  return value === 'mouse' || value === 'keyboard' || value === 'manual'
}

function extractHostTakeoverReturnedNotice(data: unknown): string | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as Record<string, unknown>
  if (record['phase'] !== 'returned' || record['target'] !== 'host') return undefined
  if (typeof record['summary'] === 'string' && record['summary'].trim().length > 0) {
    return record['summary']
  }
  const reason: PauseCause = isPauseCause(record['reason']) ? record['reason'] : 'manual'
  const durationMs = typeof record['durationMs'] === 'number' && Number.isFinite(record['durationMs'])
    ? Math.max(0, record['durationMs'])
    : 0
  return formatHostTakeoverSummary(reason, durationMs)
}

function applyEventToNoticeState(state: HostTakeoverNoticeState, event: SessionEvent): HostTakeoverNoticeState {
  const raw: { readonly type: string; readonly data: unknown } = event
  if (raw.type === 'computer/takeover') {
    const notice = extractHostTakeoverReturnedNotice(raw.data)
    if (notice === undefined) return state
    return { pendingText: notice, delivery: 'pending' }
  }
  if (raw.type === 'screen/closed') {
    return state.pendingText === null ? state : INITIAL_STATE
  }
  if (event.type === 'user/message') {
    const { source } = event.data
    if (source.kind !== 'runtime-context' || source.form !== 'snapshot') return state
    if (state.pendingText === null || state.delivery === 'seen') return state
    const matched = source.sections.some(
      section => section.name === SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME && section.text === state.pendingText,
    )
    return matched ? { ...state, delivery: 'admitted' } : state
  }
  if (event.type === 'assistant/message') {
    return state.delivery === 'admitted' ? { ...state, delivery: 'seen' } : state
  }
  if (event.type === 'turn/end') {
    if (state.delivery === 'seen') return INITIAL_STATE
    return state.delivery === 'admitted' ? { ...state, delivery: 'pending' } : state
  }
  return state
}

/**
 * Reconstruct any unacknowledged host takeover notice from `session`'s committed log.
 * Returns `undefined` when no host takeover has occurred or the turn that delivered it has ended.
 * @param session - committed work Session to fold.
 * @returns pending model-visible takeover notice, or `undefined`.
 */
export function pendingHostTakeoverNotice(session: Session): string | undefined {
  let state: HostTakeoverNoticeState = INITIAL_STATE
  // oxlint-disable-next-line typescript/no-deprecated -- Reconstructs takeover state on replay without a projection dep.
  for (const event of session.snapshotEvents()) {
    state = applyEventToNoticeState(state, event)
  }
  return state.pendingText ?? undefined
}

/**
 * Mount the `screen-session:takeover-notice` runtime-context section whenever `ctx.systemPrompt`
 * is present. Suppresses itself when `ctx.environmentTakeover` is mounted so `environment:takeover-summary`
 * remains the sole renderer for the shared `computer/takeover` event family.
 * @param ctx - Host Cordis context.
 */
export function registerScreenTakeoverNoticeContext(ctx: Context): void {
  ctx.inject(['systemPrompt'], (scope) => {
    const cache = new WeakMap<Session, HostTakeoverNoticeState>()
    const stateOf = (session: Session): HostTakeoverNoticeState => {
      const existing = cache.get(session)
      if (existing !== undefined) return existing
      let folded: HostTakeoverNoticeState = INITIAL_STATE
      // oxlint-disable-next-line typescript/no-deprecated -- Initial fold restores state from persisted logs once per Session.
      for (const event of session.snapshotEvents()) {
        folded = applyEventToNoticeState(folded, event)
      }
      cache.set(session, folded)
      return folded
    }

    scope.effect(() => [
      scope.on('session/event', (session, event) => {
        const current = cache.get(session)
        if (current === undefined) return
        cache.set(session, applyEventToNoticeState(current, event))
      }),
      scope.systemPrompt.context({
        name: SCREEN_TAKEOVER_NOTICE_CONTEXT_NAME,
        order: scope.systemPrompt.getContextOrder('RESIDENT_IDENTITY') + 3,
        required: true,
        interpolate: false,
        text: ({ agent }) => {
          if (agent === undefined) return ''
          if (scope.get('environmentTakeover' as string) !== undefined) return ''
          return stateOf(agent.session).pendingText ?? ''
        },
      }),
    ], 'screen-session.takeover-notice')
  })
}
