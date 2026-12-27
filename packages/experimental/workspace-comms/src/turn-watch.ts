/**
 * The one guard for Agent turns that a conversation waits for, shared by the round controller and the mission
 * scheduler: cancelling a live turn, noticing that a turn waits for a person, and limiting how long it stays silent.
 * @module @moonweaveai/orsus-experimental-workspace-comms/turn-watch
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session } from '@moonweaveai/orsus-session'
import type { SessionEvent, SessionId } from '@moonweaveai/orsus-session/types'
import { holdsTurn, isAwaitingApproval, isSessionWithin } from './approval-wait.ts'
import type { CommsContext } from './core.ts'

/**
 * Stop the live turn of a Session with the person as the cause. A Session without a live Agent is left cold.
 * @param ctx - host context, for the optional Agent registry.
 * @param sessionId - Session of the turn.
 * @param onlyRunning - leave an Agent that is not running as it is.
 * @returns true when a running turn received the stop signal.
 */
export function cancelLiveTurn(ctx: Context, sessionId: string, onlyRunning = false): boolean {
  try {
    const agent: Agent | undefined = ctx.get('agents')?.get(sessionId as SessionId)
    if (agent === undefined) return false
    const running = agent.status === 'running'
    if (onlyRunning && !running) return false
    agent.cancel({ kind: 'user' })
    return running
  } catch (error: unknown) {
    // One Agent that cannot be cancelled must not keep the others running.
    ctx.logger.warn(`workspace-comms: cancelling the turn of ${sessionId} failed: ${String(error)}`)
    return false
  }
}

/** What a watched turn reports. */
export interface TurnWatchHooks {
  /** The turn produced nothing for the silence limit and waits for nobody. The watch has ended. */
  silenced(): void
  /** The turn started or stopped waiting for a person. */
  waiting?(waiting: boolean): void
}

/** Watches of every live turn of one Host. */
export interface TurnWatch {
  /**
   * Watch one turn until it is silent for too long or the returned disposer runs.
   * @param channelId - channel the turn serves.
   * @param resident - Agent taking the turn.
   * @param sessionId - Session of the turn.
   * @param hooks - receives waiting changes and the silence.
   * @returns the disposer of this watch.
   */
  watch(channelId: string, resident: string, sessionId: string, hooks: TurnWatchHooks): () => void
  /** Clear every timer and listener. */
  dispose(): void
}

interface Watched {
  readonly channelId: string
  readonly resident: string
  readonly sessionId: string
  readonly hooks: TurnWatchHooks
  readonly asks: Set<string>
  readonly openTools: Set<string>
  waiting: boolean
  timer?: ReturnType<typeof setTimeout> | undefined
}

/**
 * Create the watch of live turns. A turn stays silent only while its Session and its subagents log and stream
 * nothing; while one of its tool calls runs, the longer tool limit applies.
 * @param ctx - host context emitting `session/event` and `agent/assistant-stream`.
 * @param c - communication context with the `turnSilenceMs` and `toolSilenceMs` limits.
 * @returns the watch.
 */
export function createTurnWatch(ctx: Context, c: CommsContext): TurnWatch {
  const watched = new Set<Watched>()

  const setWaiting = (turn: Watched, waiting: boolean): void => {
    if (turn.waiting === waiting) return
    turn.waiting = waiting
    turn.hooks.waiting?.(waiting)
  }

  const arm = (turn: Watched): void => {
    if (turn.timer !== undefined) clearTimeout(turn.timer)
    turn.timer = setTimeout(() => {
      if (!watched.has(turn)) return
      if (turn.asks.size > 0 || isAwaitingApproval(ctx, c, turn.channelId, turn.resident, turn.sessionId)) {
        setWaiting(turn, true)
        arm(turn)
        return
      }
      if (turn.waiting) {
        setWaiting(turn, false)
        arm(turn)
        return
      }
      watched.delete(turn)
      turn.hooks.silenced()
    }, turn.openTools.size > 0 ? c.limits.toolSilenceMs : c.limits.turnSilenceMs)
    turn.timer.unref()
  }

  const inside = (sessionId: string): Watched[] =>
    [...watched].filter(turn => isSessionWithin(ctx, sessionId, turn.sessionId))

  const onSessionEvent = (session: Session, event: SessionEvent): void => {
    if (watched.size === 0) return
    const type = event.type as string
    const data = event.data as {
      readonly id?: unknown
      readonly callId?: unknown
      readonly message?: { readonly toolCallId?: unknown }
    } | undefined
    for (const turn of inside(session.id)) {
      if (type === 'approval/asked') {
        turn.asks.add(String(data?.id))
        setWaiting(turn, true)
      } else if (type === 'approval/decided') {
        turn.asks.delete(String(data?.id))
        if (turn.asks.size === 0) setWaiting(turn, false)
      } else if (type === 'tool/call' || type === 'tool/start') {
        turn.openTools.add(String(data?.callId))
      } else if (type === 'tool/result' || type === 'tool/end') {
        turn.openTools.delete(String(data?.message?.toolCallId ?? data?.callId))
      } else if (type === 'turn/start' || type === 'turn/end') {
        turn.openTools.clear()
      }
      arm(turn)
    }
  }

  const stops: Array<() => void> = [
    ctx.on('session/event', onSessionEvent),
    ctx.on('agent/assistant-stream', ({ agent }) => {
      if (watched.size === 0) return
      for (const turn of inside(agent.id)) arm(turn)
    }),
    c.inbox.onChange((change) => {
      for (const turn of watched) {
        if (holdsTurn(ctx, change.item, turn.sessionId)) {
          setWaiting(turn, true)
        } else if (turn.waiting && change.item.toolCall !== undefined
          && isSessionWithin(ctx, change.item.toolCall.sessionId, turn.sessionId)
          && turn.asks.size === 0
          && !isAwaitingApproval(ctx, c, turn.channelId, turn.resident, turn.sessionId)) {
          setWaiting(turn, false)
          arm(turn)
        }
      }
    }),
  ]

  return {
    watch(channelId, resident, sessionId, hooks) {
      const turn: Watched = { channelId, resident, sessionId, hooks, asks: new Set(), openTools: new Set(), waiting: false }
      watched.add(turn)
      arm(turn)
      if (isAwaitingApproval(ctx, c, channelId, resident, sessionId)) setWaiting(turn, true)
      return () => {
        watched.delete(turn)
        if (turn.timer !== undefined) clearTimeout(turn.timer)
      }
    },
    dispose() {
      for (const turn of watched) if (turn.timer !== undefined) clearTimeout(turn.timer)
      watched.clear()
      for (const stop of stops) stop()
    },
  }
}
