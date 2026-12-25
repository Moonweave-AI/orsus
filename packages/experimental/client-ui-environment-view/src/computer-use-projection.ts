/**
 * Session projections of a Session's computer use: where the Agent operates a computer, which the Session list carries
 * so navigation can group these Sessions without reading their logs, and whether a sign-in waits for the person.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/computer-use-projection
 */

import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'
import type {} from '@moonweaveai/orsus-experimental-environment'
import type {} from '@moonweaveai/orsus-tools'
import './session-events.ts'
import type { ComputerTakeoverReturnedData, ComputerTakeoverStartedData } from './session-events.ts'
import type { ComputerUsePlace, TakeoverId } from './types.ts'

/** Folded computer-use facts of one Session. */
export interface ComputerUseState {
  /** Where the latest computer operation ran, or `null` when the log records none. */
  readonly place: ComputerUsePlace | null
  /** Whether the bound environment is separate from the Host's world. */
  readonly isolated: boolean
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Where the Session's Agent operates a computer. */
    computerUse: ComputerUsePlace | null
    /** Whether the log records a browser sign-in handoff that has not returned. */
    computerSignIn: boolean
    /** How a Session with computer operations ended its latest turn, and which completed turns operated a computer. */
    computerEnding: ComputerEndingView
  }
  interface SessionProjectionStateMap {
    /** Computer operations recorded in the Session log. */
    computerUse: ComputerUseState
    /** The unreturned sign-in takeover, or `null`. */
    computerSignIn: ComputerSignInState
    /** Whether computer operations ran, and how the latest turn ended after them. */
    computerEnding: ComputerEndingState
  }
}

const placeSchema = z.enum(['tab', 'mine', 'own']).nullable()

/** Place of one Tool call, or `undefined` for a Tool that operates no computer. */
function placeOfTool(name: string, isolated: boolean): ComputerUsePlace | undefined {
  if (name.startsWith('browser_')) return 'tab'
  if (name === 'cua' || name === 'cua_replay_skill') return isolated ? 'own' : 'mine'
  return undefined
}

/**
 * Computer-use projection over Tool calls (direct and PTC) and the environment binding that decides whether desktop
 * operations run on this computer or on the Agent's own.
 */
export const computerUseProjection = {
  key: 'computerUse',
  stateVersion: 1,
  stateSchema: z.object({ place: placeSchema, isolated: z.boolean() }),
  init: (): ComputerUseState => ({ place: null, isolated: false }),
  apply: (state, event): ComputerUseState => {
    let { place, isolated } = state
    if (event.type === 'environment/bound') isolated = event.data.isolation !== 'same-world'
    else if (event.type === 'environment/changed') {
      isolated = event.data.current !== undefined && event.data.current.isolation !== 'same-world'
    } else if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
      place = placeOfTool(event.data.name, isolated) ?? place
    }
    return place === state.place && isolated === state.isolated ? state : { place, isolated }
  },
  wire: { viewSchema: placeSchema, view: state => state.place },
} satisfies ProjectionDefinition<'computerUse', ComputerUseState>

/** How a computer task's latest turn ended: completed, cut short, or not ended. */
export type ComputerEnding = 'done' | 'stopped' | null

/** Computer operations seen so far, and how turns ended after them. */
export interface ComputerEndingState {
  readonly used: boolean
  readonly ending: ComputerEnding
  /** Whether the open turn has operated a computer. */
  readonly turnUsed: boolean
  /** Completed turns that operated a computer, oldest first. */
  readonly doneTurns: number[]
}

/** What the Client reads: how the latest turn ended, and which completed turns operated a computer. */
export type ComputerEndingView = Pick<ComputerEndingState, 'ending' | 'doneTurns'>

const endingSchema = z.enum(['done', 'stopped']).nullable()
const doneTurnsSchema = z.array(z.number().int().nonnegative())

/**
 * Ending of the Session's computer task. A later turn reopens it; a completed turn is `done`, a cancelled or
 * interrupted one `stopped`, and any other ending states neither.
 */
export const computerEndingProjection = {
  key: 'computerEnding',
  stateVersion: 2,
  stateSchema: z.object({ used: z.boolean(), ending: endingSchema, turnUsed: z.boolean(), doneTurns: doneTurnsSchema }),
  init: (): ComputerEndingState => ({ used: false, ending: null, turnUsed: false, doneTurns: [] }),
  apply: (state, event): ComputerEndingState => {
    if (event.type === 'turn/start') {
      return state.ending === null && !state.turnUsed ? state : { ...state, ending: null, turnUsed: false }
    }
    if (event.type === 'turn/end') {
      const { kind } = event.data.reason
      const ending = !state.used ? null
        : kind === 'completed' ? 'done'
          : kind === 'aborted' || kind === 'interrupted' ? 'stopped' : null
      const doneTurns = kind === 'completed' && state.turnUsed ? [...state.doneTurns, event.data.turn] : state.doneTurns
      return ending === state.ending && doneTurns === state.doneTurns ? state : { ...state, ending, doneTurns }
    }
    if ((event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start')
      && !state.turnUsed && placeOfTool(event.data.name, false) !== undefined) return { ...state, used: true, turnUsed: true }
    return state
  },
  wire: {
    viewSchema: z.object({ ending: endingSchema, doneTurns: doneTurnsSchema }),
    view: state => ({ ending: state.ending, doneTurns: state.doneTurns }),
  },
} satisfies ProjectionDefinition<'computerEnding', ComputerEndingState>

/** A sign-in handoff that has not returned, or `null`. */
export type ComputerSignInState = Pick<ComputerTakeoverStartedData, 'takeoverId' | 'target' | 'startedAt'> | null

/** Sign-in handoff projection over `computer/takeover` records with the `signin` reason. */
export const computerSignInProjection = {
  key: 'computerSignIn',
  stateVersion: 1,
  stateSchema: z.object({
    takeoverId: z.custom<TakeoverId>(value => typeof value === 'string'),
    target: z.enum(['host', 'environment', 'tab']),
    startedAt: z.number(),
  }).nullable(),
  init: (): ComputerSignInState => null,
  apply: (state, event): ComputerSignInState => {
    if (event.type !== 'computer/takeover' || !('phase' in event.data) || event.data.reason !== 'signin') return state
    const { takeoverId, target, startedAt } = event.data
    if (event.data.phase === 'started') return { takeoverId, target, startedAt }
    return state?.takeoverId === takeoverId ? null : state
  },
  wire: { viewSchema: z.boolean(), view: state => state !== null },
} satisfies ProjectionDefinition<'computerSignIn', ComputerSignInState>

/**
 * Close a handoff that no running Agent holds: the browser tab and its input lock end with the process.
 * @param state - unreturned handoff folded from a Session log.
 * @param endedAt - epoch milliseconds of the close.
 * @returns the return record to append, or `undefined` when nothing waits.
 */
export function lostSignInReturn(state: ComputerSignInState, endedAt: number): ComputerTakeoverReturnedData | undefined {
  if (state === null) return undefined
  return {
    phase: 'returned', ...state, reason: 'signin', returnReason: 'released', surface: 'browser',
    endedAt, durationMs: Math.max(0, endedAt - state.startedAt),
  }
}
