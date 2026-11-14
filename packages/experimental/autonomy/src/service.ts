/**
 * `ctx.autonomy`: classification, per-Session turn context, and effective levels.
 * @module @moonweaveai/dsh-experimental-autonomy/service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { Session, SessionEvent, SessionSeq } from '@moonweaveai/dsh-session'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type { Charter, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { AUTONOMY_CAPS } from '@moonweaveai/dsh-experimental-resident/src/charter-types.ts'
import { ActionClassifier } from './classifier.ts'
import type { AutonomyCapRecord } from './caps-types.ts'
import { AutonomyInboxConflict } from './errors.ts'
import type {
  ActionClass, ActionClassification, AutonomyEvaluation, AutonomyInboxPort, AutonomyLevel, AutonomyService, AutonomyTurnToken,
  ExternalAutonomyDecision, ExternalAutonomyInput, InputTrust, ToolClassifier, TriggerLimitInput, TurnAutonomy, WriteScopeResolver,
} from './types.ts'

/** Highest effective level while the turn carries untrusted input. */
export const UNTRUSTED_LEVEL_CAP: AutonomyLevel = 1

/**
 * Lowest of the defined levels, capped while untrusted.
 * @param charterLevel - `charter.autonomy[class]`.
 * @param limits - duty and task levels that apply; undefined entries are ignored.
 * @param untrusted - whether untrusted input is active.
 * @returns the effective level.
 */
export function effectiveLevel(
  charterLevel: AutonomyLevel,
  limits: readonly (AutonomyLevel | undefined)[],
  untrusted: boolean,
): AutonomyLevel {
  let level = charterLevel
  for (const limit of limits) if (limit !== undefined && limit < level) level = limit
  return untrusted && level > UNTRUSTED_LEVEL_CAP ? UNTRUSTED_LEVEL_CAP : level
}

interface SessionAutonomy {
  readonly token: AutonomyTurnToken
  observedSeq: SessionSeq
  readonly limits?: TurnAutonomy | undefined
  readonly verified: boolean
  readonly authority: symbol
}

/** Implementation of {@link AutonomyService}. */
export class AutonomyServiceImpl implements AutonomyService {
  private readonly classifier: ActionClassifier
  private readonly scopes: { readonly resolve: WriteScopeResolver }[] = []
  private readonly sessions = new WeakMap<Session, SessionAutonomy>()
  private readonly pendingLimits = new WeakMap<Session, TurnAutonomy>()
  private readonly reads = new WeakMap<Readonly<ToolDefinition>, { readonly lease: symbol; readonly execute: object }>()
  private inboxProvider: { readonly port: AutonomyInboxPort } | undefined

  /**
   * @param mergeDeployPatterns - validated shell merge/deploy pattern sources.
   * @param isLive - whether the Host store still owns this exact Session object.
   * @param capOf - the stored level 1 cap of a resident, read at every evaluation; defaults to no caps.
   */
  constructor(
    mergeDeployPatterns: readonly string[],
    private readonly isLive: (session: Session) => boolean,
    private readonly capOf: (resident: ResidentId) => AutonomyCapRecord | undefined = () => undefined,
  ) {
    this.classifier = new ActionClassifier(mergeDeployPatterns)
  }

  /** @inheritdoc */
  declare(toolName: string, actionClass: ActionClass): () => void {
    return this.classifier.declare(toolName, actionClass)
  }

  /** @inheritdoc */
  registerClassifier(classifier: ToolClassifier): () => void {
    return this.classifier.register(classifier)
  }

  /** @inheritdoc */
  registerWriteScope(resolver: WriteScopeResolver): () => void {
    const entry = { resolve: resolver }
    this.scopes.push(entry)
    return () => {
      const index = this.scopes.indexOf(entry)
      if (index >= 0) this.scopes.splice(index, 1)
    }
  }

  /** @inheritdoc */
  registerReadTool(tool: Readonly<ToolDefinition>): () => void {
    const execute: unknown = Object.getOwnPropertyDescriptor(tool, 'execute')?.value
    if (typeof execute !== 'function') throw new TypeError('A read tool must have its own execution function.')
    const entry = { lease: Symbol(), execute }
    this.reads.set(tool, entry)
    return () => {
      if (this.reads.get(tool) === entry) this.reads.delete(tool)
    }
  }

  /** @inheritdoc */
  readToolLease(tool: Readonly<ToolDefinition>): symbol | undefined {
    const entry = this.reads.get(tool)
    if (entry === undefined) return undefined
    const execute: unknown = Object.getOwnPropertyDescriptor(tool, 'execute')?.value
    return execute === entry.execute ? entry.lease : undefined
  }

  /** @inheritdoc */
  registerInbox(port: AutonomyInboxPort): () => void {
    if (this.inboxProvider !== undefined) throw new AutonomyInboxConflict()
    const entry = { port }
    this.inboxProvider = entry
    return () => {
      if (this.inboxProvider === entry) this.inboxProvider = undefined
    }
  }

  /** @inheritdoc */
  inbox(): AutonomyInboxPort | undefined {
    return this.inboxProvider?.port
  }

  /** @inheritdoc */
  classify(agent: Agent, toolName: string, input: unknown, charter: Charter): ActionClassification {
    const writeRoots = this.scopes.flatMap(({ resolve }) => resolve(agent, charter))
    return this.classifier.classify({ toolName, input, writeRoots })
  }

  /**
   * Track live committed turn boundaries for producer authorization.
   * @param session - the Session that appended the event.
   * @param event - its post-commit event.
   */
  observeSessionEvent(session: Session, event: SessionEvent): void {
    if (event.type === 'turn/start') {
      const pending = this.pendingLimits.get(session)
      this.sessions.set(session, {
        token: Symbol() as AutonomyTurnToken,
        observedSeq: event.seq,
        verified: false,
        authority: Symbol(),
        ...(pending === undefined ? {} : { limits: pending }),
      })
      return
    }
    if (event.type === 'turn/end') {
      this.pendingLimits.delete(session)
      this.sessions.delete(session)
      return
    }
    const state = this.sessions.get(session)
    if (state !== undefined) state.observedSeq = event.seq
  }

  /** Unavailable authority denies during earlier append observers and immediately on detachment. */
  private current(session: Session): SessionAutonomy | undefined | null {
    if (!this.isLive(session)) return null
    const state = this.sessions.get(session)
    return state === undefined || state.observedSeq === session.seq - 1 ? state : null
  }

  /**
   * Forget the detached Session's live authority.
   * @param session - the detached Session.
   */
  disposeSession(session: Session): void {
    this.pendingLimits.delete(session)
    this.sessions.delete(session)
  }

  /** @inheritdoc */
  decideExternal(input: ExternalAutonomyInput): ExternalAutonomyDecision {
    const capped = AUTONOMY_CAPS[input.actionClass]
    const policy: AutonomyLevel = capped === undefined ? 4 : capped
    const declared = input.authorizerLevel === undefined ? policy : input.authorizerLevel
    const allowance: AutonomyLevel = declared < policy ? declared : policy
    if (allowance <= 0) return { outcome: 'deny', detail: 'the authorizer has no allowance for this external action' }
    if (!input.standingApproval && !input.freshApproval) {
      return { outcome: 'approval', detail: 'the action needs the authorizer approval' }
    }
    return { outcome: 'allow' }
  }

  /** @inheritdoc */
  applyTriggerLimits(session: Session, limits: TriggerLimitInput): boolean {
    const dutyAutonomy: AutonomyLevel = limits.dutyAutonomy < limits.autonomyCap ? limits.dutyAutonomy : limits.autonomyCap
    const turn: TurnAutonomy = { duty: { id: limits.dutyId, autonomy: dutyAutonomy }, taskOverride: limits.autonomyCap }
    this.pendingLimits.set(session, turn)
    const token = this.turnToken(session)
    if (token === undefined) return true
    return this.bindTurn(session, token, turn)
  }

  /** @inheritdoc */
  turnToken(session: Session): AutonomyTurnToken | undefined {
    return this.current(session)?.token
  }

  /** @inheritdoc */
  bindTurn(session: Session, token: AutonomyTurnToken, limits: TurnAutonomy | undefined): boolean {
    const state = this.current(session)
    if (state?.token !== token) return false
    const captured = limits === undefined
      ? undefined
      : { duty: limits.duty === undefined ? undefined : { ...limits.duty }, taskOverride: limits.taskOverride }
    this.sessions.set(session, { ...state, limits: captured, verified: false, authority: Symbol() })
    return true
  }

  /** @inheritdoc */
  noteInput(session: Session, token: AutonomyTurnToken, trust: InputTrust): boolean {
    const state = this.current(session)
    if (state?.token !== token) return false
    if (trust !== 'internal') this.sessions.set(session, { ...state, verified: trust === 'verified', authority: Symbol() })
    return true
  }

  /** @inheritdoc */
  evaluate(agent: Agent, toolName: string, input: unknown, charter: Charter, readTool = false): AutonomyEvaluation {
    const classification: ActionClassification = readTool
      ? { kind: 'class', actionClass: 'read' }
      : this.classify(agent, toolName, input, charter)
    const state = this.current(agent.session)
    const turn = state?.limits
    const untrusted = state?.verified !== true
    const charterLevel = charter.autonomy[classification.actionClass]
    const capLevel = this.capOf(charter.residentId)?.level
    return {
      available: state !== null,
      authority: state?.authority,
      residentId: charter.residentId,
      dutyId: turn?.duty?.id,
      classification,
      charterLevel,
      dutyLevel: turn?.duty?.autonomy,
      taskLevel: turn?.taskOverride,
      capLevel,
      untrusted,
      effectiveLevel: state === null ? 0 : effectiveLevel(charterLevel, [turn?.duty?.autonomy, turn?.taskOverride, capLevel], untrusted),
    }
  }
}
