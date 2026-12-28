/**
 * What became of the work a rule handed to an agent: still running, waiting for the person, done, or failed. Read from
 * the agent's Session log, so a run never counts as done on delivery alone.
 * @module @moonweaveai/orsus-experimental-automations/follow
 */

import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { z } from 'zod'

/** Why a turn ended, as far as a run needs it. */
export interface TurnEnd {
  readonly kind: string
  readonly message?: string | undefined
}

/** What the Session log says about one delivered request: from its trigger message to the next one. */
export interface AgentWork {
  /** Event id the delivered trigger message carries. */
  readonly trigger: string
  /** A turn that serves the request has not ended. */
  readonly open: boolean
  /** Approvals and questions of the open turn that have no answer yet. */
  readonly asks: readonly string[]
  /** Start of the latest turn that served the request, epoch milliseconds. */
  readonly resumedAt: number
  readonly end?: TurnEnd | undefined
  /**
   * Nothing new to add: the agent's sentence, or an empty one when the page already held every item, and the call until that
   * call succeeded.
   */
  readonly nothingNew?: { readonly reason: string; readonly callId?: string | undefined } | undefined
}

/** The requests a work Session last served, oldest first. */
export type AgentWorkState = readonly AgentWork[]

/** The work Session of a rule, when its Agent is loaded. */
export interface AgentLog {
  readonly working: boolean
  readonly works: AgentWorkState
}

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionMap {
    /** Turns that served each request an automation delivered to this Session. */
    automationAgentWork: AgentWorkState
  }
  interface SessionProjectionStateMap {
    /** Turns that served each request an automation delivered to this Session. */
    automationAgentWork: AgentWorkState
  }
}

/** Name of the tool with which an agent reports that it found nothing new. */
export const NOTHING_NEW_TOOL = 'automation_nothing_new'

/** Longest reason kept from that report. */
const REASON_CHARS = 300

/** The run history code of each cause with which the autonomy policy ends a run. */
const GUARD_ENDS: Readonly<Record<string, string>> = {
  'automation-token-limit': 'token-limit', 'automation-refusals': 'refused-repeatedly',
}

/** Requests kept per Session; a run older than these is judged already. */
const KEPT = 8

/** What one delivered request has come to. */
export type AgentVerdict =
  | { readonly state: 'working' }
  | { readonly state: 'waiting'; readonly inboxItem?: string | undefined }
  /** `detail` is `nothing-new: <reason>` when the agent had nothing to add, and `already-there` when the page held every item. */
  | { readonly state: 'done'; readonly detail?: string }
  /** `detail` is a code the run history words, or `model-error: <message>`. */
  | { readonly state: 'failed'; readonly detail: string }

/** The Inbox request that holds or held a step of the run. */
export interface HeldRequest {
  readonly id: string
  readonly state: string
  readonly decidedAt?: number | undefined
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

function change(state: AgentWorkState, next: (work: AgentWork) => AgentWork): AgentWorkState {
  const changed = state.map(work => work.open ? next(work) : work)
  return changed.every((work, at) => work === state[at]) ? state : changed
}

function parsed(json: unknown): unknown {
  try {
    return JSON.parse(String(json))
  } catch (_invalid: unknown) {
    // Text that is not JSON has no fields to read.
    return undefined
  }
}

function reasonOf(args: unknown): string {
  const reason = field(parsed(args), 'reason')
  return typeof reason === 'string' ? reason.replace(/\s+/gu, ' ').trim().slice(0, REASON_CHARS) : ''
}

/** Whether the result of `appendDocSources` says that the page already held every item. */
function skippedAll(message: unknown): boolean {
  const content = field(message, 'content')
  const value = field(parsed(Array.isArray(content) ? field(content[0], 'text') : undefined), 'value')
  return field(value, 'added') === 0 && Number(field(value, 'skipped')) > 0
}

function endOf(data: unknown): TurnEnd {
  const reason = field(data, 'reason')
  // A turn that a guard aborted names the guard's cause.
  const message = field(field(reason, 'error'), 'message') ?? field(field(reason, 'reason'), 'reason')
  return { kind: String(field(reason, 'kind')), ...(typeof message === 'string' ? { message } : {}) }
}

/**
 * Fold one Session event into the requests an automation delivered.
 * @param state - requests so far.
 * @param event - the next event of the log.
 * @returns the same value when the event says nothing about them.
 */
export function foldAgentWork(
  state: AgentWorkState, event: { readonly type: string; readonly time: number; readonly data: unknown },
): AgentWorkState {
  const ask = (id: unknown): AgentWorkState => typeof id === 'string'
    ? change(state, work => ({ ...work, asks: [...work.asks, id] }))
    : state
  const answered = (id: unknown): AgentWorkState => change(state, work => typeof id === 'string' && work.asks.includes(id)
    ? { ...work, asks: work.asks.filter(entry => entry !== id) }
    : work)
  switch (event.type) {
    case 'user/message': {
      const source = field(event.data, 'source')
      const trigger = field(source, 'kind') === 'duty-trigger' ? field(source, 'eventId') : undefined
      return typeof trigger !== 'string' ? state : [...state, { trigger, open: true, asks: [], resumedAt: event.time }].slice(-KEPT)
    }
    // A turn without a trigger, such as the one that resumes after an approval, serves the latest request.
    case 'turn/start': {
      const last = state.at(-1)
      return last === undefined ? state : [...state.slice(0, -1), { ...last, open: true, resumedAt: event.time }]
    }
    case 'turn/end': return change(state, work => ({ ...work, open: false, asks: [], end: endOf(event.data) }))
    case 'approval/asked': return ask(field(event.data, 'id'))
    case 'approval/decided': return answered(field(event.data, 'id'))
    case 'tool/call': {
      const name = field(event.data, 'name')
      const callId = field(event.data, 'callId')
      if (name === 'ask_user_question') return ask(callId)
      if (typeof callId !== 'string') return state
      const args = field(event.data, 'arguments')
      const reason = name === NOTHING_NEW_TOOL ? reasonOf(args) : ''
      const appends = name === 'workspace_act' && field(parsed(args), 'action') === 'appendDocSources'
      return reason === '' && !appends ? state : change(state, work => ({ ...work, nothingNew: { reason, callId } }))
    }
    case 'tool/result': {
      const message = field(event.data, 'message')
      const callId = field(message, 'toolCallId')
      // A report counts once its call succeeded; a refused or failed one is no report.
      const reported = change(state, work => work.nothingNew === undefined || work.nothingNew.callId !== callId ? work : {
        ...work,
        nothingNew: field(message, 'isError') === true || (work.nothingNew.reason === '' && !skippedAll(message))
          ? undefined
          : { reason: work.nothingNew.reason },
      })
      return reported === state ? answered(callId) : reported
    }
    default: return state
  }
}

const stateSchema: z.ZodType<AgentWorkState> = z.array(z.object({
  trigger: z.string(),
  open: z.boolean(),
  asks: z.array(z.string()),
  resumedAt: z.number(),
  end: z.object({ kind: z.string(), message: z.string().optional() }).optional(),
  nothingNew: z.object({ reason: z.string(), callId: z.string().optional() }).optional(),
}))

/** Keeps {@link foldAgentWork} current for every Session, so a run is judged without reading the log again. */
export const agentWorkProjection = {
  key: 'automationAgentWork',
  stateVersion: 2,
  stateSchema,
  init: (): AgentWorkState => [],
  apply: (state, event): AgentWorkState => foldAgentWork(state, event),
  wire: { viewSchema: stateSchema, view: state => state },
} satisfies ProjectionDefinition<'automationAgentWork', AgentWorkState>

/**
 * Decide what a delivered request has come to.
 * @param input - the Session, the request's trigger id, the Inbox requests, the clock, and the check of the required result.
 * @returns the verdict.
 */
export function judgeAgentWork(input: {
  readonly log: AgentLog | undefined
  readonly trigger: string
  /** An open Inbox request of this run's Session. */
  readonly openRequest?: string | undefined
  /** The request the run was last seen waiting on. */
  readonly held?: HeldRequest | undefined
  readonly now: number
  readonly startedAt: number
  /** How long a request may take to start, or an approved one to resume. */
  readonly graceMs: number
  /** Whether what the rule had to produce is missing. Read only after a turn that ended well. */
  readonly resultMissing: () => boolean
}): AgentVerdict {
  const { log, held, now, graceMs } = input
  if (input.openRequest !== undefined) return { state: 'waiting', inboxItem: input.openRequest }
  if (held?.state === 'rejected') return { state: 'failed', detail: 'declined' }
  const work = log?.works.findLast(entry => entry.trigger === input.trigger)
  // A request that a restart cut off expires with its turn; the run was interrupted, nobody let the request lapse.
  if (held?.state === 'expired') return { state: 'failed', detail: work?.end?.kind === 'interrupted' ? 'interrupted' : 'request-expired' }
  const decidedAt = held?.decidedAt
  if (decidedAt !== undefined && (work === undefined || work.resumedAt < decidedAt) && now - decidedAt < graceMs) {
    return { state: 'working' }
  }
  if (work === undefined) {
    if (log?.working === true || now - input.startedAt < graceMs) return { state: 'working' }
    return { state: 'failed', detail: log === undefined ? 'interrupted' : 'not-started' }
  }
  if (work.open) {
    if (work.asks.length > 0) return { state: 'waiting' }
    return log?.working === true || now - input.startedAt < graceMs ? { state: 'working' } : { state: 'failed', detail: 'interrupted' }
  }
  switch (work.end?.kind) {
    case 'error': return { state: 'failed', detail: `model-error: ${work.end.message ?? ''}`.slice(0, 500) }
    case 'aborted': return { state: 'failed', detail: GUARD_ENDS[work.end.message ?? ''] ?? 'stopped' }
    case 'forked': return { state: 'failed', detail: 'stopped' }
    case 'interrupted': return { state: 'failed', detail: 'interrupted' }
    case 'blocked': return { state: 'failed', detail: 'blocked' }
    case 'step-cap': return { state: 'failed', detail: 'step-cap' }
    // `completed`, `max-tokens`, and reasons other plugins add count when the required result is there.
    default: {
      if (!input.resultMissing()) return { state: 'done' }
      const said = work.nothingNew
      return said !== undefined && said.callId === undefined
        ? { state: 'done', detail: said.reason === '' ? 'already-there' : `nothing-new: ${said.reason}` }
        : { state: 'failed', detail: 'page-not-written' }
    }
  }
}
