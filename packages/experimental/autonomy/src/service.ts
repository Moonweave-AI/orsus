/**
 * `ctx.autonomy`: classification, per-Session turn context, and effective levels.
 * @module @moonweaveai/dsh-experimental-autonomy/service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { Session } from '@moonweaveai/dsh-session'
import type { ToolDefinition } from '@moonweaveai/dsh-tools'
import type { Charter } from '@moonweaveai/dsh-experimental-resident/types'
import { ActionClassifier } from './classifier.ts'
import { AutonomyInboxConflict } from './errors.ts'
import type {
  ActionClass, ActionClassification, AutonomyEvaluation, AutonomyInboxPort, AutonomyLevel, AutonomyService,
  InputTrust, ToolClassifier, TurnAutonomy, WriteScopeResolver,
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
  readonly turn?: TurnAutonomy | undefined
  readonly verified: boolean
  readonly authority: symbol
}

/** Implementation of {@link AutonomyService}. */
export class AutonomyServiceImpl implements AutonomyService {
  private readonly classifier: ActionClassifier
  private readonly scopes: { readonly resolve: WriteScopeResolver }[] = []
  private readonly sessions = new WeakMap<Session, SessionAutonomy>()
  private readonly reads = new WeakMap<Readonly<ToolDefinition>, { readonly lease: symbol; readonly execute: object }>()
  private inboxProvider: { readonly port: AutonomyInboxPort } | undefined

  /** @param mergeDeployPatterns - validated shell merge/deploy pattern sources. */
  constructor(mergeDeployPatterns: readonly string[]) {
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

  /** @inheritdoc */
  bindTurn(session: Session, turn: TurnAutonomy | undefined): void {
    if (turn === undefined) {
      this.sessions.delete(session)
    } else {
      this.sessions.set(session, {
        turn: { duty: turn.duty === undefined ? undefined : { ...turn.duty }, taskOverride: turn.taskOverride },
        verified: false,
        authority: Symbol(),
      })
    }
  }

  /** @inheritdoc */
  noteInput(session: Session, trust: InputTrust): void {
    if (trust === 'internal') return
    const turn = this.sessions.get(session)?.turn
    this.sessions.set(session, { turn, verified: trust === 'verified', authority: Symbol() })
  }

  /** @inheritdoc */
  evaluate(agent: Agent, toolName: string, input: unknown, charter: Charter, readTool = false): AutonomyEvaluation {
    const classification: ActionClassification = readTool
      ? { kind: 'class', actionClass: 'read' }
      : this.classify(agent, toolName, input, charter)
    const state = this.sessions.get(agent.session)
    const turn = state?.turn
    const untrusted = state?.verified !== true
    const charterLevel = charter.autonomy[classification.actionClass]
    return {
      authority: state?.authority,
      residentId: charter.residentId,
      dutyId: turn?.duty?.id,
      classification,
      charterLevel,
      dutyLevel: turn?.duty?.autonomy,
      taskLevel: turn?.taskOverride,
      untrusted,
      effectiveLevel: effectiveLevel(charterLevel, [turn?.duty?.autonomy, turn?.taskOverride], untrusted),
    }
  }
}
