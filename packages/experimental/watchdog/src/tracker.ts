/**
 * Host-side observation of active turns from the Session event stream.
 * @module @moonweaveai/cantilune-experimental-watchdog/tracker
 */

import { createHash, randomUUID } from 'node:crypto'
import type { Session, SessionEvent, SessionSeq } from '@moonweaveai/cantilune-session'
import { WatchdogTurnId, type ActiveTurnInfo, type ObservedToolCall } from './types.ts'

/** Tool calls kept per turn; older calls are dropped first. */
const MAX_TOOL_CALLS_PER_TURN = 256

/** Window in which external-send tool calls are counted. */
const EXTERNAL_SEND_WINDOW_MS = 60_000

interface TurnState {
  session: Session
  turnId: WatchdogTurnId
  turn: number
  lastEventSeq: SessionSeq
  lastEventTime: number
  calls: ObservedToolCall[]
  externalSendTimes: number[]
}

/** Tracks the turn in progress for each Session, holding digests instead of tool arguments. */
export class TurnTracker {
  private readonly turns = new Map<string, TurnState>()

  /**
   * @param externalSendTools - names of tools that send content outside the Space.
   */
  constructor(private readonly externalSendTools: ReadonlySet<string>) {}

  /**
   * Fold one Session event into the tracked state. A turn already running when the tracker
   * started is first seen at its next `turn/start`.
   * @param session - live session that produced the event.
   * @param event - the appended event.
   */
  observe(session: Session, event: SessionEvent): void {
    const sessionId = session.id
    switch (event.type) {
      case 'turn/start':
        this.turns.set(sessionId, {
          session,
          turnId: WatchdogTurnId(randomUUID()),
          turn: event.data.turn,
          lastEventSeq: event.seq,
          lastEventTime: event.time,
          calls: [],
          externalSendTimes: [],
        })
        return
      case 'turn/end':
        this.forget(session)
        return
      case 'tool/call': {
        const state = this.turns.get(sessionId)
        if (state?.session !== session) return
        state.lastEventSeq = event.seq
        state.lastEventTime = event.time
        state.calls.push({
          name: event.data.name,
          argumentsDigest: createHash('sha256').update(event.data.arguments).digest('hex'),
          timestamp: event.time,
        })
        if (state.calls.length > MAX_TOOL_CALLS_PER_TURN) state.calls.shift()
        if (this.externalSendTools.has(event.data.name)) state.externalSendTimes.push(event.time)
        return
      }
      default: {
        const state = this.turns.get(sessionId)
        if (state?.session === session) {
          state.lastEventSeq = event.seq
          state.lastEventTime = event.time
        }
      }
    }
  }

  /**
   * Forget a Session that left the store.
   * @param session - disposed session.
   */
  forget(session: Session): void {
    if (this.turns.get(session.id)?.session === session) this.turns.delete(session.id)
  }

  /**
   * Check the attached Session and its exact turn before cancellation.
   * @param session - Session currently owned by the live Agent.
   * @param turnId - identity returned by the earlier observation.
   * @returns whether the observation is still current.
   */
  matches(session: Session, turnId: WatchdogTurnId): boolean {
    const turn = this.turns.get(session.id)
    return turn?.session === session && turn.turnId === turnId
  }

  /**
   * Snapshot of turns in progress.
   * @param now - epoch milliseconds used to window external-send counts.
   * @returns one entry per Session with a running turn.
   */
  snapshot(now: number): readonly (ActiveTurnInfo & { readonly session: Session })[] {
    return [...this.turns].map(([sessionId, state]) => ({
      sessionId,
      session: state.session,
      turnId: state.turnId,
      turn: state.turn,
      lastEventSeq: state.lastEventSeq,
      lastEventTime: state.lastEventTime,
      recentToolCalls: [...state.calls],
      externalSendCount: state.externalSendTimes.filter(time => now - time <= EXTERNAL_SEND_WINDOW_MS).length,
    }))
  }
}
