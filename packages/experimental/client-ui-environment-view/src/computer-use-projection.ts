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
import type { ComputerStep, ComputerStepOperation, ComputerUsePlace, ExecutionTargetKind, TakeoverId } from './types.ts'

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
    /** Kind of device the Session works on, or `null` before one is bound. */
    workDevice: ExecutionTargetKind | null
    /** Whether the log records a browser sign-in handoff that has not returned. */
    computerSignIn: boolean
    /** How a Session with computer operations ended its latest turn, and which completed turns operated a computer. */
    computerEnding: ComputerEndingView
    /** The latest computer operations and takeovers, newest first. */
    computerSteps: ComputerStep[]
  }
  interface SessionProjectionStateMap {
    /** Computer operations recorded in the Session log. */
    computerUse: ComputerUseState
    /** Kind of the bound device, or `null`. */
    workDevice: ExecutionTargetKind | null
    /** The unreturned sign-in takeover, or `null`. */
    computerSignIn: ComputerSignInState
    /** Whether computer operations ran, and how the latest turn ended after them. */
    computerEnding: ComputerEndingState
    /** The latest computer operations and takeovers, newest first. */
    computerSteps: ComputerStep[]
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

/**
 * Kind of device an environment runs on.
 * @param provider - provider that runs the environment.
 * @param isolation - how it is separated from the Host's world.
 * @returns this computer, an Agent computer, or an SSH host.
 */
export function targetKindOf(provider: string, isolation: string): ExecutionTargetKind {
  if (provider === 'host' || isolation === 'same-world') return 'host'
  if (provider === 'ssh' || isolation === 'remote') return 'ssh'
  return 'container'
}

const deviceSchema = z.enum(['host', 'container', 'ssh']).nullable()

/** The kind of device the Session is bound to, so the device control names it before the Host lists the devices. */
export const workDeviceProjection = {
  key: 'workDevice',
  stateVersion: 1,
  stateSchema: deviceSchema,
  init: (): ExecutionTargetKind | null => null,
  apply: (state, event): ExecutionTargetKind | null => {
    if (event.type === 'environment/bound') return targetKindOf(event.data.provider, event.data.isolation)
    if (event.type !== 'environment/changed') return state
    const { current } = event.data
    return current === undefined ? null : targetKindOf(current.provider, current.isolation)
  },
  wire: { viewSchema: deviceSchema, view: state => state },
} satisfies ProjectionDefinition<'workDevice', ExecutionTargetKind | null>

/** How a computer task's latest turn ended: completed, cut short, or not ended. */
export type ComputerEnding = 'done' | 'stopped' | null

/** Computer operations seen so far, and how turns ended after them. */
export interface ComputerEndingState {
  readonly used: boolean
  readonly ending: ComputerEnding
  /** Whether the open turn has operated a computer. */
  readonly turnUsed: boolean
  /** Call id of the latest computer operation. */
  readonly latest: string
  /** Whether the latest computer operation failed. */
  readonly failed: boolean
  /** Completed turns whose latest computer operation succeeded, oldest first. */
  readonly doneTurns: number[]
}

/** What the Client reads: how the latest turn ended, and which completed turns finished a computer task. */
export type ComputerEndingView = Pick<ComputerEndingState, 'ending' | 'doneTurns'>

const endingSchema = z.enum(['done', 'stopped']).nullable()
const doneTurnsSchema = z.array(z.number().int().nonnegative())

/**
 * Ending of the Session's computer task. A later turn reopens it; a completed turn is `done`, a cancelled or
 * interrupted one `stopped`, and any other ending states neither. A completed turn whose latest computer operation
 * failed states neither, because its answer alone does not show that the task was finished.
 */
export const computerEndingProjection = {
  key: 'computerEnding',
  stateVersion: 3,
  stateSchema: z.object({
    used: z.boolean(), ending: endingSchema, turnUsed: z.boolean(), latest: z.string(), failed: z.boolean(), doneTurns: doneTurnsSchema,
  }),
  init: (): ComputerEndingState => ({ used: false, ending: null, turnUsed: false, latest: '', failed: false, doneTurns: [] }),
  apply: (state, event): ComputerEndingState => {
    if (event.type === 'turn/start') {
      return state.ending === null && !state.turnUsed ? state : { ...state, ending: null, turnUsed: false }
    }
    if (event.type === 'turn/end') {
      const { kind } = event.data.reason
      const ending = !state.used ? null
        : kind === 'completed' ? state.failed ? null : 'done'
          : kind === 'aborted' || kind === 'interrupted' ? 'stopped' : null
      const doneTurns = kind === 'completed' && state.turnUsed && !state.failed ? [...state.doneTurns, event.data.turn] : state.doneTurns
      return ending === state.ending && doneTurns === state.doneTurns ? state : { ...state, ending, doneTurns }
    }
    if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') {
      if (placeOfTool(event.data.name, false) === undefined) return state
      return { ...state, used: true, turnUsed: true, latest: event.type === 'tool/call' ? event.data.callId : event.data.subCallId, failed: false }
    }
    if (event.type !== 'tool/result' && event.type !== 'tool/ptc-dispatch') return state
    const [callId, failed] = event.type === 'tool/result'
      ? [event.data.message.source.callId, event.data.message.isError === true]
      : [event.data.subCallId, event.data.isError]
    return callId !== state.latest || failed === state.failed ? state : { ...state, failed }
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

/** Most steps the step list of a computer keeps. */
const MAX_COMPUTER_STEPS = 20

const stepSchema: z.ZodType<ComputerStep> = z.object({
  id: z.string(),
  at: z.number(),
  operation: z.enum(['click', 'type', 'key', 'scroll', 'move', 'drag', 'open', 'focus', 'capture', 'wait', 'page', 'look', 'select', 'takeover', 'other']),
  target: z.string().optional(),
  seconds: z.number().optional(),
})

/** `cua` methods and built-in browser tools (without their `browser_` prefix), by the words their step uses. */
const STEP_OPERATIONS: Readonly<Record<string, ComputerStepOperation>> = {
  click: 'click', performsecondaryaction: 'click', typetext: 'type', type: 'type', paste: 'type', setvalue: 'type',
  presskey: 'key', press_key: 'key', scroll: 'scroll', hover: 'move', drag: 'drag', getapp: 'open', activate: 'focus',
  show: 'focus', tabs: 'focus', screenshot: 'capture', wait: 'wait', sleep: 'wait', navigate: 'page', goto: 'page',
  back: 'page', getstate: 'look', snapshot: 'look', listwindows: 'look', listapps: 'look', findapps: 'look',
  selecttext: 'select',
}

function argumentsOf(raw: unknown): Record<string, unknown> {
  let value = raw
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch (_error) {
      // SyntaxError from a malformed model call: the step is listed without details.
      return {}
    }
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** The step one Tool call adds, or `undefined` for a call that operates no computer. */
function stepOfCall(id: string, at: number, name: string, raw: unknown): ComputerStep | undefined {
  if (name !== 'cua' && !name.startsWith('browser_')) return undefined
  const args = argumentsOf(raw)
  const method = name === 'cua' ? args['method'] : name.slice('browser_'.length)
  if (typeof method !== 'string' || method === 'annotate') return undefined
  const url = argumentsOf(args['params'] ?? args)['url']
  return {
    id, at, operation: STEP_OPERATIONS[method.toLowerCase()] ?? 'other',
    ...(typeof url === 'string' && url !== '' ? { target: url } : {}),
  }
}

/** Step list of a computer over Tool calls (direct and PTC) and returned takeovers, newest first. */
export const computerStepsProjection = {
  key: 'computerSteps',
  stateVersion: 1,
  stateSchema: z.array(stepSchema),
  init: (): ComputerStep[] => [],
  apply: (state, event): ComputerStep[] => {
    let step: ComputerStep | undefined
    if (event.type === 'tool/call') step = stepOfCall(event.data.callId, event.time, event.data.name, event.data.arguments)
    else if (event.type === 'tool/ptc-dispatch-start') {
      step = stepOfCall(event.data.subCallId, event.time, event.data.name, event.data.arguments)
    } else if (event.type === 'computer/takeover' && 'phase' in event.data && event.data.phase === 'returned') {
      step = { id: event.data.takeoverId, at: event.time, operation: 'takeover', seconds: Math.round(event.data.durationMs / 1000) }
    }
    return step === undefined ? state : [step, ...state].slice(0, MAX_COMPUTER_STEPS)
  },
  wire: { viewSchema: z.array(stepSchema), view: state => state },
} satisfies ProjectionDefinition<'computerSteps', ComputerStep[]>
